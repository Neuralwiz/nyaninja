/**
 * Deterministic delta-debugging for action/event sequences.
 * Returns a 1-minimal counterexample when the evaluation budget permits:
 * removing any single remaining action no longer reproduces the failure.
 */
export function minimizeCounterexample({ actions, reproduces, maxEvaluations = 256 } = {}) {
  if (!Array.isArray(actions) || actions.length > 2000) throw new Error('COUNTEREXAMPLE_ACTIONS_INVALID');
  if (typeof reproduces !== 'function') throw new Error('COUNTEREXAMPLE_PREDICATE_REQUIRED');
  if (!Number.isSafeInteger(maxEvaluations) || maxEvaluations < 1 || maxEvaluations > 10000) {
    throw new Error('COUNTEREXAMPLE_BUDGET_INVALID');
  }

  let evaluations = 0;
  const evaluate = candidate => {
    if (evaluations >= maxEvaluations) return { budget: true };
    evaluations += 1;
    try {
      return { reproduces: reproduces(structuredClone(candidate)) === true };
    } catch (error) {
      return { error: String(error?.message || error).slice(0, 300) };
    }
  };

  const initial = evaluate(actions);
  if (initial.error) return {
    status: 'evaluator_error', actions: structuredClone(actions), evaluations,
    minimality: 'not_established', reason: initial.error
  };
  if (!initial.reproduces) return {
    status: 'not_reproduced', actions: structuredClone(actions), evaluations,
    minimality: 'not_established'
  };

  let current = structuredClone(actions);
  let partitions = 2;
  while (current.length >= 2) {
    if (evaluations >= maxEvaluations) return {
      status: 'budget_exhausted', actions: current, evaluations,
      minimality: 'not_established'
    };

    const chunkSize = Math.ceil(current.length / partitions);
    let reduced = false;
    for (let start = 0; start < current.length; start += chunkSize) {
      const candidate = current.slice(0, start).concat(current.slice(start + chunkSize));
      const outcome = evaluate(candidate);
      if (outcome.error) return {
        status: 'evaluator_error', actions: current, evaluations,
        minimality: 'not_established', reason: outcome.error
      };
      if (outcome.budget) return {
        status: 'budget_exhausted', actions: current, evaluations,
        minimality: 'not_established'
      };
      if (outcome.reproduces) {
        current = candidate;
        partitions = Math.max(2, partitions - 1);
        reduced = true;
        break;
      }
    }

    if (reduced) continue;
    if (partitions >= current.length) {
      return {
        status: 'minimized', actions: current, evaluations,
        minimality: 'one_minimal',
        originalActionCount: actions.length,
        minimizedActionCount: current.length,
        reductionRatio: actions.length === 0 ? 0 : 1 - current.length / actions.length
      };
    }
    partitions = Math.min(current.length, partitions * 2);
  }

  return {
    status: 'minimized', actions: current, evaluations,
    minimality: 'one_minimal',
    originalActionCount: actions.length,
    minimizedActionCount: current.length,
    reductionRatio: actions.length === 0 ? 0 : 1 - current.length / actions.length
  };
}
