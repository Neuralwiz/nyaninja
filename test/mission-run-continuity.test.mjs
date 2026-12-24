import test from 'node:test';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import assert from 'node:assert/strict';
import { projectPriorMissionReceipts, loadPriorMissionReceipts, loadVerifiedExperienceReceipts, mergeHistoricalReceipts } from '../src/core/mission-run-continuity.mjs';

test('historical projection excludes current run and non-evidence receipts', () => {
  const result = projectPriorMissionReceipts([
    { runId: 'old', receipts: [
      { id: 'r1', kind: 'tool' },
      { id: 'r2', kind: 'strategy' },
      { id: 'r3', kind: 'mission', name: 'mission.task_completed', output: { verification: 'passed', resultDigest: 'a'.repeat(64) } },
      { id: 'r4', kind: 'verification', status: 'passed' }
    ] },
    { runId: 'current', receipts: [{ id: 'r1', kind: 'tool' }] }
  ], { currentRunId: 'current' });
  assert.deepEqual(result.map(row => row.id), ['old:r1', 'old:r3', 'old:r4']);
  assert.equal(result.every(row => row.historical === true), true);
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

 test('valid historical journals must match run, project and mission identity', async () => {
  const projectId = 'a'.repeat(32), missionId = 'mission-1';
  const store = memoryJournalStore();
  for (const [runId, project, mission] of [['valid',projectId,missionId],['foreign-project','b'.repeat(32),missionId],['foreign-mission',projectId,'mission-2']]) {
    const journal = new RunJournal({runId,projectId:project,missionId:mission,store});
    await journal.append({kind:'tool',name:'workspace_read_file',status:'ok'});
  }
  const result = await loadPriorMissionReceipts({projectId,missionId,coordinator:{
    listMissionEvents:async()=>['valid','foreign-project','foreign-mission','wrong-run'].map(runId=>({type:'mission.agent_run_started',payload:{runId}})),
    listJournalEntries:async({prefix})=>store.list(prefix==='run:wrong-run:'?'run:valid:':prefix)
  }});
  assert.deepEqual(result.map(row=>row.priorRunId),['valid']);
});

test('verified experience receipts are admitted only from a bound passed journal', async () => {
  const projectId = 'a'.repeat(32);
  const store = memoryJournalStore();
  const journal = new RunJournal({ runId: 'verified-run', projectId, missionId: 'mission-old', store });
  await journal.append({ kind: 'tool', name: 'workspace_search', status: 'ok', output: { matches: ['src/a.mjs'] } });
  await journal.append({
    kind: 'verification', name: 'independent', status: 'passed',
    output: { status: 'passed', resultDigest: 'b'.repeat(64) }
  });
  const source = await journal.append({
    kind: 'cognition', name: 'cognition.experience_consolidated', status: 'completed',
    output: { sourceDigest: 'c'.repeat(64) }
  });
  const lesson = {
    kind: 'lesson',
    metadata: {
      schema: 'nyaninja/verified-experience-memory/v1',
      verificationStatus: 'passed',
      independentVerifier: true,
      resultDigest: 'b'.repeat(64),
      sourceReceipt: { runId: 'verified-run', receiptId: source.id, receiptHash: source.hash }
    }
  };
  const admitted = await loadVerifiedExperienceReceipts({
    projectId, currentRunId: 'current', lessons: [lesson],
    coordinator: { listJournalEntries: async ({ prefix }) => store.list(prefix) }
  });
  assert.equal(admitted.some(row => row.name === 'workspace_search' && row.verifiedExperience === true), true);
  assert.equal(admitted.every(row => row.historical === true), true);

  const mismatched = await loadVerifiedExperienceReceipts({
    projectId, lessons: [{ ...lesson, metadata: { ...lesson.metadata, resultDigest: 'd'.repeat(64) } }],
    coordinator: { listJournalEntries: async ({ prefix }) => store.list(prefix) }
  });
  assert.deepEqual(mismatched, []);

  const foreign = await loadVerifiedExperienceReceipts({
    projectId: 'e'.repeat(32), lessons: [lesson],
    coordinator: { listJournalEntries: async ({ prefix }) => store.list(prefix) }
  });
  assert.deepEqual(foreign, []);

  const merged = mergeHistoricalReceipts(admitted, admitted);
  assert.equal(merged.length, admitted.length);
});
