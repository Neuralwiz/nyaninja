import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCausalHypothesisSet, formatCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { createMissionMemory, missionBrief } from '../src/core/mission-memory.mjs';

test('a successful decoy read plus a failing check opens a search probe', () => {
  const set = composeCausalHypothesisSet({
    receipts: [
      { id: 'r0', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
        input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs', content: 'decoy', sha256: 'a'.repeat(64), workspaceRevision: 1 } },
      { id: 't0', seq: 2, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ],
    workspaceRevision: 1
  });
  assert.equal(set.nextProbe, 'workspace_search');
  assert.equal(set.hypotheses.some(item => item.id === 'cause_at:src/decoy.mjs' && item.status === 'investigating'), true);
});

test('a failed guessed path is refuted and replaced by a search probe', () => {
  const set = composeCausalHypothesisSet({
    receipts: [{
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'failed',
      input: { path: 'src/decoy.mjs' }, output: { error: 'PATH_NOT_IN_WORKSPACE' }
    }],
    workspaceRevision: 1
  });
  assert.equal(set.schema, 'nyaninja/causal-hypothesis-set/v1');
  assert.ok(set.refutedIds.includes('cause_at:src/decoy.mjs'));
  assert.equal(set.nextProbe, 'workspace_search');
  assert.equal(set.authority.claimsSuccess, false);
  assert.match(formatCausalHypothesisSet(set), /Do not reuse a refuted path/);
});

test('a failed check after a patch refutes the repair hypothesis', () => {
  const set = composeCausalHypothesisSet({
    receipts: [
      { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs' } },
      { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ],
    workspaceRevision: 2
  });
  assert.ok(set.refutedIds.includes('last_change_fixes_failure'));
  assert.equal(set.hypotheses.some(item => item.id === 'cause_not_fixed_by_last_change' && item.status === 'open'), true);
  const snapshot = composeMissionIntelligence({
    receipts: [
      { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs' } },
      { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ]
  });
  assert.equal(snapshot.execute.nextAction, 'diagnose');
  assert.match(formatMissionIntelligence(snapshot), /CAUSAL HYPOTHESES/);
});

test('a later revision invalidates a previously supported cause', () => {
  const receipts = [{
    id: 's1', seq: 1, kind: 'tool', name: 'workspace_search', status: 'ok',
    input: { query: 'normalizeCause' },
    output: { matches: [{ path: 'src/cause.mjs', line: 1, text: 'export function normalizeCause' }], workspaceRevision: 1 }
  }];
  const supported = composeCausalHypothesisSet({ receipts, workspaceRevision: 1 });
  assert.equal(supported.hypotheses.find(item => item.id === 'implementation_at:src/cause.mjs')?.status, 'supported');
  const invalidated = composeCausalHypothesisSet({ receipts, workspaceRevision: 2 });
  assert.equal(invalidated.hypotheses.find(item => item.id === 'implementation_at:src/cause.mjs')?.status, 'invalidated');
});

test('refuted hypotheses survive a compacted brief and steer tool order', () => {
  const receipts = [{
    id: 'r2', seq: 2, kind: 'tool', name: 'workspace_read_file', status: 'failed',
    input: { path: 'src/decoy.mjs' }, output: { error: 'missing' }
  }];
  const brief = missionBrief(createMissionMemory({ goal: 'Repair the unseen defect' }), receipts, {
    step: 3, maxSteps: 12, toolCalls: 2, maxToolCalls: 20, elapsedMs: 800
  });
  assert.match(brief, /CAUSAL HYPOTHESES/);
  assert.match(brief, /cause_at:src\/decoy.mjs/);

  const tools = [
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a project file.' },
    { name: 'workspace_search', capabilities: ['workspace.read'], description: 'Search the project.' },
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' }
  ];
  assert.equal(focusMissionTools(tools, {
    goal: 'Repair the unseen defect',
    mission: { plan: [] },
    receipts,
    workspaceRevision: 1
  })[0].name, 'workspace_search');
});

test('independent verification is required before a repair hypothesis is confirmed', () => {
  const receipts = [
    { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
    { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs' } },
    { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 0, status: 'passed' } }
  ];
  const supported = composeCausalHypothesisSet({ receipts, workspaceRevision: 2 });
  assert.equal(supported.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'supported');
  const confirmed = composeCausalHypothesisSet({
    receipts: [...receipts, {
      id: 'v1', seq: 4, kind: 'verification', name: 'independent.sample', status: 'passed',
      output: { status: 'passed', resultDigest: 'a'.repeat(64) }
    }],
    workspaceRevision: 2
  });
  assert.equal(confirmed.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'confirmed');
});
