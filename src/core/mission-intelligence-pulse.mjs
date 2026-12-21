import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { runMissionIntelligenceCycle } from './mission-intelligence-cycle.mjs';
import { predictCapabilityBlockers, verifyPredictiveCapability } from '../reality/predictive-capability-intelligence.mjs';
import { rankResearchFrontier } from '../reality/research-frontier.mjs';
import { productGapFrontierQuestions } from '../reality/product-intelligence-bridge.mjs';

export const MISSION_INTELLIGENCE_PULSE_SCHEMA = 'nyaninja/mission-intelligence-pulse/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

function lastPulse(journal) {
  return [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'intelligence.pulse') ?? null;
}

function consolidationDigest(journal) {
  const entry = [...journal.entries].reverse().find(item =>
    item?.kind === 'cognition' && item?.name === 'cognition.experience_consolidated');
  return entry?.output?.sourceDigest ?? entry?.hash ?? null;
}

function frontierFromJournal(journal, prediction) {
  const questions = [];
  const lastCall = journal.entries.findLast(entry => entry.kind === 'model' && entry.name === 'complete');
  if (lastCall?.status === 'blocked' && lastCall.output?.error === 'COST_CEILING_EXCEEDED' &&
      Number.isSafeInteger(lastCall.output.remainingMicroUsd) && lastCall.output.remainingMicroUsd > 0 &&
      Number.isSafeInteger(lastCall.output.requestedMicroUsd) &&
      lastCall.output.requestedMicroUsd > lastCall.output.remainingMicroUsd) {
    questions.push({
      id: 'model-reservation-fit',
      question: 'Which smaller context and tool set can preserve the required evidence and fit the remaining model reservation?',
      frequency: 0.6, consequence: 0.9, uncertainty: 0.75, potentialImprovement: 0.8, experimentCostUnits: 1
    });
  }
  if (prediction.blockers.some(item => item.id === 'github-rate-limit')) {
    questions.push({
      id: 'github-recovery',
      question: 'How can public source inspection recover from a known GitHub rate limit without repeating the same unauthenticated call?',
      frequency: 0.9, consequence: 0.85, uncertainty: 0.7, potentialImprovement: 0.75, experimentCostUnits: 1
    });
  }
  if (prediction.blockers.some(item => item.id === 'github-connection-missing')) {
    questions.push({
      id: 'github-connection',
      question: 'Should a missing private GitHub connection be treated as a public-read blocker?',
      frequency: 0.7, consequence: 0.5, uncertainty: 0.4, potentialImprovement: 0.55, experimentCostUnits: 1
    });
  }
  const verifiedFriction = [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'friction.observation' &&
    entry.output?.status === 'verified_against_journal');
  if (verifiedFriction) {
    const kind = String(verifiedFriction.output?.kind ?? 'other').replaceAll('_', '-');
    questions.push({
      id: ('friction-' + kind).slice(0, 48),
      question: 'Which isolated change would reduce the verified ' + kind +
        ' friction without repeating the cited failed receipts?',
      frequency: 0.75, consequence: 0.8, uncertainty: 0.65, potentialImprovement: 0.7, experimentCostUnits: 1
    });
  }
  questions.push(...productGapFrontierQuestions(journal));
  if (!questions.length) {
    questions.push({
      id: 'journal-recovery',
      question: 'Can verified research history be recovered from the journal without model reconstruction?',
      frequency: 0.4, consequence: 0.6, uncertainty: 0.5, potentialImprovement: 0.5, experimentCostUnits: 1
    });
  }
  return rankResearchFrontier({ questions, maxSelected: 2 });
}

/**
 * Observation-mode pulse. Verified failures and competence gaps can wake the
 * next intelligence cycle without a new owner prompt. The pulse never spends
 * model budget, promotes a candidate or relaunches an interactive chat run.
 */
export async function runMissionIntelligencePulse({
  journal, missionId, projectId, pulseId = null,
  availableTools = [], connection = null, remainingUsd = null,
  backgroundBudget = { maxCostUnits: 1, maxExperiments: 1, maxModelCalls: 0 },
  now = () => Date.now(), backoffMs = 60_000, leaseFence = null
} = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('INTELLIGENCE_PULSE_JOURNAL_INVALID');
  }
  if (!ID.test(missionId ?? '') || !ID.test(projectId ?? '')) fail('INTELLIGENCE_PULSE_IDENTITY_INVALID');
  if (!isRecord(backgroundBudget) || backgroundBudget.maxModelCalls !== 0 ||
      !Number.isSafeInteger(backgroundBudget.maxCostUnits) || backgroundBudget.maxCostUnits < 1) {
    fail('INTELLIGENCE_PULSE_BUDGET_INVALID');
  }
  if (!await journal.verify()) fail('INTELLIGENCE_PULSE_JOURNAL_INTEGRITY_FAILED');

  const sourceDigest = consolidationDigest(journal);
  if (!HASH.test(sourceDigest ?? '')) {
    return Object.freeze({ status: 'idle', reason: 'no_verified_consolidation', modelCalls: 0 });
  }
  const id = pulseId ?? ('pulse-' + sourceDigest.slice(0, 16));
  const prior = lastPulse(journal);
  if (prior?.output?.pulseId === id && prior.output?.status === 'completed') {
    return Object.freeze({ status: 'already_completed', pulseId: id, duplicateDelivery: true, modelCalls: 0 });
  }
  if (prior?.output?.sourceDigest === sourceDigest && Number.isSafeInteger(prior.output?.nextEligibleAt) &&
      now() < prior.output.nextEligibleAt) {
    return Object.freeze({
      status: 'backoff', pulseId: id, nextEligibleAt: prior.output.nextEligibleAt, modelCalls: 0
    });
  }

  const prediction = predictCapabilityBlockers({
    receipts: journal.entries, availableTools, connection, remainingUsd
  });
  if (!verifyPredictiveCapability(prediction)) fail('INTELLIGENCE_PULSE_PREDICTION_INVALID');
  const failures = journal.entries.filter(entry =>
    ['failed', 'blocked', 'unknown'].includes(entry.status)).length;
  const verifiedFriction = journal.entries.filter(entry =>
    entry?.kind === 'cognition' && entry?.name === 'friction.observation' &&
    entry.output?.status === 'verified_against_journal').length;
  const productGaps = productGapFrontierQuestions(journal).length;
  if (failures < 1 && prediction.blockers.length < 1 && verifiedFriction < 1 && productGaps < 1) {
    return Object.freeze({
      status: 'idle', reason: 'no_competence_gap', pulseId: id, sourceDigest, modelCalls: 0
    });
  }

  const frontier = frontierFromJournal(journal, prediction);
  const cycle = await runMissionIntelligenceCycle({
    journal, missionId, projectId, cycleId: id,
    question: frontier.ranked[0].question,
    frontierQuestions: frontier.ranked.map(item => ({
      id: item.id, question: item.question, frequency: item.frequency, consequence: item.consequence,
      uncertainty: item.uncertainty, potentialImprovement: item.potentialImprovement,
      experimentCostUnits: item.experimentCostUnits
    })),
    budget: { maxCostUnits: backgroundBudget.maxCostUnits, maxExperiments: backgroundBudget.maxExperiments },
    maxModelCalls: 0
  });

  const body = {
    schema: MISSION_INTELLIGENCE_PULSE_SCHEMA,
    pulseId: id, missionId, projectId, sourceDigest,
    status: cycle.status === 'completed' || cycle.status === 'already_completed' ? 'completed' : cycle.status,
    predictionSha256: prediction.predictionSha256,
    nextAction: prediction.nextAction,
    nextQuestionId: cycle.nextQuestionId ?? frontier.selected[0] ?? null,
    cycleStatus: cycle.status,
    modelCalls: 0,
    promotionPerformed: false,
    leaseFence: leaseFence ?? null,
    nextEligibleAt: now() + backoffMs
  };
  const receipt = await journal.append({
    kind: 'cognition', name: 'intelligence.pulse',
    status: body.status === 'completed' ? 'completed' : 'unknown',
    input: { pulseId: id, sourceDigest, leaseFence: leaseFence ?? null },
    output: { ...body, pulseSha256: digest(body) }
  });
  return Object.freeze({ ...body, pulseSha256: digest(body), journalReceipt: { id: receipt.id, hash: receipt.hash }, prediction, cycle });
}

export function verifyIntelligencePulse(pulse) {
  try {
    if (!isRecord(pulse) || pulse.schema !== MISSION_INTELLIGENCE_PULSE_SCHEMA ||
        !HASH.test(pulse.pulseSha256 ?? '')) return false;
    const { pulseSha256, journalReceipt, prediction, cycle, ...body } = pulse;
    return digest(body) === pulseSha256;
  } catch {
    return false;
  }
}
