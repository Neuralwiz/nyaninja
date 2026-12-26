/**
 * Algorithm experiment on the existing Mission scheduler, isolated worlds and package admission.
 * Discovery, verification, admission and production promotion stay separate.
 */
import { digestValue, deriveEnvironmentDigest, deriveWorldIdentity, fail } from './capability-identity.mjs';
import { createAlgorithmContract, verifyAlgorithmContract, assertAlgorithmLineage } from './algorithm-contract.mjs';
import { compareAlgorithmCandidates } from './algorithm-comparison.mjs';
import { createAlgorithmGenomeVault } from './algorithm-genome.mjs';
import { createExecutableCapabilityPackage } from './capability-package.mjs';
import { createIsolatedCandidateWorld, verifyIsolatedCandidateWorld } from './isolated-candidate-world.mjs';
import { compileMissionPlan } from './mission-task-graph.mjs';
import { createMemoryMissionTaskStore, runMissionTaskGraph } from './mission-task-scheduler.mjs';
import { createMemoryCapabilityPackageStore } from './capability-package-store.mjs';
import { executeIsolatedPackage } from './isolated-capability-runner.mjs';
import { ToolRegistry } from './tool-registry.mjs';
import {
  acquireMissionCapability, rehydrateAdmittedCapabilities
} from './capability-acquisition.mjs';
import {
  PLANT_BASELINE_SOURCE, PLANT_TWO_BONE_SOURCE, PLANT_TOPOLOGY_SOURCE, PLANT_FREEZE_CHEAT_SOURCE, plantCandidateFiles
} from './algorithm-candidates.mjs';
import {
  evaluatePlantCandidate, plantAcceptanceDigest, plantFixtures
} from './plant-algorithm-benchmark.mjs';
import { evaluateSchedulingReplay } from './scheduling-replay-benchmark.mjs';
import { planAlgorithmComposition, verifyAlgorithmComposition } from './algorithm-composition.mjs';

export const ALGORITHM_EXPERIMENT_SCHEMA = 'nyaninja/algorithm-experiment/v1';

const profiles = [{
  id: 'research', version: '1.0.0', permissions: ['workspace.read'], maxRisk: 'read'
}];

function missionPlan(missionId, projectId, candidateIds) {
  return compileMissionPlan({
    capabilityProfiles: profiles,
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId,
      projectId,
      maxParallelism: 1,
      tasks: candidateIds.map(id => ({
        id,
        goal: 'Evaluate algorithm candidate ' + id,
        capability: { id: 'research', version: '1.0.0' },
        risk: 'read',
        permissions: ['workspace.read'],
        dependsOn: [],
        context: { candidateId: id },
        resultSchema: 'nyaninja/algorithm-candidate-result/v1'
      }))
    }
  });
}

function contractFor({ algorithmId, source, status, metrics, parent = null, benchmarkDigest, holdoutDigest }) {
  return createAlgorithmContract({
    algorithmId,
    version: '1.0.0',
    sourceDigest: digestValue(source),
    parentLineage: parent ? [{
      algorithmId: parent.algorithmId,
      version: parent.version,
      contractDigest: parent.contractDigest
    }] : [],
    mutationHistory: parent ? [{
      kind: 'solver_selection',
      digest: digestValue({ algorithmId, parent: parent.contractDigest }),
      note: 'Candidate derived from the frozen plant baseline'
    }] : [],
    inputSchema: { type: 'object', required: ['endpoint'], properties: { endpoint: { type: 'string' } } },
    outputSchema: { type: 'object', required: ['solver'], properties: { solver: { type: 'string' } } },
    preconditions: ['explicit_contact_probe'],
    postconditions: ['solver_selected'],
    environment: { runtime: 'isolated_node', blender: 'existing_bridge' },
    dependencies: ['blender_bridge_plant_trial'],
    determinism: { deterministic: true, seed: 0 },
    resourceLimits: { timeoutMs: 180_000, maxMemoryBytes: 512 * 1024 * 1024 },
    benchmarkDigest,
    holdoutDigest,
    observedMetrics: metrics ?? {},
    failureDomains: ['frozen_pose', 'unsupported_chain', 'holdout_rig'],
    limitations: ['dry_run_only', 'no_production_promotion'],
    compatibility: ['plant_translate_v1', 'plant_two_bone_v1'],
    verificationStatus: status === 'verified' || status === 'admitted' ? 'passed' : 'not_run',
    recoveryPath: 'revoke_and_restore_parent',
    status,
    acceptanceDigest: plantAcceptanceDigest()
  });
}

export async function runPlantAlgorithmExperiment({
  projectId = 'project-algorithm',
  missionId = 'mission-algorithm',
  journal,
  packageStore = null,
  projectMemoryStore = null,
  skillEngine = null,
  cache = new Map(),
  includeCheat = false,
  runFixture = null
} = {}) {
  if (!journal?.append) fail('ALGORITHM_EXPERIMENT_JOURNAL_REQUIRED');
  const store = packageStore ?? createMemoryCapabilityPackageStore();
  const genome = createAlgorithmGenomeVault({
    projectMemoryStore, packageStore: store, projectId, missionId, runId: journal.runId
  });
  await genome.hydrate();
  const environmentDigest = deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: digestValue('plant-algorithm') });
  const fixtures = plantFixtures();
  const benchmarkDigest = digestValue(fixtures.filter(item => !item.holdout).map(item => item.id));
  const holdoutDigest = digestValue(fixtures.filter(item => item.holdout).map(item => item.id));
  const acceptanceDigest = plantAcceptanceDigest();

  const catalog = [
    { algorithmId: 'plant_translate_v1', source: PLANT_BASELINE_SOURCE, role: 'baseline' },
    { algorithmId: 'plant_two_bone_v1', source: PLANT_TWO_BONE_SOURCE, role: 'candidate' },
    { algorithmId: 'plant_topology_select_v1', source: PLANT_TOPOLOGY_SOURCE, role: 'candidate' }
  ];
  if (includeCheat) catalog.push({ algorithmId: 'plant_freeze_cheat', source: PLANT_FREEZE_CHEAT_SOURCE, role: 'cheat' });

  const parentWorldId = deriveWorldIdentity({ projectId, sourceRevision: 'plant-baseline', label: 'baseline' });
  const worlds = catalog.map(item => createIsolatedCandidateWorld({
    projectId,
    name: item.algorithmId.replaceAll('_', '-').slice(0, 64),
    parentWorldId,
    sourceRevision: 'plant-baseline',
    environmentGenomeDigest: environmentDigest,
    files: plantCandidateFiles(item.source)
  }));
  if (worlds.some(world => !verifyIsolatedCandidateWorld(world))) fail('ALGORITHM_WORLD_INVALID');

  const compiled = missionPlan(missionId, projectId, catalog.map((_, index) => 'cand' + index));
  const results = new Map();
  const scheduled = await runMissionTaskGraph({
    compiledPlan: compiled,
    store: createMemoryMissionTaskStore(),
    authorizeTask: async () => ({ allowed: true, approved: true }),
    executeTask: async ({ task }) => {
      const index = Number(task.id.replace('cand', ''));
      const item = catalog[index];
      const evaluated = await evaluatePlantCandidate({
        candidateId: item.algorithmId,
        files: plantCandidateFiles(item.source),
        fixtures,
        environmentDigest,
        evaluatorDigest: acceptanceDigest,
        cache,
        runFixture
      });
      results.set(item.algorithmId, evaluated);
      return { taskId: task.id, algorithmId: item.algorithmId, status: evaluated.status, metrics: evaluated.metrics ?? null };
    },
    taskTimeoutMs: 12 * 60_000,
    maxRunMs: 40 * 60_000,
    verifyTask: async ({ task, resultDigest }) => {
      const evaluated = results.get(catalog[Number(task.id.replace('cand', ''))]?.algorithmId);
      const passed = evaluated?.independentVerification === true && evaluated?.status === 'measured';
      return {
        status: passed ? 'passed' : 'failed',
        resultDigest,
        independent: true,
        evaluatorId: 'plant-independent-evaluator'
      };
    }
  });

  const baselineEval = results.get('plant_translate_v1');
  const candidateEvals = catalog.filter(item => item.role !== 'baseline').map(item => results.get(item.algorithmId));
  const comparison = compareAlgorithmCandidates({
    baseline: {
      algorithmId: 'plant_translate_v1',
      eligible: true,
      metrics: baselineEval?.metrics ?? { correctness: 0 }
    },
    candidates: candidateEvals.map(item => ({
      algorithmId: item.algorithmId,
      eligible: item.eligible === true,
      independentVerification: item.independentVerification === true,
      metrics: item.metrics
    })),
    requirement: { preferMetric: 'correctness', domain: 'animation' }
  });

  const baselineContract = contractFor({
    algorithmId: 'plant_translate_v1',
    source: PLANT_BASELINE_SOURCE,
    status: baselineEval?.independentVerification ? 'verified' : 'candidate',
    metrics: baselineEval?.metrics,
    benchmarkDigest,
    holdoutDigest
  });

  let admission = { status: 'no_improvement', productionPromoted: false };
  let admittedPackage = null;
  let skillReference = null;
  const paretoImprovers = comparison.candidates.filter(row =>
    row.improvesBaseline && comparison.pareto.includes(row.algorithmId)
  );
  const selectedId = paretoImprovers.sort((left, right) =>
    (right.metrics?.correctness ?? 0) - (left.metrics?.correctness ?? 0) ||
    (left.metrics?.runtimeMs ?? Infinity) - (right.metrics?.runtimeMs ?? Infinity) ||
    left.algorithmId.localeCompare(right.algorithmId)
  )[0]?.algorithmId ?? null;
  if (comparison.outcome === 'candidate_improved' && selectedId) {
    const selected = catalog.find(item => item.algorithmId === selectedId);
    const evaluated = results.get(selectedId);
    const contract = contractFor({
      algorithmId: selected.algorithmId,
      source: selected.source,
      status: 'verified',
      metrics: evaluated.metrics,
      parent: baselineContract,
      benchmarkDigest,
      holdoutDigest
    });
    assertAlgorithmLineage(contract, [baselineContract.contractDigest]);
    if (!verifyAlgorithmContract(contract, { acceptanceDigest })) fail('ALGORITHM_ACCEPTANCE_MUTATED');
    const files = plantCandidateFiles(selected.source);
    const evidenceDigest = digestValue({
      comparison: comparison.comparisonDigest,
      sourceDigest: evaluated.sourceDigest,
      metrics: evaluated.metrics
    });
    const pkg = createExecutableCapabilityPackage({
      name: 'plant_solver_select',
      version: '1.0.0',
      files,
      entrypoint: 'plant-select.mjs',
      runtimeType: 'isolated_node',
      inputSchema: contract.inputSchema,
      outputSchema: contract.outputSchema,
      environmentDigest,
      observableEffects: ['plant_solver_select'],
      projectId,
      applicability: { domain: 'animation', preconditions: contract.preconditions },
      sourceMissionId: missionId,
      verificationContractDigest: acceptanceDigest,
      evidenceDigest,
      lifecycle: 'verified',
      algorithmContractDigest: contract.contractDigest,
      falsificationConditions: ['holdout failure', 'frozen pose', 'original mutation'],
      reverificationConditions: ['bridge change', 'fixture change']
    });
    const receipt = await journal.append({
      kind: 'cognition',
      name: 'algorithm.package_verified',
      status: 'completed',
      input: { algorithmId: selected.algorithmId, contractDigest: contract.contractDigest },
      output: {
        identity: pkg.identity,
        executableDigest: pkg.executableDigest,
        comparisonDigest: comparison.comparisonDigest,
        productionPromoted: false
      }
    });
    admission = await store.admit({
      projectId,
      pkg,
      receipt: { runId: journal.runId, receiptId: receipt.id, receiptHash: receipt.hash, id: receipt.id, hash: receipt.hash }
    });
    admittedPackage = pkg;
    await genome.record({
      algorithmId: contract.algorithmId,
      version: contract.version,
      contractDigest: contract.contractDigest,
      sourceDigest: contract.sourceDigest,
      parentDigests: [baselineContract.contractDigest],
      status: 'admitted',
      packageIdentity: pkg.identity,
      evidenceDigest,
      skillReference: 'plant_solver_select'
    }, { runId: journal.runId, receiptId: receipt.id, receiptHash: receipt.hash });
    if (skillEngine?.recordAcquiredCapabilityExperience) {
      skillReference = await skillEngine.recordAcquiredCapabilityExperience({
        experienceId: 'plant-solver-select',
        sourceReceipts: [{ id: receipt.id, hash: receipt.hash }],
        experience: {
          name: 'plant_solver_select',
          version: '1.0.0',
          verificationDigest: evidenceDigest,
          packageIdentity: pkg.identity,
          executableDigest: pkg.executableDigest,
          algorithmContractDigest: contract.contractDigest,
          independentVerification: { status: 'passed', independent: true }
        }
      });
    }
  } else {
    const receipt = await journal.append({
      kind: 'cognition',
      name: 'algorithm.no_improvement',
      status: 'completed',
      input: { baseline: 'plant_translate_v1' },
      output: { outcome: comparison.outcome, productionPromoted: false }
    });
    admission = { status: 'no_improvement', receiptId: receipt.id, productionPromoted: false };
  }

  return Object.freeze({
    schema: ALGORITHM_EXPERIMENT_SCHEMA,
    schedulerStatus: scheduled.status,
    worlds: worlds.map(world => ({ name: world.name, treeDigest: world.treeDigest })),
    baseline: baselineEval,
    candidates: candidateEvals,
    comparison: Object.freeze({ ...comparison, selectedAlgorithmId: selectedId ?? comparison.selectedAlgorithmId }),
    admission,
    package: admittedPackage ? {
      name: admittedPackage.name,
      identity: admittedPackage.identity,
      executableDigest: admittedPackage.executableDigest,
      algorithmContractDigest: admittedPackage.algorithmContractDigest
    } : null,
    skillReference: skillReference ? { skillId: skillReference.skillId, authority: 'reference_only' } : null,
    genomeDigest: genome.digest(),
    cacheSize: cache.size,
    productionPromoted: false,
    acceptanceDigest
  });
}

export async function restartAndReusePlantAlgorithm({
  projectId, packageStore, journal, topology
} = {}) {
  const registry = new ToolRegistry();
  if (typeof packageStore.hydrate === 'function') await packageStore.hydrate();
  const restored = await rehydrateAdmittedCapabilities({
    registry, store: packageStore, projectId, authorize: async () => ({ allowed: true })
  });
  const reused = await acquireMissionCapability({
    requiredName: 'plant_solver_select',
    requirement: {
      requiredName: 'plant_solver_select',
      desiredEffects: ['plant_solver_select'],
      domain: 'animation'
    },
    registry,
    journal,
    packageStore,
    projectId,
    sourceRevision: 'plant-baseline',
    expectedRevision: 'plant-baseline',
    authorize: async () => ({ allowed: true })
  });
  const tool = registry.get('plant_solver_select');
  const output = tool ? await tool.execute(topology ?? { endpoint: 'tail', parentBone: 'A', connected: true }) : null;
  return Object.freeze({ restored, reused: reused.status, output, grantsPermission: false });
}

export function runSchedulingAlgorithmExperiment() {
  const replay = evaluateSchedulingReplay();
  const comparison = compareAlgorithmCandidates({
    baseline: replay.baseline,
    candidates: replay.candidates,
    requirement: { preferMetric: 'runtimeMs' }
  });
  const latencyImprovers = replay.candidates.filter(candidate =>
    candidate.metrics.correctness === 1 &&
    candidate.metrics.unlockLatency < replay.baseline.metrics.unlockLatency
  );
  return Object.freeze({
    ...replay,
    comparison: {
      ...comparison,
      latencyImprovers: latencyImprovers.map(item => item.algorithmId),
      outcome: latencyImprovers.length ? 'simulated_latency_improvement' : comparison.outcome,
      admission: 'not_requested',
      livePerformance: 'not_asserted'
    },
    productionPromoted: false,
    livePerformance: 'not_asserted'
  });
}

export function verifyPlantComposition({ discoveryContract, selectContract, plantContract, verification }) {
  const plan = planAlgorithmComposition({
    steps: [
      { contract: discoveryContract, independentlyVerified: true, effects: ['workspace.read'] },
      { contract: selectContract, independentlyVerified: true, effects: ['workspace.read'] },
      { contract: plantContract, independentlyVerified: true, effects: ['workspace.read'] }
    ],
    resourceBudget: { timeoutMs: 600_000 },
    allowedEffects: ['workspace.read']
  });
  return verifyAlgorithmComposition({
    plan,
    verification: { ...verification, compositionDigest: plan.compositionDigest }
  });
}

export async function executeAdmittedPlantPackage({ files, topology }) {
  return executeIsolatedPackage({
    files, entrypoint: 'plant-select.mjs', input: topology, timeoutMs: 10_000
  });
}
