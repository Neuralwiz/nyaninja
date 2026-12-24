import test from 'node:test';
import assert from 'node:assert/strict';
import { composeObservationBatch } from '../src/core/observation-batch.mjs';
import { evaluateMissionEvolutionCycle, createMissionEvolutionCycle } from '../src/core/mission-evolution-cycle.mjs';
import { calibratedFlywheelOutcomes } from '../src/reality/cognitive-flywheel.mjs';

const commit = 'a'.repeat(40);

function receipt(id, hash, commitSha = commit) {
  return {
    id, seq: 1, kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', ref: commitSha, path: 'src/core/journal.mjs' },
    output: {
      repository: 'Neuralwiz/nyaninja', commitSha, path: 'src/core/journal.mjs',
      content: 'export {}', sourceRead: true, contentSha256: hash, cacheHit: true
    }
  };
}

test('stale revision evidence and conflicting cache hashes fail closed', () => {
  const stale = composeObservationBatch({
    receipts: [receipt('r1', '1'.repeat(64), 'b'.repeat(40))],
    repository: 'Neuralwiz/nyaninja',
    commitSha: commit
  });
  assert.notEqual(stale.status, 'complete');
  assert.equal(stale.receiptIds?.includes('r1') ?? false, false);

  const conflict = composeObservationBatch({
    receipts: [receipt('r1', '1'.repeat(64)), receipt('r2', '2'.repeat(64))],
    repository: 'Neuralwiz/nyaninja',
    commitSha: commit
  });
  assert.equal(conflict.status, 'conflict');
});

test('calibrated forecasts use journal outcomes only after a sufficient sample', () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({
    name: 'reality.prediction_resolved',
    input: { projectId: 'project-flywheel' },
    output: { outcomeId: index < 4 ? 'recovered' : 'unresolved' }
  }));
  const calibrated = calibratedFlywheelOutcomes({ entries }, 'project-flywheel');
  assert.equal(calibrated.source, 'journal_outcomes');
  assert.equal(calibrated.outcomes[0].probability, 0.8);
});

test('evolution selection rejects a candidate whose identity does not match the cycle', () => {
  const cycle = createMissionEvolutionCycle({
    missionId: 'mission-evolve-1', projectId: 'project-evolution-lab', cycleId: 'generation-1',
    parentInstanceId: 'operator-main', baseSha: 'a'.repeat(40),
    objective: { metric: 'score', direction: 'maximize', minImprovement: 0.05 },
    baseline: { score: 0.7 },
    acceptance: { requiredChecks: ['independent'] },
    budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 10, maxWallMs: 1000 },
    candidates: [
      { candidateId: 'keep', instanceId: 'instance-keep', hypothesis: 'Keep baseline.', variant: 'keep' },
      { candidateId: 'improve', instanceId: 'instance-improve', hypothesis: 'Improve.', variant: 'improve' }
    ]
  });
  assert.throws(() => evaluateMissionEvolutionCycle({
    cycle,
    results: [
      {
        candidateId: 'keep', instanceId: 'wrong-instance', candidateSha: 'b'.repeat(40), baseSha: cycle.baseSha,
        status: 'completed', benchmarkDigest: 'c'.repeat(64), verificationDigest: 'd'.repeat(64),
        independentReviewerId: 'reviewer-a', costUnits: 1, wallMs: 10, metrics: { score: 0.7 },
        checks: [{ id: 'independent', status: 'passed', evidenceDigest: 'e'.repeat(64) }]
      },
      {
        candidateId: 'improve', instanceId: 'instance-improve', candidateSha: 'f'.repeat(40), baseSha: cycle.baseSha,
        status: 'completed', benchmarkDigest: 'c'.repeat(64), verificationDigest: 'd'.repeat(64),
        independentReviewerId: 'reviewer-b', costUnits: 1, wallMs: 10, metrics: { score: 0.9 },
        checks: [{ id: 'independent', status: 'passed', evidenceDigest: 'e'.repeat(64) }]
      }
    ]
  }), /MISSION_EVOLUTION_RESULT_INSTANCE_MISMATCH/);
});
