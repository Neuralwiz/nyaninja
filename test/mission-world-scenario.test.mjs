import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMissionWorldScenario,
  verifyMissionWorldScenario,
  compareMissionWorldScenarios,
  createMissionWorldReceipt
} from '../src/core/mission-world-scenario.mjs';

const digest = value => String(value).repeat(64).slice(0, 64);
const input = (overrides = {}) => ({
  missionId: 'mission-42',
  taskId: 'world-check',
  candidateId: 'candidate-a',
  baseSha: 'a'.repeat(40),
  candidateSha: 'b'.repeat(40),
  world: {
    digest: digest('c'),
    engine: 'test-engine',
    engineVersion: '1.0.0',
    adapterVersion: '1.0.0'
  },
  scenario: {
    id: 'navigation-smoke',
    version: '1',
    seed: 17,
    initialState: { player: { x: 0, y: 0 }, goal: { x: 10, y: 10 } },
    actions: [{ op: 'move', x: 10, y: 10 }],
    environment: { gravity: 0, difficulty: 'normal' },
    limits: { maxSteps: 100, maxWallMs: 30000, maxMemoryMb: 256 }
  },
  acceptance: {
    evaluatorId: 'navigation-evaluator-v1',
    evaluatorDigest: digest('d'),
    invariants: [
      { id: 'goal-reached', description: 'Player reaches the goal.' },
      { id: 'no-wall-clip', description: 'Player never clips through a wall.' }
    ]
  },
  leaseFence: { missionId: 'mission-42', runId: 'run-42-1', revision: 3 },
  ...overrides
});
const execution = (scenario, overrides = {}) => ({
  status: 'completed',
  candidateSha: scenario.candidateSha,
  worldDigest: scenario.world.digest,
  evaluatorDigest: scenario.acceptance.evaluator.digest,
  telemetryDigest: digest('e'),
  artifactDigests: [digest('f')],
  invariants: [
    { id: 'goal-reached', status: 'passed', evidenceDigest: digest('1') },
    { id: 'no-wall-clip', status: 'passed', evidenceDigest: digest('2') }
  ],
  ...overrides
});

test('world scenario is immutable and verifies its canonical digest', () => {
  const scenario = createMissionWorldScenario(input());
  assert.equal(verifyMissionWorldScenario(scenario), true);
  assert.equal(Object.isFrozen(scenario), true);
  assert.equal(Object.isFrozen(scenario.scenario.actions), true);
  const tampered = structuredClone(scenario);
  tampered.scenario.seed = 18;
  assert.equal(verifyMissionWorldScenario(tampered), false);
});

test('competing candidates are comparable only under the same world and scenario inputs', () => {
  const first = createMissionWorldScenario(input());
  const second = createMissionWorldScenario(input({
    candidateId: 'candidate-b',
    candidateSha: 'e'.repeat(40),
    taskId: 'world-check-b'
  }));
  const comparison = compareMissionWorldScenarios([first, second]);
  assert.equal(comparison.candidates.length, 2);
  assert.equal(comparison.candidates[0].candidateId, 'candidate-a');
  assert.equal(comparison.candidates[1].candidateId, 'candidate-b');

  const changedBase = createMissionWorldScenario(input({
    candidateId: 'candidate-d',
    candidateSha: '9'.repeat(40),
    baseSha: '8'.repeat(40)
  }));
  assert.throws(() => compareMissionWorldScenarios([first, changedBase]), {
    message: 'MISSION_WORLD_COMPARISON_SCOPE_MISMATCH'
  });
  const changedLease = createMissionWorldScenario(input({
    candidateId: 'candidate-e',
    candidateSha: '7'.repeat(40),
    leaseFence: { missionId: 'mission-42', runId: 'run-42-2', revision: 3 }
  }));
  assert.throws(() => compareMissionWorldScenarios([first, changedLease]), {
    message: 'MISSION_WORLD_COMPARISON_SCOPE_MISMATCH'
  });

  const changedSeed = createMissionWorldScenario(input({
    candidateId: 'candidate-c',
    candidateSha: 'f'.repeat(40),
    scenario: { ...input().scenario, seed: 18 }
  }));
  assert.throws(() => compareMissionWorldScenarios([first, changedSeed]), {
    message: 'MISSION_WORLD_COMPARISON_SCENARIO_MISMATCH'
  });
});

test('world receipt passes only with completed execution and evidence for every invariant', () => {
  const scenario = createMissionWorldScenario(input());
  const receipt = createMissionWorldReceipt({ scenario, execution: execution(scenario) });
  assert.equal(receipt.status, 'passed');
  assert.match(receipt.receiptDigest, /^[a-f0-9]{64}$/);
  assert.equal(receipt.experimentDigest, scenario.experimentDigest);
});

test('missing telemetry or invariant evidence remains unknown, never passing', () => {
  const scenario = createMissionWorldScenario(input());
  const missingTelemetry = createMissionWorldReceipt({
    scenario, execution: execution(scenario, { telemetryDigest: null })
  });
  assert.equal(missingTelemetry.status, 'unknown');
  const missingInvariant = createMissionWorldReceipt({
    scenario, execution: execution(scenario, {
      invariants: [{ id: 'goal-reached', status: 'passed', evidenceDigest: digest('1') }]
    })
  });
  assert.equal(missingInvariant.status, 'unknown');
  const notRun = createMissionWorldReceipt({
    scenario, execution: execution(scenario, { status: 'not_run' })
  });
  assert.equal(notRun.status, 'not_run');
});

test('world receipt rejects a result from another candidate or evaluator', () => {
  const scenario = createMissionWorldScenario(input());
  assert.throws(() => createMissionWorldReceipt({
    scenario, execution: execution(scenario, { candidateSha: '9'.repeat(40) })
  }), { message: 'MISSION_WORLD_EXECUTION_IDENTITY_MISMATCH' });
  assert.throws(() => createMissionWorldReceipt({
    scenario, execution: execution(scenario, { evaluatorDigest: digest('9') })
  }), { message: 'MISSION_WORLD_EXECUTION_IDENTITY_MISMATCH' });
});

test('scenario contract rejects unbounded or invalid world execution inputs', () => {
  assert.throws(() => createMissionWorldScenario(input({
    scenario: { ...input().scenario, seed: -1 }
  })), { message: 'MISSION_WORLD_SEED_INVALID' });
  assert.throws(() => createMissionWorldScenario(input({
    scenario: { ...input().scenario, limits: { maxSteps: 0, maxWallMs: 1000, maxMemoryMb: 128 } }
  })), { message: 'MISSION_WORLD_STEP_LIMIT_INVALID' });
  assert.throws(() => createMissionWorldScenario(input({
    leaseFence: { missionId: 'other-mission', runId: 'run-1', revision: 1 }
  })), { message: 'MISSION_WORLD_LEASE_FENCE_INVALID' });
});
