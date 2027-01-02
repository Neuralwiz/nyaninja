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
  evaluateWorld = null, authorizeTask = null, signal = null, getConcurrencyBudget = null
} = {}) {
  if (!Array.isArray(baselineFiles) || baselineFiles.length < 1) fail('LABORATORY_EVOLUTION_BASELINE_INVALID');
  if (!Array.isArray(candidates) || candidates.length < 2) fail('LABORATORY_EVOLUTION_CANDIDATES_INVALID');
  const incomplete = (reason, schedulerStatus = 'not_run') => Object.freeze({
    schema: LABORATORY_EVOLUTION_SCHEMA, status: 'not_run', reason, schedulerStatus,
    productionPromoted: false
  });
  if (typeof evaluateWorld !== 'function') return incomplete('INDEPENDENT_EVALUATOR_REQUIRED');
  if (typeof authorizeTask !== 'function') return incomplete('TASK_AUTHORIZATION_REQUIRED');
  const started = performance.now();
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

  const indexFor = task => candidates.findIndex(candidate =>
    candidate.candidateId === task.context.evolution.candidateId &&
    candidate.instanceId === task.context.evolution.instanceId);
  const evaluateCandidate = async (index, taskSignal) => {
    const candidate = candidates[index];
    const world = worlds[index];
    const tree = inspectCandidateTree({ files: candidate.files, claimedDigest: world.treeDigest });
    if (tree.status !== 'passed') fail('LABORATORY_EVOLUTION_TREE_INVALID');
    const before = performance.now();
    const evaluation = await evaluateWorld({ candidate: structuredClone(candidate), world: structuredClone(world), signal: taskSignal, baselineDigest, constructorId: 'NyaNinjaExecutionAgent' });
    if (typeof evaluation?.evaluatorId !== 'string' || !evaluation.evaluatorId.trim() ||
        evaluation.evaluatorId === 'NyaNinjaExecutionAgent' || evaluation?.independent !== true) {
      fail('LABORATORY_EVOLUTION_EVALUATOR_NOT_INDEPENDENT');
    }
    const passed = tree.status === 'passed' && evaluation.status === 'passed';
    if (passed && (!Number.isFinite(evaluation.score) || evaluation.score < 0 || evaluation.score > 1)) {
      fail('LABORATORY_EVOLUTION_SCORE_INVALID');
    }
    const verificationDigest = digest({ worldId: world.worldId, baselineDigest, evaluatorId: evaluation.evaluatorId,
      candidateId: candidate.candidateId, passed, score: passed ? evaluation.score : null });
    return {
      candidateId: candidate.candidateId,
      instanceId: candidate.instanceId,
      candidateSha: sha256(world.treeDigest).slice(0, 40),
      baseSha,
      status: passed ? 'completed' : 'failed',
      metrics: { correctness: passed ? evaluation.score : 0 },
      costUnits: 2,
      wallMs: Math.max(1, Math.ceil(performance.now() - before)),
      benchmarkDigest: digest({ baselineDigest, treeDigest: world.treeDigest }),
      verificationDigest,
      independentReviewerId: evaluation.evaluatorId,
      checks: [{
        id: 'independent-verification',
        status: passed ? 'passed' : 'failed',
        evidenceDigest: verificationDigest
      }]
    };
  };

  const remaining = Math.floor(cycle.budget.maxWallMs - (performance.now() - started));
  if (remaining < 1) return incomplete('WALL_BUDGET_EXHAUSTED');
  const decide = (task, dependencies) => evaluateMissionEvolutionCycle({
    cycle, results: task.dependsOn.map(id => dependencies[id].result.report)
  });
  const scheduled = await runMissionTaskGraph({
    compiledPlan: taskPlan.plan, store: createMemoryMissionTaskStore(), signal, authorizeTask,
    maxRunMs: remaining, taskTimeoutMs: Math.min(remaining, 900000),
    getConcurrencyBudget: getConcurrencyBudget ?? (() => 1),
    executeTask: async ({ task, dependencyResults, signal: taskSignal }) => task.id === 'evaluate_generation'
      ? { decision: decide(task, dependencyResults) }
      : { report: await evaluateCandidate(indexFor(task), taskSignal) },
    verifyTask: async ({ task, result, resultDigest, dependencyResults }) => {
      // Validate the handoff separately from the behavioral evaluator.
      const valid = task.id === 'evaluate_generation'
        ? digest(result.decision) === digest(decide(task, dependencyResults))
        : result.report?.candidateId === task.context.evolution.candidateId &&
          result.report?.instanceId === task.context.evolution.instanceId &&
          result.report?.benchmarkDigest === digest({ baselineDigest, treeDigest: worlds[indexFor(task)].treeDigest });
      return { status: valid ? 'passed' : 'failed', resultDigest, independent: false };
    }
  });
  const decision = scheduled.taskStates?.evaluate_generation?.result?.decision;
  if (scheduled.status !== 'completed' || !decision || signal?.aborted) {
    return incomplete(scheduled.reason ?? 'EXPERIMENT_DAG_INCOMPLETE', scheduled.status);
  }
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
