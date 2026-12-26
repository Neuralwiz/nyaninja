#!/usr/bin/env node
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { acquireMissionCapability, rehydrateAdmittedCapabilities } from '../src/core/capability-acquisition.mjs';
import { createMemoryCapabilityPackageStore } from '../src/core/capability-package-store.mjs';
import { probeIsolationBoundary } from '../src/core/isolated-capability-runner.mjs';

const allow = async () => ({ allowed: true });
const geometry = (seed, broken = true) => ({
  vertices: [[seed, 0, 0], [seed + 1, 0, 0], [seed, 1, 0], [seed + 1, 1, 0]],
  faces: broken ? [[0, 1, 2], [1, 3, 2], [0, 1, 99], [2, 2, 2]] : [[0, 1, 2], [1, 3, 2]]
});

const isolation = await probeIsolationBoundary();
const store = createMemoryCapabilityPackageStore();
const journalA = new RunJournal({ runId: 'reuse-a', projectId: 'project-capability', missionId: 'mission-a' });
const registryA = new ToolRegistry();
const startedA = Date.now();
const acquired = await acquireMissionCapability({
  requiredName: 'construction_repair',
  requirement: { requiredName: 'construction_repair', desiredEffects: ['construction repair'], domain: 'construction' },
  registry: registryA, journal: journalA, packageStore: store, projectId: 'project-capability',
  missionId: 'mission-a', sourceRevision: 'geom-a', expectedRevision: 'geom-a', authorize: allow,
  observations: [{ geometry: geometry(0, true) }],
  holdouts: [geometry(3, true)]
});
const repairedA = acquired.status === 'acquired'
  ? await registryA.get('construction_repair').execute({ geometry: geometry(0, true) })
  : null;

const journalB = new RunJournal({ runId: 'reuse-b', projectId: 'project-capability', missionId: 'mission-b' });
const registryB = new ToolRegistry();
await rehydrateAdmittedCapabilities({
  registry: registryB, store, projectId: 'project-capability', authorize: allow
});
const startedB = Date.now();
const reused = await acquireMissionCapability({
  requiredName: 'construction_repair',
  registry: registryB, journal: journalB, packageStore: store, projectId: 'project-capability',
  sourceRevision: 'geom-b', expectedRevision: 'geom-b', authorize: allow
});
const repairedB = registryB.get('construction_repair')
  ? await registryB.get('construction_repair').execute({ geometry: geometry(8, true) })
  : null;

const report = {
  isolation: isolation.status,
  missionA: {
    status: acquired.status,
    executableDigest: acquired.package?.executableDigest ?? null,
    identity: acquired.package?.identity ?? null,
    latencyMs: Date.now() - startedA,
    repairedFaceCount: repairedA?.repairedFaceCount ?? null
  },
  missionB: {
    status: reused.status,
    executableDigest: repairedB?.executableDigest ?? null,
    identity: repairedB?.identity ?? null,
    latencyMs: Date.now() - startedB,
    repairedFaceCount: repairedB?.repairedFaceCount ?? null,
    reusedExactPackage: repairedB?.executableDigest === acquired.package?.executableDigest
  },
  paidModel: 'not_run',
  productionDeploy: 'not_run'
};
console.log(JSON.stringify(report, null, 2));
if (isolation.status !== 'passed' || acquired.status !== 'acquired' || reused.status !== 'reused' ||
    report.missionB.reusedExactPackage !== true) {
  process.exit(1);
}
