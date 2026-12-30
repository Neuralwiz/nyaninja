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
import { selectCreativeConstructionMethod, selectGeometryAlgorithms } from '../src/core/creative-construction-method.mjs';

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

test('a later Studio chat mission does not cite a stored method that left every operation unchanged', async () => {
  const environmentDigest = algorithmEnvironmentDigest();
  const record = fusedRecord(environmentDigest);
  const off = await laterMission({ memoryOn: false, projectId: 'd1'.repeat(16) });
  const on = await laterMission({ memoryOn: true, record, projectId: 'd2'.repeat(16) });
  assert.equal(off.receipt?.status, 'ok', off.stream);
  assert.equal(on.receipt?.status, 'ok', on.stream);
  assert.equal(off.receipt.output.construction.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true);
  assert.equal(on.receipt.output.construction.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true);
  assert.equal(on.receipt.output.construction.reusedMethod, null);
  const seen = JSON.parse(on.modelOutput);
  assert.equal(seen.construction.parts.every(part => part.operation === 'add_primitive'), true);
  assert.equal(seen.construction.reusedMethod, null);
  assert.equal(JSON.stringify(seen).includes('Body'), false);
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
    const run = await laterMission({ memoryOn: true, record, projectId: sha256(label).slice(0, 32) });
    assert.equal(run.receipt?.status, 'ok', label + ' ' + run.stream);
    assert.equal(run.receipt.output.construction.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true, label);
    assert.equal(run.receipt.output.construction.reusedMethod, null, label);
    const seen = JSON.parse(run.modelOutput);
    assert.equal(seen.construction.reusedMethod, null, label);
    assert.equal(seen.construction.parts.every(part => part.operation === 'add_primitive'), true, label);
  }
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
      structuralVerification: { status: 'failed', unsatisfied: [{ kind: 'connected' }], bindings: [{ objects: [object] }] },
      geometryMeasurements: { connected: { connected: false } }
    }
  });
  const fused = object => ({
    kind: 'tool', name: 'application_invoke', status: 'ok',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: 'Assembly' } }] },
    output: {
      structuralVerification: { status: 'passed' },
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
  const later = await laterMission({ memoryOn: false, projectId, project });
  assert.equal(later.receipt.output.construction.reusedMethod, null);
  assert.equal(later.receipt.output.construction.geometryAlgorithms.parts.every(part => part.operation === 'add_primitive'), true);
  const applied = selectCreativeConstructionMethod({
    requirements: HULL,
    blenderAvailable: true,
    constructionMethods: [stored],
    environmentDigest,
    partSituations: {
      hull: situationFromMeasurement({ object: 'hull', disconnected: true }),
      stilt: situationFromMeasurement({ object: 'stilt', disconnected: true })
    }
  });
  assert.equal(applied.reusedMethod?.identity, stored.identity);
  assert.equal(applied.geometryAlgorithms.parts.every(part => part.operation === 'add_sdf_mesh'), true);
});
