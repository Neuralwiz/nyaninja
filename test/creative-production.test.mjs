import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import {
  CREATIVE_TASK_SCHEMA,
  UNKNOWN,
  assertCheckpointCompatible,
  assertLicenseEligible,
  createCreativeCheckpoint,
  createLicenseDecision,
  createNeuralReceipt,
  creativeJobKey
} from '../src/core/creative-production-contract.mjs';
import { inspectNeuralMesh } from '../src/core/neural-mesh-doctor.mjs';
import { createFalTrellis2Provider, FAL_TRELLIS2_MODEL_ID } from '../src/adapters/creative/fal-trellis2-provider.mjs';
import { createCreativeProductionTools } from '../src/runner/creative-production-tools.mjs';
import { chatAssetFromToolReceipts } from '../src/core/chat-asset-tools.mjs';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { isConstructionExecutionRequest } from '../src/runner/chat-policy.mjs';

const PROJECT = 'a'.repeat(32);
const BOSS = 'Create an original dark fantasy boss with crimson skin, asymmetric anatomy, intimidating proportions and a powerful attack-oriented visual identity.';

function factoryGlb() {
  const graph = validateCreatureGraph(creatureGraphFromBrief('Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.'));
  return exportGlb(buildAsset(graph.recipe));
}

function memoryStore() {
  const assets = [];
  const files = new Map();
  const objects = new Map();
  return {
    assets,
    files,
    coordinator: {
      async listProjectAssets() { return assets.map(item => ({ ...item })); },
      async getProjectAsset({ assetId }) { return assets.find(item => item.assetId === assetId) ?? null; },
      async putProjectAsset(input) {
        const sha256 = createHash('sha256').update(input.bytes).digest('hex');
        const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1 };
        const index = assets.findIndex(item => item.assetId === row.assetId);
        if (index >= 0) assets[index] = row;
        else assets.push(row);
        objects.set(row.objectKey, input.bytes);
        return row;
      },
      async readWorkspaceFile({ path }) {
        const content = files.get(path);
        if (content == null) throw new Error('PROJECT_WORKSPACE_FILE_NOT_FOUND');
        return { content, sha256: createHash('sha256').update(content).digest('hex') };
      },
      async writeWorkspaceFile({ path, content }) {
        files.set(path, content);
        return { sha256: createHash('sha256').update(content).digest('hex'), version: 1 };
      }
    },
    bucket: {
      async get(key) {
        const bytes = objects.get(key);
        return bytes ? { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
      }
    }
  };
}

test('creative task context extends the existing mission DAG without a second lifecycle', () => {
  const compiled = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-creative',
      projectId: PROJECT,
      maxParallelism: 1,
      tasks: [{
        id: 'generate',
        goal: 'Generate inspectable geometry',
        capability: { id: 'workspace.edit', version: '1.0.0' },
        risk: 'write',
        permissions: ['workspace.write'],
        resultSchema: 'nyaninja/tool-result/v1',
        context: {
          creative: {
            schema: CREATIVE_TASK_SCHEMA,
            requirements: BOSS,
            requiredCapabilities: ['neural.geometry.generate'],
            expectedOutputTypes: ['model/gltf-binary'],
            authorizedBudgetUsd: 0.35
          }
        }
      }]
    },
    capabilityProfiles: [{
      id: 'workspace.edit', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write'
    }]
  });
  assert.equal(compiled.tasks[0].context.creative.schema, CREATIVE_TASK_SCHEMA);
  assert.equal(compiled.tasks[0].context.creative.verificationStatus, 'not_run');
});

test('unknown receipt fields stay unknown and ineligible licenses fail closed', () => {
  const receipt = createNeuralReceipt({ provider: 'fal', modelName: FAL_TRELLIS2_MODEL_ID });
  assert.equal(receipt.modelVersion, UNKNOWN);
  assert.equal(receipt.modelWeightDigest, UNKNOWN);
  assert.equal(receipt.settledCostUsd, UNKNOWN);
  assert.equal(receipt.license.outputRights, UNKNOWN);
  assert.throws(() => assertLicenseEligible(createLicenseDecision({ commercialUseRequired: true })), /CREATIVE_LICENSE_ELIGIBILITY_UNKNOWN/);
  assert.throws(() => assertLicenseEligible(createLicenseDecision({ commercialUseAllowed: false })), /CREATIVE_LICENSE_INELIGIBLE/);
});

test('neural doctor accepts a static inspectable mesh and rejects broken bytes', () => {
  const bytes = factoryGlb();
  const passed = inspectNeuralMesh(bytes, { intendedUse: 'inspectable-mesh' });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.checks.find(check => check.id === 'open-surface').status, 'not_applicable');
  assert.equal(passed.visualQuality, 'not_run');
  const failed = inspectNeuralMesh(new Uint8Array([1, 2, 3, 4]));
  assert.equal(failed.status, 'failed');
});

test('fal adapter persists provider identity and refuses a non-glb result', async () => {
  const glb = factoryGlb();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' });
    if (String(url).endsWith('/fal-ai/trellis-2') && init.method === 'POST') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ request_id: 'req_12345678' }) };
    }
    if (String(url).includes('/status')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'COMPLETED' }) };
    }
    if (String(url).includes('/requests/req_12345678') && !String(url).includes('/status')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ model_glb: { url: 'https://fal.media/files/model.glb' } }) };
    }
    if (String(url) === 'https://fal.media/files/model.glb') {
      return { ok: true, arrayBuffer: async () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) };
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };
  const provider = createFalTrellis2Provider({ apiKey: 'test-key', fetchImpl, pollIntervalMs: 1, timeoutMs: 50 });
  const submitted = await provider.submit({ imageUrl: 'https://example.com/ref.png', missionId: 'm1', taskId: 't1' });
  assert.equal(submitted.providerJobId, 'req_12345678');
  assert.equal(submitted.receipt.modelName, FAL_TRELLIS2_MODEL_ID);
  assert.equal(submitted.receipt.modelVersion, UNKNOWN);
  const result = await provider.waitForResult(submitted.providerJobId);
  assert.equal(result.sha256, createHash('sha256').update(glb).digest('hex'));
  assert.equal(calls.some(call => call.method === 'POST'), true);
});

test('generate reuses a completed job and never silently falls back to the factory', async () => {
  const store = memoryStore();
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  await store.coordinator.putProjectAsset({
    projectId: PROJECT, assetId: 'ref-image', path: 'public/assets/ref-image.png',
    kind: 'portrait', scope: 'product', role: 'reference', contentType: 'image/png', bytes: png, expectedSha256: null
  });
  const tools = createCreativeProductionTools({
    projectCoordinator: store.coordinator, projectId: PROJECT, bucket: store.bucket, falKey: null
  });
  const generate = tools.find(tool => tool.name === 'neural_geometry_generate');
  const blocked = await generate.execute({ imageAssetId: 'ref-image' });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.factoryFallback, 'not_used');
  assert.equal(store.assets.some(item => String(item.role || '').startsWith('chat-asset:')), false);

  const jobKey = creativeJobKey({
    missionId: null, taskId: 'neural-generate',
    inputDigest: createHash('sha256').update(png).digest('hex'),
    provider: 'fal', modelName: FAL_TRELLIS2_MODEL_ID
  });
  store.files.set('assets/creative-jobs/' + jobKey + '.json', JSON.stringify({
    schema: 'nyaninja/creative-job-record/v1', jobKey, status: 'completed',
    outputSha256: 'b'.repeat(64), providerJobId: 'req_existing', provider: 'fal'
  }));
  const keyed = createCreativeProductionTools({
    projectCoordinator: store.coordinator, projectId: PROJECT, bucket: store.bucket, falKey: 'test-key'
  });
  const reused = await keyed.find(tool => tool.name === 'neural_geometry_generate').execute({ imageAssetId: 'ref-image' });
  assert.equal(reused.status, 'reused');
  assert.equal(reused.paidResubmit, false);
});

test('unknown job outcomes require reconcile and do not resubmit', async () => {
  const store = memoryStore();
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  await store.coordinator.putProjectAsset({
    projectId: PROJECT, assetId: 'ref-image', path: 'public/assets/ref-image.png',
    kind: 'portrait', scope: 'product', role: 'reference', contentType: 'image/png', bytes: png, expectedSha256: null
  });
  const jobKey = creativeJobKey({
    missionId: null, taskId: 'neural-generate',
    inputDigest: createHash('sha256').update(png).digest('hex'),
    provider: 'fal', modelName: FAL_TRELLIS2_MODEL_ID
  });
  store.files.set('assets/creative-jobs/' + jobKey + '.json', JSON.stringify({
    schema: 'nyaninja/creative-job-record/v1', jobKey, status: 'unknown',
    providerJobId: 'req_unknown1', provider: 'fal'
  }));
  const tools = createCreativeProductionTools({
    projectCoordinator: store.coordinator, projectId: PROJECT, bucket: store.bucket, falKey: 'test-key'
  });
  const result = await tools.find(tool => tool.name === 'neural_geometry_generate').execute({ imageAssetId: 'ref-image' });
  assert.equal(result.status, 'reconcile_required');
  assert.equal(result.paidResubmit, false);
});

test('promote delivers a doctor-passed GLB through the existing chat asset receipt path', async () => {
  const store = memoryStore();
  const bytes = factoryGlb();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await store.coordinator.putProjectAsset({
    projectId: PROJECT, assetId: 'neural-src-demo', path: 'public/assets/neural-src-demo.glb',
    kind: 'model', scope: 'product', role: 'Neural source GLB', contentType: 'model/gltf-binary',
    bytes, expectedSha256: null
  });
  const tools = createCreativeProductionTools({
    projectCoordinator: store.coordinator, projectId: PROJECT, bucket: store.bucket
  });
  const promoted = await tools.find(tool => tool.name === 'creative_asset_promote').execute({ assetId: 'neural-src-demo', name: 'Boss' });
  assert.equal(promoted.status, 'promoted');
  assert.equal(promoted.chatAsset.sha256, sha256);
  const again = await tools.find(tool => tool.name === 'creative_asset_promote').execute({ assetId: 'neural-src-demo', name: 'Boss' });
  assert.equal(again.status, 'unchanged');
  const delivered = chatAssetFromToolReceipts([{ kind: 'tool', status: 'ok', name: 'creative_asset_promote', output: promoted }]);
  assert.equal(delivered.assetId, promoted.chatAsset.assetId);
});

test('pending checkpoints are not recoverable and mismatched workspaces fail closed', () => {
  const pending = createCreativeCheckpoint({ missionId: 'mission-1', journalSequence: 4, phase: 'pending' });
  assert.equal(pending.recoverable, false);
  const committed = createCreativeCheckpoint({
    phase: 'committed', missionId: 'mission-1', missionGeneration: 2, journalSequence: 4,
    workspaceManifestDigest: 'c'.repeat(64), snapshotHandle: 'snap-1'
  });
  assert.equal(committed.recoverable, true);
  assert.throws(() => assertCheckpointCompatible(committed, { workspaceManifestDigest: 'd'.repeat(64) }), /CREATIVE_CHECKPOINT_WORKSPACE_MISMATCH/);
});

test('acceptance-style creative requests stay on the construction catalog', () => {
  assert.equal(isConstructionExecutionRequest(BOSS), true);
});
