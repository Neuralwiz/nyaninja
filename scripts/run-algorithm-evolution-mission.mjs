#!/usr/bin/env node
/**
 * Local algorithm-evolution mission.
 * Uses the existing scheduler, package store and Blender bridge. No paid model calls.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { createCognitiveSkillEngine } from '../src/reality/cognitive-skill-engine.mjs';
import { createProjectMemoryCapabilityPackageStore } from '../src/core/capability-package-store.mjs';
import { createDurableObjectProjectMemoryStore } from '../src/core/project-memory.mjs';
import {
  runPlantAlgorithmExperiment,
  restartAndReusePlantAlgorithm,
  runSchedulingAlgorithmExperiment
} from '../src/core/algorithm-experiment.mjs';
import { evaluatePlantCandidate, plantFixtures } from '../src/core/plant-algorithm-benchmark.mjs';
import { PLANT_TOPOLOGY_SOURCE, PLANT_TWO_BONE_SOURCE, plantCandidateFiles } from '../src/core/algorithm-candidates.mjs';
import { deriveEnvironmentDigest, digestValue } from '../src/core/capability-identity.mjs';
import { runBlenderPlantFixture } from '../src/adapters/blender/plant-fixture-runner.mjs';

const outDir = process.env.NYANINJA_ALGORITHM_ARTIFACT_DIR || 'artifacts/algorithm-evolution';
await mkdir(outDir, { recursive: true });

const journal = new RunJournal({
  runId: 'run-algorithm-evolution',
  projectId: 'project-algorithm',
  missionId: 'mission-algorithm'
});
const storage = memoryStorage();
const projectMemory = createDurableObjectProjectMemoryStore({ storage });
const packageStore = createProjectMemoryCapabilityPackageStore({
  projectMemoryStore: projectMemory,
  projectId: 'project-algorithm',
  missionId: 'mission-algorithm',
  runId: journal.runId
});
const cache = new Map();
const patternEngine = createPatternEngine({ journal });
const skillEngine = createCognitiveSkillEngine({
  journal, patternEngine, projectId: 'project-algorithm'
});
const plant = await runPlantAlgorithmExperiment({
  projectId: 'project-algorithm',
  missionId: 'mission-algorithm',
  journal,
  packageStore,
  projectMemoryStore: projectMemory,
  skillEngine,
  cache,
  runFixture: runBlenderPlantFixture
});
const replay = plant.package
  ? await evaluateAgain(cache, plant.comparison.selectedAlgorithmId)
  : null;
const restartedMemory = createDurableObjectProjectMemoryStore({ storage });
const restartedStore = createProjectMemoryCapabilityPackageStore({
  projectMemoryStore: restartedMemory,
  projectId: 'project-algorithm',
  missionId: 'mission-algorithm-restart',
  runId: 'run-algorithm-restart'
});
const restarted = plant.package
  ? await restartAndReusePlantAlgorithm({
    projectId: 'project-algorithm',
    packageStore: restartedStore,
    journal,
    topology: { endpoint: 'tail', parentBone: 'A', connected: true, bone: 'B' }
  })
  : { restored: { count: 0 }, reused: 'not_admitted', output: null };
const scheduling = runSchedulingAlgorithmExperiment();
const receipt = {
  schema: 'nyaninja/algorithm-evolution-mission/v1',
  plant: {
    schedulerStatus: plant.schedulerStatus,
    outcome: plant.comparison.outcome,
    selectedAlgorithmId: plant.comparison.selectedAlgorithmId,
    pareto: plant.comparison.pareto,
    baseline: summarize(plant.baseline),
    candidates: plant.candidates.map(summarize),
    admission: plant.admission?.status ?? plant.admission,
    package: plant.package,
    skillReference: plant.skillReference,
    productionPromoted: false
  },
  cacheReuse: replay,
  restart: {
    restored: restarted.restored,
    reuseStatus: restarted.reused,
    output: restarted.output
  },
  scheduling: {
    outcome: scheduling.comparison.outcome,
    latencyImprovers: scheduling.comparison.latencyImprovers,
    livePerformance: 'not_asserted',
    productionPromoted: false,
    baseline: scheduling.baseline.metrics,
    candidates: scheduling.candidates.map(item => ({
      algorithmId: item.algorithmId,
      metrics: item.metrics,
      eligible: item.eligible
    }))
  },
  journalVerified: await journal.verify()
};
await writeFile(path.join(outDir, 'mission-receipt.json'), JSON.stringify(receipt, null, 2));
console.log(JSON.stringify(receipt, null, 2));

function summarize(row) {
  return {
    algorithmId: row?.algorithmId ?? null,
    status: row?.status ?? null,
    metrics: row?.metrics ?? null,
    runs: (row?.runs ?? []).map(run => ({
      fixtureId: run.fixtureId,
      solver: run.solver ?? null,
      reviewable: run.verification?.reviewable ?? false,
      reason: run.trialReason ?? run.reason ?? null,
      regressions: run.regressions ?? []
    }))
  };
}

async function evaluateAgain(cache, algorithmId) {
  const before = cache.size;
  const source = algorithmId === 'plant_topology_select_v1' ? PLANT_TOPOLOGY_SOURCE : PLANT_TWO_BONE_SOURCE;
  const again = await evaluatePlantCandidate({
    candidateId: algorithmId,
    files: plantCandidateFiles(source),
    fixtures: plantFixtures(),
    environmentDigest: deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: digestValue('plant-algorithm') }),
    cache,
    runFixture: runBlenderPlantFixture
  });
  return { reused: again.reused === true, algorithmId, cacheSizeBefore: before, cacheSizeAfter: cache.size };
}

function memoryStorage() {
  const rows = new Map();
  return {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) {
        return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) {
        rows.clear();
        for (const [key, value] of before) rows.set(key, value);
        throw error;
      }
    }
  };
}
