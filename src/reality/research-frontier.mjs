import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const RESEARCH_FRONTIER_SCHEMA = 'nyaninja/research/frontier/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9_-]{1,47}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function normalizeCalibration(calibration) {
  if (calibration == null) {
    return { samples: 0, frequencyBias: 0, consequenceBias: 0, uncertaintyBias: 0, improvementBias: 0, costBias: 0 };
  }
  if (!isRecord(calibration) || !Number.isSafeInteger(calibration.samples) || calibration.samples < 0 ||
      calibration.samples > 10_000) fail('RESEARCH_FRONTIER_CALIBRATION_INVALID');
  const bias = key => {
    const value = calibration[key] ?? 0;
    if (!finite(value, -1, 1)) fail('RESEARCH_FRONTIER_CALIBRATION_INVALID');
    return value;
  };
  return {
    samples: calibration.samples,
    frequencyBias: bias('frequencyBias'),
    consequenceBias: bias('consequenceBias'),
    uncertaintyBias: bias('uncertaintyBias'),
    improvementBias: bias('improvementBias'),
    costBias: bias('costBias')
  };
}

function calibrated(value, bias) {
  return clamp(value + bias, 0, 1);
}

/**
 * Rank research questions from observed frequency, consequence, uncertainty,
 * potential improvement, experiment cost and prior evidence. Repeated work with
 * no new information value is deferred. Scores are calibrated heuristics, not
 * claims of statistical information gain.
 */
export function rankResearchFrontier({ questions, priorEvidence = [], calibration = null, maxSelected = 3 } = {}) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 24) fail('RESEARCH_FRONTIER_QUESTIONS_INVALID');
  if (!Array.isArray(priorEvidence) || priorEvidence.length > 48) fail('RESEARCH_FRONTIER_EVIDENCE_INVALID');
  if (!Number.isSafeInteger(maxSelected) || maxSelected < 1 || maxSelected > 8) fail('RESEARCH_FRONTIER_LIMIT_INVALID');
  const cal = normalizeCalibration(calibration);
  const seen = new Set();
  const evidenceByQuestion = new Map();
  for (const item of priorEvidence) {
    if (!isRecord(item) || !ID.test(item.questionId ?? '') ||
        !['criteria_satisfied', 'falsified', 'inconclusive', 'repeated_without_new_evidence'].includes(item.verdict) ||
        (item.verificationSha256 !== undefined && !HASH.test(item.verificationSha256))) {
      fail('RESEARCH_FRONTIER_EVIDENCE_INVALID');
    }
    const list = evidenceByQuestion.get(item.questionId) ?? [];
    list.push(item);
    evidenceByQuestion.set(item.questionId, list);
  }

  const ranked = questions.map(question => {
    if (!isRecord(question) || !ID.test(question.id ?? '') || seen.has(question.id) ||
        typeof question.question !== 'string' || !question.question.trim() || question.question.length > 400 ||
        !finite(question.frequency, 0, 1) || !finite(question.consequence, 0, 1) ||
        !finite(question.uncertainty, 0, 1) || !finite(question.potentialImprovement, 0, 1) ||
        !Number.isSafeInteger(question.experimentCostUnits) || question.experimentCostUnits < 0 ||
        question.experimentCostUnits > 100000) {
      fail('RESEARCH_FRONTIER_QUESTION_INVALID');
    }
    seen.add(question.id);
    const history = evidenceByQuestion.get(question.id) ?? [];
    const last = history.at(-1) ?? null;
    const repeatedWithoutNewEvidence = last?.verdict === 'repeated_without_new_evidence' ||
      (history.length >= 2 && history.at(-1)?.verificationSha256 &&
        history.at(-1).verificationSha256 === history.at(-2).verificationSha256);
    const resolved = last?.verdict === 'criteria_satisfied' && question.uncertainty <= 0.15;
    const frequency = calibrated(question.frequency, cal.frequencyBias);
    const consequence = calibrated(question.consequence, cal.consequenceBias);
    const uncertainty = calibrated(question.uncertainty, cal.uncertaintyBias);
    const potentialImprovement = calibrated(question.potentialImprovement, cal.improvementBias);
    const costPenalty = calibrated(Math.min(1, question.experimentCostUnits / 20), cal.costBias);
    const evidencePenalty = resolved ? 0.7 : repeatedWithoutNewEvidence ? 0.85 : last?.verdict === 'falsified' ? 0.1 : 0;
    const score = Number((
      (0.22 * frequency) + (0.22 * consequence) + (0.2 * uncertainty) +
      (0.22 * potentialImprovement) - (0.14 * costPenalty) - evidencePenalty
    ).toFixed(6));
    const admission = resolved ? 'deferred_resolved'
      : repeatedWithoutNewEvidence ? 'deferred_no_new_information'
      : 'eligible';
    return {
      id: question.id, question: question.question.trim(),
      frequency, consequence, uncertainty, potentialImprovement,
      experimentCostUnits: question.experimentCostUnits,
      priorVerdict: last?.verdict ?? null,
      score, admission
    };
  }).sort((a, b) => Number(b.admission === 'eligible') - Number(a.admission === 'eligible') ||
    b.score - a.score || a.experimentCostUnits - b.experimentCostUnits || a.id.localeCompare(b.id));

  const selected = ranked.filter(item => item.admission === 'eligible').slice(0, maxSelected).map(item => item.id);
  const body = {
    schema: RESEARCH_FRONTIER_SCHEMA,
    calibration: cal,
    ranked,
    selected,
    deferred: ranked.filter(item => item.admission !== 'eligible').map(item => item.id),
    caveat: 'Frontier scores are deterministic calibrated heuristics over declared observations. They do not execute research, authorize experiments or establish scientific truth.'
  };
  return Object.freeze({ ...body, frontierSha256: digest(body) });
}

export function verifyResearchFrontier(frontier) {
  try {
    if (!isRecord(frontier) || frontier.schema !== RESEARCH_FRONTIER_SCHEMA || !HASH.test(frontier.frontierSha256 ?? '')) {
      return false;
    }
    const { frontierSha256, ...body } = frontier;
    return digest(body) === frontierSha256 && Array.isArray(frontier.ranked) &&
      Array.isArray(frontier.selected) && Array.isArray(frontier.deferred);
  } catch {
    return false;
  }
}

/** Update calibration from predicted vs independently observed frontier scores. */
export function calibrateResearchFrontier({ calibration = null, predicted, observed } = {}) {
  const current = normalizeCalibration(calibration);
  if (!isRecord(predicted) || !isRecord(observed)) fail('RESEARCH_FRONTIER_CALIBRATION_SAMPLE_INVALID');
  const keys = ['frequency', 'consequence', 'uncertainty', 'potentialImprovement'];
  const next = { ...current, samples: current.samples + 1 };
  for (const key of keys) {
    if (!finite(predicted[key], 0, 1) || !finite(observed[key], 0, 1)) fail('RESEARCH_FRONTIER_CALIBRATION_SAMPLE_INVALID');
    const biasKey = key === 'potentialImprovement' ? 'improvementBias' : key + 'Bias';
    const error = observed[key] - predicted[key];
    next[biasKey] = clamp(current[biasKey] + (error * 0.25), -1, 1);
  }
  if (predicted.experimentCostUnits !== undefined || observed.experimentCostUnits !== undefined) {
    if (!Number.isSafeInteger(predicted.experimentCostUnits) || !Number.isSafeInteger(observed.experimentCostUnits) ||
        predicted.experimentCostUnits < 0 || observed.experimentCostUnits < 0) {
      fail('RESEARCH_FRONTIER_CALIBRATION_SAMPLE_INVALID');
    }
    const predictedCost = Math.min(1, predicted.experimentCostUnits / 20);
    const observedCost = Math.min(1, observed.experimentCostUnits / 20);
    next.costBias = clamp(current.costBias + ((observedCost - predictedCost) * 0.25), -1, 1);
  }
  return Object.freeze(next);
}
