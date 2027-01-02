/**
 * First verified Adaptive Tool Ordering learning cycle.
 * Reuses Laboratory evolution, Mission scheduler, Independent Verifier,
 * Capability Evolution comparison, Cognitive Skill Engine and Project Memory.
 * Does not promote production ranking globally.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { compareCapabilityVersions } from './capability-evolution.mjs';
import { runLaboratoryEvolution } from './laboratory-evolution.mjs';
import {
  ADAPTIVE_TOOL_ORDERING_SOURCE_DIGEST,
  FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
  INDEPENDENT_VERIFIER_ID
} from './adaptive-tool-ordering-contract.mjs';
import {
  TOOL_ORDERING_CANDIDATES,
  candidateAlgorithmRecord
} from './adaptive-tool-ordering.mjs';
import {
  compareVerifiedCandidates,
  independentlyVerifyToolOrderingCandidate,
  measureBaselineOrdering
} from './adaptive-tool-ordering-verifier.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export async function sourceDigestForToolOrdering() {
  return ADAPTIVE_TOOL_ORDERING_SOURCE_DIGEST;
}

export async function runAdaptiveToolOrderingCycle({
  runtime,
  projectId = 'project-tool-ordering',
  missionId = 'mission-tool-ordering',
  cycleId = 'tool-ordering-1',
  baseSha = 'd4785c28bba068f009daa6cb14254756adcc0b93',
  persist = true, signal = null, getConcurrencyBudget = null
} = {}) {
  if (!runtime?.cognitiveSkillEngine || !runtime?.journal || !runtime?.patternEngine) {
    throw new Error('TOOL_ORDERING_RUNTIME_REQUIRED');
  }
  const sourceDigest = await sourceDigestForToolOrdering();
  const baseline = measureBaselineOrdering();
  await runtime.journal.append({
    kind: 'cognition',
    name: 'tool_ordering.baseline_measured',
    status: 'completed',
    input: { evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST },
    output: {
      train: baseline.train.summary,
      holdout: baseline.holdout.summary,
      synthetic: true,
      productionMeasurement: false
    }
  });

  const measurements = new Map();
  const laboratory = await runLaboratoryEvolution({
    signal, getConcurrencyBudget,
    // Only the pinned, in-memory benchmark is authorized in this adapter.
    authorizeTask: async ({ task }) => {
      const allowed = task.id === 'evaluate_generation'
        ? task.capability.id === 'evolution.evaluate'
        : task.capability.id === 'evolution.candidate' && TOOL_ORDERING_CANDIDATES.some(item =>
          item.identity.replaceAll('.', '-') === task.context.evolution.candidateId);
      return { allowed, approved: allowed };
    },
    missionId,
    projectId,
    cycleId,
    baseSha,
    baselineFiles: [{ path: 'src/core/mission-tool-focus.mjs', content: 'export const baseline = "rankMissionTools";\n' }],
    parentWorldId: digest({ projectId, baseline: 'rankMissionTools' }),
    sourceRevision: 'adaptive-tool-ordering-1',
    environmentGenomeDigest: digest({ laboratory: 'adaptive-tool-ordering' }),
    expectedBenefit: 6,
    budget: { maxCandidates: 3, maxParallelism: 1, maxCostUnits: 8, maxWallMs: 60_000 },
    candidates: TOOL_ORDERING_CANDIDATES.map(candidate => ({
      candidateId: candidate.identity.replaceAll('.', '-'),
      instanceId: candidate.identity.replaceAll('.', '-') + '-instance',
      hypothesis: candidate.hypothesis,
      variant: candidate.identity.split('.').at(-1),
      files: [{
        path: 'algorithm.json',
        content: canonicalJson({ identity: candidate.identity, version: candidate.version, sourceDigest }) + '\n'
      }]
    })),
    evaluateWorld: async ({ candidate }) => {
      const identity = candidate.candidateId.replaceAll('-', '.').replace('adaptive.tool.ordering', 'adaptive-tool-ordering');
      const match = TOOL_ORDERING_CANDIDATES.find(item => item.identity.replaceAll('.', '-') === candidate.candidateId);
      const verification = independentlyVerifyToolOrderingCandidate({
        candidate: { ...(match ?? { identity, version: '1.0.0' }), sourceDigest }
      });
      measurements.set(candidate.candidateId, verification);
      return {
        status: verification.verified && verification.improved ? 'passed' : 'failed',
        independent: true,
        evaluatorId: INDEPENDENT_VERIFIER_ID,
        score: verification.evidence?.train?.correctness,
        wallMs: 1
      };
    }
  });

  const skip = reason => Object.freeze({ status: 'not_run', reason, baseline, laboratory,
    admitted: null, productionPromoted: false, modelCalls: 0 });
  if (laboratory.schedulerStatus !== 'completed' || !laboratory.decision || signal?.aborted) {
    return skip(laboratory.reason ?? 'LABORATORY_INCOMPLETE');
  }
  const verifications = TOOL_ORDERING_CANDIDATES.map(candidate => measurements.get(candidate.identity.replaceAll('.', '-')));
  if (verifications.some(item => !item)) return skip('LABORATORY_MEASUREMENT_MISSING');
  const comparison = compareVerifiedCandidates(verifications);
  const selectedId = comparison.selected?.evidence?.candidateIdentity?.replaceAll('.', '-') ?? null;
  if (selectedId !== laboratory.decision.selectedCandidateId) return skip('LABORATORY_SELECTION_MISMATCH');
  await runtime.journal.append({
    kind: 'cognition',
    name: 'tool_ordering.independent_verification',
    status: comparison.selected ? 'completed' : 'unknown',
    input: { evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST },
    output: {
      laboratoryStatus: laboratory.status,
      decisionDigest: laboratory.decision.decisionDigest,
      productionPromoted: laboratory.productionPromoted === true,
      selected: comparison.selected?.evidence?.candidateIdentity ?? null,
      noImprovement: comparison.noImprovement,
      verifications: verifications.map(item => ({
        identity: item.evidence?.candidateIdentity ?? null,
        status: item.status,
        improved: item.improved === true,
        reason: item.reason,
        evidenceDigest: item.evidenceDigest
      }))
    }
  });

  if (signal?.aborted) return skip('EXPERIMENT_CANCELLED');
  if (!comparison.selected) {
    return Object.freeze({
      status: 'no_improvement',
      baseline,
      laboratory,
      verifications,
      comparison,
      admitted: null,
      productionPromoted: false,
      modelCalls: 0
    });
  }

  const selectedCandidate = TOOL_ORDERING_CANDIDATES.find(item =>
    item.identity === comparison.selected.evidence.candidateIdentity);
  const algorithm = candidateAlgorithmRecord(selectedCandidate, {
    sourceDigest,
    evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST,
    benchmarkEvidence: comparison.selected.evidenceDigest,
    verificationEvidence: comparison.selected.evidenceDigest,
    lifecycle: 'verified'
  });
  const versionComparison = compareCapabilityVersions({
    baseline: {
      identity: 'rankMissionTools',
      correctness: baseline.train.summary.correctness === 1 && baseline.holdout.summary.correctness === 1,
      generalization: baseline.holdout.summary.correctness === 1,
      runtimeMs: 1,
      modelCalls: 0,
      toolCalls: baseline.train.summary.repeatedOperations + 1,
      settledCost: baseline.train.summary.resourceCost,
      failureRate: 1 - baseline.train.summary.correctness,
      resourceUsage: baseline.train.summary.resourceCost,
      independentVerification: true
    },
    candidate: {
      identity: algorithm.identity,
      correctness: true,
      generalization: true,
      runtimeMs: 1,
      modelCalls: 0,
      toolCalls: comparison.selected.evidence.train.repeatedOperations,
      settledCost: comparison.selected.evidence.train.resourceCost,
      failureRate: 0,
      resourceUsage: comparison.selected.evidence.train.resourceCost,
      independentVerification: true
    }
  });

  const observation = await runtime.journal.append({
    kind: 'tool',
    name: 'laboratory_verify',
    status: 'ok',
    input: { cycleId, evaluationDigest: FROZEN_TOOL_ORDERING_EVALUATION_DIGEST },
    output: {
      status: 'ok',
      independent: true,
      evidenceDigest: comparison.selected.evidenceDigest,
      algorithmIdentity: algorithm.identity
    }
  });

  if (signal?.aborted) return skip('EXPERIMENT_CANCELLED');
  const skillEngine = runtime.cognitiveSkillEngine;
  const candidateSkill = await skillEngine.crystallizeAlgorithmSkill({
    skillId: 'skill-adaptive-tool-ordering',
    algorithm,
    sourceReceipts: [{ id: observation.id, hash: observation.hash }],
    verification: comparison.selected
  });
  if (signal?.aborted) return skip('EXPERIMENT_CANCELLED');
  const admitted = persist
    ? await skillEngine.admitSkill({
      signal,
      skillId: candidateSkill.skillId,
      verification: {
        independent: true,
        status: 'passed',
        verified: true,
        verifierId: 'independent-investigation-verifier',
        skillSha256: candidateSkill.skillSha256,
        evidenceDigest: observation.hash,
        goal: 'Adaptive tool ordering laboratory verification'
      }
    })
    : candidateSkill;
  if (!admitted) return skip(signal?.aborted ? 'EXPERIMENT_CANCELLED' : 'SKILL_ADMISSION_INCOMPLETE');

  return Object.freeze({
    status: persist ? 'admitted' : 'candidate',
    baseline,
    laboratory,
    verifications,
    comparison,
    versionComparison,
    algorithm,
    skill: admitted,
    productionPromoted: false,
    isolatedActivationRequired: true,
    modelCalls: 0
  });
}
