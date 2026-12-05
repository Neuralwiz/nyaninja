export const EXPERIMENT_001_REPAIR_EVALUATOR_ID = 'experiment-001-cooldown-reignition-v1';
export const TARGET_SOURCE_PATH = 'src/reality/deterministic-world.mjs';
export const REGRESSION_TEST_PATH = 'scripts/repair-proof-tests/reality-cooldown-reignite.test.mjs';
export const ATTACK_ACTIONS = Object.freeze([
  Object.freeze({ type: 'ignite' }),
  Object.freeze({ type: 'wait' }),
  Object.freeze({ type: 'wait' }),
  Object.freeze({ type: 'ignite' }),
  Object.freeze({ type: 'wait' }),
  Object.freeze({ type: 'wait' })
]);

const initialState = seed => ({
  schema: 'nyaninja/reality-world/v1',
  config: { seed, strategy: 'rush', ignitionRule: 'edge-triggered', maxTicks: 40 },
  tick: 0,
  rngState: (seed >>> 0) || 0x6d2b79f5,
  player: { x: 1, health: 20 },
  boss: { x: 4, health: 12, shield: 0 },
  arena: { oil: [4], fire: { 4: 0 }, oilConsumed: false },
  events: [],
  outcome: 'running'
});

export const candidateContract = Object.freeze({
  file: TARGET_SOURCE_PATH,
  exportName: 'runScenario',
  testFiles: Object.freeze([REGRESSION_TEST_PATH])
});

/** The exact capsule attack plus a positive control that prevents blanket input suppression. */
export function createCases() {
  return [
    { args: [{ initialState: initialState(17), actions: ATTACK_ACTIONS.map(action => ({ ...action })) }] },
    { args: [{ initialState: initialState(17), actions: [{ type: 'ignite' }] }] }
  ];
}

export function verifyResults(cases, results) {
  if (!Array.isArray(cases) || cases.length !== 2 || !Array.isArray(results) || results.length !== 2) {
    return { passed: false, reason: 'RESULT_COUNT_MISMATCH', passedCases: 0, totalCases: 2, failures: [] };
  }
  const attack = results[0]?.ok === true ? results[0].value?.finalState : null;
  const positive = results[1]?.ok === true ? results[1].value?.finalState : null;
  const attackPassed = Boolean(attack && attack.boss?.health > 0 && attack.outcome !== 'boss_defeated');
  const positivePassed = Boolean(positive && positive.boss?.health < 12 &&
    positive.events?.filter(event => event.type === 'oil_ignited').length === 1);
  const failures = [];
  if (!attackPassed) failures.push({ caseId: 'capsule-cooldown-attack', reason: 'ATTACK_STILL_DEFEATS_BOSS' });
  if (!positivePassed) failures.push({ caseId: 'first-ignition-positive-control', reason: 'VALID_IGNITION_REGRESSED' });
  return {
    passed: failures.length === 0,
    reason: failures.length ? 'EXPLOIT_REPAIR_HOLDOUT_FAILED' : null,
    passedCases: Number(attackPassed) + Number(positivePassed),
    totalCases: 2,
    failures
  };
}
