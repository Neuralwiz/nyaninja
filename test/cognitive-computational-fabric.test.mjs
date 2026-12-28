import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { scanSourceDependencies } from '../src/core/source-dependency-scan.mjs';
import { analyzeMissionDependencyImpact, buildMissionDependencyGraph } from '../src/core/mission-dependency-impact.mjs';
import { applyCognitiveDelta, proveIncrementalAgainstClean, composeCognitiveDeltaFromReceipts } from '../src/core/cognitive-delta.mjs';
import { projectNegativeKnowledge, strategyBlockedByNegativeKnowledge } from '../src/core/negative-knowledge.mjs';
import { analyzeMissionTrajectory } from '../src/core/mission-trajectory.mjs';
import { critiqueEngineeringCandidate } from '../src/core/engineering-invariant-critic.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

test('dependency scan ignores comments and strings and marks dynamic imports unresolved', () => {
  const scanned = scanSourceDependencies(`
    // import './hidden.mjs'
    const text = "import './also-hidden.mjs'";
    import { run } from './runtime.mjs';
    export { run } from './runtime.mjs';
    const loaded = await import(variableName);
  `);
  assert.deepEqual(scanned.specifiers, ['./runtime.mjs']);
  assert.equal(scanned.unresolved.some(item => item.reason === 'dynamic_import'), true);
});

test('unresolved dynamic dependencies make impact incomplete', () => {
  const impact = analyzeMissionDependencyImpact({
    files: [
      { path: 'src/a.mjs', content: 'export const a = 1;' },
      { path: 'src/b.mjs', content: 'const name = "./a.mjs"; await import(name);' }
    ],
    edits: [{ path: 'src/a.mjs', op: 'replace', content: 'export const a = 2;' }]
  });
  assert.equal(impact.impactComplete, false);
  assert.ok(impact.unresolvedImports.some(item => item.reason === 'dynamic_import'));
});

test('incremental evidence preservation matches clean recomputation', () => {
  const files = [
    { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
    { path: 'lib/other.mjs', content: 'export const other = 1;' },
    { path: 'test/runtime.test.mjs', content: "import '../lib/runtime.mjs';" }
  ];
  const evidence = [
    { id: 'obs-runtime', kind: 'observation', path: 'lib/runtime.mjs', contentSha256: sha256(files[0].content), verificationStatus: 'passed' },
    { id: 'obs-other', kind: 'observation', path: 'lib/other.mjs', contentSha256: sha256(files[1].content), verificationStatus: 'passed' }
  ];
  const delta = applyCognitiveDelta({
    files,
    edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;' }],
    evidence
  });
  assert.deepEqual(delta.preserved, ['obs-other']);
  assert.ok(delta.invalidated.includes('obs-runtime'));
  assert.equal(proveIncrementalAgainstClean(delta).status, 'matched');
  assert.equal(delta.clean.records.find(record => record.id === 'obs-runtime').present, false);
  assert.equal(delta.clean.records.find(record => record.id === 'obs-runtime').verificationStatus, 'not_run');
  const graph = buildMissionDependencyGraph(files);
  assert.match(graph.digest, /^[a-f0-9]{64}$/);
});

test('infrastructure failure is not negative strategy knowledge', () => {
  const knowledge = projectNegativeKnowledge({
    receipts: [
      { id: 'r1', kind: 'tool', name: 'terminal_exec', status: 'timed_out', input: { command: 'npm test' }, output: { status: 'timed_out', workspaceRevision: 3 } },
      { id: 'r2', kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 3 } }
    ],
    workspaceRevision: 3
  });
  assert.equal(knowledge.infrastructureCount, 1);
  assert.equal(knowledge.disprovenCount, 1);
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'workspace_write_file', workspaceRevision: 3, input: { path: 'a.mjs' }
  }), true);
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'workspace_write_file', workspaceRevision: 4, input: { path: 'a.mjs' }
  }), false);
  const missingIdentity = projectNegativeKnowledge({
    receipts: [
      { id: 'r-legacy', kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { status: 'failed', reason: 'ASSERTION' } }
    ],
    workspaceRevision: 3
  });
  assert.equal(strategyBlockedByNegativeKnowledge(missingIdentity, {
    tool: 'workspace_write_file', workspaceRevision: 3, input: { path: 'a.mjs' }
  }), false);
  const receiptBound = projectNegativeKnowledge({
    receipts: [
      { id: 'r3', kind: 'tool', name: 'workspace_write_file', status: 'failed', input: { path: 'a.mjs' }, output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 3 } }
    ],
    workspaceRevision: 4
  });
  assert.equal(strategyBlockedByNegativeKnowledge(receiptBound, {
    tool: 'workspace_write_file', workspaceRevision: 4, input: { path: 'a.mjs' }
  }), false);
  assert.equal(strategyBlockedByNegativeKnowledge(receiptBound, {
    tool: 'workspace_write_file', workspaceRevision: 3, input: { path: 'a.mjs' }
  }), true);
});

test('a changed computer observation reopens an identical failed strategy', () => {
  const failed = {
    id: 'r1', kind: 'tool', name: 'terminal_exec', status: 'failed',
    input: { command: 'npm test' }, output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 2 }
  };
  const before = projectNegativeKnowledge({
    receipts: [
      { id: 'c1', kind: 'tool', name: 'computer_observe', status: 'ok', output: { digest: 'a'.repeat(64), imageIdentity: 'b'.repeat(64) } },
      failed
    ],
    workspaceRevision: 2
  });
  assert.equal(strategyBlockedByNegativeKnowledge(before, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }, environmentDigest: 'a'.repeat(64)
  }), true);
  const after = projectNegativeKnowledge({
    receipts: [
      { id: 'c1', kind: 'tool', name: 'computer_observe', status: 'ok', output: { digest: 'a'.repeat(64), imageIdentity: 'b'.repeat(64) } },
      failed,
      { id: 'c2', kind: 'tool', name: 'computer_observe', status: 'ok', output: { digest: 'c'.repeat(64), imageIdentity: 'd'.repeat(64) } }
    ],
    workspaceRevision: 2
  });
  assert.equal(strategyBlockedByNegativeKnowledge(after, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }, environmentDigest: 'c'.repeat(64)
  }), false);
});

test('a transient 503 is not a disproven strategy', () => {
  const knowledge = projectNegativeKnowledge({
    receipts: [{ id: 'r1', kind: 'tool', name: 'web_read', status: 'failed', input: { url: 'https://example.com' }, output: { status: 'failed', reason: 'HTTP_503' } }]
  });
  assert.equal(knowledge.infrastructureCount, 1);
  assert.equal(knowledge.disprovenCount, 0);
});

test('trajectory prefers verified progress over tool activity', () => {
  const trajectory = analyzeMissionTrajectory({
    receipts: [
      { kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', contentSha256: 'a'.repeat(64) } },
      { kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', contentSha256: 'a'.repeat(64) } },
      { kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs' } },
      { kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', contentSha256: 'a'.repeat(64) } }
    ],
    verificationStatus: 'not_run',
    claimedComplete: true
  });
  assert.ok(trajectory.findings.includes('repeated_reads'));
  // A read/write/read verification sequence is not an alternating failed strategy.
  assert.equal(trajectory.findings.includes('strategy_oscillation'), false);
  assert.equal(trajectory.nextAction, 'change_strategy'); // unverified completion is still rejected
  assert.ok(trajectory.findings.includes('invalid_completion'));
  assert.equal(trajectory.verifiedProgress, 0);
});

test('invariant critic rejects weakened tests and cannot promote', () => {
  const critic = critiqueEngineeringCandidate({
    edits: [{
      path: 'test/runtime.test.mjs',
      before: 'assert.equal(run(), true);\nassert.equal(other(), 1);\n',
      content: 'assert.equal(run(), true);\ntest.skip("later", () => {});\n'
    }]
  });
  assert.equal(critic.ok, false);
  assert.ok(critic.reasons.some(reason => reason.startsWith('ASSERTIONS_WEAKENED')));
  assert.ok(critic.reasons.some(reason => reason.startsWith('TEST_SKIPPED')));
  assert.equal(critic.authority.promotesChanges, false);
});

test('receipt cognitive delta preserves an unrelated file observation after a named edit', () => {
  const runtime = 'export const run = () => true;';
  const other = 'export const other = 1;';
  const delta = composeCognitiveDeltaFromReceipts({
    receipts: [
      { id: 'obs-runtime', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/runtime.mjs' }, output: { path: 'lib/runtime.mjs', content: runtime, sha256: sha256(runtime), offset: 0 } },
      { id: 'obs-other', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/other.mjs' }, output: { path: 'lib/other.mjs', content: other, sha256: sha256(other), offset: 0 } },
      { id: 'edit-runtime', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/runtime.mjs', content: 'export const run = () => false;' }, output: { path: 'lib/runtime.mjs' } }
    ]
  });
  assert.equal(delta.status, 'computed');
  assert.deepEqual(delta.preserved, ['obs-other']);
  assert.ok(delta.invalidated.includes('obs-runtime'));
  const snapshot = composeMissionIntelligence({
    receipts: [
      { id: 'obs-runtime', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/runtime.mjs' }, output: { path: 'lib/runtime.mjs', content: runtime, sha256: sha256(runtime), offset: 0, workspaceRevision: 1 } },
      { id: 'obs-other', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/other.mjs' }, output: { path: 'lib/other.mjs', content: other, sha256: sha256(other), offset: 0, workspaceRevision: 1 } },
      { id: 'edit-runtime', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/runtime.mjs', content: 'export const run = () => false;' }, output: { path: 'lib/runtime.mjs' } }
    ],
    workspaceRevision: 2
  });
  assert.equal(snapshot.cognitiveDelta.status, 'computed');
  assert.match(formatMissionIntelligence(snapshot), /COGNITIVE DELTA/);
  assert.equal(snapshot.execute.nextAction, 'verify');
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.equal(snapshot.observations.retained.some(item => item.receiptId === 'obs-other'), true);
  assert.equal(snapshot.observations.retained.some(item => item.receiptId === 'obs-runtime'), false);
  assert.equal(snapshot.observationBatch.files.some(item => item.receiptId === 'obs-other'), true);
  assert.equal(snapshot.observationBatch.files.some(item => item.receiptId === 'obs-runtime'), false);
  const afterCheck = composeMissionIntelligence({
    receipts: [
      { id: 'obs-runtime', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/runtime.mjs' }, output: { path: 'lib/runtime.mjs', content: runtime, sha256: sha256(runtime), offset: 0, workspaceRevision: 1 } },
      { id: 'obs-other', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/other.mjs' }, output: { path: 'lib/other.mjs', content: other, sha256: sha256(other), offset: 0, workspaceRevision: 1 } },
      { id: 'edit-runtime', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/runtime.mjs', content: 'export const run = () => false;' }, output: { path: 'lib/runtime.mjs' } },
      { id: 'check-1', kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 0, status: 'passed' } },
      { id: 'obs-other-2', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/other.mjs' }, output: { path: 'lib/other.mjs', content: other, sha256: sha256(other), offset: 0, workspaceRevision: 2 } },
      { id: 'obs-other-3', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'lib/other.mjs' }, output: { path: 'lib/other.mjs', content: other, sha256: sha256(other), offset: 0, workspaceRevision: 2 } }
    ],
    workspaceRevision: 2
  });
  assert.equal(afterCheck.cognitiveDelta.status, 'computed');
  assert.equal(afterCheck.execute.nextAction, 'observe');
});

test('mission intelligence carries trajectory and negative knowledge without granting authority', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [
      { id: 'r1', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', contentSha256: 'b'.repeat(64) } },
      { id: 'r2', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', contentSha256: 'b'.repeat(64) } }
    ]
  });
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.ok(snapshot.trajectory.repeatedReads > 0);
  assert.match(formatMissionIntelligence(snapshot), /NEGATIVE KNOWLEDGE/);
  assert.match(formatMissionIntelligence(snapshot), /MISSION TRAJECTORY/);
});
