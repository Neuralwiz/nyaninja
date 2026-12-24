import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { consolidateMissionExperience, deriveVerifiedExperienceLesson } from '../src/reality/experience-consolidation.mjs';
import { createMirrorPacket, forwardMirrorPacket, recordFrictionObservation, FRICTION_OBSERVATION_SCHEMA } from '../src/reality/friction-observation.mjs';

const projectId = 'reef', missionId = 'sampling';
const fresh = () => new RunJournal({ runId: 'transect', projectId, missionId });
const resultDigest = 'b'.repeat(64);
const passed = { kind: 'verification', name: 'independent.sample', status: 'passed', output: { status: 'passed', resultDigest } };
const task = (verification, digest) => ({ kind: 'mission', name: 'mission.task_reverified', status: 'completed',
  input: { taskId: 'drift' }, output: { verification, resultDigest: digest } });

for (const [label, entries] of [
  ['receipt hash alone', [{ ...passed, output: { status: 'passed' } }]],
  ['conflicting verifier status', [{ ...passed, status: 'failed' }]],
  ['later failure', [passed, { ...passed, status: 'failed', output: { status: 'failed' } }]],
  ['unbound task failure', [task('passed', resultDigest), task('failed', null)]],
  ['missing proof after recheck', [task('passed', resultDigest), task('not_run', null)]]
]) test('no positive verdict in Mirror, outcome or memory for ' + label, async () => {
  const journal = fresh();
  for (const entry of entries) await journal.append(entry);
  const consolidation = await consolidateMissionExperience({ journal });
  assert.equal(deriveVerifiedExperienceLesson({ journal, projectId, consolidation }).status, 'not_eligible');
  assert.notEqual(createMirrorPacket({ journal, missionId }).outcomeVerification, 'passed');
  assert.notEqual(composeMissionOutcomeVerification({ receipts: journal.entries }).outcomeVerification, 'passed');
});

test('a verdict on an older artifact cannot verify a different result', () => {
  const outcome = composeMissionOutcomeVerification({ receipts: [passed], resultDigest: 'a'.repeat(64) });
  assert.equal(outcome.outcomeVerification, 'not_run');
});

test('the verified lesson is bound to the project and consolidated source window', async () => {
  const journal = fresh();
  await journal.append(passed);
  const consolidation = await consolidateMissionExperience({ journal });
  const lesson = (scope, row) => deriveVerifiedExperienceLesson({ journal, projectId: scope, consolidation: row }).status;
  assert.equal(lesson(projectId, consolidation), 'eligible');
  assert.equal(lesson('different', consolidation), 'not_eligible');
  assert.equal(lesson(projectId, { ...consolidation, sourceDigest: 'd'.repeat(64) }), 'not_eligible');
  await journal.append({ kind: 'tool', name: 'write', status: 'ok' });
  assert.equal(lesson(projectId, consolidation), 'not_eligible');
  assert.equal(lesson(projectId, await consolidateMissionExperience({ journal, limit: 1 })), 'not_eligible');
});

test('late friction updates consolidation once and cannot reset Mirror hops', async () => {
  const journal = fresh();
  const entry = await journal.append({ kind: 'tool', name: 'read', status: 'failed' });
  const first = await consolidateMissionExperience({ journal });
  const observation = { schema: FRICTION_OBSERVATION_SCHEMA, missionId, kind: 'stall',
    claim: 'The requested read failed.', citedReceipts: [{ id: entry.id, hash: entry.hash }] };
  const emit = input => recordFrictionObservation({ journal, observation: input });
  const wrong = await emit({ ...observation, citedReceipts: [{ id: 'foreign:1:' + entry.hash, hash: entry.hash }] });
  assert.equal(wrong.status, 'unverified');
  const recorded = await emit(observation);
  const second = await consolidateMissionExperience({ journal });
  assert.notEqual(second.sourceDigest, first.sourceDigest);
  assert.equal(second.summary.verifiedFrictionCount, 1);
  assert.equal((await emit(observation)).journalReceipt.hash, recorded.journalReceipt.hash);
  assert.equal((await consolidateMissionExperience({ journal })).status, 'already_consolidated');
  const packet = createMirrorPacket({ missionId, journal });
  assert.equal(forwardMirrorPacket({ ...packet, maxHops: 9 }, 'development-agent'), null);
  assert.equal(forwardMirrorPacket({ ...packet, hop: -1 }, 'development-agent'), null);
});

test('failed rechecks marked completed are not recovered experience', async () => {
  const journal = fresh();
  await journal.append(task('failed', resultDigest));
  await journal.append(task('failed', resultDigest));
  const consolidation = await consolidateMissionExperience({ journal });
  const signature = consolidation.summary.recurringSignatures.find(item => item.name === 'mission.task_reverified');
  assert.equal(signature.failure, 2);
  assert.equal(signature.success, 0);
  assert.equal(signature.recovered, false);
  assert.equal(deriveVerifiedExperienceLesson({ journal, projectId, consolidation }).status, 'not_eligible');
});

test('task rechecks bind the plan and latest result, including legacy journal status', () => {
  const recheck = (planDigest, status) => ({ ...task(status, resultDigest), status: 'running', input: { planDigest, taskId: 'sample' } });
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  assert.equal(composeMissionOutcomeVerification({ receipts: [recheck(a, 'failed'), recheck(b, 'passed')] }).outcomeVerification, 'failed');
  const passed = composeMissionOutcomeVerification({
    receipts: [recheck(a, 'not_run'), recheck(a, 'passed')],
    executionStatus: 'completed',
    resultDigest,
    goal: 'sample'
  });
  assert.equal(passed.taskVerification, 'passed');
  assert.equal(passed.outcomeVerification, 'passed');
});
