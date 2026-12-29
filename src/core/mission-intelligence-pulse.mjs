import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { runMissionIntelligenceCycle } from './mission-intelligence-cycle.mjs';
import { predictCapabilityBlockers, verifyPredictiveCapability } from '../reality/predictive-capability-intelligence.mjs';
import { rankResearchFrontier } from '../reality/research-frontier.mjs';
import { productGapFrontierQuestions } from '../reality/product-intelligence-bridge.mjs';
import { consolidateMissionExperience } from '../reality/experience-consolidation.mjs';
import { summarizePredictionCalibration } from '../reality/prediction-calibration.mjs';

export const MISSION_INTELLIGENCE_PULSE_SCHEMA = 'nyaninja/mission-intelligence-pulse/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const WAKE_COGNITION = new Set([
  'friction.observation',
  'reality.prediction_resolved',
  'skill.retrieval',
  'cognition.skill_outcome',
  'cognition.skill_admitted',
  'cognition.skill_reverification',
  'cognition.skill_attribution',
  'cognition.flywheel_closed'
]);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

function lastPulse(journal) {
  return [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'intelligence.pulse') ?? null;
}

function lastLease(journal) {
  return [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'intelligence.pulse_lease') ?? null;
}

function activeLeaseOwner(journal, evidenceDigest, nowMs) {
  return (journal?.entries ?? []).find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'intelligence.pulse_lease' &&
    entry.output?.evidenceDigest === evidenceDigest &&
    Number.isSafeInteger(entry.output?.leaseExpiresAt) && nowMs < entry.output.leaseExpiresAt) ?? null;
}

function consolidationDigest(journal) {
  const entry = [...journal.entries].reverse().find(item =>
    item?.kind === 'cognition' && item?.name === 'cognition.experience_consolidated');
  return entry?.output?.sourceDigest ?? entry?.hash ?? null;
}

export function intelligenceEvidenceDigest(journal) {
  const refs = (journal?.entries ?? [])
    .filter(entry => isRecord(entry) && typeof entry.id === 'string' && HASH.test(entry.hash ?? '') &&
      (entry.kind !== 'cognition' || WAKE_COGNITION.has(entry.name)))
    .map(entry => ({ id: entry.id, hash: entry.hash, name: entry.name, status: entry.status }));
  return refs.length ? digest(refs) : null;
}

function frontierCalibration(summary) {
  if (!summary || !Number.isSafeInteger(summary.resolved) || summary.resolved < 1 ||
      !Number.isFinite(summary.hitRate)) {
    return null;
  }
  const missRate = 1 - summary.hitRate;
  return {
    samples: Math.min(10_000, summary.resolved),
    frequencyBias: 0,
    consequenceBias: 0,
    uncertaintyBias: Math.max(-1, Math.min(1, missRate - 0.5)),
    improvementBias: 0,
    costBias: 0
  };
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
  const unreadSource = [...journal.entries].reverse().find(entry =>
    entry?.kind === 'tool' &&
    ['github_inspect_public_source', 'github_inspect_source'].includes(entry.name) &&
    (['failed', 'blocked', 'unknown'].includes(entry.status) || entry.output?.sourceRead === false ||
      entry.output?.status === 'incomplete'));
  if (unreadSource) {
    questions.push({
      id: 'source-evidence',
      question: 'How can a failed or incomplete source read change the knowledge state and recover with an authorized alternative before any root-cause claim?',
      frequency: 0.85, consequence: 0.9, uncertainty: 0.7, potentialImprovement: 0.8, experimentCostUnits: 1
    });
  }
  const attribution = [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.skill_attribution');
  if (attribution?.output?.falseAttribution === true ||
      (attribution?.output?.retrieved === true && attribution?.output?.applied !== true)) {
    questions.push({
      id: 'skill-retrieved-not-applied',
      question: 'Why did a retrieved verified skill fail to change the next observation, and what evidence would show actual application?',
      frequency: 0.7, consequence: 0.8, uncertainty: 0.75, potentialImprovement: 0.7, experimentCostUnits: 1
    });
  }
  if (attribution?.output?.negativeTransfer === true) {
    questions.push({
      id: 'skill-negative-transfer',
      question: 'Did applying a previously verified skill worsen the independently checked outcome, and should reuse stay withheld until re-verification?',
      frequency: 0.65, consequence: 0.9, uncertainty: 0.7, potentialImprovement: 0.75, experimentCostUnits: 1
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
  const skillReverify = [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.skill_reverification');
  if (skillReverify) {
    questions.push({
      id: 'skill-reverification',
      question: 'Did a previously reused cognitive skill worsen a later verified outcome?',
      frequency: 0.7, consequence: 0.85, uncertainty: 0.7, potentialImprovement: 0.75, experimentCostUnits: 1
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
  return questions;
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
  now = () => Date.now(), backoffMs = 60_000, leaseFence = null, leaseMs = 30_000
} = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('INTELLIGENCE_PULSE_JOURNAL_INVALID');
  }
  if (!ID.test(missionId ?? '') || !ID.test(projectId ?? '')) fail('INTELLIGENCE_PULSE_IDENTITY_INVALID');
  if (!isRecord(backgroundBudget) || backgroundBudget.maxModelCalls !== 0 ||
      !Number.isSafeInteger(backgroundBudget.maxCostUnits) || backgroundBudget.maxCostUnits < 1) {
    fail('INTELLIGENCE_PULSE_BUDGET_INVALID');
  }
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 300_000) fail('INTELLIGENCE_PULSE_LEASE_INVALID');
  if (!await journal.verify()) fail('INTELLIGENCE_PULSE_JOURNAL_INTEGRITY_FAILED');

  await consolidateMissionExperience({ journal });
  const sourceDigest = consolidationDigest(journal);
  const evidenceDigest = intelligenceEvidenceDigest(journal);
  if (!HASH.test(sourceDigest ?? '') || !HASH.test(evidenceDigest ?? '')) {
    return Object.freeze({ status: 'idle', reason: 'no_verified_consolidation', modelCalls: 0 });
  }
  const id = pulseId ?? ('pulse-' + evidenceDigest.slice(0, 16));
  const prior = lastPulse(journal);
  if (prior?.output?.evidenceDigest === evidenceDigest && prior.output?.status === 'completed') {
    return Object.freeze({
      status: 'already_completed', pulseId: prior.output.pulseId ?? id,
      evidenceDigest, duplicateDelivery: true, modelCalls: 0
    });
  }
  const lease = lastLease(journal);
  if (lease?.output?.evidenceDigest === evidenceDigest &&
      Number.isSafeInteger(lease.output?.leaseExpiresAt) && now() < lease.output.leaseExpiresAt &&
      lease.output?.leaseFence && leaseFence && lease.output.leaseFence !== leaseFence) {
    return Object.freeze({
      status: 'leased', pulseId: id, evidenceDigest,
      leaseFence: lease.output.leaseFence, leaseExpiresAt: lease.output.leaseExpiresAt, modelCalls: 0
    });
  }
  if (prior?.output?.evidenceDigest === evidenceDigest && Number.isSafeInteger(prior.output?.nextEligibleAt) &&
      now() < prior.output.nextEligibleAt) {
    return Object.freeze({
      status: 'backoff', pulseId: id, evidenceDigest, nextEligibleAt: prior.output.nextEligibleAt, modelCalls: 0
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
  const skillReverify = journal.entries.filter(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.skill_reverification').length;
  const attributionGap = journal.entries.some(entry =>
    entry?.kind === 'cognition' && entry?.name === 'cognition.skill_attribution' &&
    (entry.output?.falseAttribution === true || entry.output?.negativeTransfer === true ||
      (entry.output?.retrieved === true && entry.output?.applied !== true)));
  if (failures < 1 && prediction.blockers.length < 1 && verifiedFriction < 1 && productGaps < 1 &&
      skillReverify < 1 && !attributionGap) {
    return Object.freeze({
      status: 'idle', reason: 'no_competence_gap', pulseId: id, sourceDigest, evidenceDigest, modelCalls: 0
    });
  }

  const fence = typeof leaseFence === 'string' && leaseFence.trim()
    ? leaseFence.trim().slice(0, 120)
    : ('pulse-lease-' + id + '-' + randomUUID());
  await journal.append({
    kind: 'cognition', name: 'intelligence.pulse_lease', status: 'running',
    input: { pulseId: id, evidenceDigest, leaseFence: fence },
    output: { pulseId: id, evidenceDigest, leaseFence: fence, leaseExpiresAt: now() + leaseMs }
  });
  if (typeof journal.hydrate === 'function') await journal.hydrate();
  const owner = activeLeaseOwner(journal, evidenceDigest, now());
  if (owner?.output?.leaseFence && owner.output.leaseFence !== fence) {
    return Object.freeze({
      status: 'leased', pulseId: id, evidenceDigest,
      leaseFence: owner.output.leaseFence, leaseExpiresAt: owner.output.leaseExpiresAt, modelCalls: 0
    });
  }

  let predictionSummary = null;
  try {
    predictionSummary = await summarizePredictionCalibration({ journal, projectId });
  } catch {
    predictionSummary = null;
  }
  const calibration = frontierCalibration(predictionSummary);
  const questions = frontierFromJournal(journal, prediction);
  const frontier = rankResearchFrontier({ questions, maxSelected: 2, calibration });
  const cycle = await runMissionIntelligenceCycle({
    journal, missionId, projectId, cycleId: id,
    question: frontier.ranked[0].question,
    frontierQuestions: questions,
    calibration,
    budget: { maxCostUnits: backgroundBudget.maxCostUnits, maxExperiments: backgroundBudget.maxExperiments },
    maxModelCalls: 0
  });

  const body = {
    schema: MISSION_INTELLIGENCE_PULSE_SCHEMA,
    pulseId: id, missionId, projectId, sourceDigest, evidenceDigest,
    status: cycle.status === 'completed' || cycle.status === 'already_completed' ? 'completed' : cycle.status,
    predictionSha256: prediction.predictionSha256,
    nextAction: prediction.nextAction,
    nextQuestionId: cycle.nextQuestionId ?? frontier.selected[0] ?? null,
    nextQuestion: questions.find(item => item.id === (cycle.nextQuestionId ?? frontier.selected[0]))?.question?.slice(0, 240) ?? null,
    cycleStatus: cycle.status,
    calibrationSamples: calibration?.samples ?? 0,
    modelCalls: 0,
    promotionPerformed: false,
    leaseFence: fence,
    nextEligibleAt: now() + backoffMs
  };
  const receipt = await journal.append({
    kind: 'cognition', name: 'intelligence.pulse',
    status: body.status === 'completed' ? 'completed' : 'unknown',
    input: { pulseId: id, sourceDigest, evidenceDigest, leaseFence: fence },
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
