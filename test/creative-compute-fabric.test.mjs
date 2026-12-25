import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import {
  isForbiddenProvider,
  normalizeCreativeJob,
  resolutionCostUsd
} from '../src/core/creative-compute-contract.mjs';
import { createLaboratoryReceipt, parseLaboratoryProbe, verifyLaboratoryReceipt } from '../src/core/creative-laboratory-receipt.mjs';
import {
  createSnapshotHandle,
  freezeMissionEnvironment,
  planSnapshotRestore,
  resumeMissionEnvironment
} from '../src/core/creative-snapshot-binding.mjs';
import { createFalTrellis2Provider } from '../src/adapters/creative/fal-trellis2-provider.mjs';
import { createUnavailableCpuLaboratory } from '../src/adapters/creative/cpu-laboratory.mjs';
import { createUnavailableGodotAdapter } from '../src/adapters/creative/godot-headless-adapter.mjs';
import { runCreativeComputeJob } from '../src/runner/creative-compute-pipeline.mjs';
import { createCreativeComputeTools } from '../src/runner/creative-compute-tools.mjs';

const BRIEF = 'Skapa en modell av en riddare';

function factoryGlb() {
  const graph = validateCreatureGraph(creatureGraphFromBrief(BRIEF));
  return exportGlb(buildAsset(graph.recipe));
}

function memoryStore() {
  const assets = [];
  const objects = new Map();
  return {
    assets,
    coordinator: {
      async listProjectAssets() { return assets.map(row => ({ ...row })); },
      async getProjectAsset({ assetId }) { return assets.find(row => row.assetId === assetId) ?? null; },
      async putProjectAsset(input) {
        const sha256 = createHash('sha256').update(input.bytes).digest('hex');
        const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1 };
        assets.push(row);
        objects.set(row.objectKey, input.bytes);
        return row;
      }
    },
    bucket: {
      async get(key) {
        const bytes = objects.get(key);
        return bytes ? { async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } } : null;
      }
    }
  };
}

test('Hunyuan3D 2.1 is forbidden and TRELLIS draft cost is the published 512 price', () => {
  assert.equal(isForbiddenProvider('tencent/hunyuan3d-2.1'), true);
  assert.equal(isForbiddenProvider('fal-ai/trellis-2'), false);
  assert.equal(resolutionCostUsd(512), 0.25);
  const job = normalizeCreativeJob({ projectId: 'proj-1', brief: BRIEF, imageUrl: 'https://example.com/concept.png' });
  assert.equal(job.schema, 'nyaninja/creative-production-job/v1');
  assert.equal(job.quality, 'draft');
});

test('fal TRELLIS.2 adapter rejects private image URLs and exhausted budget before fetch', async () => {
  let calls = 0;
  const provider = createFalTrellis2Provider({
    apiKey: 'fal-test',
    fetchImpl: async () => { calls += 1; return new Response('{}'); }
  });
  const denied = await provider.generate({ imageUrl: 'https://127.0.0.1/secret.png', quality: 'draft', budgetUsd: 1 });
  assert.equal(denied.status, 'rejected');
  const broke = await provider.generate({ imageUrl: 'https://example.com/concept.png', quality: 'draft', budgetUsd: 0.1 });
  assert.equal(broke.reason, 'CREATIVE_BUDGET_PREFLIGHT_FAILED');
  assert.equal(calls, 0);
});

test('fal TRELLIS.2 adapter polls the queue, downloads a GLB and writes a license receipt', async () => {
  const glb = factoryGlb();
  const provider = createFalTrellis2Provider({
    apiKey: 'fal-test',
    timeoutMs: 10_000,
    pollIntervalMs: 1,
    fetchImpl: async (url) => {
      if (String(url) === 'https://queue.fal.run/fal-ai/trellis-2') {
        return Response.json({ request_id: 'req_1', status: 'IN_QUEUE' });
      }
      if (String(url).endsWith('/status')) return Response.json({ status: 'COMPLETED' });
      if (String(url).includes('/requests/req_1') && !String(url).endsWith('/status')) {
        return Response.json({ model_glb: { url: 'https://v3.fal.media/files/out.glb' } });
      }
      if (String(url) === 'https://v3.fal.media/files/out.glb') {
        return new Response(glb, { headers: { 'content-type': 'model/gltf-binary' } });
      }
      return new Response('missing', { status: 404 });
    }
  });
  const result = await provider.generate({
    imageUrl: 'https://example.com/concept.png',
    quality: 'draft',
    budgetUsd: 1
  });
  assert.equal(result.status, 'produced');
  assert.equal(result.receipt.licenseReceipt.hunyuan3d21, 'forbidden');
  assert.equal(result.receipt.licenseReceipt.commercialUse, true);
  assert.equal(inspectChatAssetGlb(result.bytes, { profile: 'generic' }).status, 'passed');
});

test('pipeline falls back to the procedural Factory when neural credentials are absent', async () => {
  const store = memoryStore();
  const reservations = [];
  const result = await runCreativeComputeJob({
    input: { projectId: 'proj-1', missionId: 'mission-1', brief: BRIEF, allowNeural: true },
    projectCoordinator: store.coordinator,
    laboratory: createUnavailableCpuLaboratory(),
    godot: createUnavailableGodotAdapter(),
    reserveBudget: async amount => { reservations.push(amount); return { settled: false, amountUsd: amount }; },
    settleBudget: async () => null,
    readAssetBytes: async asset => {
      const stored = await store.coordinator.getProjectAsset({ assetId: asset.assetId });
      return stored.bytes;
    }
  });
  assert.equal(result.status, 'fallback');
  assert.equal(result.winner.source, 'factory');
  assert.equal(result.steps.find(step => step.step === 'geometry_candidate').status, 'fallback');
  assert.equal(result.steps.find(step => step.step === 'rigging').status, 'produced');
  assert.equal(result.gameplay, 'not_run');
  assert.equal(result.visualQuality, 'not_run');
  assert.equal(reservations.length, 0);
  assert.equal(store.assets.length, 1);
});

test('pipeline stores a neural candidate only after Doctor passes and refines only the winner', async () => {
  const store = memoryStore();
  const glb = factoryGlb();
  const qualities = [];
  const result = await runCreativeComputeJob({
    input: {
      projectId: 'proj-1', brief: BRIEF, imageUrl: 'https://example.com/concept.png',
      quality: 'standard', budgetUsd: 1, allowFactoryFallback: false
    },
    projectCoordinator: store.coordinator,
    neuralProvider: {
      id: 'fal-ai/trellis-2',
      async generate({ quality }) {
        qualities.push(quality);
        return {
          status: 'produced',
          bytes: glb,
          sha256: createHash('sha256').update(glb).digest('hex'),
          receipt: { costUsd: quality === 'draft' ? 0.25 : 0.30, licenseReceipt: { hunyuan3d21: 'forbidden' } }
        };
      }
    },
    laboratory: createUnavailableCpuLaboratory(),
    godot: createUnavailableGodotAdapter(),
    reserveBudget: async amountUsd => ({ amountUsd, settled: false }),
    settleBudget: async () => null
  });
  assert.deepEqual(qualities, ['draft', 'standard']);
  assert.equal(result.winner.source, 'neural');
  assert.equal(result.steps.find(step => step.step === 'geometry_winner').status, 'produced');
  assert.equal(result.steps.find(step => step.step === 'cpu_postprocess').status, 'not_run');
  assert.equal(store.assets.length >= 1, true);
});

test('laboratory receipt hashes tool versions and snapshot restore honors TTL and image identity', () => {
  const parsed = parseLaboratoryProbe(JSON.stringify({
    tools: [{ name: 'blender', present: true, version: 'Blender 3.4', path: '/usr/bin/blender' }],
    packages: [{ name: 'trimesh', present: false }]
  }));
  const receipt = createLaboratoryReceipt({
    projectId: 'proj-1',
    tools: parsed.tools,
    packages: parsed.packages,
    probeStdout: 'ok',
    probeExitCode: 0,
    imageIdentity: 'a'.repeat(64)
  });
  assert.equal(verifyLaboratoryReceipt(receipt), true);
  assert.equal(receipt.cuda, false);
  const handle = createSnapshotHandle({
    snapshotId: 'snap-mission-01',
    kind: 'mission',
    imageIdentity: 'a'.repeat(64),
    projectId: 'proj-1',
    jobId: 'ccj-1',
    capturedAt: Date.now()
  });
  const restore = planSnapshotRestore({ missionHandle: handle, imageIdentity: 'a'.repeat(64) });
  assert.equal(restore.status, 'restore');
  const mismatch = planSnapshotRestore({ missionHandle: handle, imageIdentity: 'b'.repeat(64) });
  assert.equal(mismatch.status, 'cold_start');
  const expired = planSnapshotRestore({
    missionHandle: createSnapshotHandle({
      snapshotId: 'snap-mission-01',
      kind: 'mission',
      projectId: 'proj-1',
      jobId: 'ccj-1',
      capturedAt: Date.now() - 31 * 24 * 60 * 60 * 1000
    })
  });
  assert.equal(expired.status, 'expired');
  const freeze = freezeMissionEnvironment({
    job: { jobId: 'ccj-1', projectId: 'proj-1', status: 'fallback' },
    missionState: { status: 'fallback' },
    laboratoryReceipt: receipt,
    snapshotHandle: handle
  });
  const resumed = resumeMissionEnvironment({ freeze, imageIdentity: 'a'.repeat(64) });
  assert.equal(resumed.status, 'resumed');
  assert.equal(resumed.processesPreserved, false);
});

test('Operator tools register progressive run, laboratory probe and resume', async () => {
  const store = memoryStore();
  const tools = createCreativeComputeTools({
    projectCoordinator: store.coordinator,
    projectId: 'proj-1',
    bucket: store.bucket
  });
  assert.deepEqual(tools.map(tool => tool.name), [
    'creative_compute_run', 'creative_laboratory_probe', 'creative_compute_resume'
  ]);
  await assert.rejects(() => tools[0].execute({ brief: BRIEF, providerId: 'hunyuan3d-2.1' }), /CREATIVE_PROVIDER_LICENSE_FORBIDDEN/);
  const probe = await tools[1].execute({});
  assert.equal(probe.status, 'not_run');
});
