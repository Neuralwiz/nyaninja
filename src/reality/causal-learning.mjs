import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const CAUSAL_EXPERIMENT_SCHEMA = 'nyaninja/causal-experiment/v1';
export const CAUSAL_LESSON_SCHEMA = 'nyaninja/causal-lesson/v1';
const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const hash = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value, max = 240) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const validDigest = value => typeof value === 'string' && DIGEST.test(value);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function validatePair(pair, ids, inputDigests, intervention, conditions, label) {
  if (!isRecord(pair) || !validText(pair.caseId, 120) || ids.has(pair.caseId) ||
      !validDigest(pair.inputDigest) || inputDigests.has(pair.inputDigest) ||
      !isRecord(pair.baseline) || !isRecord(pair.treatment)) {
    fail('CAUSAL_EXPERIMENT_PAIR_INVALID:' + label);
  }
  ids.add(pair.caseId);
  inputDigests.add(pair.inputDigest);
  for (const [armName, arm, sourceDigest] of [
    ['baseline', pair.baseline, intervention.baselineSourceDigest],
    ['treatment', pair.treatment, intervention.treatmentSourceDigest]
  ]) {
    if (arm.status !== 'passed' || arm.sourceDigest !== sourceDigest ||
        !validDigest(arm.artifactDigest) || !validDigest(arm.evidenceDigest) ||
        !Number.isFinite(arm.metric)) fail('CAUSAL_EXPERIMENT_ARM_INVALID:' + label + ':' + armName);
    if (arm.environmentDigest !== conditions.environmentDigest ||
        arm.evaluatorDigest !== conditions.evaluatorDigest ||
        arm.toolchainDigest !== conditions.toolchainDigest ||
        arm.randomizationDigest !== conditions.randomizationDigest ||
        arm.controlSetDigest !== conditions.controlSetDigest) {
      fail('CAUSAL_EXPERIMENT_CONDITIONS_MISMATCH:' + label + ':' + armName);
    }
  }
  const raw = pair.treatment.metric - pair.baseline.metric;
  return conditions.direction === 'higher' ? raw : -raw;
}

function summarize(pairs, direction, minEffect) {
  const effects = pairs.map(pair => direction === 'higher'
    ? pair.treatment.metric - pair.baseline.metric
    : pair.baseline.metric - pair.treatment.metric);
  const consistency = effects.filter(effect => effect > 0).length / effects.length;
  return Object.freeze({
    pairs: effects.length,
    medianEffect: median(effects),
    consistency,
    minObservedEffect: Math.min(...effects),
    maxObservedEffect: Math.max(...effects),
    thresholdPassed: median(effects) >= minEffect && consistency >= 0.8
  });
}

function experimentPayload(input) {
  return {
    schema: input.schema,
    projectId: input.projectId,
    runId: input.runId,
    createdAt: input.createdAt,
    hypothesis: input.hypothesis,
    intervention: input.intervention,
    conditions: input.conditions,
    discovery: input.discovery,
    holdout: input.holdout
  };
}

/** Digest the complete experiment body that an independent verifier must attest. */
export function causalExperimentDigest(input) {
  if (!isRecord(input)) fail('CAUSAL_EXPERIMENT_INPUT_INVALID');
  return hash(canonicalJson(experimentPayload(input)));
}

/**
 * Admit a causal lesson only when matched, controlled repetitions and unseen
 * holdouts agree, and an independent verifier attests the exact experiment digest.
 * This is evidence scoped to the declared conditions, never a universal causal claim.
 */
export function evaluateCausalExperiment(input) {
  if (!isRecord(input) || input.schema !== CAUSAL_EXPERIMENT_SCHEMA ||
      !validText(input.projectId, 120) || !validText(input.runId, 160) ||
      !validText(input.createdAt, 64) || !Number.isFinite(Date.parse(input.createdAt))) {
    fail('CAUSAL_EXPERIMENT_INPUT_INVALID');
  }
  const h = input.hypothesis, intervention = input.intervention, conditions = input.conditions;
  if (!isRecord(h) || !validText(h.id, 120) || !validText(h.statement, 600) ||
      !validText(h.taskType, 80) || !validText(h.failureSignature, 160) ||
      !validText(h.metricId, 100) || !['higher', 'lower'].includes(h.direction) ||
      !Number.isFinite(h.minEffect) || h.minEffect <= 0) fail('CAUSAL_HYPOTHESIS_INVALID');
  if (!isRecord(intervention) || !validText(intervention.id, 120) ||
      !validText(intervention.description, 600) || !validDigest(intervention.patchDigest) ||
      !validDigest(intervention.baselineSourceDigest) || !validDigest(intervention.treatmentSourceDigest) ||
      intervention.baselineSourceDigest === intervention.treatmentSourceDigest) {
    fail('CAUSAL_INTERVENTION_INVALID');
  }
  if (!isRecord(conditions) || !validDigest(conditions.environmentDigest) ||
      !validDigest(conditions.evaluatorDigest) || !validDigest(conditions.toolchainDigest) ||
      !validDigest(conditions.randomizationDigest) || !validDigest(conditions.controlSetDigest)) {
    fail('CAUSAL_EXPERIMENT_CONDITIONS_INVALID');
  }
  if (!Array.isArray(input.discovery) || input.discovery.length < 3 || input.discovery.length > 24 ||
      !Array.isArray(input.holdout) || input.holdout.length < 2 || input.holdout.length > 24) {
    fail('CAUSAL_EXPERIMENT_SAMPLE_SIZE_INVALID');
  }

  const ids = new Set(), discoveryInputs = new Set(), holdoutInputs = new Set();
  for (const pair of input.discovery) {
    validatePair(pair, ids, discoveryInputs, intervention, conditions, 'discovery');
  }
  for (const pair of input.holdout) {
    validatePair(pair, ids, holdoutInputs, intervention, conditions, 'holdout');
    if (discoveryInputs.has(pair.inputDigest)) fail('CAUSAL_HOLDOUT_LEAKAGE');
  }

  const discovery = summarize(input.discovery, h.direction, h.minEffect);
  const holdout = summarize(input.holdout, h.direction, h.minEffect);
  const experimentDigest = causalExperimentDigest(input);
  const verifier = input.verifier;
  if (!isRecord(verifier) || verifier.status !== 'passed' || verifier.independent !== true ||
      !validText(verifier.id, 120) || verifier.experimentDigest !== experimentDigest ||
      !validDigest(verifier.evidenceDigest) || !validText(verifier.verifiedAt, 64) ||
      !Number.isFinite(Date.parse(verifier.verifiedAt))) {
    return Object.freeze({
      status: 'rejected', reason: 'INDEPENDENT_VERIFIER_ATTESTATION_MISSING_OR_MISMATCHED',
      experimentDigest, discovery, holdout
    });
  }
  if (!discovery.thresholdPassed || !holdout.thresholdPassed) {
    return Object.freeze({
      status: 'rejected', reason: 'EFFECT_DID_NOT_REPLICATE_ON_HOLDOUT',
      experimentDigest, discovery, holdout
    });
  }

  const lessonId = 'cl_' + hash(input.projectId + ':' + experimentDigest).slice(0, 40);
  const lesson = Object.freeze({
    schema: CAUSAL_LESSON_SCHEMA,
    lessonId,
    claim: 'causal_under_declared_conditions',
    scope: Object.freeze({
      projectId: input.projectId,
      taskType: h.taskType,
      failureSignature: h.failureSignature,
      environmentDigest: conditions.environmentDigest,
      evaluatorDigest: conditions.evaluatorDigest,
      toolchainDigest: conditions.toolchainDigest
    }),
    hypothesis: Object.freeze({
      id: h.id, statement: h.statement, metricId: h.metricId,
      direction: h.direction, minimumEffect: h.minEffect
    }),
    intervention: Object.freeze({
      id: intervention.id, description: intervention.description,
      patchDigest: intervention.patchDigest,
      baselineSourceDigest: intervention.baselineSourceDigest,
      treatmentSourceDigest: intervention.treatmentSourceDigest
    }),
    results: Object.freeze({ discovery, holdout }),
    provenance: Object.freeze({
      experimentDigest,
      verifierId: verifier.id,
      verifierEvidenceDigest: verifier.evidenceDigest,
      verifiedAt: verifier.verifiedAt,
      discoveryEvidence: input.discovery.flatMap(pair => [pair.baseline.evidenceDigest, pair.treatment.evidenceDigest]),
      holdoutEvidence: input.holdout.flatMap(pair => [pair.baseline.evidenceDigest, pair.treatment.evidenceDigest])
    }),
    createdAt: input.createdAt
  });
  return Object.freeze({ status: 'admitted', reason: null, experimentDigest, discovery, holdout, lesson });
}

/** Append the decision to the existing hash-chained run journal; no parallel memory store. */
export async function recordCausalExperiment({ journal, experiment } = {}) {
  if (!journal || typeof journal.append !== 'function') fail('CAUSAL_JOURNAL_REQUIRED');
  if (journal.projectId && journal.projectId !== experiment?.projectId) fail('CAUSAL_JOURNAL_PROJECT_MISMATCH');
  const decision = evaluateCausalExperiment(experiment);
  const receipt = await journal.append({
    kind: 'learning',
    name: decision.status === 'admitted' ? 'engineering.causal_lesson_admitted' : 'engineering.causal_experiment_rejected',
    status: decision.status === 'admitted' ? 'completed' : 'blocked',
    input: {
      projectId: experiment.projectId,
      experimentDigest: decision.experimentDigest,
      hypothesisId: experiment.hypothesis.id,
      interventionId: experiment.intervention.id,
      reason: decision.reason
    },
    output: {
      status: decision.status,
      reason: decision.reason,
      lesson: decision.lesson ?? null,
      discovery: decision.discovery,
      holdout: decision.holdout
    },
    startedAt: experiment.createdAt,
    finishedAt: experiment.verifier?.verifiedAt ?? experiment.createdAt
  });
  return Object.freeze({ ...decision, receipt });
}

/**
 * Retrieve only admitted lessons with exact project, task, failure and environment
 * identity. Similarity-based transfer is deliberately not allowed at this stage.
 */
export async function findCausalLessons({ journal, projectId, taskType, failureSignature, environmentDigest, evaluatorDigest, toolchainDigest } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries)) fail('CAUSAL_JOURNAL_INVALID');
  if (!await journal.verify()) fail('CAUSAL_JOURNAL_INTEGRITY_INVALID');
  for (const [field, value] of Object.entries({ projectId, taskType, failureSignature, environmentDigest, evaluatorDigest, toolchainDigest })) {
    if (!validText(value, field === 'projectId' ? 120 : 160)) fail('CAUSAL_LOOKUP_INVALID:' + field);
  }
  return journal.entries
    .filter(entry => entry.kind === 'learning' && entry.name === 'engineering.causal_lesson_admitted' &&
      entry.status === 'completed' && entry.output?.status === 'admitted')
    .map(entry => entry.output.lesson)
    .filter(lesson => lesson?.schema === CAUSAL_LESSON_SCHEMA &&
      lesson.scope.projectId === projectId && lesson.scope.taskType === taskType &&
      lesson.scope.failureSignature === failureSignature &&
      lesson.scope.environmentDigest === environmentDigest &&
      lesson.scope.evaluatorDigest === evaluatorDigest &&
      lesson.scope.toolchainDigest === toolchainDigest)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
