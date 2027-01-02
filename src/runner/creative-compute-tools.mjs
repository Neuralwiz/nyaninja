/**
 * Operator tools for Creative Compute Fabric.
 * Lives in the runner so Core stays independent of product adapters.
 * Registered on the existing chat tool registry. No second agent loop.
 */
import { createNeuralGeometryRegistry } from '../adapters/creative/neural-geometry-adapter.mjs';
import { createCpuLaboratoryAdapter } from '../adapters/creative/cpu-laboratory-adapter.mjs';
import { createGodotHeadlessAdapter } from '../adapters/creative/godot-headless-adapter.mjs';
import { compileCreativeComputeJob } from '../core/creative-compute-contract.mjs';
import { runCreativeComputeJob } from '../core/creative-compute-pipeline.mjs';
import { resumeMissionEnvironment } from '../core/creative-snapshot-binding.mjs';
import { readProjectAssetBytes } from '../core/chat-asset-tools.mjs';

const fail = code => { throw new Error(code); };

export function createCreativeComputeTools({
  projectCoordinator,
  projectId,
  bucket,
  emit,
  falKey = '',
  voyagerKey = '',
  fetchImpl = fetch,
  reserveSpend = null,
  settleSpend = null,
  getRemainingUsd = null,
  executionAgent = null,
  getMissionRunFence = null,
  loadBinaryAssets = null,
  missionId = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.listProjectAssets !== 'function' ||
      typeof projectCoordinator?.putProjectAsset !== 'function') {
    fail('CREATIVE_COMPUTE_ADAPTERS_REQUIRED');
  }

  // Fal and Voyager adapters remain in the repository as historical evidence.
  // Active Operator selection does not register them.
  void falKey;
  void voyagerKey;
  void fetchImpl;
  const neuralRegistry = createNeuralGeometryRegistry([]);

  const laboratory = createCpuLaboratoryAdapter({
    observeComputer: executionAgent && typeof executionAgent.observeComputer === 'function'
      ? fence => executionAgent.observeComputer(fence)
      : null,
    executeTerminal: executionAgent && typeof executionAgent.executeTerminal === 'function'
      ? (input, snapshot, binaryAssets, fence) => executionAgent.executeTerminal(input, snapshot, binaryAssets, fence)
      : null,
    getWorkspaceSnapshot: typeof projectCoordinator.getWorkspaceExecutionSnapshot === 'function'
      ? () => projectCoordinator.getWorkspaceExecutionSnapshot()
      : null,
    loadBinaryAssets: typeof loadBinaryAssets === 'function' ? loadBinaryAssets : null
  });
  const godot = createGodotHeadlessAdapter({
    executionAgent, projectCoordinator, getMissionRunFence, loadBinaryAssets
  });

  const readBytes = readProjectAssetBytes(projectCoordinator, projectId, bucket);

  return [
    {
      name: 'creative_compute_plan',
      description: 'Compile a progressive creative production job: concept, draft geometry, selection, optional refine, CPU laboratory, rigging and animation. Does not spend budget or write assets. Hunyuan3D is forbidden. Organic or cinematic asset briefs reject when neural credentials are missing. Explicit procedural mode may still use the factory.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', minLength: 1, maxLength: 1200 },
          conceptAssetId: { type: 'string', minLength: 2, maxLength: 64 },
          mode: { type: 'string', enum: ['auto', 'neural', 'procedural'] },
          refine: { type: 'boolean' },
          maxUsd: { type: 'number', exclusiveMinimum: 0, maximum: 5 }
        },
        required: ['brief'],
        additionalProperties: false
      },
      execute: async ({ brief, conceptAssetId = null, mode = 'auto', refine = false, maxUsd = 1 }) => {
        const job = compileCreativeComputeJob({ projectId, brief, conceptAssetId, mode, refine, maxUsd });
        return {
          status: 'planned',
          job,
          neural: {
            voyagerTurbo: neuralRegistry.get('trellis-turbo')?.available() === true,
            falTrellis2: neuralRegistry.get('fal-ai/trellis-2')?.available() === true
          },
          laboratory: laboratory.available(),
          fallback: 'procedural_factory',
          visualQuality: 'not_run',
          gameplay: 'not_run'
        };
      }
    },
    {
      name: 'creative_compute_preflight',
      description: 'Read the existing Linux execution computer and reuse a Laboratory receipt when the toolchain identity is unchanged. Does not install packages, change container policy or claim CUDA.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        const fence = typeof getMissionRunFence === 'function' ? getMissionRunFence() : null;
        const preflight = await laboratory.preflight({ missionFence: fence });
        return { ...preflight, cuda: false, schedulingPolicy: 'durable_object' };
      }
    },
    {
      name: 'creative_compute_produce',
      description: 'Run the progressive creative pipeline on this Mission. Neural image-to-3D requires a stored concept image, a hosted provider key and a budget reservation. Results are Doctor-checked and stored as immutable project GLBs with hash and provenance. Organic or cinematic briefs do not fall back to the procedural factory when neural generation is unavailable. Explicit procedural mode may still use the factory. Rigging via SkinTokens and Kimodo animation stay not_run. Visual quality and gameplay stay not_run.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', minLength: 1, maxLength: 1200 },
          conceptAssetId: { type: 'string', minLength: 2, maxLength: 64 },
          mode: { type: 'string', enum: ['auto', 'neural', 'procedural'] },
          refine: { type: 'boolean' },
          maxUsd: { type: 'number', exclusiveMinimum: 0, maximum: 5 },
          seed: { type: 'integer', minimum: 0, maximum: 2147483647 },
          providerJobId: { type: 'string', minLength: 8, maxLength: 120 }
        },
        required: ['brief'],
        additionalProperties: false
      },
      execute: async (input, context) => {
        if (typeof input?.brief !== 'string' || !input.brief.trim()) fail('CREATIVE_BRIEF_INVALID');
        const remainingUsd = typeof getRemainingUsd === 'function' ? await getRemainingUsd() : input.maxUsd ?? 1;
        return runCreativeComputeJob({
          projectId,
          brief: input.brief,
          conceptAssetId: input.conceptAssetId ?? null,
          mode: input.mode ?? 'auto',
          refine: input.refine === true,
          maxUsd: input.maxUsd ?? 1,
          seed: input.seed ?? null,
          providerJobId: input.providerJobId ?? null,
          projectCoordinator,
          readProjectAssetBytes: readBytes,
          neuralRegistry,
          laboratory,
          godot,
          reserveSpend,
          settleSpend,
          remainingUsd,
          emit,
          signal: context?.signal ?? null
        });
      }
    },
    {
      name: 'creative_compute_resume',
      description: 'Plan recovery of a frozen creative job from mission state plus a Cloudflare Container snapshot handle when the handle is present, unexpired and image-compatible. This only checks metadata. No filesystem, process or memory has been restored. Missing handles stay cold_start.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          freeze: { type: 'object' },
          imageIdentity: { type: 'string', maxLength: 80 }
        },
        required: ['freeze'],
        additionalProperties: false
      },
      execute: async ({ freeze, imageIdentity = null }) => {
        if (freeze?.projectId !== projectId || (missionId && freeze.missionId !== missionId)) {
          return { status: 'not_run', reason: 'CREATIVE_SNAPSHOT_SCOPE_MISMATCH', processesPreserved: false };
        }
        const stored = executionAgent && typeof executionAgent.readStoredContainerSnapshot === 'function'
          ? await executionAgent.readStoredContainerSnapshot()
          : null;
        const plan = resumeMissionEnvironment({ freeze, imageIdentity: stored?.imageIdentity ?? null });
        if (plan.status === 'restore_planned' && (!stored?.id || stored.id !== plan.restore.snapshotId ||
            (imageIdentity != null && stored.imageIdentity !== imageIdentity))) {
          return { status: 'not_run', reason: 'STORED_SNAPSHOT_MISMATCH', missionId, processesPreserved: false };
        }
        return {
          ...plan,
          storedSnapshot: stored,
          missionId,
          processesPreserved: false,
          laboratoryRestoration: stored ? 'handle_present' : 'not_run'
        };
      }
    }
  ];
}
