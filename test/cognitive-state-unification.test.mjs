import test from 'node:test';
import assert from 'node:assert/strict';
import { projectNegativeKnowledge, strategyBlockedByNegativeKnowledge } from '../src/core/negative-knowledge.mjs';
import { projectCapabilityExperience } from '../src/core/capability-experience.mjs';
import { applyCognitiveDelta, applyCognitiveDeltaToHypotheses, proveIncrementalAgainstClean } from '../src/core/cognitive-delta.mjs';
import { createHash } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');

test('capability experience keeps argument, strategy, infrastructure, authorization and unknown-side-effect failures distinct', () => {
  const experience = projectCapabilityExperience({
    receipts: [
      { kind: 'tool', name: 'workspace_read_file', status: 'blocked', input: { path: '' }, output: { reason: 'TOOL_ARGUMENTS_INVALID', workspaceRevision: 1 } },
      { kind: 'tool', name: 'terminal_exec', status: 'timed_out', input: { command: 'npm test' }, output: { reason: 'TOOL_TIMEOUT', workspaceRevision: 1 } },
      { kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { reason: 'ASSERTION', workspaceRevision: 1 } },
      { kind: 'tool', name: 'github_writeback_publish', status: 'needs_approval', input: { branch: 'x' }, output: { reason: 'APPROVAL_REQUIRED', workspaceRevision: 1 } },
      { kind: 'tool', name: 'workspace_apply_edits', status: 'unknown', input: { edits: [] }, output: { effectState: 'unknown', reason: 'EFFECT_UNKNOWN', workspaceRevision: 1 } }
    ],
    workspaceRevision: 1
  });
  assert.equal(experience.argumentFailures.get('workspace_read_file:' + experience.records[0].argumentFingerprint), 1);
  assert.equal(experience.environmentFailures.get('terminal_exec'), 1);
  assert.equal(experience.toolFailures.get('workspace_write_file'), 1);
  assert.equal([...experience.authorizationFailures.values()].some(count => count === 1), true);
  assert.equal([...experience.unknownSideEffects.values()].some(count => count === 1), true);
});

test('an unrelated successful write does not erase a different failed strategy', () => {
  const experience = projectCapabilityExperience({
    receipts: [
      { kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { reason: 'ASSERTION', workspaceRevision: 2 } },
      { kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'b.mjs' }, output: { workspaceRevision: 2 } }
    ],
    workspaceRevision: 2
  });
  assert.equal(experience.toolFailures.get('workspace_write_file'), 1);
});

test('receipts without original revision are not current capability evidence', () => {
  const experience = projectCapabilityExperience({
    receipts: [
      { kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { reason: 'ASSERTION' } }
    ],
    workspaceRevision: 2
  });
  assert.equal(experience.toolFailures.get('workspace_write_file') ?? 0, 0);
  assert.equal(experience.records.length, 0);
});

test('negative knowledge projection stays linear and does not substitute current revision', () => {
  const receipts = [];
  for (let index = 0; index < 240; index++) {
    receipts.push({
      id: 'r' + index,
      kind: 'tool',
      name: 'workspace_read_file',
      status: index % 17 === 0 ? 'failed' : 'ok',
      input: { path: 'src/' + index + '.mjs' },
      output: { workspaceRevision: 5, reason: index % 17 === 0 ? 'ASSERTION' : undefined }
    });
  }
  const started = process.hrtime.bigint();
  const knowledge = projectNegativeKnowledge({ receipts, workspaceRevision: 5 });
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(knowledge.records.length > 0);
  assert.ok(elapsedMs < 250, 'projection took ' + elapsedMs + 'ms');
  const missing = projectNegativeKnowledge({
    receipts: [{ id: 'legacy', kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { reason: 'ASSERTION' } }],
    workspaceRevision: 5
  });
  assert.equal(strategyBlockedByNegativeKnowledge(missing, {
    tool: 'workspace_write_file', workspaceRevision: 5, input: { path: 'a.mjs' }
  }), false);
});

test('cognitive delta invalidates hypotheses bound to changed observations', () => {
  const files = [
    { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
    { path: 'lib/other.mjs', content: 'export const other = 1;' }
  ];
  const delta = applyCognitiveDelta({
    files,
    edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;' }],
    evidence: [
      { id: 'obs-runtime', kind: 'observation', path: 'lib/runtime.mjs', contentSha256: sha256(files[0].content), verificationStatus: 'passed' },
      { id: 'obs-other', kind: 'observation', path: 'lib/other.mjs', contentSha256: sha256(files[1].content), verificationStatus: 'passed' }
    ]
  });
  assert.equal(proveIncrementalAgainstClean(delta).status, 'matched');
  const hypotheses = applyCognitiveDeltaToHypotheses({
    hypotheses: [
      { id: 'cause_at:runtime', status: 'supported', receiptIds: ['obs-runtime'], nextProbe: 'verify' },
      { id: 'unrelated', status: 'supported', receiptIds: ['obs-other'], nextProbe: 'review' }
    ],
    refutedIds: []
  }, { status: 'computed', invalidated: delta.invalidated });
  assert.equal(hypotheses.hypotheses.find(item => item.id === 'cause_at:runtime').status, 'invalidated');
  assert.equal(hypotheses.hypotheses.find(item => item.id === 'unrelated').status, 'supported');
});
