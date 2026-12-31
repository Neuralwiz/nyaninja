import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectStorage } from './support/project-storage.mjs';
import './support/cloudflare-stubs.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { algorithmEnvironmentDigest } from '../src/core/algorithm-evaluate.mjs';
import {
  CONSTRUCTION_METHOD_MAX_AGE_MS,
  createConstructionMethodLibrary,
  createConstructionMethodRecord,
  ingestVerifiedConstructionCases,
  situationFromMeasurement
} from '../src/core/construction-method-memory.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { proposeStructuralCorrections, verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { partSituationsFromMeasuredObservation, selectCreativeConstructionMethod, selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HULL = 'Build a low hull with three stilts. All parts must stay connected.';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function fusedRecord(environmentDigest, storedAt = Date.now()) {
  return createConstructionMethodRecord({
    methodId: 'sdf_fuse_disconnected',
    technique: 'change_method',
    environmentDigest,
    storedAt,
    verifiedCases: [
      {
        caseId: 'body-arms',
        object: 'Body',
        situation: situationFromMeasurement({ object: 'Body', disconnected: true, lostFeatures: [], coveragePercent: 100 }),
        quality: { coveragePercent: 100, preserved: true },
        cost: { vertices: 1800, elapsedMs: 900 }
      },
      {
        caseId: 'canopy-posts',
        object: 'Canopy',
        situation: situationFromMeasurement({ object: 'Canopy', disconnected: true, lostFeatures: [], coveragePercent: 100 }),
        quality: { coveragePercent: 100, preserved: true },
        cost: { vertices: 2100, elapsedMs: 1100 }
      }
    ],
    quality: { coveragePercent: 100, preserved: true },
    cost: { vertices: 2100, elapsedMs: 1100 }
  });
}

async function localExecution() {
  const previewSha = sha256(await readFile(path.join(repoRoot, 'container/glb-preview.py')));
  return {
    async observeComputer() {
      return {
        blenderAvailable: true,
        previewScriptSha256: previewSha,
        compatibility: { compatible: true, reason: null },
        executionIdentity: { schema: 'nyaninja/execution-identity/v1', blenderAvailable: true, previewScriptSha256: previewSha }
      };
    },
    async executeTerminal() {
      return { exitCode: 1, stdout: '', stderr: 'TERMINAL_NOT_USED' };
    }
  };
}

async function laterMission({ memoryOn, record = null, projectId, project = null, execute = null }) {
  if (!project) {
    const storage = projectStorage();
    project = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  }
  if (memoryOn) {
    const library = createConstructionMethodLibrary({
      projectMemoryStore: {
        list: input => project.listProjectMemory(input),
        remember: input => project.rememberProjectMemory(input)
      },
      projectId,
      missionId: 'mission-admit',
      runId: 'run-admit'
    });
    await library.remember(record);
  }
  const execution = execute ?? await localExecution();
  let turn = 0;
  let modelOutput = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    turn += 1;
    const body = JSON.parse(init.body);
    if (turn === 2) {
      const output = (body.input ?? []).find(item => item.type === 'function_call_output');
      modelOutput = output?.output ?? null;
    }
    let payload = { type: 'message', content: [{ type: 'output_text', text: 'Kontroll klar.' }] };
    if (turn === 1) payload = { type: 'function_call', name: 'application_discover', arguments: '{}', call_id: 'discover-1' };
    else if (typeof execute?.nextCall === 'function') payload = execute.nextCall(turn, modelOutput) ?? payload;
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: { model: 'deterministic-fixture', usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, output: [payload] }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const response = await handleRepairControlRequest(new Request('https://mission.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': 'c'.repeat(64) },
      body: JSON.stringify({
        projectId,
        missionId: 'mission-reuse-' + projectId.slice(0, 8),
        message: HULL,
        clientMessageId: 'method-reuse-' + projectId.slice(0, 12)
      })
    }), {
      XAI_API_KEY: 'fixture-no-paid-xai',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      REPAIR_COORDINATOR: { getByName: () => project },
      NYANINJA_EXECUTION: { getByName: () => execution }
    });
    const stream = await response.text();
    const done = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).findLast(item => item.runId);
    const rows = done ? await project.listJournalEntries({ prefix: 'run:' + done.runId + ':' }) : [];
    const receipt = rows.find(row => row.kind === 'tool' && row.name === 'application_discover') ?? null;
    return { status: response.status, receipt, rows, modelOutput, stream: stream.slice(-400) };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function sweptRecord(environmentDigest) {
  return createConstructionMethodRecord({
    methodId: 'sdf_swept_skeleton',
    technique: 'change_method',
    environmentDigest,
    verifiedCases: [
      { caseId: 'showcase', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 9800 } },
      { caseId: 'trunk', object: 'Trunk', situation: situationFromMeasurement({ object: 'Trunk', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 4200 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  });
}

test('a stored method is not published when it does not change any part operation', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const record = sweptRecord(environmentDigest);
  const selected = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [record],
    environmentDigest
  });
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true);
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.reason === 'STRUCTURAL_PART_FORM'), true);
  assert.equal(selected.reusedMethod, null);
  assert.equal(selected.geometryAlgorithms.parts.every(part => (part.reusedMethod ?? null) === null), true);
});

function smoothRecord(environmentDigest) {
  return createConstructionMethodRecord({
    methodId: 'sdf_smooth_transition',
    technique: 'change_method',
    environmentDigest,
    verifiedCases: [
      { caseId: 'join-a', object: 'JoinA', situation: situationFromMeasurement({ object: 'JoinA', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1600 } },
      { caseId: 'join-b', object: 'JoinB', situation: situationFromMeasurement({ object: 'JoinB', hardTransition: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1700 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  });
}

test('a matching method changes the part operation and is cited on that decision', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const record = fusedRecord(environmentDigest);
  const selected = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [record],
    environmentDigest,
    partSituations: {
      hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
      stilt: situationFromMeasurement({ object: 'stilt', disconnected: true })
    }
  });
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.operation === 'add_sdf_mesh'), true);
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.methodId === record.methodId), true);
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.reusedMethod?.identity === record.identity), true);
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.applicability?.reusable === true), true);
  assert.equal(selected.reusedMethod?.identity, record.identity);
});

test('measured gaps mark only the parts they touch', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      { name: 'Hull', type: 'MESH', semanticId: 'hull', vertices: 80, meshIdentity: 'a'.repeat(64), worldBounds: { min: [-0.42, -0.22, 0.32], max: [0.42, 0.22, 0.52], size: [0.84, 0.44, 0.2] } },
      { name: 'StiltA', type: 'MESH', semanticId: 'stilt', vertices: 40, meshIdentity: 'b'.repeat(64), worldBounds: { min: [-0.32, 0.08, 0.02], max: [-0.24, 0.16, 0.22], size: [0.08, 0.08, 0.2] } },
      { name: 'StiltB', type: 'MESH', semanticId: 'stilt', vertices: 40, meshIdentity: 'c'.repeat(64), worldBounds: { min: [0.24, 0.08, 0.02], max: [0.32, 0.16, 0.22], size: [0.08, 0.08, 0.2] } }
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [
        { a: 'Hull', b: 'StiltA', distance: 0.21 },
        { a: 'StiltA', b: 'StiltB', distance: 0.4 }
      ] },
      pairs: [
        { kind: 'non_penetration', a: 'Hull', b: 'StiltA', distance: 0.21, penetrating: false },
        { kind: 'non_penetration', a: 'Hull', b: 'StiltB', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'StiltA', b: 'StiltB', distance: 0.4, penetrating: false }
      ]
    }
  };
  const situations = partSituationsFromMeasuredObservation(HULL, observation);
  assert.equal(situations.hull.disconnected, false);
  assert.equal(situations.stilt.disconnected, true);
  assert.equal(situations.assembly?.scope, 'assembly');
});

const CREATURE = 'Build a creature with a head, body, two arms and two legs. All parts must stay connected.';

function mesh(name, semanticId, identity, min, max) {
  return {
    name, type: 'MESH', semanticId, vertices: 40, meshIdentity: identity.repeat(64),
    worldBounds: { min, max, size: max.map((value, axis) => value - min[axis]) }
  };
}

test('a disconnected arm does not mark head, body or legs disconnected', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      mesh('Head', 'head', 'a', [-0.1, -0.1, 0.6], [0.1, 0.1, 0.8]),
      mesh('Body', 'body', 'b', [-0.2, -0.15, 0.2], [0.2, 0.15, 0.6]),
      mesh('ArmL', 'arm', 'c', [-0.55, -0.05, 0.35], [-0.35, 0.05, 0.5]),
      mesh('ArmR', 'arm', 'd', [0.2, -0.05, 0.35], [0.4, 0.05, 0.5]),
      mesh('LegL', 'leg', 'e', [-0.15, -0.05, 0.0], [-0.05, 0.05, 0.2]),
      mesh('LegR', 'leg', 'f', [0.05, -0.05, 0.0], [0.15, 0.05, 0.2])
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [{ a: 'Body', b: 'ArmL', distance: 0.18 }] },
      pairs: [
        { kind: 'non_penetration', a: 'Head', b: 'Body', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'ArmR', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'LegL', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'LegR', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'ArmL', distance: 0.18, penetrating: false }
      ]
    }
  };
  const situations = partSituationsFromMeasuredObservation(CREATURE, observation);
  assert.equal(situations.head.disconnected, false);
  assert.equal(situations.body.disconnected, false);
  assert.equal(situations.leg.disconnected, false);
  assert.equal(situations.arm.disconnected, true);
  assert.equal(situations.assembly?.disconnected, true);
  assert.equal(situations.assembly?.scope, 'assembly');
  const environmentDigest = algorithmEnvironmentDigest();
  const selected = selectCreativeConstructionMethod({
    requirements: CREATURE,
    blenderAvailable: true,
    constructionMethods: [fusedRecord(environmentDigest)],
    environmentDigest,
    partSituations: situations
  });
  const byPart = Object.fromEntries(selected.geometryAlgorithms.parts.map(part => [part.part, part]));
  assert.equal(byPart.head.operation === 'add_sdf_mesh', false);
  assert.equal(byPart.body.operation === 'add_sdf_mesh', false);
  assert.equal(byPart.leg.operation === 'add_sdf_mesh', false);
  assert.equal(byPart.arm.operation, 'add_sdf_mesh');
  assert.equal(byPart.arm.reusedMethod?.identity, fusedRecord(environmentDigest).identity);
});

test('assembly-only disconnected evidence stays at assembly level', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      mesh('Head', 'head', 'a', [-0.1, -0.1, 0.6], [0.1, 0.1, 0.8]),
      mesh('Body', 'body', 'b', [-0.2, -0.15, 0.2], [0.2, 0.15, 0.6]),
      mesh('ArmL', 'arm', 'c', [-0.55, -0.05, 0.35], [-0.35, 0.05, 0.5]),
      mesh('LegL', 'leg', 'e', [-0.15, -0.05, 0.0], [-0.05, 0.05, 0.2])
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [] }
    }
  };
  const situations = partSituationsFromMeasuredObservation(CREATURE, observation);
  assert.equal(situations.head.disconnected, false);
  assert.equal(situations.body.disconnected, false);
  assert.equal(situations.arm.disconnected, false);
  assert.equal(situations.leg.disconnected, false);
  assert.equal(situations.assembly?.disconnected, true);
  assert.equal(situations.assembly?.scope, 'assembly');
  const environmentDigest = algorithmEnvironmentDigest();
  const selected = selectCreativeConstructionMethod({
    requirements: CREATURE,
    blenderAvailable: true,
    constructionMethods: [fusedRecord(environmentDigest)],
    environmentDigest,
    partSituations: situations
  });
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.operation !== 'add_sdf_mesh' || part.part === 'assembly'), true);
  assert.equal(selected.reusedMethod, null);
});

test('assembly disconnected without part gaps does not mark every part disconnected', () => {
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      { name: 'Hull', type: 'MESH', semanticId: 'hull', vertices: 80, meshIdentity: 'a'.repeat(64), worldBounds: { min: [-0.42, -0.22, 0.32], max: [0.42, 0.22, 0.52], size: [0.84, 0.44, 0.2] } },
      { name: 'StiltA', type: 'MESH', semanticId: 'stilt', vertices: 40, meshIdentity: 'b'.repeat(64), worldBounds: { min: [-0.32, 0.08, 0.02], max: [-0.24, 0.16, 0.22], size: [0.08, 0.08, 0.2] } }
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [] }
    }
  };
  const situations = partSituationsFromMeasuredObservation(HULL, observation);
  assert.equal(situations.hull.disconnected, false);
  assert.equal(situations.stilt.disconnected, false);
});

test('A/B/C/D method reuse changes only applicable measured decisions', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const relevant = fusedRecord(environmentDigest);
  const irrelevant = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [
      { caseId: 'cup-1', object: 'Cup', situation: situationFromMeasurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges'], coveragePercent: 100 }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1440 } },
      { caseId: 'shell-1', object: 'Shell', situation: situationFromMeasurement({ object: 'Shell', lostFeatures: ['lost_sharp_edges'], coveragePercent: 99 }), quality: { coveragePercent: 99, preserved: true }, cost: { vertices: 2309 } }
    ],
    quality: { coveragePercent: 99, preserved: true }
  });
  const incompatible = fusedRecord('f'.repeat(64));
  const observation = {
    sceneDigest: 'd'.repeat(64),
    objects: [
      mesh('Head', 'head', 'a', [-0.1, -0.1, 0.6], [0.1, 0.1, 0.8]),
      mesh('Body', 'body', 'b', [-0.2, -0.15, 0.2], [0.2, 0.15, 0.6]),
      mesh('ArmL', 'arm', 'c', [-0.55, -0.05, 0.35], [-0.35, 0.05, 0.5]),
      mesh('ArmR', 'arm', 'd', [0.2, -0.05, 0.35], [0.4, 0.05, 0.5]),
      mesh('LegL', 'leg', 'e', [-0.15, -0.05, 0.0], [-0.05, 0.05, 0.2]),
      mesh('LegR', 'leg', 'f', [0.05, -0.05, 0.0], [0.15, 0.05, 0.2])
    ],
    geometryMeasurements: {
      connected: { status: 'measured', connected: false, gaps: [{ a: 'Body', b: 'ArmL', distance: 0.18 }] },
      pairs: [
        { kind: 'non_penetration', a: 'Head', b: 'Body', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'ArmR', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'LegL', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'LegR', distance: 0, penetrating: false },
        { kind: 'non_penetration', a: 'Body', b: 'ArmL', distance: 0.18, penetrating: false }
      ]
    }
  };
  const situations = partSituationsFromMeasuredObservation(CREATURE, observation);
  const arms = {
    A: selectCreativeConstructionMethod({ requirements: CREATURE, blenderAvailable: true, constructionMethods: [], environmentDigest, partSituations: situations }),
    B: selectCreativeConstructionMethod({ requirements: CREATURE, blenderAvailable: true, constructionMethods: [relevant], environmentDigest, partSituations: situations }),
    C: selectCreativeConstructionMethod({ requirements: CREATURE, blenderAvailable: true, constructionMethods: [irrelevant], environmentDigest, partSituations: situations }),
    D: selectCreativeConstructionMethod({ requirements: CREATURE, blenderAvailable: true, constructionMethods: [incompatible], environmentDigest, partSituations: situations })
  };
  const ops = selected => Object.fromEntries(selected.geometryAlgorithms.parts.map(part => [part.part, part.operation]));
  assert.equal(ops(arms.A).arm === 'add_sdf_mesh', false);
  assert.equal(ops(arms.B).arm, 'add_sdf_mesh');
  assert.equal(ops(arms.B).head === 'add_sdf_mesh', false);
  assert.equal(ops(arms.B).body === 'add_sdf_mesh', false);
  assert.equal(ops(arms.B).leg === 'add_sdf_mesh', false);
  assert.equal(arms.B.reusedMethod?.identity, relevant.identity);
  assert.deepEqual(ops(arms.C), ops(arms.A));
  assert.equal(arms.C.reusedMethod, null);
  assert.deepEqual(ops(arms.D), ops(arms.A));
  assert.equal(arms.D.reusedMethod, null);
});

test('a change_method record is reusable without a hardcoded method name', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const record = createConstructionMethodRecord({
    methodId: 'sdf_bridge_gap',
    technique: 'change_method',
    environmentDigest,
    verifiedCases: [
      { caseId: 'hull-gap', object: 'Hull', situation: situationFromMeasurement({ object: 'Hull', disconnected: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1800 } },
      { caseId: 'canopy-gap', object: 'Canopy', situation: situationFromMeasurement({ object: 'Canopy', disconnected: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1900 } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  });
  const selected = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [record],
    environmentDigest,
    partSituations: {
      hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
      stilt: situationFromMeasurement({ object: 'stilt', disconnected: true })
    }
  });
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.operation === 'add_sdf_mesh'), true);
  assert.equal(selected.reusedMethod?.identity, record.identity);
});

test('a stored method that does not match the part situation is not cited', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const record = fusedRecord(environmentDigest);
  const selected = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [record],
    environmentDigest
  });
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true);
  assert.equal(selected.geometryAlgorithms.parts.every(part => part.reusedMethod == null), true);
  assert.equal(selected.reusedMethod, null);
});

test('reversed method order still cites the record that decided each part', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const fused = fusedRecord(environmentDigest);
  const smooth = smoothRecord(environmentDigest);
  const situations = {
    hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
    stilt: situationFromMeasurement({ object: 'stilt', hardTransition: true })
  };
  for (const methods of [[fused, smooth], [smooth, fused]]) {
    const selected = selectCreativeConstructionMethod({
      requirements: HULL,
      blenderAvailable: true,
      constructionMethods: methods,
      environmentDigest,
      partSituations: situations
    });
    const hull = selected.geometryAlgorithms.parts.find(part => part.part === 'hull');
    const stilt = selected.geometryAlgorithms.parts.find(part => part.part === 'stilt');
    assert.equal(hull.reusedMethod?.identity, fused.identity);
    assert.equal(stilt.reusedMethod?.identity, smooth.identity);
    assert.equal(selected.reusedMethod, null);
  }
});

test('two stored methods each cite only the part whose operation they decided', () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const fused = fusedRecord(environmentDigest);
  const smooth = smoothRecord(environmentDigest);
  const selected = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [fused, smooth],
    environmentDigest,
    partSituations: {
      hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
      stilt: situationFromMeasurement({ object: 'stilt', hardTransition: true })
    }
  });
  const hull = selected.geometryAlgorithms.parts.find(part => part.part === 'hull');
  const stilt = selected.geometryAlgorithms.parts.find(part => part.part === 'stilt');
  assert.equal(hull.operation, 'add_sdf_mesh');
  assert.equal(hull.reusedMethod?.identity, fused.identity);
  assert.equal(hull.methodId, fused.methodId);
  assert.equal(stilt.operation, 'add_sdf_mesh');
  assert.equal(stilt.reusedMethod?.identity, smooth.identity);
  assert.equal(stilt.methodId, smooth.methodId);
  assert.equal(selected.reusedMethod, null);
});

const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const DISCONNECTED_PRIMITIVES = [
  { op: 'add_primitive', args: { kind: 'cube', name: 'Hull', location: [0, 0, 0.42], scale: [0.42, 0.22, 0.1], semanticId: 'hull' } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltA', location: [-0.28, 0.12, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltB', location: [0.28, 0.12, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'StiltC', location: [0, -0.16, 0.12], scale: [0.04, 0.04, 0.1], semanticId: 'stilt' } },
  { op: 'measure_geometry', args: {} },
  { op: 'inspect', args: {} },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
];

const FUSED_REPAIR = [
  { op: 'add_sdf_mesh', args: {
    name: 'Assembly', resolution: 32, smoothK: 0.1, maxVertices: 8000,
    primitives: [
      { kind: 'box', center: [0, 0, 0.42], halfExtents: [0.42, 0.22, 0.1], smoothK: 0.06 },
      { kind: 'capsule', start: [-0.28, 0.12, 0.06], end: [-0.28, 0.12, 0.18], radius: 0.04, smoothK: 0.1 },
      { kind: 'capsule', start: [0.28, 0.12, 0.06], end: [0.28, 0.12, 0.18], radius: 0.04, smoothK: 0.1 },
      { kind: 'capsule', start: [0, -0.16, 0.06], end: [0, -0.16, 0.18], radius: 0.04, smoothK: 0.1 },
      { kind: 'capsule', start: [-0.198, 0.044, 0.369], end: [-0.261, 0.112, 0.171], radius: 0.025, smoothK: 0.08 },
      { kind: 'capsule', start: [0.198, 0.044, 0.369], end: [0.261, 0.112, 0.171], radius: 0.025, smoothK: 0.08 },
      { kind: 'capsule', start: [0, -0.075, 0.356], end: [0, -0.146, 0.184], radius: 0.025, smoothK: 0.08 }
    ]
  } },
  { op: 'run_isolated_script', args: {
    path: 'assets/application/scripts/retain-fused-assembly.py',
    inputs: {
      fusedPartsJson: JSON.stringify([
        { name: 'Hull', semanticId: 'hull', points: [[0, 0, 0.42]], radii: [0.42], size: [0.84, 0.44, 0.2], role: 'hull' },
        { name: 'StiltA', semanticId: 'stilt', points: [[-0.28, 0.12, 0.12]], radii: [0.1], size: [0.08, 0.08, 0.2], role: 'stilt' },
        { name: 'StiltB', semanticId: 'stilt', points: [[0.28, 0.12, 0.12]], radii: [0.1], size: [0.08, 0.08, 0.2], role: 'stilt' },
        { name: 'StiltC', semanticId: 'stilt', points: [[0, -0.16, 0.12]], radii: [0.1], size: [0.08, 0.08, 0.2], role: 'stilt' }
      ]),
      remove: ['Hull', 'StiltA', 'StiltB', 'StiltC']
    },
    source: 'obj = bpy.data.objects.get("Assembly")\nif obj is None:\n    raise RuntimeError("ASSEMBLY_MISSING")\nobj["fusedParts"] = inputs["fusedPartsJson"]\nremoved = []\nfor name in inputs["remove"]:\n    other = bpy.data.objects.get(name)\n    if other is not None and other.name != "Assembly":\n        bpy.data.objects.remove(other, do_unlink=True)\n        removed.append(name)\nresult = {"removed": removed, "fusedParts": len(inputs["remove"])}'
  } },
  { op: 'shade_smooth', args: { name: 'Assembly' } },
  { op: 'measure_geometry', args: {} },
  { op: 'inspect', args: {} },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
];

async function blenderExecution(workspace) {
  return {
    async observeComputer() {
      return {
        blenderAvailable: true,
        compatibility: { compatible: true, reason: null },
        executionIdentity: { schema: 'nyaninja/execution-identity/v1', blenderAvailable: true }
      };
    },
    async executeTerminal({ command }, snapshot) {
      for (const file of snapshot?.files ?? []) {
        const absolute = path.join(workspace, file.path);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file.content);
      }
      const localCommand = String(command).replaceAll('/workspace', workspace);
      const ran = await new Promise((resolve, reject) => {
        const child = spawn('bash', ['-lc', localCommand], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', exitCode => resolve({ exitCode, stdout, stderr }));
      });
      const workspaceFiles = [];
      async function walk(dir, prefix = '') {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const relative = prefix ? prefix + '/' + entry.name : entry.name;
          const absolute = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(absolute, relative);
          else {
            const content = await readFile(absolute);
            if (content.includes(0)) continue;
            workspaceFiles.push({ path: relative, content: content.toString('utf8'), sha256: sha256(content) });
          }
        }
      }
      await walk(workspace);
      let capturedFiles = [];
      try {
        const resultBytes = await readFile(path.join(workspace, 'assets/application/result.json'));
        capturedFiles = [{ path: '/workspace/assets/application/result.json', content: resultBytes.toString('utf8') }];
      } catch {}
      return { ...ran, workspaceFiles, capturedFiles };
    }
  };
}

async function measuredLaterMission({ record = null, projectId, project = null }) {
  const storage = projectStorage();
  if (!project) project = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  if (record) {
    const library = createConstructionMethodLibrary({
      projectMemoryStore: {
        list: input => project.listProjectMemory(input),
        remember: input => project.rememberProjectMemory(input)
      },
      projectId,
      missionId: 'mission-admit',
      runId: 'run-admit'
    });
    await library.remember(record);
  }
  const workspace = path.join(repoRoot, 'artifacts/method-memory-mission', projectId);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const execution = await blenderExecution(workspace);
  let turn = 0;
  let measuredDiscover = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    turn += 1;
    const body = JSON.parse(init.body);
    const outputs = (body.input ?? []).filter(item => item.type === 'function_call_output');
    const latest = outputs.at(-1)?.output ?? null;
    let payload = { type: 'message', content: [{ type: 'output_text', text: 'Kontroll klar.' }] };
    if (turn === 1) payload = { type: 'function_call', name: 'application_discover', arguments: '{}', call_id: 'discover-1' };
    else if (turn === 2) payload = { type: 'function_call', name: 'application_invoke', arguments: JSON.stringify({ applicationId: 'blender', resetScene: true, operations: DISCONNECTED_PRIMITIVES }), call_id: 'invoke-1' };
    else if (turn === 3) payload = { type: 'function_call', name: 'application_observe', arguments: '{}', call_id: 'observe-1' };
    else if (turn === 4) payload = { type: 'function_call', name: 'application_discover', arguments: JSON.stringify({ operations: ['add_sdf_mesh'] }), call_id: 'discover-2' };
    else if (turn === 5) {
      try { measuredDiscover = latest ? JSON.parse(latest) : null; } catch { measuredDiscover = null; }
      if (measuredDiscover?.construction?.parts?.some(part => part.operation === 'add_sdf_mesh')) {
        payload = { type: 'function_call', name: 'application_invoke', arguments: JSON.stringify({ applicationId: 'blender', operations: FUSED_REPAIR }), call_id: 'invoke-2' };
      }
    } else if (turn === 6) payload = { type: 'function_call', name: 'application_observe', arguments: '{}', call_id: 'observe-2' };
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: { model: 'deterministic-fixture', usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, output: [payload] }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const response = await handleRepairControlRequest(new Request('https://mission.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': 'c'.repeat(64) },
      body: JSON.stringify({
        projectId,
        missionId: 'mission-measured-' + projectId.slice(0, 8),
        message: HULL,
        clientMessageId: 'method-measured-' + projectId.slice(0, 12)
      })
    }), {
      XAI_API_KEY: 'fixture-no-paid-xai',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      REPAIR_COORDINATOR: { getByName: () => project },
      NYANINJA_EXECUTION: { getByName: () => execution }
    });
    const stream = await response.text();
    const done = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).findLast(item => item.runId);
    const rows = done ? await project.listJournalEntries({ prefix: 'run:' + done.runId + ':' }) : [];
    const discovers = rows.filter(row => row.kind === 'tool' && row.name === 'application_discover');
    const observes = rows.filter(row => row.kind === 'tool' && row.name === 'application_observe');
    const invokes = rows.filter(row => row.kind === 'tool' && row.name === 'application_invoke');
    return { status: response.status, discovers, observes, invokes, rows, stream: stream.slice(-500) };
  } finally {
    globalThis.fetch = originalFetch;
    await rm(workspace, { recursive: true, force: true });
  }
}

test('a later Studio mission retrieves a stored method after measuring the real parts, then executes and verifies it', { skip: !blenderAvailable }, async () => {
  const record = fusedRecord(algorithmEnvironmentDigest());
  const run = await measuredLaterMission({ record, projectId: 'd4'.repeat(16) });
  const first = run.discovers[0]?.output?.construction;
  const measured = run.discovers[1]?.output?.construction;
  assert.equal(first?.geometryAlgorithms?.parts?.every(part => part.operation === 'add_primitive'), true, JSON.stringify(run.rows.filter(row => row.kind === 'tool').map(row => ({ name: row.name, status: row.status, reason: row.output?.reason ?? null }))));
  assert.equal(measured?.geometryAlgorithms?.parts?.some(part => part.operation === 'add_sdf_mesh'), true, JSON.stringify(measured));
  assert.equal(measured?.geometryAlgorithms?.parts?.filter(part => part.situation?.disconnected === true).every(part => part.operation === 'add_sdf_mesh'), true, JSON.stringify(measured));
  assert.equal(measured?.reusedMethod?.identity, record.identity);
  assert.equal(measured?.geometryAlgorithms?.parts?.filter(part => part.operation === 'add_sdf_mesh').every(part => part.methodId === record.methodId && part.applicability?.reusable === true), true);
  assert.equal(run.invokes.length >= 2, true, JSON.stringify(run.invokes.map(row => ({ status: row.status, out: row.output?.status ?? null, reason: row.output?.reason ?? row.output?.failureCode ?? null, digest: row.output?.sceneDigest ?? row.output?.constructionSummary?.sceneDigest ?? null }))));
  assert.equal(run.invokes[1]?.input?.operations?.some(item => item.op === 'add_sdf_mesh'), true);
  const verified = run.invokes[1]?.output?.structuralVerification ?? run.observes.at(-1)?.output?.structuralVerification;
  assert.equal(verified?.status, 'passed', JSON.stringify({
    invokes: run.invokes.map(row => ({ status: row.status, out: row.output?.status ?? null, reason: row.output?.reason ?? row.output?.failureCode ?? null, digest: row.output?.constructionSummary?.sceneDigest ?? row.output?.sceneDigest ?? null })),
    observes: run.observes.map(row => ({ status: row.output?.status ?? null, digest: row.output?.sceneDigest ?? null, verification: row.output?.structuralVerification?.status ?? null })),
    verified
  }));
});

test('wrong applicability, environment mismatch, and expired validity do not reuse a method', async () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const sampling = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [
      { caseId: 'cup-1', object: 'Cup', situation: situationFromMeasurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges'], coveragePercent: 100 }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1440 } },
      { caseId: 'shell-1', object: 'Shell', situation: situationFromMeasurement({ object: 'Shell', lostFeatures: ['lost_sharp_edges'], coveragePercent: 99 }), quality: { coveragePercent: 99, preserved: true }, cost: { vertices: 2309 } }
    ],
    quality: { coveragePercent: 99, preserved: true }
  });
  const mismatched = fusedRecord('f'.repeat(64));
  const expired = fusedRecord(environmentDigest, Date.now() - CONSTRUCTION_METHOD_MAX_AGE_MS - 1);
  for (const [label, record] of [['wrong', sampling], ['environment', mismatched], ['expired', expired]]) {
    const run = blenderAvailable
      ? await measuredLaterMission({ record, projectId: sha256(label).slice(0, 32) })
      : await laterMission({ memoryOn: true, record, projectId: sha256(label).slice(0, 32) });
    const construction = blenderAvailable
      ? run.discovers[1]?.output?.construction
      : run.receipt?.output?.construction;
    assert.equal(construction?.geometryAlgorithms?.parts?.every(part => part.operation === 'add_primitive'), true, label);
    assert.equal(construction?.reusedMethod ?? null, null, label);
  }
});

test('creative leakage is refused and a later measured mission cites no method', { skip: !blenderAvailable }, async () => {
  assert.throws(() => createConstructionMethodRecord({
    methodId: 'sdf_fuse_disconnected',
    technique: 'change_method',
    environmentDigest: algorithmEnvironmentDigest(),
    verifiedCases: [
      { caseId: 'body-arms', object: 'Body', mesh: 'creative-body', situation: situationFromMeasurement({ object: 'Body', disconnected: true }), quality: { coveragePercent: 100, preserved: true } },
      { caseId: 'canopy-posts', object: 'Canopy', mesh: 'creative-canopy', situation: situationFromMeasurement({ object: 'Canopy', disconnected: true }), quality: { coveragePercent: 100, preserved: true } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  }), /CONSTRUCTION_METHOD_CREATIVE_OUTPUT_REFUSED/);
  const run = await measuredLaterMission({ projectId: 'c1'.repeat(16) });
  const measured = run.discovers[1]?.output?.construction;
  assert.equal(measured?.geometryAlgorithms?.parts?.every(part => part.operation === 'add_primitive'), true);
  assert.equal(measured?.reusedMethod ?? null, null);
});

test('a construction method refuses creative mesh identity at admission', () => {
  assert.throws(() => createConstructionMethodRecord({
    methodId: 'sdf_fuse_disconnected',
    technique: 'change_method',
    environmentDigest: algorithmEnvironmentDigest(),
    verifiedCases: [
      { caseId: 'body-arms', object: 'Body', mesh: 'creative-body', situation: situationFromMeasurement({ object: 'Body', disconnected: true }), quality: { coveragePercent: 100, preserved: true } },
      { caseId: 'canopy-posts', object: 'Canopy', situation: situationFromMeasurement({ object: 'Canopy', disconnected: true }), quality: { coveragePercent: 100, preserved: true } }
    ],
    quality: { coveragePercent: 100, preserved: true }
  }), /CONSTRUCTION_METHOD_CREATIVE_OUTPUT_REFUSED/);
});

test('verified structural receipts admit a durable method that a later mission can retrieve', async () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const projectId = 'e3'.repeat(16);
  const storage = projectStorage();
  const project = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  const library = createConstructionMethodLibrary({
    projectMemoryStore: {
      list: input => project.listProjectMemory(input),
      remember: input => project.rememberProjectMemory(input)
    },
    projectId,
    missionId: 'mission-admit',
    runId: 'run-admit'
  });
  const failed = object => ({
    kind: 'tool', name: 'application_invoke', status: 'ok',
    output: {
      structuralVerification: { status: 'failed', unsatisfied: [{ kind: 'connected' }], bindings: [{ part: object, objects: [object] }] },
      geometryMeasurements: { connected: { connected: false } }
    }
  });
  const fused = object => ({
    kind: 'tool', name: 'application_invoke', status: 'ok',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: object } }] },
    output: {
      structuralVerification: { status: 'passed', bindings: [{ part: object, objects: [object] }] },
      geometryMeasurements: { connected: { connected: true } },
      sceneDigest: sha256(object)
    }
  });
  const ingested = await ingestVerifiedConstructionCases(library, [
    failed('Body'), fused('Body'), failed('Canopy'), fused('Canopy')
  ], { environmentDigest, origin: { missionId: 'mission-admit', runId: 'run-admit' } });
  assert.equal(ingested.stored, 1);
  const stored = library.list()[0];
  assert.equal(stored.methodId, 'sdf_fuse_disconnected');
  assert.equal(stored.verifiedCases.length, 2);
  assert.equal(JSON.stringify(stored).includes('mesh'), false);
  const later = await measuredLaterMission({ record: stored, projectId });
  const measured = later.discovers[1]?.output?.construction;
  assert.equal(measured?.reusedMethod?.identity, stored.identity);
  assert.equal(measured?.geometryAlgorithms?.parts?.some(part => part.operation === 'add_sdf_mesh'), true);
  assert.equal(later.invokes[1]?.output?.structuralVerification?.status, 'passed');
});
