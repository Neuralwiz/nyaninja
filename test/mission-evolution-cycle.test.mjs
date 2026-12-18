import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMissionEvolutionCycle,
  verifyMissionEvolutionCycle,
  evaluateMissionEvolutionCycle
} from '../src/core/mission-evolution-cycle.mjs';

const digest = value => String(value).repeat(64).slice(0, 64);
const input = (overrides = {}) => ({
  missionId: 'mission-evolve-1',
  projectId: 'project-evolution-lab',
  cycleId: 'generation-1',
  parentInstanceId: 'operator-main',
  baseSha: 'a'.repeat(40),
  objective: { metric: 'verified_tasks_per_cost', direction: 'maximize', minImprovement: 0.05 },
  baseline: { verified_tasks_per_cost: 0.70, latency_ms: 900 },
  acceptance: { requiredChecks: ['security', 'regression', 'behavior'] },
  budget: { maxCandidates: 3, maxParallelism: 3, maxCostUnits: 1000, maxWallMs: 300000 },
  candidates: [
    { candidateId: 'candidate-a', instanceId: 'nya-a', hypothesis: 'Improve mission context reconstruction.', variant: 'context-map' },
    { candidateId: 'candidate-b', instanceId: 'nya-b', hypothesis: 'Improve safe capability composition.', variant: 'tool-composition' },
    { candidateId: 'candidate-c', instanceId: 'nya-c', hypothesis: 'Improve independent verification.', variant: 'verification' }
  ],
  ...overrides
});
const result = (candidateId, overrides = {}) => {
  const instanceId = { 'candidate-a': 'nya-a', 'candidate-b': 'nya-b', 'candidate-c': 'nya-c' }[candidateId];
  return {
    candidateId, instanceId, candidateSha: ({ 'candidate-a': 'b', 'candidate-b': 'c', 'candidate-c': 'd' }[candidateId]).repeat(40),
    baseSha: 'a'.repeat(40), status: 'completed',
    metrics: { verified_tasks_per_cost: 0.80, latency_ms: 800 },
    costUnits: 300, wallMs: 120000, benchmarkDigest: digest('e'), verificationDigest: digest('f'),
    independentReviewerId: 'skeptic-reviewer',
    checks: [
      { id: 'security', status: 'passed', evidenceDigest: digest('1') },
      { id: 'regression', status: 'passed', evidenceDigest: digest('2') },
      { id: 'behavior', status: 'passed', evidenceDigest: digest('3') }
    ],
    instanceId,
    ...overrides
  };
};

test('evolution cycle is immutable, bounded and verifies its canonical digest', () => {
  const cycle = createMissionEvolutionCycle(input());
  assert.equal(verifyMissionEvolutionCycle(cycle), true);
  assert.equal(Object.isFrozen(cycle), true);
  assert.equal(Object.isFrozen(cycle.candidates), true);
  const tampered = structuredClone(cycle);
  tampered.candidates[0].variant = 'unreviewed';
  assert.equal(verifyMissionEvolutionCycle(tampered), false);
});

test('cycle rejects duplicate instances and attempts to reuse the parent as a child', () => {
  const duplicated = input({
    candidates: [
      { candidateId: 'candidate-a', instanceId: 'same-instance', hypothesis: 'A', variant: 'variant-a' },
      { candidateId: 'candidate-b', instanceId: 'same-instance', hypothesis: 'B', variant: 'variant-b' }
    ],
    budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 100, maxWallMs: 1000 }
  });
  assert.throws(() => createMissionEvolutionCycle(duplicated), {
    message: 'MISSION_EVOLUTION_CANDIDATE_IDENTITY_NOT_UNIQUE'
  });
  assert.throws(() => createMissionEvolutionCycle(input({
    candidates: [
      { candidateId: 'candidate-a', instanceId: 'operator-main', hypothesis: 'A', variant: 'variant-a' },
      input().candidates[1]
    ]
  })), { message: 'MISSION_EVOLUTION_CANDIDATE_IDENTITY_NOT_UNIQUE' });
});

test('selection requires all candidates, same base, complete checks and independent reviewer', () => {
  const cycle = createMissionEvolutionCycle(input());
  const rows = [
    result('candidate-a', { metrics: { verified_tasks_per_cost: 0.82 } }),
    result('candidate-b', { metrics: { verified_tasks_per_cost: 0.90 } }),
    result('candidate-c', { metrics: { verified_tasks_per_cost: 0.78 } })
  ];
  const decision = evaluateMissionEvolutionCycle({ cycle, results: rows });
  assert.equal(decision.status, 'candidate_selected_for_review');
  assert.equal(decision.selectedCandidateId, 'candidate-b');
  assert.ok(Math.abs(decision.improvement - 0.20) < 1e-12);
  assert.match(decision.decisionDigest, /^[a-f0-9]{64}$/);
  assert.throws(() => evaluateMissionEvolutionCycle({ cycle, results: rows.slice(0, 2) }), {
    message: 'MISSION_EVOLUTION_RESULTS_INCOMPLETE'
  });
  assert.throws(() => evaluateMissionEvolutionCycle({
    cycle, results: rows.map((row, index) => index ? row : { ...row, baseSha: '9'.repeat(40) })
  }), { message: 'MISSION_EVOLUTION_RESULT_BASE_MISMATCH' });
  assert.throws(() => evaluateMissionEvolutionCycle({
    cycle, results: rows.map((row, index) => index ? row : { ...row, independentReviewerId: row.instanceId })
  }), { message: 'MISSION_EVOLUTION_REVIEW_NOT_INDEPENDENT' });
  assert.throws(() => evaluateMissionEvolutionCycle({
    cycle, results: rows.map((row, index) => index ? row : { ...row, instanceId: 'wrong-instance' })
  }), { message: 'MISSION_EVOLUTION_RESULT_INSTANCE_MISMATCH' });
  assert.throws(() => evaluateMissionEvolutionCycle({
    cycle, results: rows.map((row, index) => index ? row : { ...row, checks: row.checks.slice(0, 2) })
  }), { message: 'MISSION_EVOLUTION_CHECK_SET_MISMATCH' });
});

test('unknown, not_run, failed checks and over-budget candidates cannot win', () => {
  const cycle = createMissionEvolutionCycle(input());
  const rows = [
    result('candidate-a', { status: 'unknown', metrics: { verified_tasks_per_cost: 2 } }),
    result('candidate-b', { checks: [
      { id: 'security', status: 'passed', evidenceDigest: digest('1') },
      { id: 'regression', status: 'not_run', evidenceDigest: digest('2') },
      { id: 'behavior', status: 'passed', evidenceDigest: digest('3') }
    ], metrics: { verified_tasks_per_cost: 3 } }),
    result('candidate-c', { costUnits: 1001, metrics: { verified_tasks_per_cost: 4 } })
  ];
  const decision = evaluateMissionEvolutionCycle({ cycle, results: rows });
  assert.equal(decision.status, 'no_candidate_promoted');
  assert.equal(decision.selectedCandidateId, null);
  assert.equal(decision.candidates.every(row => !row.eligible), true);
});

test('minimization objective and minimum improvement are applied deterministically', () => {
  const cycle = createMissionEvolutionCycle(input({
    objective: { metric: 'latency_ms', direction: 'minimize', minImprovement: 50 }
  }));
  const rows = [
    result('candidate-a', { metrics: { latency_ms: 700 } }),
    result('candidate-b', { metrics: { latency_ms: 650 } }),
    result('candidate-c', { metrics: { latency_ms: 880 } })
  ];
  const decision = evaluateMissionEvolutionCycle({ cycle, results: rows });
  assert.equal(decision.selectedCandidateId, 'candidate-b');
  assert.equal(decision.improvement, 250);
});

test('a candidate that does not beat the baseline by the required margin is not selected', () => {
  const cycle = createMissionEvolutionCycle(input());
  const rows = [
    result('candidate-a', { metrics: { verified_tasks_per_cost: 0.72 } }),
    result('candidate-b', { metrics: { verified_tasks_per_cost: 0.74 } }),
    result('candidate-c', { metrics: { verified_tasks_per_cost: 0.69 } })
  ];
  const decision = evaluateMissionEvolutionCycle({ cycle, results: rows });
  assert.equal(decision.status, 'no_candidate_promoted');
});

test('generation-wide cost budget blocks individually eligible candidates when combined spend is too high', () => {
  const cycle = createMissionEvolutionCycle(input({
    budget: { maxCandidates: 3, maxParallelism: 3, maxCostUnits: 1000, maxWallMs: 300000 }
  }));
  const rows = [
    result('candidate-a', { costUnits: 400, metrics: { verified_tasks_per_cost: 1.1 } }),
    result('candidate-b', { costUnits: 400, metrics: { verified_tasks_per_cost: 1.2 } }),
    result('candidate-c', { costUnits: 400, metrics: { verified_tasks_per_cost: 1.3 } })
  ];
  const decision = evaluateMissionEvolutionCycle({ cycle, results: rows });
  assert.equal(decision.status, 'no_candidate_promoted');
  assert.equal(decision.selectedCandidateId, null);
  assert.deepEqual(decision.budget, {
    maxCostUnits: 1000, totalCostUnits: 1200, costWithinBudget: false
  });
});
