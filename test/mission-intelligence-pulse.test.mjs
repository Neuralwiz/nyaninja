import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import { recordFrictionObservation, FRICTION_OBSERVATION_SCHEMA } from '../src/reality/friction-observation.mjs';
import {
  intelligenceEvidenceDigest,
  runMissionIntelligencePulse
} from '../src/core/mission-intelligence-pulse.mjs';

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
