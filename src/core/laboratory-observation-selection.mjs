/**
 * Select the next laboratory observation from actual candidate observations.
 * Cheap discriminating reads run before expensive model calls or simulations.
 * Missing calibration stays uncalibrated; this module does not invent
 * probabilities or treat model confidence as evidence.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { selectActiveResearchExperiment } from '../reality/active-experiment-selection.mjs';
import { rankResearchFrontier } from '../reality/research-frontier.mjs';

export const LABORATORY_OBSERVATION_SELECTION_SCHEMA = 'nyaninja/laboratory-observation-selection/v1';
const COST = Object.freeze({
  hash: 1,
  source_read: 1,
  tree_inspect: 1,
  test: 3,
  simulation: 6,
  model: 8
});
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function observationCost(observation) {
  if (Number.isSafeInteger(observation.costUnits) && observation.costUnits >= 0) return observation.costUnits;
  return COST[observation.kind] ?? 4;
}

function discriminates(observation, hypotheses) {
  if (!Array.isArray(observation.discriminates) || observation.discriminates.length < 1) return false;
  const ids = new Set(hypotheses.map(item => item.id));
  return observation.discriminates.some(id => ids.has(id));
}

export function selectLaboratoryObservation({
  hypotheses,
  observations,
  priorEvidence = [],
  calibration = null,
  maxCostUnits = 8,
  riskLimit = 'read'
} = {}) {
  if (!Array.isArray(hypotheses) || hypotheses.length < 1 || hypotheses.length > 12) {
    fail('LABORATORY_HYPOTHESES_INVALID');
  }
  if (!Array.isArray(observations) || observations.length < 1 || observations.length > 12) {
    fail('LABORATORY_OBSERVATIONS_INVALID');
  }
  if (!Number.isSafeInteger(maxCostUnits) || maxCostUnits < 0) fail('LABORATORY_OBSERVATION_BUDGET_INVALID');
  if (riskLimit !== 'read') fail('LABORATORY_OBSERVATION_RISK_DENIED');

  const open = hypotheses.filter(item => isRecord(item) && typeof item.id === 'string' &&
    !['refuted', 'confirmed', 'invalidated'].includes(item.status));
  if (open.length < 1) {
    return Object.freeze({
      schema: LABORATORY_OBSERVATION_SELECTION_SCHEMA,
      status: 'no_open_hypothesis',
      selectedObservationId: null,
      calibrated: false,
      modelCalls: 0,
      authority: 'observation_only'
    });
  }

  const contradicted = priorEvidence.some(item => item?.verdict === 'falsified' || item?.contradicts === true);
  const rankedCheap = observations
    .filter(item => isRecord(item) && typeof item.id === 'string')
    .map(item => ({
      id: item.id,
      kind: item.kind ?? 'source_read',
      costUnits: observationCost(item),
      risk: item.risk ?? 'read',
      discriminates: Array.isArray(item.discriminates) ? item.discriminates : [],
      cheap: ['hash', 'source_read', 'tree_inspect'].includes(item.kind ?? 'source_read')
    }))
    .filter(item => item.risk === 'read' && item.costUnits <= maxCostUnits && discriminates(item, open))
    .sort((left, right) => Number(right.cheap) - Number(left.cheap) ||
      left.costUnits - right.costUnits || left.id.localeCompare(right.id));

  const calibrated = calibration && Number.isSafeInteger(calibration.samples) && calibration.samples > 0;
  let probabilistic = null;
  const modeled = observations.filter(item => Array.isArray(item.outcomes) && Array.isArray(item.likelihoods ?? item.outcomes?.[0]?.likelihoods));
  if (calibrated && modeled.length && Array.isArray(calibration.prior)) {
    try {
      probabilistic = selectActiveResearchExperiment({
        prior: calibration.prior,
        experiments: modeled.map(item => ({
          id: item.id,
          costUnits: observationCost(item),
          outcomes: item.outcomes
        })),
        maxCostUnits
      });
    } catch {
      probabilistic = null;
    }
  }

  const frontierEvidence = priorEvidence
    .filter(item => isRecord(item) && typeof (item.questionId ?? item.hypothesisId) === 'string')
    .map(item => ({
      questionId: item.questionId ?? item.hypothesisId,
      verdict: ['criteria_satisfied', 'falsified', 'inconclusive', 'repeated_without_new_evidence'].includes(item.verdict)
        ? item.verdict
        : (item.contradicts === true ? 'falsified' : 'inconclusive'),
      ...(typeof item.verificationSha256 === 'string' ? { verificationSha256: item.verificationSha256 } : {})
    }));
  const frontier = rankResearchFrontier({
    questions: open.map(item => ({
      id: item.id,
      question: String(item.statement ?? item.id).slice(0, 400),
      frequency: Number.isFinite(item.frequency) ? item.frequency : 0.5,
      consequence: Number.isFinite(item.consequence) ? item.consequence : 0.7,
      uncertainty: contradicted ? 0.9 : (Number.isFinite(item.uncertainty) ? item.uncertainty : 0.6),
      potentialImprovement: Number.isFinite(item.potentialImprovement) ? item.potentialImprovement : 0.5,
      experimentCostUnits: 1
    })),
    priorEvidence: frontierEvidence,
    calibration: calibrated ? calibration : null
  });

  const selected = rankedCheap[0] ?? null;
  const expensiveBlocked = !selected && observations.some(item =>
    ['model', 'simulation'].includes(item.kind) && observationCost(item) > maxCostUnits);
  const body = {
    schema: LABORATORY_OBSERVATION_SELECTION_SCHEMA,
    status: selected ? 'selected' : (expensiveBlocked ? 'blocked_budget' : 'no_discriminating_observation'),
    selectedObservationId: selected?.id ?? null,
    selectedKind: selected?.kind ?? null,
    selectedCostUnits: selected?.costUnits ?? null,
    cheapFirst: selected?.cheap === true,
    replan: contradicted,
    calibrated: calibrated === true && probabilistic != null,
    probabilisticSelectionId: probabilistic?.selectedExperimentId ?? null,
    frontierSelected: frontier.selected?.[0] ?? null,
    ranked: rankedCheap,
    modelCalls: 0,
    manufacturedProbabilities: false,
    authority: 'observation_only',
    grantsPermission: false
  };
  return Object.freeze({ ...body, selectionDigest: digest(body) });
}
