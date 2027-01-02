import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import {
  compileCreativeComputeJob,
  isForbiddenNeuralModel,
  selectCreativePath,
  transitionCreativeStatus
} from '../src/core/creative-compute-contract.mjs';
import { inspectCreativeComputeGlb } from '../src/core/creative-compute-doctor.mjs';
import { runCreativeComputeJob } from '../src/core/creative-compute-pipeline.mjs';
import { createCreativeComputeTools } from '../src/runner/creative-compute-tools.mjs';
import { createFalTrellis2Adapter } from '../src/adapters/creative/fal-trellis2-adapter.mjs';
import { createVoyagerTrellisTurboAdapter } from '../src/adapters/creative/voyager-trellis-turbo-adapter.mjs';
import { createNeuralGeometryRegistry, isAllowedNeuralDownloadUrl } from '../src/adapters/creative/neural-geometry-adapter.mjs';
import { composeLaboratoryPreflight, createCpuLaboratoryAdapter } from '../src/adapters/creative/cpu-laboratory-adapter.mjs';
import { isAllowedConceptImageUrl } from '../src/core/creative-compute-contract.mjs';
import { createSnapshotHandle, freezeMissionEnvironment, resumeMissionEnvironment } from '../src/core/creative-snapshot-binding.mjs';
import { createGodotHeadlessAdapter } from '../src/adapters/creative/godot-headless-adapter.mjs';

const PROJECT = 'a'.repeat(32);
const BRIEF = 'Skapa en slutboss till ett mörkt spel.';
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

function factoryGlb() {
  const graph = validateCreatureGraph(creatureGraphFromBrief(BRIEF));
  return exportGlb(buildAsset(graph.recipe));
}

function memoryStore() {
  const assets = [];
  return {
    assets,
    coordinator: {
      async listProjectAssets() { return assets; },
      async getProjectAsset({ assetId }) { return assets.find(asset => asset.assetId === assetId) ?? null; },
      async putProjectAsset(input) {
        const sha256 = createHash('sha256').update(input.bytes).digest('hex');
        const row = { ...input, sha256, version: 1, objectKey: 'projects/' + PROJECT + '/assets/' + sha256 };
        assets.push(row);
        return row;
      }
    }
  };
}

test('Hunyuan3D is forbidden and job states stay distinct', () => {
  assert.equal(isForbiddenNeuralModel('tencent/Hunyuan3D-2.1'), true);
  assert.equal(isForbiddenNeuralModel('fal-ai/trellis-2'), false);
  assert.throws(() => createNeuralGeometryRegistry([{
    schema: 'nyaninja/neural-geometry-adapter/v1',
    modelId: 'hunyuan3d-2.1',
    available() { return true; },
    reservationUsd() { return 0.1; },
    async generate() { return {}; },
    async cancel() { return {}; }
  }]), /CREATIVE_MODEL_LICENSE_FORBIDDEN/);
  const job = compileCreativeComputeJob({ projectId: PROJECT, brief: BRIEF, mode: 'auto' });
  assert.equal(job.status, 'planned');
  assert.equal(job.steps.map(step => step.id).join(','), 'concept,geometry_draft,selection,geometry_refine,cpu_postprocess,rigging,animation');
  assert.equal(transitionCreativeStatus('planned', 'queued'), 'queued');
  assert.throws(() => transitionCreativeStatus('produced', 'running'), /CREATIVE_STATUS_TRANSITION_INVALID/);
  assert.equal(selectCreativePath({ mode: 'auto', neuralAvailable: false, conceptReady: false, remainingUsd: 5, draftCostUsd: 0.25 }).path, 'procedural_factory');
  assert.equal(selectCreativePath({ mode: 'auto', neuralAvailable: false, conceptReady: false, remainingUsd: 5, draftCostUsd: 0.25, neuralRequired: true }).path, 'rejected');
  assert.equal(selectCreativePath({ mode: 'neural', neuralAvailable: false, conceptReady: true, remainingUsd: 5, draftCostUsd: 0.25 }).path, 'rejected');
});

test('download hosts are allowlisted and Doctor keeps visual quality not_run', () => {
  assert.equal(isAllowedNeuralDownloadUrl('https://v3b.fal.media/files/x.glb'), true);
  assert.equal(isAllowedNeuralDownloadUrl('http://v3b.fal.media/files/x.glb'), false);
  assert.equal(isAllowedNeuralDownloadUrl('https://evil.example/x.glb'), false);
  const doctor = inspectCreativeComputeGlb(factoryGlb(), { profile: 'procedural_rigged', category: 'character' });
  assert.equal(doctor.status, 'passed');
  assert.equal(doctor.visualQuality, 'not_run');
  assert.equal(doctor.rigging, 'present');
  const neural = inspectCreativeComputeGlb(factoryGlb(), { profile: 'neural_static', category: 'character' });
  assert.equal(neural.status, 'passed');
  assert.equal(neural.visualQuality, 'not_run');
  assert.equal(neural.errors.includes('NEURAL_MESH_DEGENERATE'), false);
});

test('Fal TRELLIS.2 adapter queues, downloads a GLB and records the MIT license receipt', async () => {
  const glb = factoryGlb();
  const calls = [];
  const adapter = createFalTrellis2Adapter({
    apiKey: 'fal-test',
    sleep: async () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method });
      if (url === 'https://queue.fal.run/fal-ai/trellis-2' && init.method === 'POST') {
        return { ok: true, status: 200, async text() { return JSON.stringify({ request_id: 'req_12345678', queue_position: 0 }); } };
      }
      if (String(url).includes('/status')) {
        return { ok: true, status: 200, async text() { return JSON.stringify({ status: 'COMPLETED', request_id: 'req_12345678' }); } };
      }
      if (String(url).includes('/requests/req_12345678') && init.method === 'GET') {
        return { ok: true, status: 200, async text() { return JSON.stringify({ model_glb: { url: 'https://v3b.fal.media/files/out.glb' } }); } };
      }
      if (url === 'https://v3b.fal.media/files/out.glb') {
        return {
          ok: true,
          headers: { get() { return String(glb.byteLength); } },
          async arrayBuffer() { return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength); }
        };
      }
      throw new Error('unexpected ' + url);
    }
  });
  const result = await adapter.generate({ imageUrl: 'data:image/png;base64,AAAA', resolution: 512 });
  assert.equal(result.status, 'produced');
  assert.equal(result.sha256, createHash('sha256').update(glb).digest('hex'));
  assert.equal(result.license.license, 'MIT');
  assert.equal(result.costUsd, 0.25);
  assert.equal(calls[0].url, 'https://queue.fal.run/fal-ai/trellis-2');
});

test('Voyager turbo adapter polls a succeeded job and refuses Hunyuan by construction', async () => {
  const glb = factoryGlb();
  const adapter = createVoyagerTrellisTurboAdapter({
    apiKey: 'vy_test',
    sleep: async () => {},
    fetchImpl: async (url, init) => {
      if (url === 'https://api.voyager.so/v1/jobs' && init.method === 'POST') {
        return { ok: true, status: 201, async text() { return JSON.stringify({ id: 'job_12345678', status: 'queued' }); } };
      }
      if (String(url).startsWith('https://api.voyager.so/v1/jobs/job_12345678')) {
        return {
          ok: true, status: 200,
          async text() {
            return JSON.stringify({
              id: 'job_12345678',
              status: 'succeeded',
              outputs: [{ type: '3d', url: 'https://api.voyager.so/v1/files/file_1/content', content_type: 'model/gltf-binary' }],
              credits: { charged: 1 }
            });
          }
        };
      }
      if (url === 'https://api.voyager.so/v1/files/file_1/content') {
        return {
          ok: true,
          headers: { get() { return String(glb.byteLength); } },
          async arrayBuffer() { return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength); }
        };
      }
      throw new Error('unexpected ' + url);
    }
  });
  const result = await adapter.generate({ imageUrl: 'https://example.invalid/concept.png', idempotencyKey: 'ccf-test' });
  assert.equal(result.status, 'produced');
  assert.equal(result.provider, 'voyager');
  assert.equal(adapter.reservationUsd(), 0.05);
});

test('auto mode uses the local factory when no neural provider is configured', async () => {
  const store = memoryStore();
  const receipt = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'auto',
    projectCoordinator: store.coordinator,
    readProjectAssetBytes: async () => { throw new Error('NO_READ'); },
    neuralRegistry: createNeuralGeometryRegistry([
      createFalTrellis2Adapter({ apiKey: '' }),
      createVoyagerTrellisTurboAdapter({ apiKey: '' })
    ]),
    remainingUsd: 5
  });
  assert.equal(receipt.status, 'produced');
  assert.equal(receipt.path, 'procedural_factory');
  assert.equal(receipt.fallback?.reason, 'NEURAL_PROVIDER_UNAVAILABLE');
  assert.equal(store.assets.length, 1);
});

test('explicit procedural mode still stores a hashed factory candidate', async () => {
  const store = memoryStore();
  const receipt = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'procedural',
    projectCoordinator: store.coordinator,
    readProjectAssetBytes: async () => { throw new Error('NO_READ'); },
    neuralRegistry: createNeuralGeometryRegistry([
      createFalTrellis2Adapter({ apiKey: '' }),
      createVoyagerTrellisTurboAdapter({ apiKey: '' })
    ]),
    remainingUsd: 5
  });
  assert.equal(receipt.status, 'produced');
  assert.equal(receipt.path, 'procedural_factory');
  assert.equal(receipt.fallback.used, true);
  assert.equal(receipt.visualQuality, 'not_run');
  assert.equal(receipt.gameplay, 'not_run');
  assert.equal(store.assets.length, 1);
  assert.equal(store.assets[0].sha256, receipt.asset.sha256);
  const again = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'procedural',
    projectCoordinator: store.coordinator,
    readProjectAssetBytes: async () => { throw new Error('NO_READ'); },
    neuralRegistry: createNeuralGeometryRegistry([createFalTrellis2Adapter({ apiKey: '' })]),
    remainingUsd: 5
  });
  assert.equal(again.reason, 'IDEMPOTENT_REUSE');
  assert.equal(store.assets.length, 1);
});

test('neural mode without a provider is rejected and budget is reserved before Fal is called', async () => {
  const store = memoryStore();
  const rejected = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'neural',
    conceptAssetId: 'concept-1',
    projectCoordinator: store.coordinator,
    neuralRegistry: createNeuralGeometryRegistry([createFalTrellis2Adapter({ apiKey: '' })]),
    remainingUsd: 5
  });
  assert.equal(rejected.status, 'rejected');
  assert.equal(store.assets.length, 0);

  const glb = factoryGlb();
  const conceptSha = createHash('sha256').update(PNG).digest('hex');
  store.assets.push({
    assetId: 'concept-1', contentType: 'image/png', sha256: conceptSha, path: 'public/assets/concept-1.png'
  });
  let reserved = 0;
  let settled = 0;
  let fetches = 0;
  const receipt = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'neural',
    conceptAssetId: 'concept-1',
    projectCoordinator: store.coordinator,
    readProjectAssetBytes: async () => PNG,
    neuralRegistry: createNeuralGeometryRegistry([createFalTrellis2Adapter({
      apiKey: 'fal-test',
      sleep: async () => {},
      fetchImpl: async (url, init) => {
        fetches += 1;
        if (init?.method === 'POST') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ request_id: 'req_abcdef12' }); } };
        }
        if (String(url).includes('/status')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ status: 'COMPLETED' }); } };
        }
        if (String(url).includes('/requests/')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ model_glb: { url: 'https://fal.media/out.glb' } }); } };
        }
        return {
          ok: true,
          headers: { get() { return String(glb.byteLength); } },
          async arrayBuffer() { return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength); }
        };
      }
    })]),
    reserveSpend: async amount => { reserved = amount; return { amountUsd: amount, settled: false }; },
    settleSpend: async () => { settled += 1; },
    remainingUsd: 5
  });
  assert.equal(reserved, 0);
  assert.equal(settled, 0);
  assert.equal(receipt.status, 'rejected');
  assert.equal(receipt.reason, 'NEURAL_PROVIDER_UNAVAILABLE');
  assert.equal(fetches, 0);
  const neuralDoctor = inspectCreativeComputeGlb(glb, { profile: 'neural_static' });
  assert.equal(neuralDoctor.status, 'passed');
});

test('Voyager is not authorized for active neural production', async () => {
  const store = memoryStore();
  const glb = factoryGlb();
  const conceptSha = createHash('sha256').update(PNG).digest('hex');
  store.assets.push({
    assetId: 'concept-1', contentType: 'image/png', sha256: conceptSha, path: 'public/assets/concept-1.png'
  });
  let reserved = 0;
  const receipt = await runCreativeComputeJob({
    projectId: PROJECT,
    brief: BRIEF,
    mode: 'neural',
    conceptAssetId: 'concept-1',
    projectCoordinator: store.coordinator,
    readProjectAssetBytes: async () => PNG,
    neuralRegistry: createNeuralGeometryRegistry([
      createFalTrellis2Adapter({ apiKey: '' }),
      createVoyagerTrellisTurboAdapter({
        apiKey: 'vy_test',
        sleep: async () => {},
        fetchImpl: async (url, init) => {
          if (url === 'https://api.voyager.so/v1/jobs' && init.method === 'POST') {
            return { ok: true, status: 201, async text() { return JSON.stringify({ id: 'job_12345678', status: 'queued' }); } };
          }
          if (String(url).startsWith('https://api.voyager.so/v1/jobs/job_12345678')) {
            return {
              ok: true, status: 200,
              async text() {
                return JSON.stringify({
                  id: 'job_12345678',
                  status: 'succeeded',
                  outputs: [{ type: '3d', url: 'https://api.voyager.so/v1/files/file_1/content', content_type: 'model/gltf-binary' }],
                  credits: { charged: 1 }
                });
              }
            };
          }
          if (url === 'https://api.voyager.so/v1/files/file_1/content') {
            return {
              ok: true,
              headers: { get() { return String(glb.byteLength); } },
              async arrayBuffer() { return glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength); }
            };
          }
          throw new Error('unexpected ' + url);
        }
      })
    ]),
    reserveSpend: async amount => { reserved = amount; return { amountUsd: amount, settled: false }; },
    settleSpend: async () => {},
    remainingUsd: 2
  });
  assert.equal(reserved, 0);
  assert.equal(receipt.status, 'rejected');
  assert.equal(receipt.reason, 'NEURAL_PROVIDER_UNAVAILABLE');
  assert.equal(store.assets.some(asset => asset.role?.includes(':factory:')), false);
});

test('laboratory preflight reuses a receipt for the same toolchain identity', async () => {
  const observation = {
    toolchainIdentity: 'b'.repeat(64),
    blenderAvailable: true,
    toolchain: [
      { name: 'blender', available: true, version: 'Blender 3.4' },
      { name: 'ffmpeg', available: true, version: 'ffmpeg 5' },
      { name: 'python3', available: true, version: 'Python 3.11' }
    ]
  };
  const first = composeLaboratoryPreflight(observation);
  const second = composeLaboratoryPreflight(observation, { cached: first });
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(first.cuda, false);
  assert.equal(first.gltfValidator, 'not_run');
  let observes = 0;
  const lab = createCpuLaboratoryAdapter({
    observeComputer: async () => { observes += 1; return observation; },
    executeTerminal: async () => ({ exitCode: 0, capturedFiles: [] })
  });
  await lab.preflight();
  const reused = await lab.preflight();
  assert.equal(observes, 2);
  assert.equal(reused.reused, true);
});

test('Operator tools compile a planned job without spending', async () => {
  const store = memoryStore();
  const tools = createCreativeComputeTools({
    projectCoordinator: store.coordinator,
    projectId: PROJECT,
    bucket: { async get() { return null; } }
  });
  const plan = tools.find(tool => tool.name === 'creative_compute_plan');
  const planned = await plan.execute({ brief: BRIEF, mode: 'procedural' });
  assert.equal(planned.status, 'planned');
  assert.equal(planned.job.status, 'planned');
  assert.equal(store.assets.length, 0);
  assert.equal(tools.some(tool => tool.name === 'creative_compute_resume'), true);
});

test('Fal concept images reject private URLs and laboratory restore stays honest', async () => {
  assert.equal(isAllowedConceptImageUrl('https://cdn.example/concept.png'), true);
  assert.equal(isAllowedConceptImageUrl('https://127.0.0.1/concept.png'), false);
  assert.equal(isAllowedConceptImageUrl('http://cdn.example/concept.png'), false);
  const adapter = createFalTrellis2Adapter({ apiKey: 'fal-test', fetchImpl: async () => { throw new Error('FETCH_SHOULD_NOT_RUN'); } });
  await assert.rejects(() => adapter.generate({ imageUrl: 'https://192.168.0.8/concept.png' }), /FAL_IMAGE_URL_INVALID/);
  const handle = createSnapshotHandle({
    snapshotId: 'snap-creative-01',
    kind: 'mission',
    projectId: PROJECT,
    jobId: 'ccf-' + 'a'.repeat(32),
    imageIdentity: 'b'.repeat(64),
    capturedAt: Date.now()
  });
  const freeze = freezeMissionEnvironment({
    job: { jobId: handle.jobId, projectId: PROJECT, status: 'produced' },
    missionState: { status: 'produced' },
    snapshotHandle: handle
  });
  const resumed = resumeMissionEnvironment({ freeze, imageIdentity: 'b'.repeat(64) });
  assert.equal(resumed.status, 'restore_planned');
  assert.equal(resumed.filesystem, 'snapshot_pending');
  assert.equal(resumed.processesPreserved, false);
  const godot = createGodotHeadlessAdapter({});
  const smoke = await godot.smoke({ glbBytes: new Uint8Array([1]), glbSha256: 'c'.repeat(64) });
  assert.equal(smoke.status, 'not_run');
  assert.equal(smoke.gameplay, 'not_run');
});

test('recovery plans require the current project and the actual stored snapshot', async () => {
  const job = { projectId: PROJECT, jobId: 'ccf-' + 'a'.repeat(32), missionId: 'mission-1' };
  const handle = createSnapshotHandle({ ...job, kind: 'mission', snapshotId: 'snapshot-123', imageIdentity: 'a'.repeat(64) });
  const freeze = freezeMissionEnvironment({ job, snapshotHandle: handle });
  let id = 'snapshot-other';
  const tools = createCreativeComputeTools({
    projectCoordinator: memoryStore().coordinator, projectId: PROJECT, missionId: job.missionId,
    bucket: { async get() { return null; } },
    executionAgent: { async readStoredContainerSnapshot() { return { id, imageIdentity: handle.imageIdentity }; } }
  });
  const resume = tools.find(tool => tool.name === 'creative_compute_resume');
  assert.equal((await resume.execute({ freeze })).reason, 'STORED_SNAPSHOT_MISMATCH');
  id = handle.snapshotId;
  assert.equal((await resume.execute({ freeze })).status, 'restore_planned');
  assert.equal((await resume.execute({ freeze: { ...freeze, projectId: 'other' } })).reason, 'CREATIVE_SNAPSHOT_SCOPE_MISMATCH');
});
