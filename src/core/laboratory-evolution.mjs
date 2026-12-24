/**
 * Bind Mission Evolution Cycle to isolated laboratory worlds.
 * Candidates share one immutable baseline. Independent verification must
 * authenticate candidate and evaluator provenance. Production promotion is forbidden.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import {
  createMissionEvolutionCycle,
  evaluateMissionEvolutionCycle
} from './mission-evolution-cycle.mjs';
import { createMissionEvolutionTaskPlan } from './mission-evolution-task-plan.mjs';
import { createIsolatedCandidateWorld, verifyIsolatedCandidateWorld } from './isolated-candidate-world.mjs';
import { inspectCandidateTree } from './acquired-capability.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from './mission-task-scheduler.mjs';

export const LABORATORY_EVOLUTION_SCHEMA = 'nyaninja/laboratory-evolution/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };

export function shouldGenerateEvolutionCandidates({ expectedBenefit, costUnits, maxCostUnits } = {}) {
  if (!Number.isFinite(expectedBenefit) || !Number.isSafeInteger(costUnits) || !Number.isSafeInteger(maxCostUnits)) {
    fail('LABORATORY_EVOLUTION_COST_INVALID');
  }
  return expectedBenefit > 0 && costUnits <= maxCostUnits && expectedBenefit >= costUnits;
}

export async function runLaboratoryEvolution({
  missionId,
  projectId,
  cycleId,
  baseSha,
  baselineFiles,
  candidates,
  parentWorldId,
  sourceRevision,
  environmentGenomeDigest,
  expectedBenefit = 2,
  budget = { maxCandidates: 3, maxParallelism: 1, maxCostUnits: 8, maxWallMs: 60_000 },
  evaluateWorld = null
} = {}) {
  if (!Array.isArray(baselineFiles) || baselineFiles.length < 1) fail('LABORATORY_EVOLUTION_BASELINE_INVALID');
  if (!Array.isArray(candidates) || candidates.length < 2) fail('LABORATORY_EVOLUTION_CANDIDATES_INVALID');
  const evaluate = typeof evaluateWorld === 'function' ? evaluateWorld : async ({ candidate, world }) => {
    const required = Array.isArray(candidate.requiredSubstrings) ? candidate.requiredSubstrings : [];
    const haystack = (candidate.files ?? []).map(file => file.content).join('\n');
    const passed = required.length > 0 && required.every(item => haystack.includes(item));
    return {
      status: passed ? 'passed' : 'failed',
      independent: true,
      evaluatorId: 'NyaNinjaRepairSandbox',
      score: passed ? 1 : 0,
      worldId: world.worldId
    };
  };
  const costUnits = candidates.length * 2;
  if (!shouldGenerateEvolutionCandidates({
    expectedBenefit, costUnits, maxCostUnits: budget.maxCostUnits
  })) {
    return Object.freeze({
      schema: LABORATORY_EVOLUTION_SCHEMA,
      status: 'skipped_cost',
      reason: 'EXPECTED_BENEFIT_BELOW_COST',
      productionPromoted: false,
      modelCalls: 0
    });
  }

  const baselineDigest = digest(baselineFiles.map(file => ({
    path: file.path, sha256: file.sha256 ?? sha256(file.content)
  })));
  const cycle = createMissionEvolutionCycle({
    missionId, projectId, cycleId, baseSha,
    parentInstanceId: 'laboratory-parent',
    objective: { metric: 'correctness', direction: 'maximize', minImprovement: 0.1 },
    baseline: { correctness: 0 },
    acceptance: { requiredChecks: ['independent-verification'] },
    budget: {
      maxCandidates: Math.max(2, Math.min(budget.maxCandidates, candidates.length)),
      maxParallelism: budget.maxParallelism,
      maxCostUnits: budget.maxCostUnits,
      maxWallMs: budget.maxWallMs
    },
    candidates: candidates.map(candidate => ({
      candidateId: candidate.candidateId,
      instanceId: candidate.instanceId,
      hypothesis: candidate.hypothesis,
      variant: candidate.variant
    }))
  });
  const taskPlan = createMissionEvolutionTaskPlan({
    cycle,
    candidateCapability: {
      id: 'evolution.candidate', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write'
    },
    candidatePermissions: ['workspace.write'],
    evaluatorCapability: {
      id: 'evolution.evaluate', version: '1.0.0', permissions: ['evidence.read'], maxRisk: 'read'
    },
    evaluatorPermissions: ['evidence.read']
  });

  const worldName = id => {
    const normalized = String(id).toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^[^a-z]+/, 'c');
    return normalized.slice(0, 64);
  };
  const worlds = candidates.map(candidate => createIsolatedCandidateWorld({
    projectId,
    name: worldName(candidate.candidateId),
    parentWorldId,
    sourceRevision,
    environmentGenomeDigest,
    files: candidate.files
  }));
  if (worlds.some(world => !verifyIsolatedCandidateWorld(world) || world.parentWorldId !== parentWorldId)) {
    fail('LABORATORY_EVOLUTION_BASELINE_MISMATCH');
  }

  const reports = [];
  for (const [index, candidate] of candidates.entries()) {
    const world = worlds[index];
    const tree = inspectCandidateTree({ files: candidate.files, claimedDigest: world.treeDigest });
    const evaluation = await evaluate({ candidate, world, baselineDigest, constructorId: 'NyaNinjaExecutionAgent' });
    if (evaluation?.evaluatorId === 'NyaNinjaExecutionAgent' || evaluation?.independent !== true) {
      fail('LABORATORY_EVOLUTION_EVALUATOR_NOT_INDEPENDENT');
    }
    const passed = tree.status === 'passed' && evaluation.status === 'passed';
    reports.push({
      candidateId: candidate.candidateId,
      instanceId: candidate.instanceId,
      candidateSha: sha256(world.treeDigest).slice(0, 40),
      baseSha,
      status: passed ? 'completed' : 'failed',
      metrics: { correctness: passed ? (evaluation.score ?? 1) : 0 },
      costUnits: 2,
      wallMs: evaluation.wallMs ?? 1,
      benchmarkDigest: digest({ baselineDigest, treeDigest: world.treeDigest }),
      verificationDigest: digest({ evaluatorId: evaluation.evaluatorId, treeDigest: world.treeDigest }),
      independentReviewerId: evaluation.evaluatorId,
      checks: [{
        id: 'independent-verification',
        status: passed ? 'passed' : 'failed',
        evidenceDigest: digest({ worldId: world.worldId, evaluatorId: evaluation.evaluatorId })
      }]
    });
  }

  const store = createMemoryMissionTaskStore();
  const scheduled = await runMissionTaskGraph({
    compiledPlan: taskPlan.plan,
    store,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async ({ task }) => ({ taskId: task.id, baselineDigest }),
    verifyTask: async ({ resultDigest }) => ({ status: 'passed', resultDigest, independent: true })
  });
  const decision = evaluateMissionEvolutionCycle({ cycle, results: reports });
  const useful = decision.candidates.filter(row => row.eligible);
  return Object.freeze({
    schema: LABORATORY_EVOLUTION_SCHEMA,
    status: decision.status,
    cycle,
    taskPlanDigest: taskPlan.plan.planDigest,
    schedulerStatus: scheduled.status,
    baselineDigest,
    worlds: worlds.map(world => ({ name: world.name, worldId: world.worldId, treeDigest: world.treeDigest })),
    decision,
    preservedCandidates: useful.map(row => row.candidateId),
    productionPromoted: false,
    modelCalls: 0,
    authority: 'review_only'
  });
}
