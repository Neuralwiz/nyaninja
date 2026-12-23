import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPriorMissionReceipts, loadPriorMissionReceipts } from '../src/core/mission-run-continuity.mjs';

test('historical projection excludes current run and non-tool receipts', () => {
  const result = projectPriorMissionReceipts([
    { runId: 'old', receipts: [{ id: 'r1', kind: 'tool' }, { id: 'r2', kind: 'strategy' }] },
    { runId: 'current', receipts: [{ id: 'r1', kind: 'tool' }] }
  ], { currentRunId: 'current' });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'old:r1');
  assert.equal(result[0].historical, true);
});

test('corrupt journals never become historical evidence', async () => {
  const result = await loadPriorMissionReceipts({
    projectId: 'a'.repeat(32), missionId: 'mission-1', currentRunId: 'current',
    coordinator: {
      listMissionEvents: async () => [{ type: 'mission.agent_run_started', payload: { runId: 'old' } }],
      listJournalEntries: async () => [{ id: 'r1', seq: 1, kind: 'tool', hash: 'invalid' }]
    }
  });
  assert.deepEqual(result, []);
});

test('history failure leaves fresh execution available', async () => {
  assert.deepEqual(await loadPriorMissionReceipts({
    projectId: 'a'.repeat(32), missionId: 'mission-1',
    coordinator: { listMissionEvents: async () => { throw Error('unavailable'); }, listJournalEntries: async () => assert.fail('unexpected read') }
  }), []);
});

test('historical tool evidence is bounded', () => {
  const result = projectPriorMissionReceipts([{ runId: 'old', receipts: Array.from({length: 120}, (_, i) => ({ id: 'r' + i, kind: 'tool' })) }], { limit: 10000 });
  assert.equal(result.length, 80);
  assert.equal(result[0].id, 'old:r40');
});
