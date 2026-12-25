/**
 * Operator tools for creative production. Each tool is a capability on the
 * existing registry. This module does not schedule a second lifecycle.
 */
import { inspectNeuralMesh } from '../core/neural-mesh-doctor.mjs';
import { inspectMeshInLaboratory } from '../core/creative-laboratory.mjs';
import { readProjectAssetBytes } from '../core/chat-asset-tools.mjs';
import {
  CREATIVE_CAPABILITY_CATALOG,
  UNKNOWN,
  assertLicenseEligible,
  classifyProviderFailure,
  createCreativeCheckpoint,
  createCreativeJobRecord,
  createNeuralReceipt,
  creativeJobKey,
  creativeJobPath,
  sha256Hex
} from '../core/creative-production-contract.mjs';
import { createFalTrellis2Provider, FAL_TRELLIS2_LICENSE, FAL_TRELLIS2_MODEL_ID } from '../adapters/creative/fal-trellis2-provider.mjs';
import { createUnavailableNeuralProvider } from '../adapters/creative/neural-geometry-provider.mjs';

const fail = code => { throw new Error(code); };
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif']);

function bytesToDataUrl(bytes, contentType) {
  return 'data:' + contentType + ';base64,' + Buffer.from(bytes).toString('base64');
}

async function readWorkspaceRecord(projectCoordinator, path) {
  if (typeof projectCoordinator?.readWorkspaceFile !== 'function') return null;
  try {
    const part = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 24000 });
    if (typeof part?.content !== 'string' || !part.content) return null;
    return { value: JSON.parse(part.content), sha256: part.sha256 ?? null };
  } catch {
    return null;
  }
}

async function writeJsonWorkspace(projectCoordinator, path, value, missionFence) {
  if (typeof projectCoordinator?.writeWorkspaceFile !== 'function') fail('CREATIVE_JOB_STORE_UNAVAILABLE');
  const content = JSON.stringify(value);
  const existing = await readWorkspaceRecord(projectCoordinator, path);
  await projectCoordinator.writeWorkspaceFile({
    path,
    content,
    mode: existing ? 'replace' : 'create',
    expectedSha256: existing?.sha256 ?? null,
    ...(missionFence ? { missionRunFence: missionFence } : {})
  });
}

export function createCreativeProductionTools({
  projectCoordinator,
  projectId,
  bucket,
  emit,
  getMissionRunFence,
  executionAgent = null,
  falKey = null,
  reserveSpend = null,
  settleSpend = null,
  chatImages = [],
  missionId = null,
  loadBinaryAssets = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.listProjectAssets !== 'function' ||
      typeof projectCoordinator?.putProjectAsset !== 'function') {
    fail('CREATIVE_PRODUCTION_ADAPTERS_REQUIRED');
  }

  const provider = typeof falKey === 'string' && falKey.trim()
    ? createFalTrellis2Provider({ apiKey: falKey })
    : createUnavailableNeuralProvider({ reason: 'FAL_KEY_NOT_CONFIGURED' });
  const readBytes = readProjectAssetBytes(projectCoordinator, projectId, bucket);
  const fence = () => (typeof getMissionRunFence === 'function' ? getMissionRunFence() : null);

  const resolveImage = async ({ imageAssetId = null, imageUrl = null, useAttachedImage = false } = {}) => {
    if (typeof imageUrl === 'string' && imageUrl.startsWith('https://')) {
      return { imageUrl, digest: sha256Hex(imageUrl), source: 'url' };
    }
    if (useAttachedImage === true && Array.isArray(chatImages) && typeof chatImages[0] === 'string' && chatImages[0].startsWith('data:image/')) {
      return { imageUrl: chatImages[0], digest: sha256Hex(chatImages[0]), source: 'chat-attachment' };
    }
    if (typeof imageAssetId === 'string' && imageAssetId) {
      const assets = await projectCoordinator.listProjectAssets({ projectId });
      const asset = assets.find(item => item.assetId === imageAssetId && IMAGE_TYPES.has(item.contentType));
      if (!asset || !readBytes) fail('NEURAL_IMAGE_ASSET_NOT_FOUND');
      const bytes = await readBytes(asset);
      if (sha256Hex(bytes) !== asset.sha256) fail('NEURAL_IMAGE_HASH_MISMATCH');
      return { imageUrl: bytesToDataUrl(bytes, asset.contentType), digest: asset.sha256, source: 'project-asset', assetId: asset.assetId };
    }
    fail('NEURAL_IMAGE_INPUT_REQUIRED');
  };

  const persistJob = async record => {
    await writeJsonWorkspace(projectCoordinator, creativeJobPath(record.jobKey), record, fence());
    return record;
  };

  return [
    {
      name: 'creative_capability_discover',
      description: 'Discover compatible creative production capabilities, provider availability, required inputs and verification needs. Does not generate assets or spend budget. Neural geometry currently requires an image input; TRELLIS.2 is not interchangeable with TRELLIS.2 Turbo.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const discovery = await provider.discover();
        return {
          status: 'ok',
          capabilities: CREATIVE_CAPABILITY_CATALOG,
          provider: discovery,
          factoryFallback: 'explicit_only',
          liveNeuralGeneration: discovery.available === true ? 'available' : 'blocked',
          godotHeadless: 'not_run'
        };
      }
    },
    {
      name: 'neural_geometry_generate',
      description: 'Submit one hosted image-to-3D job through the provider-neutral neural adapter. Persists the provider job id immediately. Reuses a completed job for the same input digest. Unknown outcomes are reconciled and never blindly resubmitted. Does not fall back to the procedural factory.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          imageAssetId: { type: 'string', minLength: 2, maxLength: 64 },
          imageUrl: { type: 'string', minLength: 8, maxLength: 2000 },
          useAttachedImage: { type: 'boolean' },
          resolution: { type: 'integer', enum: [512, 1024, 1536] },
          taskId: { type: 'string', minLength: 1, maxLength: 64 },
          requirements: { type: 'string', minLength: 1, maxLength: 1200 }
        },
        additionalProperties: false
      },
      execute: async ({ imageAssetId = null, imageUrl = null, useAttachedImage = false, resolution = 1024, taskId = 'neural-generate', requirements = '' } = {}) => {
        assertLicenseEligible(FAL_TRELLIS2_LICENSE);
        if (provider.available() !== true) {
          return { status: 'blocked', reason: 'FAL_KEY_NOT_CONFIGURED', neuralGeneration: 'not_run', factoryFallback: 'not_used' };
        }
        const image = await resolveImage({ imageAssetId, imageUrl, useAttachedImage });
        const jobKey = creativeJobKey({
          missionId, taskId, inputDigest: image.digest, provider: provider.id, modelName: FAL_TRELLIS2_MODEL_ID
        });
        const existing = (await readWorkspaceRecord(projectCoordinator, creativeJobPath(jobKey)))?.value ?? null;
        if (existing?.status === 'completed' && existing.outputSha256) {
          return { status: 'reused', job: existing, neuralGeneration: 'reused', paidResubmit: false };
        }
        if (existing?.providerJobId && existing.providerJobId !== UNKNOWN && existing.status !== 'failed') {
          return {
            status: 'reconcile_required',
            reason: existing.status === 'unknown' ? 'NEURAL_JOB_OUTCOME_UNKNOWN' : 'NEURAL_JOB_ALREADY_SUBMITTED',
            job: existing,
            paidResubmit: false
          };
        }
        const estimate = await provider.estimateCost({ resolution });
        let reservation = null;
        if (typeof reserveSpend === 'function') reservation = await reserveSpend(estimate.reservedCostUsd);
        const started = Date.now();
        let submitted;
        try {
          submitted = await provider.submit({
            imageUrl: image.imageUrl,
            resolution,
            missionId,
            taskId,
            executionClaim: fence()?.claimId ?? UNKNOWN,
            inputDigest: image.digest
          });
        } catch (error) {
          if (reservation && typeof settleSpend === 'function') await settleSpend(reservation, { costUsd: 0, costSource: 'estimate' }, 'failed');
          return { status: 'failed', reason: String(error?.code || error?.message || 'FAL_SUBMIT_FAILED'), failureClass: classifyProviderFailure(error), factoryFallback: 'not_used' };
        }
        const queued = createCreativeJobRecord({
          jobKey, missionId, taskId, executionClaim: fence()?.claimId ?? UNKNOWN,
          inputDigest: image.digest, provider: provider.id, modelName: FAL_TRELLIS2_MODEL_ID,
          modelVersion: UNKNOWN, providerJobId: submitted.providerJobId,
          reservationId: reservation?.reservationId ?? UNKNOWN, status: 'queued',
          updatedAt: new Date().toISOString()
        });
        await persistJob(queued);
        try {
          const result = await provider.waitForResult(submitted.providerJobId, { timeoutMs: 70_000 });
          const sha256 = result.sha256;
          const assetId = 'neural-src-' + sha256.slice(0, 24);
          const path = 'public/assets/' + assetId + '.glb';
          const assets = await projectCoordinator.listProjectAssets({ projectId });
          if (!assets.some(item => item.assetId === assetId && item.sha256 === sha256)) {
            await projectCoordinator.putProjectAsset({
              projectId, assetId, path, kind: 'model', scope: 'product',
              role: 'Neural source GLB:' + FAL_TRELLIS2_MODEL_ID,
              contentType: 'model/gltf-binary', bytes: result.bytes, expectedSha256: null
            });
          }
          const receipt = createNeuralReceipt({
            ...submitted.receipt,
            outputArtifactDigests: [sha256],
            outputFormat: 'model/gltf-binary',
            finishedAt: new Date().toISOString(),
            durationMs: Date.now() - started,
            settledCostUsd: UNKNOWN,
            status: 'completed'
          });
          const completed = createCreativeJobRecord({ ...queued, status: 'completed', outputSha256: sha256, updatedAt: new Date().toISOString() });
          await persistJob(completed);
          if (reservation && typeof settleSpend === 'function') {
            await settleSpend(reservation, { costUsd: estimate.estimatedCostUsd, costSource: 'estimate' }, 'completed');
          }
          if (typeof emit === 'function') emit({ type: 'creative.neural_completed', assetId, sha256, providerJobId: submitted.providerJobId });
          return {
            status: 'generated',
            assetId, path, sha256,
            requirements: requirements || null,
            receipt,
            job: completed,
            settledCostUsd: UNKNOWN,
            factoryFallback: 'not_used'
          };
        } catch (error) {
          const failureClass = classifyProviderFailure(error);
          const unknown = failureClass === 'timeout' || failureClass === 'unknown_outcome';
          const next = createCreativeJobRecord({
            ...queued,
            status: unknown ? 'unknown' : 'failed',
            updatedAt: new Date().toISOString()
          });
          await persistJob(next);
          if (!unknown && reservation && typeof settleSpend === 'function') {
            await settleSpend(reservation, { costUsd: 0, costSource: 'estimate' }, 'failed');
          }
          return {
            status: unknown ? 'unknown' : 'failed',
            reason: String(error?.code || error?.message || 'NEURAL_GENERATION_FAILED'),
            failureClass,
            job: next,
            paidResubmit: false,
            factoryFallback: 'not_used'
          };
        }
      }
    },
    {
      name: 'neural_geometry_reconcile',
      description: 'Reconcile an existing hosted neural job by persisted provider job id. Never submits a second paid job for an unknown or in-flight outcome.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: { jobKey: { type: 'string', minLength: 64, maxLength: 64 } },
        required: ['jobKey'],
        additionalProperties: false
      },
      execute: async ({ jobKey }) => {
        const existing = (await readWorkspaceRecord(projectCoordinator, creativeJobPath(jobKey)))?.value ?? null;
        if (!existing?.providerJobId || existing.providerJobId === UNKNOWN) fail('NEURAL_JOB_NOT_FOUND');
        if (existing.status === 'completed' && existing.outputSha256) {
          return { status: 'reused', job: existing, paidResubmit: false };
        }
        if (provider.available() !== true) return { status: 'blocked', reason: 'FAL_KEY_NOT_CONFIGURED', job: existing };
        const current = await provider.status(existing.providerJobId);
        if (current.status !== 'COMPLETED') {
          const next = createCreativeJobRecord({ ...existing, status: current.status === 'FAILED' ? 'failed' : 'unknown', updatedAt: new Date().toISOString() });
          await persistJob(next);
          return { status: next.status, job: next, providerStatus: current.status, paidResubmit: false };
        }
        const result = await provider.result(existing.providerJobId);
        const assetId = 'neural-src-' + result.sha256.slice(0, 24);
        const path = 'public/assets/' + assetId + '.glb';
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        if (!assets.some(item => item.assetId === assetId)) {
          await projectCoordinator.putProjectAsset({
            projectId, assetId, path, kind: 'model', scope: 'product',
            role: 'Neural source GLB:' + FAL_TRELLIS2_MODEL_ID,
            contentType: 'model/gltf-binary', bytes: result.bytes, expectedSha256: null
          });
        }
        const completed = createCreativeJobRecord({ ...existing, status: 'completed', outputSha256: result.sha256, updatedAt: new Date().toISOString() });
        await persistJob(completed);
        return { status: 'generated', assetId, path, sha256: result.sha256, job: completed, paidResubmit: false };
      }
    },
    {
      name: 'laboratory_mesh_inspect',
      description: 'Inspect a stored GLB in the CPU laboratory and return a LaboratoryReceipt plus JSON geometry report. Does not transfer GLB bytes through chat.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: {
        type: 'object',
        properties: { assetId: { type: 'string', minLength: 2, maxLength: 64 } },
        required: ['assetId'],
        additionalProperties: false
      },
      execute: async ({ assetId }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const asset = assets.find(item => item.assetId === assetId && item.contentType === 'model/gltf-binary');
        if (!asset || !readBytes) fail('CREATIVE_ASSET_NOT_FOUND');
        const bytes = await readBytes(asset);
        if (sha256Hex(bytes) !== asset.sha256) fail('CREATIVE_ASSET_HASH_MISMATCH');
        const snapshot = typeof projectCoordinator.getWorkspaceExecutionSnapshot === 'function'
          ? await projectCoordinator.getWorkspaceExecutionSnapshot().catch(() => null) : null;
        const binaryAssets = typeof loadBinaryAssets === 'function' ? await loadBinaryAssets() : [];
        return inspectMeshInLaboratory({
          bytes, missionId, executionClaim: fence()?.claimId ?? UNKNOWN,
          executionAgent, workspaceSnapshot: snapshot, binaryAssets, missionFence: fence(),
          candidatePath: asset.path, candidateSha256: asset.sha256
        });
      }
    },
    {
      name: 'creative_asset_doctor',
      description: 'Independently inspect a stored GLB with the neural-static Asset Doctor profile. Open surfaces and unusual morphology are allowed unless the intended use requires a rig or animation.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          assetId: { type: 'string', minLength: 2, maxLength: 64 },
          intendedUse: { type: 'string', minLength: 1, maxLength: 80 },
          requireRig: { type: 'boolean' },
          requireAnimation: { type: 'boolean' }
        },
        required: ['assetId'],
        additionalProperties: false
      },
      execute: async ({ assetId, intendedUse = 'inspectable-mesh', requireRig = false, requireAnimation = false }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const asset = assets.find(item => item.assetId === assetId && item.contentType === 'model/gltf-binary');
        if (!asset || !readBytes) fail('CREATIVE_ASSET_NOT_FOUND');
        const bytes = await readBytes(asset);
        if (sha256Hex(bytes) !== asset.sha256) fail('CREATIVE_ASSET_HASH_MISMATCH');
        const report = inspectNeuralMesh(bytes, { intendedUse, requireRig, requireAnimation });
        return { status: report.status, assetId, sha256: asset.sha256, doctor: report };
      }
    },
    {
      name: 'creative_asset_promote',
      description: 'Promote a Doctor-passed GLB into the existing project inventory as a Studio-deliverable revision. Idempotent for the same digest. Does not invent a second vault.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          assetId: { type: 'string', minLength: 2, maxLength: 64 },
          parentId: { type: 'string', minLength: 2, maxLength: 64 },
          name: { type: 'string', minLength: 1, maxLength: 80 }
        },
        required: ['assetId'],
        additionalProperties: false
      },
      execute: async ({ assetId, parentId = null, name = 'Creative asset' }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const source = assets.find(item => item.assetId === assetId && item.contentType === 'model/gltf-binary');
        if (!source || !readBytes) fail('CREATIVE_ASSET_NOT_FOUND');
        const bytes = await readBytes(source);
        if (sha256Hex(bytes) !== source.sha256) fail('CREATIVE_ASSET_HASH_MISMATCH');
        const doctor = inspectNeuralMesh(bytes, { intendedUse: 'inspectable-mesh' });
        if (doctor.status !== 'passed') {
          return { status: 'failed', reason: 'CREATIVE_DOCTOR_REJECTED', doctor, chatAsset: null };
        }
        const promotedId = 'candidate-' + source.sha256.slice(0, 32);
        const path = 'public/assets/' + promotedId + '.glb';
        const existing = assets.find(item => item.assetId === promotedId);
        if (existing && existing.sha256 !== source.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        if (!existing) {
          await projectCoordinator.putProjectAsset({
            projectId, assetId: promotedId, path, kind: 'model', scope: 'product',
            role: 'Creative GLB candidate' + (parentId ? ':parent=' + parentId : ''),
            contentType: 'model/gltf-binary', bytes, expectedSha256: null
          });
        }
        const stored = await projectCoordinator.getProjectAsset({ projectId, assetId: promotedId });
        const chatAsset = {
          assetId: promotedId, path, sha256: source.sha256, name,
          version: stored?.version ?? 1, parentId, doctor: doctor.status,
          visualQuality: 'not_run', generationProof: 'neural-or-imported',
          clips: doctor.structural?.clips ?? [], triangles: doctor.triangles ?? doctor.structural?.triangles ?? 0,
          joints: doctor.structural?.joints ?? 0
        };
        if (typeof emit === 'function') emit({ type: 'chat.asset_ready', assetId: promotedId, sha256: source.sha256, doctor: doctor.status, visualQuality: 'not_run' });
        return { status: existing ? 'unchanged' : 'promoted', chatAsset, doctor, sourceAssetId: assetId };
      }
    },
    {
      name: 'creative_checkpoint_bind',
      description: 'Record a creative recovery checkpoint binding. A checkpoint is recoverable only after Mission journal identity and snapshot or reconstruction bindings exist. Does not claim atomicity across Durable Object storage and the snapshot service.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          phase: { type: 'string', enum: ['pending', 'committed'] },
          journalSequence: { type: 'integer', minimum: 0 },
          missionGeneration: { type: 'integer', minimum: 0 },
          workspaceRevision: { type: 'integer', minimum: 0 },
          workspaceManifestDigest: { type: 'string', minLength: 64, maxLength: 64 },
          snapshotHandle: { type: 'string', minLength: 1, maxLength: 120 },
          reconstruction: { type: 'boolean' }
        },
        additionalProperties: false
      },
      execute: async input => {
        const checkpoint = createCreativeCheckpoint({
          ...input,
          missionId,
          snapshotRetention: '30 days from creation or last restore, per current Cloudflare container snapshot documentation',
          snapshotExpiresAt: UNKNOWN
        });
        const path = 'assets/creative-checkpoints/' + (checkpoint.missionId === UNKNOWN ? 'unbound' : checkpoint.missionId) + '.json';
        await writeJsonWorkspace(projectCoordinator, path, checkpoint, fence());
        return { status: checkpoint.recoverable ? 'recoverable' : 'pending', checkpoint };
      }
    }
  ];
}
