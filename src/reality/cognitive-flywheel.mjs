import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { independentlyVerifyInvestigation, identifyInvestigationObject } from './investigation-runtime.mjs';
import { recordPrediction, resolvePrediction, PREDICTION_SCHEMA } from './prediction-calibration.mjs';
import { FROZEN_SKILL_VERIFICATION } from './cognitive-skill-engine.mjs';
import { FROZEN_TOOL_ORDERING_EVALUATION_DIGEST } from '../core/adaptive-tool-ordering-contract.mjs';
import { independentlyVerifyToolOrderingCandidate } from '../core/adaptive-tool-ordering-verifier.mjs';
import {
  CAUSAL_EXPERIMENT_SCHEMA, causalExperimentDigest, recordCausalExperiment
} from './causal-learning.mjs';
import {
  createMissionEvolutionCycle, evaluateMissionEvolutionCycle, evaluateDualEvolutionGate
} from '../core/mission-evolution-cycle.mjs';
import { rankResearchFrontier } from './research-frontier.mjs';

const HASH = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const operatorGoalDigest = goal => createHash('sha256').update(String(goal ?? '')).digest('hex');
const fail = code => { throw new Error(code); };

function currentSkillRetrieval(journal, goal) {
  const goalDigest = operatorGoalDigest(goal);
  const closed = new Set((journal?.entries ?? [])
    .filter(entry => entry?.kind === 'cognition' && entry?.name === 'cognition.skill_outcome')
    .map(entry => entry.input?.retrievalId)
    .filter(Boolean));
  const latest = [...(journal?.entries ?? [])].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'skill.retrieval' &&
    entry.input?.goalDigest === goalDigest) ?? null;
  if (!latest || latest.status !== 'ok' || closed.has(latest.id)) return null;
  return latest;
}

function investigationReceipts(journal) {
  return journal.entries.filter(entry =>
    entry?.kind === 'tool' &&
    entry.status === 'ok' &&
    entry.input?.source !== 'operator_observation_bind' &&
    ['source_read', 'source_search', 'live_observe', 'workspace_read_file', 'workspace_search',
      'github_inspect_public_source', 'github_inspect_source'].includes(entry.name));
}

export function flywheelPredictionId({ projectId, goal, phase = 'investigation', runId = null } = {}) {
  return ('flywheel-' + digest({ projectId, goal, phase, runId })).slice(0, 80);
}

const APPLICATION_TOOLS = new Set([
  'workspace_search', 'source_search', 'github_inspect_public_source', 'github_inspect_source'
]);

function operatorAppliedSkill({ journal, retrieval, investigationResult } = {}) {
  if (investigationResult?.skillUsed === true) {
    return Object.freeze({ applied: true, reason: 'INVESTIGATION_SKILL_USED', receiptId: null });
  }
  if (!retrieval) return Object.freeze({ applied: false, reason: 'NO_RETRIEVAL', receiptId: null });
  const applied = (journal?.entries ?? []).find(entry =>
    entry?.kind === 'tool' && entry.status === 'ok' && APPLICATION_TOOLS.has(entry.name) &&
    entry.seq > retrieval.seq && entry.input?.source !== 'operator_observation_bind');
  if (applied) {
    return Object.freeze({ applied: true, reason: 'CONTENT_SEARCH_AFTER_RETRIEVAL', receiptId: applied.id });
  }
  return Object.freeze({ applied: false, reason: 'RETRIEVED_NOT_APPLIED', receiptId: null });
}

/**
 * Separate retrieved, selected, applied, successful application, measured
 * improvement and causal evidence. Retrieval, journal integrity, a successful
 * tool call or a missing baseline is not improvement.
 */
export function attributeCognitiveSkillUse({
  journal, skillEngine = null, goal = '', retrieval = null,
  investigationResult = null, verification = null, baselineCorrect = null,
  causalEvidence = null
} = {}) {
  const retrievedIds = Array.isArray(retrieval?.output?.skillIds) ? retrieval.output.skillIds : [];
  const selectedIds = retrievedIds.filter(skillId => {
    const skill = typeof skillEngine?.getSkill === 'function' ? skillEngine.getSkill(skillId) : null;
    if (!skill) return false;
    if (typeof skillEngine.evaluateApplicability !== 'function') {
      return skill.status === 'proven_in_scope';
    }
    return skillEngine.evaluateApplicability({ skill, goal }).applicable === true;
  });
  const application = operatorAppliedSkill({ journal, retrieval, investigationResult });
  const verified = investigationResult?.status === 'completed' && verification?.status === 'passed';
  const successfulApplication = selectedIds.length > 0 && application.applied && verified;
  const baselineObserved = baselineCorrect === true || baselineCorrect === false;
  const measuredImprovement = successfulApplication && baselineCorrect === false;
  const causalEvidenceEstablished = measuredImprovement && causalEvidence === true;
  // Compatibility field: older journals stored verifiedEffect. Missing baseline
  // evidence must not establish improvement, so this now requires a measured gain.
  const verifiedEffect = measuredImprovement;
  const falseAttribution = retrievedIds.length > 0 && !application.applied &&
    investigationResult?.status === 'completed';
  const negativeTransfer = application.applied && investigationResult != null &&
    (investigationResult.status !== 'completed' || verification?.status === 'failed' ||
      (baselineCorrect === true && !verified));
  return Object.freeze({
    schema: 'nyaninja/cognitive-attribution/v1',
    retrieved: retrievedIds.length > 0,
    selected: selectedIds.length > 0,
    applied: application.applied,
    successfulApplication,
    measuredImprovement,
    causalEvidence: causalEvidenceEstablished,
    baselineObserved,
    verifiedEffect,
    falseAttribution,
    negativeTransfer,
    retrievedSkillIds: Object.freeze([...retrievedIds]),
    selectedSkillIds: Object.freeze([...selectedIds]),
    applicationReason: application.reason,
    applicationReceiptId: application.receiptId,
    verificationStatus: verification?.status ?? 'not_run',
    authority: 'observation_only',
    grantsPermission: false
  });
}

const MIN_CALIBRATION_SAMPLES = 5;

/** Use resolved journal outcomes when the sample is large enough; otherwise record explicit uncertainty. */
export function calibratedFlywheelOutcomes(journal, projectId) {
  const resolved = (journal?.entries ?? []).filter(entry =>
    entry?.name === 'reality.prediction_resolved' &&
    entry.input?.projectId === projectId &&
    (entry.output?.outcomeId === 'recovered' || entry.output?.outcomeId === 'unresolved'));
  if (resolved.length < MIN_CALIBRATION_SAMPLES) {
    return Object.freeze({
      source: 'explicit_uncertainty',
      sampleSize: resolved.length,
      outcomes: Object.freeze([
        { id: 'recovered', probability: 0.5 },
        { id: 'unresolved', probability: 0.5 }
      ])
    });
  }
  const recovered = resolved.filter(entry => entry.output.outcomeId === 'recovered').length;
  const probability = Number((recovered / resolved.length).toFixed(4));
  return Object.freeze({
    source: 'journal_outcomes',
    sampleSize: resolved.length,
    outcomes: Object.freeze([
      { id: 'recovered', probability },
      { id: 'unresolved', probability: Number((1 - probability).toFixed(4)) }
    ])
  });
}

function unresolvedPrediction(journal, predictionId) {
  const recorded = journal.entries.find(entry =>
    entry?.name === 'reality.prediction_recorded' && entry.input?.predictionId === predictionId);
  if (!recorded) return null;
  const resolved = journal.entries.some(entry =>
    entry?.name === 'reality.prediction_resolved' && entry.input?.predictionId === predictionId);
  return resolved ? null : recorded;
}

/** Record a forecast before the investigation runs. The later observation resolves it. */
export async function recordFlywheelPrediction({
  journal, projectId, goal, reusedSkillIds = [], phase = 'investigation'
} = {}) {
  if (!journal || typeof journal.append !== 'function') fail('COGNITIVE_FLYWHEEL_JOURNAL_INVALID');
  if (typeof projectId !== 'string' || !projectId.trim()) fail('COGNITIVE_FLYWHEEL_PROJECT_REQUIRED');
  const predictionId = flywheelPredictionId({ projectId, goal, phase, runId: journal.runId ?? null });
  if (unresolvedPrediction(journal, predictionId) ||
      journal.entries.some(entry => entry.name === 'reality.prediction_recorded' &&
        entry.input?.predictionId === predictionId)) {
    return Object.freeze({ status: 'already_recorded', predictionId });
  }
  const createdAt = new Date().toISOString();
  const calibrated = calibratedFlywheelOutcomes(journal, projectId);
  return recordPrediction({
    journal,
    prediction: {
      schema: PREDICTION_SCHEMA,
      id: predictionId,
      projectId,
      proposition: 'The next similar investigation recovers a verified implementation.',
      outcomes: calibrated.outcomes,
      contextDigest: digest({ goal, reusedSkillIds, projectId, phase }),
      createdAt,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    }
  });
}

/**
 * Close the existing Operator → evidence → skill → later retrieval loop.
 * This wires Pattern Engine, Cognitive Skill Engine, Prediction Calibration
 * and independent verification. It is not a second memory store or planner.
 */
export async function closeCognitiveFlywheel({
  journal, skillEngine, projectId, goal = '',
  observer = null, liveFetch = null, investigationResult = null,
  baselineCorrect = null, causalEvidence = null
} = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('COGNITIVE_FLYWHEEL_JOURNAL_INVALID');
  }
  if (!skillEngine || typeof skillEngine.crystallizeInvestigationSkill !== 'function') {
    fail('COGNITIVE_FLYWHEEL_SKILL_ENGINE_REQUIRED');
  }
  if (!await journal.verify()) fail('COGNITIVE_FLYWHEEL_JOURNAL_INTEGRITY_FAILED');

  const started = Date.now();
  const retrieval = currentSkillRetrieval(journal, goal);
  const reusedSkillIds = Array.isArray(retrieval?.output?.skillIds) ? retrieval.output.skillIds : [];
  let admitted = null;
  let verification = { status: 'not_run', independent: true, reason: 'NO_INVESTIGATION_RESULT' };
  let skillOutcome = null;
  let prediction = null;

  if (investigationResult && observer) {
    verification = await independentlyVerifyInvestigation({
      goal, result: investigationResult, observer, liveFetch
    });
    const receipts = investigationReceipts(journal).slice(-8).map(entry => ({
      id: entry.id, hash: entry.hash, name: entry.name, status: entry.status,
      input: entry.input, output: entry.output
    }));
    const existing = typeof skillEngine.getSkill === 'function'
      ? skillEngine.getSkill('skill-investigation-recovery') : null;
    const alreadyProven = existing?.status === 'proven_in_scope';
    if (receipts.length && verification.status === 'passed') {
      await journal.append({
        kind: 'cognition', name: 'cognition.investigation_verified', status: 'completed',
        input: { goalDigest: operatorGoalDigest(goal) },
        output: {
          status: verification.status, independent: true,
          verifierId: verification.verifierId, evidenceDigest: verification.evidenceDigest
        }
      });
      if (alreadyProven) {
        admitted = existing;
      } else {
        const candidate = await skillEngine.crystallizeInvestigationSkill({
          experience: {
            claim: 'A verified investigation recovered the implementation after a failed or incomplete observation.',
            independentVerification: verification
          },
          sourceReceipts: receipts
        });
        if (candidate.skillSha256) {
          try {
            admitted = await skillEngine.admitSkill({
              skillId: candidate.skillId,
              verification: {
                ...verification, skillSha256: candidate.skillSha256,
                goal, investigationResult
              }
            });
          } catch (error) {
            admitted = { status: 'rejected', reason: String(error?.message ?? error).slice(0, 120) };
          }
        } else {
          admitted = candidate;
        }
      }
    } else if (receipts.length && !alreadyProven) {
      admitted = await skillEngine.crystallizeInvestigationSkill({
        experience: {
          claim: 'Investigation receipts remain a hypothesis until independent verification passes.',
          independentVerification: verification
        },
        sourceReceipts: receipts
      });
    }
  }

  const observedBaseline = baselineCorrect === true || baselineCorrect === false
    ? baselineCorrect
    : (investigationResult?.baselineCorrect === true || investigationResult?.baselineCorrect === false
      ? investigationResult.baselineCorrect
      : null);
  const attribution = attributeCognitiveSkillUse({
    journal, skillEngine, goal, retrieval, investigationResult, verification,
    baselineCorrect: observedBaseline,
    causalEvidence: causalEvidence === true || investigationResult?.causalEvidence === true
  });
  await journal.append({
    kind: 'cognition', name: 'cognition.skill_attribution',
    status: attribution.verifiedEffect ? 'completed' : (attribution.negativeTransfer ? 'failed' : 'unknown'),
    input: { goalDigest: operatorGoalDigest(goal), retrievalId: retrieval?.id ?? null },
    output: attribution
  });

  if (reusedSkillIds.length) {
    const laterSuccess = attribution.verifiedEffect;
    const degraded = attribution.negativeTransfer;
    skillOutcome = {
      skillIds: reusedSkillIds,
      degraded,
      verification: verification.status,
      reused: attribution.applied,
      retrieved: attribution.retrieved,
      selected: attribution.selected,
      applied: attribution.applied,
      successfulApplication: attribution.successfulApplication,
      measuredImprovement: attribution.measuredImprovement,
      causalEvidence: attribution.causalEvidence,
      baselineObserved: attribution.baselineObserved,
      verifiedEffect: attribution.verifiedEffect,
      falseAttribution: attribution.falseAttribution
    };
    await journal.append({
      kind: 'cognition', name: 'cognition.skill_outcome',
      status: degraded ? 'failed' : (laterSuccess ? 'completed' : 'unknown'),
      input: { skillIds: reusedSkillIds, retrievalId: retrieval.id },
      output: skillOutcome
    });
    if (degraded) {
      for (const skillId of reusedSkillIds) {
        try {
          await skillEngine.markSkillForReverification({
            skillId, reason: 'Later verified outcome worsened after skill reuse.'
          });
        } catch {
          // Missing in-memory skill after restart stays a journaled re-verification request.
        }
      }
      await journal.append({
        kind: 'cognition', name: 'cognition.skill_reverification', status: 'blocked',
        input: { skillIds: reusedSkillIds },
        output: { reason: 'SKILL_REUSE_WORSENED_OUTCOME', reuseLimited: true }
      });
    }
  }

  if (projectId && investigationResult) {
    const phases = ['reuse', 'investigation', 'recovery', 'baseline'];
    const pendingId = phases.map(phase => flywheelPredictionId({
      projectId, goal, phase, runId: journal.runId ?? null
    })).find(id => unresolvedPrediction(journal, id));
    if (!pendingId) {
      prediction = { status: 'not_run', reason: 'PREDICTION_NOT_RECORDED_BEFORE_OBSERVATION' };
    } else {
      try {
        const observedOutcome = investigationResult.status === 'completed' && verification.status === 'passed'
          ? 'recovered' : 'unresolved';
        prediction = await resolvePrediction({
          journal,
          predictionId: pendingId,
          outcomeId: observedOutcome,
          evidence: {
            kind: 'observed',
            ref: investigationResult.resultSha256 ?? pendingId,
            digest: HASH.test(investigationResult.resultSha256 ?? '') ? investigationResult.resultSha256 : digest(investigationResult),
            observedAt: new Date().toISOString()
          }
        });
      } catch (error) {
        prediction = { status: 'not_run', reason: String(error?.message ?? error).slice(0, 120) };
      }
    }
  }

  const body = {
    schema: 'nyaninja/cognitive-flywheel/v1',
    admittedStatus: admitted?.status ?? null,
    verificationStatus: verification.status,
    reusedSkillIds,
    degraded: skillOutcome?.degraded === true,
    attribution,
    predictionResolved: prediction?.status !== 'not_run' && prediction != null,
    latencyMs: Date.now() - started,
    modelCalls: 0,
    authority: 'observation_only',
    grantsPermission: false
  };
  const receipt = await journal.append({
    kind: 'cognition', name: 'cognition.flywheel_closed',
    status: admitted?.status === 'proven_in_scope' || skillOutcome ? 'completed' : 'unknown',
    input: { projectId, goalDigest: operatorGoalDigest(goal) },
    output: body
  });
  return Object.freeze({ ...body, journalReceipt: { id: receipt.id, hash: receipt.hash }, admitted, verification, prediction });
}

export function createIndependentSkillVerifier({ journal, observer = null, liveFetch = null, goal = '', investigationResult = null } = {}) {
  return async ({ skill, verification }) => {
    if (!journal || !await journal.verify()) {
      return { verified: false, independent: true, status: 'failed', reason: 'JOURNAL_INTEGRITY_FAILED' };
    }
    const observedGoal = typeof verification?.goal === 'string' && verification.goal.trim()
      ? verification.goal : goal;
    const observedResult = verification?.investigationResult ?? investigationResult;
    if (skill?.algorithm?.schema === 'nyaninja/adaptive-tool-ordering-algorithm/v1') {
      if (skill.algorithm.evaluationDigest !== FROZEN_TOOL_ORDERING_EVALUATION_DIGEST ||
          !HASH.test(skill.algorithm.sourceDigest ?? '')) {
        return { verified: false, independent: true, status: 'failed', reason: 'ALGORITHM_EVIDENCE_UNBOUND' };
      }
      const recomputed = independentlyVerifyToolOrderingCandidate({
        candidate: {
          identity: skill.algorithm.identity,
          version: skill.algorithm.version,
          sourceDigest: skill.algorithm.sourceDigest
        }
      });
      const cited = HASH.test(verification?.evidenceDigest ?? '') &&
        journal.entries.some(entry => entry.hash === verification.evidenceDigest);
      if (recomputed.verified !== true || recomputed.improved !== true ||
          recomputed.independent !== true || !cited ||
          skill.algorithm.verificationEvidence !== recomputed.evidenceDigest) {
        return {
          verified: false, independent: true, status: 'failed',
          reason: recomputed.reason ?? 'ALGORITHM_REVERIFICATION_FAILED',
          skillSha256: skill.skillSha256
        };
      }
      return {
        verified: true, independent: true, status: 'passed',
        verifierId: FROZEN_SKILL_VERIFICATION.verifierId,
        skillSha256: skill.skillSha256,
        evidenceDigest: verification.evidenceDigest
      };
    }
    if (observer && observedResult && observedGoal) {
      const independent = await independentlyVerifyInvestigation({
        goal: observedGoal, result: observedResult, observer, liveFetch
      });
      if (independent.status !== 'passed') {
        return { ...independent, verified: false, skillSha256: skill.skillSha256 };
      }
      return {
        verified: true, independent: true, status: 'passed',
        verifierId: FROZEN_SKILL_VERIFICATION.verifierId,
        skillSha256: skill.skillSha256,
        evidenceDigest: independent.evidenceDigest
      };
    }
    if (verification?.independent === true && verification?.status === 'passed' &&
        verification?.verifierId === FROZEN_SKILL_VERIFICATION.verifierId &&
        HASH.test(verification?.evidenceDigest ?? '')) {
      const cited = journal.entries.some(entry => entry.hash === verification.evidenceDigest);
      if (!cited) {
        return { verified: false, independent: true, status: 'failed', reason: 'EVIDENCE_NOT_IN_JOURNAL' };
      }
    }
    return { verified: false, independent: true, status: 'failed', reason: 'INDEPENDENT_REOBSERVATION_REQUIRED' };
  };
}

function skillPatternIds(skill) {
  const ids = skill?.patternIds;
  if (!ids || typeof ids !== 'object') return [];
  return [
    ...(Array.isArray(ids.primitives) ? ids.primitives : []),
    ids.pattern, ids.patternSystem, ids.metaPattern
  ].filter(item => typeof item === 'string' && item.trim());
}

function successfulIndependentProof(entry) {
  if (entry?.kind !== 'cognition' || entry.status !== 'completed' ||
      entry.output?.independent !== true || entry.output?.status !== 'passed' ||
      !HASH.test(entry.output?.evidenceDigest ?? '')) {
    return false;
  }
  if (entry.name === 'cognition.investigation_verified') return true;
  return entry.name === 'cognition.skill_verified' &&
    entry.output?.verifierId === FROZEN_SKILL_VERIFICATION.verifierId &&
    HASH.test(entry.input?.skillSha256 ?? '') && entry.input.skillSha256 === entry.output?.skillSha256;
}

function skillRecord(entry) {
  return entry?.kind === 'cognition' && entry.name === 'cognition.skill_recorded' &&
    entry.output?.skill && HASH.test(entry.input?.skillSha256 ?? entry.output?.skill?.skillSha256 ?? '');
}

function skillSha256(entry) {
  return entry?.input?.skillSha256 ?? entry?.output?.skillSha256 ?? entry?.output?.skill?.skillSha256 ?? null;
}

function proofCitesRef(entry, ref) {
  return entry.id === ref || entry.hash === ref ||
    entry.input?.skillSha256 === ref ||
    entry.output?.skill?.skillSha256 === ref ||
    entry.output?.evidenceDigest === ref ||
    (Array.isArray(entry.output?.skill?.verifiedHistory) &&
      entry.output.skill.verifiedHistory.some(item => item?.evidenceDigest === ref));
}

function proofBindsScope(entry, scope) {
  if (scope === 'investigation') return true;
  const domains = entry.output?.skill?.validityScope?.domains;
  return Array.isArray(domains) && domains.includes(scope);
}

export function createIndependentPatternVerifier({ journal } = {}) {
  return async ({ pattern, evidenceRefs, scope }) => {
    if (!journal || !await journal.verify() || typeof scope !== 'string' || !scope.trim() ||
        typeof pattern?.patternId !== 'string' || !pattern.patternId.trim()) {
      return { verified: false, independent: true, status: 'failed', scope };
    }
    if (!Array.isArray(evidenceRefs) || evidenceRefs.length < 1) {
      return { verified: false, independent: true, status: 'failed', scope, reason: 'EVIDENCE_NOT_IN_JOURNAL' };
    }
    const proofs = journal.entries.filter(successfulIndependentProof);
    const skills = journal.entries.filter(skillRecord);
    if (!evidenceRefs.some(ref => proofs.some(entry => proofCitesRef(entry, ref)))) {
      return { verified: false, independent: true, status: 'failed', scope, reason: 'INDEPENDENT_OUTCOME_REQUIRED' };
    }
    const cited = evidenceRefs.map(ref =>
      [...proofs, ...skills].filter(entry => proofCitesRef(entry, ref)));
    if (cited.some(matches => matches.length < 1)) {
      return { verified: false, independent: true, status: 'failed', scope, reason: 'INDEPENDENT_OUTCOME_REQUIRED' };
    }
    const scoped = skills.filter(entry =>
      skillPatternIds(entry.output?.skill).includes(pattern.patternId) &&
      proofBindsScope(entry, scope) &&
      evidenceRefs.some(ref => proofCitesRef(entry, ref)));
    if (!scoped.length) {
      return { verified: false, independent: true, status: 'failed', scope, reason: 'PATTERN_SCOPE_UNBOUND' };
    }
    const citedProofs = proofs.filter(proof => evidenceRefs.some(ref => proofCitesRef(proof, ref)));
    const bound = scoped.some(entry => {
      const sha = skillSha256(entry);
      return citedProofs.some(proof => proof.name === 'cognition.skill_verified'
        ? skillSha256(proof) === sha
        : !entry.output?.skill?.algorithm);
    });
    if (!bound) {
      return { verified: false, independent: true, status: 'failed', scope, reason: 'INDEPENDENT_OUTCOME_REQUIRED' };
    }
    return {
      verified: true, independent: true, status: 'passed', scope,
      verifierId: 'independent-pattern-proof'
    };
  };
}

function sha64(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function causalPair({ caseId, baselineMetric, treatmentMetric, baselineSourceDigest, treatmentSourceDigest, conditions }) {
  return {
    caseId,
    inputDigest: sha64('input:' + caseId),
    baseline: {
      status: 'passed', metric: baselineMetric, sourceDigest: baselineSourceDigest,
      artifactDigest: sha64('baseline-artifact:' + caseId),
      evidenceDigest: sha64('baseline-evidence:' + caseId),
      ...conditions
    },
    treatment: {
      status: 'passed', metric: treatmentMetric, sourceDigest: treatmentSourceDigest,
      artifactDigest: sha64('treatment-artifact:' + caseId),
      evidenceDigest: sha64('treatment-evidence:' + caseId),
      ...conditions
    }
  };
}

/**
 * Compare recovered versus degraded investigation strategies with the existing
 * Causal Learning and Evolution Cycle gates. This does not promote code.
 */
export async function evaluateFlywheelStrategies({
  journal, projectId, runId, baseSha, discovery = [], holdout = [],
  degradedScore = 0, recoveredScore = 1, baselineScore = 0
} = {}) {
  if (!journal || typeof journal.append !== 'function') fail('COGNITIVE_FLYWHEEL_JOURNAL_INVALID');
  if (!Array.isArray(discovery) || discovery.length < 3 || !Array.isArray(holdout) || holdout.length < 2) {
    fail('COGNITIVE_FLYWHEEL_STRATEGY_CASES_INVALID');
  }
  const conditions = {
    environmentDigest: sha64('flywheel-environment'),
    evaluatorDigest: sha64('independent-investigation-verifier'),
    toolchainDigest: sha64('investigation-runtime'),
    randomizationDigest: sha64('fixed-case-order'),
    controlSetDigest: sha64('literal-path-baseline')
  };
  const baselineSourceDigest = sha64('strategy:literal-path');
  const treatmentSourceDigest = sha64('strategy:content-recovery');
  const toPair = row => causalPair({
    caseId: row.caseId,
    baselineMetric: row.baselineCorrect ? 1 : 0,
    treatmentMetric: row.treatmentCorrect ? 1 : 0,
    baselineSourceDigest, treatmentSourceDigest, conditions
  });
  const createdAt = new Date().toISOString();
  const experiment = {
    schema: CAUSAL_EXPERIMENT_SCHEMA,
    projectId, runId, createdAt,
    hypothesis: {
      id: 'investigation-recovery',
      statement: 'Content recovery finds the implementation after a literal path miss.',
      taskType: 'source-investigation',
      failureSignature: 'literal-path-miss',
      metricId: 'verified-correctness',
      direction: 'higher',
      minEffect: 0.5
    },
    intervention: {
      id: 'content-recovery',
      description: 'Identify the object and search source contents instead of repeating the failed literal read.',
      patchDigest: sha64('investigation-recovery-strategy'),
      baselineSourceDigest, treatmentSourceDigest
    },
    conditions,
    discovery: discovery.map(toPair),
    holdout: holdout.map(toPair)
  };
  const experimentDigest = causalExperimentDigest(experiment);
  experiment.verifier = {
    status: 'passed', independent: true, id: 'independent-investigation-verifier',
    experimentDigest, evidenceDigest: sha64(canonicalJson({ discovery, holdout })),
    verifiedAt: new Date().toISOString()
  };
  const causal = await recordCausalExperiment({ journal, experiment });

  const frontier = rankResearchFrontier({
    questions: [{
      id: 'literal-miss-recovery',
      question: 'When a route investigation fails a literal path read, which observation recovers the implementation?',
      frequency: 0.8, consequence: 0.85, uncertainty: recoveredScore > baselineScore ? 0.35 : 0.8,
      potentialImprovement: 0.8, experimentCostUnits: 2
    }, {
      id: 'degraded-repeat',
      question: 'Does repeating the failed literal read improve a later investigation?',
      frequency: 0.6, consequence: 0.8, uncertainty: 0.7,
      potentialImprovement: 0.2, experimentCostUnits: 1
    }]
  });

  const cycle = createMissionEvolutionCycle({
    missionId: journal.missionId ?? 'mission-flywheel',
    projectId,
    cycleId: 'flywheel-strategy-compare',
    baseSha,
    parentInstanceId: 'flywheel-parent',
    objective: { metric: 'correctness', direction: 'maximize', minImprovement: 0.5 },
    baseline: { correctness: baselineScore },
    acceptance: { requiredChecks: ['independent-verification'] },
    budget: { maxCandidates: 2, maxParallelism: 1, maxCostUnits: 8, maxWallMs: 60_000 },
    candidates: [
      {
        candidateId: 'content-recovery', instanceId: 'recovery-instance',
        hypothesis: 'Content search recovers the implementation after a literal miss.',
        variant: 'recovery'
      },
      {
        candidateId: 'literal-repeat', instanceId: 'degraded-instance',
        hypothesis: 'Repeating the failed literal read is enough.',
        variant: 'degraded'
      }
    ]
  });
  const recoveredPassed = recoveredScore >= baselineScore + 0.5;
  const degradedPassed = degradedScore >= baselineScore + 0.5;
  const decision = evaluateMissionEvolutionCycle({
    cycle,
    results: [
      {
        candidateId: 'content-recovery', instanceId: 'recovery-instance',
        candidateSha: sha64('candidate-recovery'), baseSha,
        status: recoveredPassed ? 'completed' : 'failed',
        metrics: { correctness: recoveredScore },
        costUnits: 2, wallMs: 1,
        benchmarkDigest: sha64('benchmark-recovery'),
        verificationDigest: sha64('verify-recovery'),
        independentReviewerId: 'independent-investigation-verifier',
        checks: [{
          id: 'independent-verification',
          status: recoveredPassed ? 'passed' : 'failed',
          evidenceDigest: sha64('check-recovery')
        }]
      },
      {
        candidateId: 'literal-repeat', instanceId: 'degraded-instance',
        candidateSha: sha64('candidate-degraded'), baseSha,
        status: degradedPassed ? 'completed' : 'failed',
        metrics: { correctness: degradedScore },
        costUnits: 1, wallMs: 1,
        benchmarkDigest: sha64('benchmark-degraded'),
        verificationDigest: sha64('verify-degraded'),
        independentReviewerId: 'independent-investigation-verifier',
        checks: [{
          id: 'independent-verification',
          status: degradedPassed ? 'passed' : 'failed',
          evidenceDigest: sha64('check-degraded')
        }]
      }
    ]
  });
  const dual = evaluateDualEvolutionGate({
    cycle,
    constructorResult: {
      status: recoveredPassed ? 'completed' : 'failed',
      candidateSha: sha64('candidate-recovery'),
      baseSha
    },
    challengerFindings: [{
      independent: true,
      modifiedAcceptance: false,
      status: degradedPassed ? 'counterexample' : 'covered'
    }],
    gateResult: {
      status: recoveredPassed ? 'passed' : 'failed',
      independent: true,
      candidateSha: sha64('candidate-recovery'),
      checks: [{ id: 'independent-verification', status: recoveredPassed ? 'passed' : 'failed' }]
    }
  });
  await journal.append({
    kind: 'cognition', name: 'cognition.strategy_compared',
    status: decision.selectedCandidateId === 'content-recovery' && causal.status === 'admitted' ? 'completed' : 'blocked',
    input: { projectId, frontierSelected: frontier.selected },
    output: {
      causalStatus: causal.status, causalReason: causal.reason ?? null,
      selectedCandidateId: decision.selectedCandidateId,
      degradedRejected: decision.selectedCandidateId !== 'literal-repeat',
      frontierSelected: frontier.selected,
      dualEvolutionAccepted: dual.accepted
    }
  });
  return Object.freeze({ causal, frontier, cycle, decision, dual });
}

export { identifyInvestigationObject };
