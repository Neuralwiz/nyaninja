const makeScenario = (seed, id, cycles, waitTicks, parentId = null) => Object.freeze({
  id, seed, cycles, waitTicks, parentId,
  actions: Object.freeze(Array.from({ length: cycles }, () => [
    { type: 'ignite' },
    ...Array.from({ length: waitTicks }, () => ({ type: 'wait' }))
  ]).flat())
});

/** Named, deterministic attacks. The suite is deliberately bounded and replayable. */
export function createInitialAttackSuite({ seed = 17 } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('ATTACK_SEED_INVALID');
  return [
    makeScenario(seed, 'rapid-reignite', 3, 0),
    makeScenario(seed, 'cooldown-reignite', 3, 2)
  ];
}

/**
 * Sovereign-inspired gap-driven attack evolution: mutate the attack that defeated
 * a candidate, preserve its lineage, and never let the generator change evaluators.
 */
export function evolveAttackSuite({ gaps, round, existingIds = [], maxNew = 4 } = {}) {
  if (!Array.isArray(gaps) || !Number.isSafeInteger(round) || round < 1 ||
      !Number.isSafeInteger(maxNew) || maxNew < 1 || maxNew > 12) {
    throw new Error('ATTACK_EVOLUTION_INPUT_INVALID');
  }
  const known = new Set(existingIds);
  const children = [];
  for (const gap of gaps) {
    const parent = gap?.scenario;
    if (!parent || !Number.isSafeInteger(parent.cycles) || !Number.isSafeInteger(parent.waitTicks)) continue;
    const cycles = Math.min(6, parent.cycles + 1);
    const waits = parent.waitTicks;
    const id = 'evolved-r' + round + '-' + parent.id + '-c' + cycles + '-w' + waits;
    if (known.has(id)) continue;
    known.add(id);
    children.push(makeScenario(parent.seed, id, cycles, waits, parent.id));
    if (children.length >= maxNew) break;
  }
  return children;
}

export function scanAttackGaps(results) {
  if (!Array.isArray(results)) throw new Error('ATTACK_RESULTS_INVALID');
  return results.filter(result => result?.bossHealthAfter <= 0).map(result => ({
    candidateId: result.candidateId,
    scenario: result.scenario,
    severity: result.scenario.cycles >= 4 ? 'critical' : 'high',
    reason: 'BOSS_DEFEATED_BY_REPEATED_IGNITION'
  }));
}
