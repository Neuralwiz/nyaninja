import { createHash } from 'node:crypto';

export const ACTIVE_RESEARCH_SELECTION_SCHEMA = 'nyaninja/research/active-selection/v1';
const fail = code => { throw new Error(code); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{1,47}$/.test(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const entropy = probabilities => -probabilities.reduce((sum, p) => p > 0 ? sum + p * Math.log2(p) : sum, 0);
const close = (a, b) => Math.abs(a - b) <= 1e-9;

function normalizeDistribution(items, key, label) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 8) fail('ACTIVE_RESEARCH_DISTRIBUTION_INVALID:' + label);
  const seen = new Set();
  const normalized = items.map(item => {
    if (!object(item) || !validId(item[key]) || seen.has(item[key]) ||
        !finite(item.probability) || item.probability < 0 || item.probability > 1) {
      fail('ACTIVE_RESEARCH_DISTRIBUTION_INVALID:' + label);
    }
    seen.add(item[key]);
    return { [key]: item[key], probability: item.probability };
  });
  if (!close(normalized.reduce((sum, item) => sum + item.probability, 0), 1)) {
    fail('ACTIVE_RESEARCH_DISTRIBUTION_NOT_NORMALIZED:' + label);
  }
  return normalized;
}

function scoreExperiment(experiment, prior, hypothesisIds) {
  if (!object(experiment) || !validId(experiment.id) ||
      !Number.isSafeInteger(experiment.costUnits) || experiment.costUnits < 0 || experiment.costUnits > 100000 ||
      !Array.isArray(experiment.outcomes) || experiment.outcomes.length < 2 || experiment.outcomes.length > 8) {
    fail('ACTIVE_RESEARCH_EXPERIMENT_INVALID');
  }
  const outcomeIds = new Set();
  const outcomes = experiment.outcomes.map(outcome => {
    if (!object(outcome) || !validId(outcome.id) || outcomeIds.has(outcome.id) ||
        !Array.isArray(outcome.likelihoods) || outcome.likelihoods.length !== hypothesisIds.size) {
      fail('ACTIVE_RESEARCH_OUTCOME_INVALID');
    }
    outcomeIds.add(outcome.id);
    const likelihoods = new Map();
    for (const likelihood of outcome.likelihoods) {
      if (!object(likelihood) || !hypothesisIds.has(likelihood.hypothesisId) ||
          likelihoods.has(likelihood.hypothesisId) || !finite(likelihood.probability) ||
          likelihood.probability < 0 || likelihood.probability > 1) fail('ACTIVE_RESEARCH_LIKELIHOOD_INVALID');
      likelihoods.set(likelihood.hypothesisId, likelihood.probability);
    }
    if (likelihoods.size !== hypothesisIds.size) fail('ACTIVE_RESEARCH_LIKELIHOOD_INCOMPLETE');
    return { id: outcome.id, likelihoods };
  });
  for (const hypothesisId of hypothesisIds) {
    const total = outcomes.reduce((sum, outcome) => sum + outcome.likelihoods.get(hypothesisId), 0);
    if (!close(total, 1)) fail('ACTIVE_RESEARCH_LIKELIHOOD_NOT_NORMALIZED');
  }

  const priorEntropy = entropy(prior.map(item => item.probability));
  const predictiveOutcomes = outcomes.map(outcome => {
    const probability = prior.reduce((sum, item) => sum +
      item.probability * outcome.likelihoods.get(item.hypothesisId), 0);
    const posterior = prior.map(item => ({
      hypothesisId: item.hypothesisId,
      probability: probability === 0 ? 0 :
        item.probability * outcome.likelihoods.get(item.hypothesisId) / probability
    }));
    return { outcomeId: outcome.id, probability,
      posteriorEntropyBits: probability === 0 ? 0 : entropy(posterior.map(item => item.probability)) };
  });
  const expectedPosteriorEntropyBits = predictiveOutcomes.reduce((sum, outcome) =>
    sum + outcome.probability * outcome.posteriorEntropyBits, 0);
  const informationGainBits = Math.max(0, priorEntropy - expectedPosteriorEntropyBits);
  return {
    id: experiment.id, costUnits: experiment.costUnits, priorEntropyBits: priorEntropy,
    expectedPosteriorEntropyBits, informationGainBits,
    utility: informationGainBits / (1 + experiment.costUnits),
    outcomeForecast: predictiveOutcomes
  };
}

/**
 * Selects experiments by expected information gain from an explicitly declared
 * probabilistic outcome model. This scores assumptions; it does not validate
 * the model or execute the experiment.
 */
export function selectActiveResearchExperiment({ prior, experiments, maxCostUnits = 100000 } = {}) {
  const normalizedPrior = normalizeDistribution(prior, 'hypothesisId', 'prior');
  if (!Number.isSafeInteger(maxCostUnits) || maxCostUnits < 0 || maxCostUnits > 100000 ||
      !Array.isArray(experiments) || experiments.length < 1 || experiments.length > 12) {
    fail('ACTIVE_RESEARCH_INPUT_INVALID');
  }
  const hypothesisIds = new Set(normalizedPrior.map(item => item.hypothesisId));
  const ids = new Set();
  const normalizedExperiments = experiments.map(experiment => {
    if (ids.has(experiment?.id)) fail('ACTIVE_RESEARCH_EXPERIMENT_DUPLICATE');
    ids.add(experiment?.id);
    scoreExperiment(experiment, normalizedPrior, hypothesisIds);
    return { id: experiment.id, costUnits: experiment.costUnits,
      ...(Array.isArray(experiment.discriminates) ? { discriminates: [...new Set(experiment.discriminates)] } : {}),
      outcomes: experiment.outcomes.map(outcome => ({ id: outcome.id,
        likelihoods: outcome.likelihoods.map(item => ({ hypothesisId: item.hypothesisId, probability: item.probability })) })) };
  });
  const scored = normalizedExperiments.map(experiment => scoreExperiment(experiment, normalizedPrior, hypothesisIds))
    .map(item => ({ ...item, admission: item.costUnits <= maxCostUnits ? 'eligible' : 'blocked_budget' }))
    .sort((a, b) => (a.admission === 'eligible' ? 0 : 1) - (b.admission === 'eligible' ? 0 : 1) ||
      b.utility - a.utility || b.informationGainBits - a.informationGainBits ||
      a.costUnits - b.costUnits || a.id.localeCompare(b.id));
  const selected = scored.find(item => item.admission === 'eligible' && item.informationGainBits > 1e-9) ?? null;
  const body = {
    schema: ACTIVE_RESEARCH_SELECTION_SCHEMA,
    method: 'expected_information_gain_bits_cost_adjusted',
    prior: normalizedPrior,
    experimentModels: normalizedExperiments,
    maxCostUnits,
    ranked: scored,
    selectedExperimentId: selected?.id ?? null,
    status: selected ? 'selected' : scored.some(item => item.admission === 'eligible') ? 'no_information_gain' : 'blocked_budget',
    caveat: 'Information gain is conditional on the supplied prior and likelihood model. This receipt does not validate those assumptions, execute an experiment or establish scientific truth.'
  };
  return Object.freeze({ ...body, selectionSha256: digest(body) });
}


import { verifyAutonomousResearchPlan } from './autonomous-research-loop.mjs';

export const PLAN_BOUND_ACTIVE_RESEARCH_SCHEMA = 'nyaninja/research/active-selection-plan-bound/v1';

function validateResearchPlanBinding({ plan, prior, experiments, maxCostUnits }) {
  if (!verifyAutonomousResearchPlan(plan) || !object(plan.experimentPlan) ||
      !Array.isArray(plan.hypotheses) || !Array.isArray(plan.experimentPlan.ranked) ||
      !Array.isArray(plan.experimentPlan.selected) || !object(plan.experimentPlan.budget) ||
      !Number.isSafeInteger(plan.experimentPlan.budget.maxCostUnits) ||
      !Number.isSafeInteger(maxCostUnits) || maxCostUnits < 0 ||
      maxCostUnits > plan.experimentPlan.budget.maxCostUnits) {
    fail('ACTIVE_RESEARCH_PLAN_BINDING_INVALID');
  }
  const planHypotheses = new Set(plan.hypotheses.map(item => item?.id));
  const priorIds = new Set(Array.isArray(prior) ? prior.map(item => item?.hypothesisId) : []);
  if (planHypotheses.size < 2 || planHypotheses.size !== priorIds.size ||
      [...planHypotheses].some(id => !priorIds.has(id))) {
    fail('ACTIVE_RESEARCH_PLAN_HYPOTHESES_MISMATCH');
  }
  const selectedIds = new Set(plan.experimentPlan.selected);
  const candidates = new Map(plan.experimentPlan.ranked.map(item => [item.id, item]));
  if (!Array.isArray(experiments) || experiments.length < 1 ||
      experiments.some(experiment => {
        const candidate = candidates.get(experiment?.id);
        if (!candidate || !selectedIds.has(experiment.id) ||
            candidate.costUnits !== experiment.costUnits ||
            !Array.isArray(candidate.discriminates) ||
            !Array.isArray(experiment.discriminates)) return true;
        const expected = new Set(candidate.discriminates);
        const actual = new Set(experiment.discriminates);
        return expected.size !== actual.size || [...expected].some(id => !actual.has(id));
      })) {
    fail('ACTIVE_RESEARCH_PLAN_CANDIDATE_MISMATCH');
  }
}

export function selectPlanBoundActiveResearchExperiment({ plan, prior, experiments, maxCostUnits = 100000 } = {}) {
  validateResearchPlanBinding({ plan, prior, experiments, maxCostUnits });
  const selection = selectActiveResearchExperiment({ prior, experiments, maxCostUnits });
  const body = { schema: PLAN_BOUND_ACTIVE_RESEARCH_SCHEMA,
    researchPlanSha256: plan.receiptSha256, selection };
  return Object.freeze({ ...body, receiptSha256: digest(body) });
}

export function verifyPlanBoundActiveResearchSelection(receipt, plan) {
  try {
    if (!object(receipt) || receipt.schema !== PLAN_BOUND_ACTIVE_RESEARCH_SCHEMA ||
        typeof receipt.receiptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.receiptSha256) ||
        !verifyAutonomousResearchPlan(plan) || receipt.researchPlanSha256 !== plan.receiptSha256 ||
        !verifyActiveResearchSelection(receipt.selection)) return false;
    validateResearchPlanBinding({ plan, prior: receipt.selection.prior,
      experiments: receipt.selection.experimentModels, maxCostUnits: receipt.selection.maxCostUnits });
    const { receiptSha256, ...body } = receipt;
    return digest(body) === receiptSha256;
  } catch { return false; }
}

export function verifyActiveResearchSelection(selection) {
  try {
    if (!object(selection) || selection.schema !== ACTIVE_RESEARCH_SELECTION_SCHEMA ||
        typeof selection.selectionSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(selection.selectionSha256)) return false;
    const { selectionSha256, ...body } = selection;
    if (digest(body) !== selectionSha256) return false;
    const replay = selectActiveResearchExperiment({
      prior: selection.prior,
      experiments: selection.experimentModels,
      maxCostUnits: selection.maxCostUnits
    });
    return replay.selectionSha256 === selectionSha256;
  } catch { return false; }
}

/** Compute a conditional posterior from an observed outcome. The caller must
 * authenticate the evidence and its experiment binding before using this result.
 * This function grants no execution authority and does not establish truth. */
export function updateActiveResearchPosterior({ selection, outcomeId, evidenceDigest } = {}) {
  if (!verifyActiveResearchSelection(selection) || selection.status !== 'selected' ||
      typeof evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(evidenceDigest)) {
    fail('ACTIVE_RESEARCH_OBSERVATION_BINDING_INVALID');
  }
  const experiment = selection.experimentModels.find(item => item.id === selection.selectedExperimentId);
  const outcome = experiment?.outcomes.find(item => item.id === outcomeId);
  if (!outcome) fail('ACTIVE_RESEARCH_OBSERVATION_OUTCOME_UNKNOWN');
  const likelihoods = new Map(outcome.likelihoods.map(item => [item.hypothesisId, item.probability]));
  const weighted = selection.prior.map(item => ({ hypothesisId: item.hypothesisId,
    probability: item.probability * likelihoods.get(item.hypothesisId) }));
  const probability = weighted.reduce((sum, item) => sum + item.probability, 0);
  if (!(probability > 0)) fail('ACTIVE_RESEARCH_OBSERVATION_MODEL_CONTRADICTION');
  const posterior = Object.freeze(weighted.map(item => Object.freeze({ ...item, probability: item.probability / probability })));
  const body = { schema: 'nyaninja/research/conditional-posterior/v1',
    selectionSha256: selection.selectionSha256, experimentId: experiment.id, outcomeId, evidenceDigest,
    posterior, predictiveProbability: probability, evidenceAuthentication: 'caller_required' };
  return Object.freeze({ ...body, receiptSha256: digest(body) });
}

/** Replay conditional inference; this checks arithmetic and binding, not evidence authenticity. */
export function verifyActiveResearchPosterior(receipt, selection) {
  try {
    if (!object(receipt) || receipt.schema !== 'nyaninja/research/conditional-posterior/v1' ||
        receipt.selectionSha256 !== selection?.selectionSha256 ||
        !/^[a-f0-9]{64}$/.test(receipt.receiptSha256 ?? '')) return false;
    const { receiptSha256, ...body } = receipt;
    if (digest(body) !== receiptSha256) return false;
    const replay = updateActiveResearchPosterior({ selection, outcomeId: receipt.outcomeId, evidenceDigest: receipt.evidenceDigest });
    return replay.receiptSha256 === receiptSha256;
  } catch { return false; }
}

/** Decision value conditional on declared utilities; never grants execution authority.
 * Uses joint probabilities directly to avoid division by rare outcome probabilities.
 */
export function evaluateResearchDecisionValue({ selection, actions } = {}) {
  if (!verifyActiveResearchSelection(selection) || !Array.isArray(actions) ||
      actions.length < 2 || actions.length > 32) fail('ACTIVE_RESEARCH_DECISION_INVALID');
  const ids = new Set();
  const hypotheses = selection.prior.map(row => row.hypothesisId);
  for (const action of actions) {
    if (!object(action) || !validId(action.id) || ids.has(action.id) ||
        !object(action.utilities) || Object.keys(action.utilities).length !== hypotheses.length ||
        !hypotheses.every(id => Object.hasOwn(action.utilities, id) &&
          finite(action.utilities[id]) && Math.abs(action.utilities[id]) <= 1e9))
      fail('ACTIVE_RESEARCH_DECISION_INVALID');
    ids.add(action.id);
  }
  const baseline = Math.max(...actions.map(action => selection.prior.reduce(
    (sum, h) => sum + h.probability * action.utilities[h.hypothesisId], 0)));
  const ranked = selection.experimentModels.map(experiment => {
    const informed = experiment.outcomes.reduce((sum, outcome) => {
      const likelihoods = new Map(outcome.likelihoods.map(row => [row.hypothesisId, row.probability]));
      return sum + Math.max(...actions.map(action => selection.prior.reduce(
        (value, h) => value + h.probability * likelihoods.get(h.hypothesisId) *
          action.utilities[h.hypothesisId], 0)));
    }, 0);
    const decisionGain = Math.max(0, informed - baseline);
    return { id: experiment.id, costUnits: experiment.costUnits, decisionGain,
      utility: decisionGain / (1 + experiment.costUnits),
      admission: experiment.costUnits <= selection.maxCostUnits ? 'eligible' : 'blocked_budget' };
  }).sort((a,b) => (a.admission === 'eligible' ? 0 : 1) - (b.admission === 'eligible' ? 0 : 1) ||
    b.utility - a.utility || a.costUnits - b.costUnits || a.id.localeCompare(b.id));
  const selected = ranked.find(row => row.admission === 'eligible' && row.decisionGain > 1e-9);
  const body = { schema: 'nyaninja/research/decision-value/v1',
    selectionSha256: selection.selectionSha256,
    actions: Object.freeze(actions.map(action => Object.freeze({ id: action.id,
      utilities: Object.freeze(Object.fromEntries(hypotheses.map(id => [id, action.utilities[id]]))) }))),
    baseline, ranked: Object.freeze(ranked.map(row => Object.freeze(row))),
    selectedExperimentId: selected?.id ?? null, changesAuthorized: false };
  return Object.freeze({ ...body, receiptSha256: digest(body) });
}

/** Replay advisory decision value against the exact original selection. */
export function verifyResearchDecisionValue(receipt, selection) {
  try {
    if (!object(receipt) || receipt.schema !== 'nyaninja/research/decision-value/v1' ||
        receipt.selectionSha256 !== selection?.selectionSha256 ||
        !/^[a-f0-9]{64}$/.test(receipt.receiptSha256 ?? '')) return false;
    const { receiptSha256, ...body } = receipt;
    if (digest(body) !== receiptSha256) return false;
    return evaluateResearchDecisionValue({ selection, actions: receipt.actions }).receiptSha256 === receiptSha256;
  } catch { return false; }
}

/** Advisory decision ranking restricted to an already verified research plan. */
export function evaluatePlanBoundResearchDecisionValue({ plan, receipt, actions } = {}) {
  if (!verifyPlanBoundActiveResearchSelection(receipt, plan))
    fail('ACTIVE_RESEARCH_DECISION_PLAN_INVALID');
  const decision = evaluateResearchDecisionValue({ selection: receipt.selection, actions });
  const body = { schema: 'nyaninja/research/plan-bound-decision-value/v1',
    researchPlanSha256: plan.receiptSha256, selectionReceiptSha256: receipt.receiptSha256,
    decision, changesAuthorized: false };
  return Object.freeze({ ...body, receiptSha256: digest(body) });
}

export function verifyPlanBoundResearchDecisionValue(result, plan, receipt) {
  try {
    if (!object(result) || result.schema !== 'nyaninja/research/plan-bound-decision-value/v1' ||
        !/^[a-f0-9]{64}$/.test(result.receiptSha256 ?? '')) return false;
    const { receiptSha256, ...body } = result;
    return digest(body) === receiptSha256 &&
      evaluatePlanBoundResearchDecisionValue({ plan, receipt, actions: result.decision?.actions }).receiptSha256 === receiptSha256;
  } catch { return false; }
}
