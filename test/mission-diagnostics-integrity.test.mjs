import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { readMissionDiagnostics, createMissionReadDiagnosticsTool } from '../src/runner/mission-read-diagnostics.mjs';

const scope = { projectId: 'project', missionId: 'target' };
const start = runId => ({ type: 'mission.agent_run_started', payload: { runId } });
const finish = runId => ({ type: 'mission.agent_run_completed', payload: { runId, status: 'completed' } });

function fixture(events = [start('one')]) {
  const store = memoryJournalStore();
  const coordinator = {
    getMission: async query => query,
    listMissionEvents: async () => events,
    listJournalEntries: async ({ prefix }) => store.list(prefix),
    listRecentMissions: async () => [{ ...scope, state: 'blocked' }]
  };
  return {
    coordinator,
    read: () => readMissionDiagnostics({ coordinator, ...scope }),
    append: (overrides = {}) => new RunJournal({ ...scope, store, runId: 'one', ...overrides }).append({
      kind: 'model', name: 'complete', status: 'ok',
      output: { telemetry: { effectiveModel: 'grok-4.7', reasoningTokens: 7, durationMs: 42,
        prefixStableShare: 0, cachedShare: 0.02, inputBytes: 123, secret: 'private-data' } }
    })
  };
}

test('absent journals never count as verified', async () => {
  for (const events of [[], [start('one')]]) {
    assert.equal((await fixture(events).read()).chainIntegrity, 'not_run');
  }
});

test('a late completion cannot mask a new run without receipts', async () => {
  const f = fixture([start('one'), finish('one'), start('two'), finish('one')]);
  await f.append();
  const report = await f.read();
  assert.equal(report.executionStatus, null);
  assert.equal(report.chainIntegrity, 'not_run');
  assert.equal(report.items[0].chainIntegrity, 'verified');
});

test('reject valid hashes for the wrong scope, including conflicting nested identity', async () => {
  for (const override of [{ projectId: 'foreign' }, { missionId: 'other' }, { runId: 'wrong' }]) {
    const f = fixture();
    const row = await f.append(override);
    f.coordinator.listJournalEntries = async () => [row];
    await assert.rejects(f.read, /MISSION_DIAGNOSTICS_SCOPE_MISMATCH/);
  }
  const f = fixture();
  const journal = new RunJournal({ ...scope, runId: 'one' });
  const row = await journal.append({ input: { missionId: 'other', evidence: { missionId: 'target' } } });
  f.coordinator.listJournalEntries = async () => [row];
  await assert.rejects(f.read, /MISSION_DIAGNOSTICS_SCOPE_MISMATCH/);
});

test('preserve replay counters including zero without forwarding payloads', async () => {
  const f = fixture([start('one'), finish('one')]);
  await f.append();
  const report = await f.read();
  assert.equal(report.executionStatus, 'completed');
  assert.equal(report.chainIntegrity, 'verified');
  assert.equal(report.missions[0].status, 'blocked');
  const t = report.items[0].telemetry;
  assert.deepEqual([t.reasoningTokens, t.latencyMs, t.prefixStableShare, t.cachedShare, t.inputBytes], [7, 42, 0, 0.02, 123]);
  assert.equal(JSON.stringify(report).includes('private-data'), false);
});

test('recent list outage does not erase usable evidence or expose error details', async () => {
  const f = fixture();
  await f.append();
  f.coordinator.listRecentMissions = async () => { throw new Error('private-data'); };
  const report = await f.read();
  assert.equal(report.items.length, 1);
  assert.equal(report.recentMissionsAvailable, false);
  assert.equal(JSON.stringify(report).includes('private-data'), false);
});

test('distinguish bounded history from pageable evidence', async () => {
  const report = await fixture(Array.from({ length: 9 }, (_, i) => start('r' + i))).read();
  assert.equal(report.historyTruncated, true);
  assert.equal(report.truncated, false);
});

test('restricted tool cannot enumerate or select sibling missions', async () => {
  const f = fixture();
  await f.append();
  const tool = createMissionReadDiagnosticsTool({ ...scope, coordinator: f.coordinator, allowProjectHistory: false });
  await assert.rejects(tool.execute({ missionId: 'other' }), /MISSION_NOT_FOUND/);
  assert.deepEqual((await tool.execute()).missions, []);
});

test('owner can inspect a sibling while a corrupted chain fails closed', async () => {
  const f = fixture();
  const receipt = await f.append();
  const tool = createMissionReadDiagnosticsTool({
    projectId: scope.projectId, missionId: 'current', coordinator: f.coordinator, allowProjectHistory: true
  });
  const result = await tool.execute({ missionId: scope.missionId });
  assert.equal(result.currentMission, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.missions.length, 1);
  f.coordinator.listJournalEntries = async () => [{ ...receipt, status: 'changed' }];
  await assert.rejects(tool.execute({ missionId: scope.missionId }), /JOURNAL_CORRUPT/);
});
