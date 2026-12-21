import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import { recordFrictionObservation, FRICTION_OBSERVATION_SCHEMA } from '../src/reality/friction-observation.mjs';
import {
  intelligenceEvidenceDigest,
  runMissionIntelligencePulse
} from '../src/core/mission-intelligence-pulse.mjs';
import { recordPrediction, resolvePrediction, PREDICTION_SCHEMA } from '../src/reality/prediction-calibration.mjs';

test('pulse wakes again when verified friction arrives after an earlier completed pulse', async () => {
  const journal = new RunJournal({
    runId: 'pulse-wake-1', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'workspace_read', status: 'failed',
    input: { path: 'README.md' }, output: { error: 'WORKSPACE_READ_FAILED' }
  });
  await consolidateMissionExperience({ journal });
  const first = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse', backoffMs: 1
  });
  assert.equal(first.status, 'completed');
  const digestAfterFirst = intelligenceEvidenceDigest(journal);
  const duplicate = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  assert.equal(duplicate.status, 'already_completed');

  const failed = journal.entries.find(entry => entry.name === 'workspace_read');
  await recordFrictionObservation({
    journal,
    observation: {
      schema: FRICTION_OBSERVATION_SCHEMA,
      missionId: 'mission-pulse',
      kind: 'stall',
      claim: 'Workspace read stalled after a failed receipt.',
      citedReceipts: [{ id: failed.id, hash: failed.hash }]
    }
  });
  assert.notEqual(intelligenceEvidenceDigest(journal), digestAfterFirst);
  const woken = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse', backoffMs: 1
  });
  assert.equal(woken.status, 'completed');
  assert.equal(woken.duplicateDelivery, undefined);
  assert.equal(woken.nextQuestionId, 'friction-stall');
  assert.equal(woken.modelCalls, 0);
});

test('pulse lease blocks a second fence until expiry and stays model-free', async () => {
  const journal = new RunJournal({
    runId: 'pulse-lease-1', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  await consolidateMissionExperience({ journal });
  const evidenceDigest = intelligenceEvidenceDigest(journal);
  await journal.append({
    kind: 'cognition', name: 'intelligence.pulse_lease', status: 'running',
    input: { evidenceDigest, leaseFence: 'owner-a' },
    output: { evidenceDigest, leaseFence: 'owner-a', leaseExpiresAt: Date.now() + 60_000 }
  });
  const blocked = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse',
    leaseFence: 'owner-b', leaseMs: 30_000
  });
  assert.equal(blocked.status, 'leased');
  assert.equal(blocked.modelCalls, 0);
});

test('pulse idle without a competence gap does not take a lease', async () => {
  const journal = new RunJournal({
    runId: 'pulse-idle-1', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'workspace_read', status: 'ok',
    input: { path: 'README.md' }, output: { digest: 'a'.repeat(64) }
  });
  await consolidateMissionExperience({ journal });
  const idle = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  assert.equal(idle.status, 'idle');
  assert.equal(idle.reason, 'no_competence_gap');
  assert.equal(journal.entries.some(entry => entry.name === 'intelligence.pulse_lease'), false);
});

test('pulse backoff and zero model-call budget stay in force after completion', async () => {
  const journal = new RunJournal({
    runId: 'pulse-backoff-1', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  await consolidateMissionExperience({ journal });
  const evidenceDigest = intelligenceEvidenceDigest(journal);
  await journal.append({
    kind: 'cognition', name: 'intelligence.pulse', status: 'unknown',
    input: { evidenceDigest },
    output: { evidenceDigest, status: 'unknown', nextEligibleAt: Date.now() + 60_000 }
  });
  const held = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse', backoffMs: 60_000
  });
  assert.equal(held.status, 'backoff');
  await assert.rejects(runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse',
    backgroundBudget: { maxCostUnits: 1, maxExperiments: 1, maxModelCalls: 1 }
  }), /INTELLIGENCE_PULSE_BUDGET_INVALID/);
});

test('concurrent pulse leases admit only one owner for the same evidence', async () => {
  const journal = new RunJournal({
    runId: 'pulse-lease-race', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  await consolidateMissionExperience({ journal });
  const [first, second] = await Promise.all([
    runMissionIntelligencePulse({
      journal, missionId: 'mission-pulse', projectId: 'project-pulse',
      leaseFence: 'owner-a', leaseMs: 30_000, backoffMs: 1
    }),
    runMissionIntelligencePulse({
      journal, missionId: 'mission-pulse', projectId: 'project-pulse',
      leaseFence: 'owner-b', leaseMs: 30_000, backoffMs: 1
    })
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, ['completed', 'leased']);
  assert.equal(journal.entries.filter(entry =>
    entry.name === 'intelligence.pulse' && entry.output?.status === 'completed').length, 1);
});

test('frontier calibration is applied once to raw question uncertainty', async () => {
  const journal = new RunJournal({
    runId: 'pulse-calibration', missionId: 'mission-pulse', projectId: 'project-pulse'
  });
  await journal.append({
    kind: 'tool', name: 'source_read', status: 'failed',
    input: { path: 'health' }, output: { error: 'SOURCE_READ_FAILED' }
  });
  for (let index = 0; index < 4; index += 1) {
    const createdAt = new Date(Date.now() - 1_000).toISOString();
    await recordPrediction({
      journal,
      prediction: {
        schema: PREDICTION_SCHEMA,
        id: 'pulse-cal-' + index,
        projectId: 'project-pulse',
        proposition: 'The investigation recovers a verified implementation.',
        outcomes: [
          { id: 'recovered', probability: 0.7 },
          { id: 'unresolved', probability: 0.3 }
        ],
        contextDigest: 'a'.repeat(64),
        createdAt,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString()
      }
    });
    await resolvePrediction({
      journal,
      predictionId: 'pulse-cal-' + index,
      outcomeId: index === 0 ? 'unresolved' : 'recovered',
      evidence: {
        kind: 'observed',
        ref: 'obs-' + index,
        digest: 'b'.repeat(64),
        observedAt: new Date().toISOString()
      }
    });
  }
  await consolidateMissionExperience({ journal });
  const pulse = await runMissionIntelligencePulse({
    journal, missionId: 'mission-pulse', projectId: 'project-pulse', backoffMs: 1
  });
  assert.equal(pulse.status, 'completed');
  const recovery = pulse.cycle.frontier.ranked.find(item => item.id === 'journal-recovery');
  assert.equal(recovery.uncertainty, 0.25);
});
