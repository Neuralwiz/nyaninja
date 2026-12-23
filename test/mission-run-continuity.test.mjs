import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPriorMissionReceipts, continuityReceipts, loadPriorMissionReceipts } from '../src/core/mission-run-continuity.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { memoryJournalStore, RunJournal } from '../src/core/journal.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

test('prior run receipts are namespaced and stay out of the current journal identity', () => {
  const projected = projectPriorMissionReceipts([
    { runId: 'chat-prior', receipts: [{ id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'failed', input: { path: 'src/decoy.mjs' } }] },
    { runId: 'chat-current', receipts: [{ id: 'r1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok' }] }
  ], { currentRunId: 'chat-current' });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].id, 'chat-prior:r1');
  assert.equal(projected[0].historical, true);
  assert.equal(continuityReceipts(projected, [{ id: 'r1' }]).length, 2);
});

test('a new run reuses a still-valid prior observation and drops it after the revision changes', () => {
  const prior = projectPriorMissionReceipts([{
    runId: 'chat-prior',
    receipts: [{
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
      input: { path: 'src/cause.mjs' },
      output: { path: 'src/cause.mjs', content: 'broken', sha256: 'a'.repeat(64), workspaceRevision: 2 }
    }]
  }], { currentRunId: 'chat-next' });
  const current = composeMissionIntelligence({
    receipts: [], priorReceipts: prior, workspaceRevision: 2
  });
  assert.equal(current.observations.retained.some(item => item.path === 'src/cause.mjs'), true);
  const stale = composeMissionIntelligence({
    receipts: [], priorReceipts: prior, workspaceRevision: 3
  });
  assert.equal(stale.observations.retained.some(item => item.path === 'src/cause.mjs'), false);
  assert.ok(stale.observations.knowledgeGaps.includes('stale_observations_need_reread'));
});

test('a prior supported repair is not current truth after the workspace revision changes', () => {
  const prior = projectPriorMissionReceipts([{
    runId: 'chat-prior',
    receipts: [
      { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs', workspaceRevision: 2 } },
      { id: 'r2', seq: 3, kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs', content: 'fixed', sha256: 'b'.repeat(64), workspaceRevision: 2 } },
      { id: 't2', seq: 4, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 0, status: 'passed', workspaceRevision: 2 } }
    ]
  }], { currentRunId: 'chat-next' });
  const same = composeCausalHypothesisSet({ receipts: prior, workspaceRevision: 2 });
  assert.equal(same.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'supported');
  const changed = composeCausalHypothesisSet({ receipts: prior, workspaceRevision: 3 });
  assert.equal(changed.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'invalidated');
});

test('a new Operator run sees prior refuted hypotheses without appending them to its journal', async () => {
  const prior = projectPriorMissionReceipts([{
    runId: 'chat-prior',
    receipts: [{
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'failed',
      input: { path: 'src/decoy.mjs' }, output: { error: 'PATH_NOT_IN_WORKSPACE' }
    }]
  }], { currentRunId: 'chat-next' });
  const journal = new RunJournal({ runId: 'chat-next', store: memoryJournalStore() });
  const result = await runAgent({
    runId: 'chat-next',
    goal: 'Repair the unseen defect',
    registry: new ToolRegistry(),
    journal,
    priorMissionReceipts: prior,
    toolCapabilities: ['workspace.read'],
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    missionMemory: true,
    workspaceRevision: 1,
    model: { complete: async () => ({ kind: 'final', text: 'The earlier missing path stays refuted.' }) },
    policy: runPolicy({ maxSteps: 2, maxToolCalls: 2, maxModelRetries: 0 })
  });
  const intelligence = [...result.receipts].reverse().find(receipt => receipt.name === 'mission.intelligence');
  assert.ok(intelligence.output.hypotheses.refutedIds.includes('cause_at:src/decoy.mjs'));
  assert.equal(journal.entries.some(entry => entry.priorRunId === 'chat-prior'), false);
});

test('corrupt prior journals are omitted from continuity evidence', async () => {
  const receipts = await loadPriorMissionReceipts({
    projectId: 'a'.repeat(32),
    missionId: 'mission-1',
    currentRunId: 'chat-next',
    coordinator: {
      listMissionEvents: async () => [{ type: 'mission.agent_run_started', payload: { runId: 'chat-prior' } }],
      listJournalEntries: async () => [{ id: 'r1', seq: 1, hash: 'nope' }]
    }
  });
  assert.deepEqual(receipts, []);
});

test('unavailable mission history does not prevent fresh execution or invent receipts', async () => {
  const receipts = await loadPriorMissionReceipts({ projectId: 'a'.repeat(32), missionId: 'mission-1', coordinator: {
    async listMissionEvents() { throw new Error('temporarily unavailable'); },
    async listJournalEntries() { assert.fail('must not read unknown journals'); }
  } });
  assert.deepEqual(receipts, []);
  assert.equal(Object.isFrozen(receipts), true);
});

test('historical receipt projection cannot exceed its working-set ceiling', () => {
  const receipts = Array.from({length: 120}, (_, i) => ({id: 'r' + i}));
  const projected = projectPriorMissionReceipts([{runId:'previous',receipts}], {limit: 10000});
  assert.equal(projected.length, 80);
  assert.equal(projected[0].id, 'previous:r40');
  assert.equal(projected.at(-1).id, 'previous:r119');
});
