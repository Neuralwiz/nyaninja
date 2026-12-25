/**
 * Operator tools for Creative Compute Fabric.
 * Reuses the project asset store, Doctor, Factory fallback, budget gate and execution container.
 */
import { readProjectAssetBytes } from '../core/chat-asset-tools.mjs';
import { createFalTrellis2Provider } from '../adapters/creative/fal-trellis2-provider.mjs';
import { createCpuLaboratoryAdapter, createUnavailableCpuLaboratory } from '../adapters/creative/cpu-laboratory.mjs';
import { createGodotHeadlessAdapter } from '../adapters/creative/godot-headless-adapter.mjs';
import { runCreativeComputeJob } from './creative-compute-pipeline.mjs';
import { resumeMissionEnvironment } from '../core/creative-snapshot-binding.mjs';
import { isForbiddenProvider } from '../core/creative-compute-contract.mjs';

const fail = code => { throw new Error(code); };

export function createCreativeComputeTools({
  projectCoordinator,
  projectId,
  missionId = null,
  executionAgent = null,
  falKey = null,
  fetchImpl = fetch,
  reserveBudget = null,
  settleBudget = null,
  getMissionRunFence = null,
  loadBinaryAssets = null,
  bucket = null,
  emit = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.listProjectAssets !== 'function' ||
      typeof projectCoordinator?.putProjectAsset !== 'function') {
    fail('CREATIVE_COMPUTE_ADAPTERS_REQUIRED');
  }

  const laboratory = executionAgent
    ? createCpuLaboratoryAdapter({
      executionAgent, projectCoordinator, projectId, missionId, getMissionRunFence, loadBinaryAssets
    })
    : createUnavailableCpuLaboratory();
  const godot = executionAgent
    ? createGodotHeadlessAdapter({ executionAgent, projectCoordinator, getMissionRunFence, loadBinaryAssets })
    : createGodotHeadlessAdapter({});
  const neuralProvider = typeof falKey === 'string' && falKey.trim()
    ? createFalTrellis2Provider({ apiKey: falKey, fetchImpl })
    : null;

  return [
    {
      name: 'creative_compute_run',
      description: 'Run one progressive creative production job on the existing Operator, project asset inventory and Linux computer. Draft neural geometry uses hosted TRELLIS.2 when FAL_KEY and a public HTTPS image URL are present; otherwise the existing procedural Asset Factory is the fallback. Hunyuan3D 2.1 is forbidden. GPU work never runs in the Cloudflare Container. Results are stored only after Asset Doctor passes. Visual quality, rigging by SkinTokens, Kimodo animation and gameplay stay not_run unless independently evidenced.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', minLength: 1, maxLength: 1200 },
          imageUrl: { type: 'string', minLength: 8, maxLength: 500 },
          quality: { type: 'string', enum: ['draft', 'standard', 'high'] },
          budgetUsd: { type: 'number', exclusiveMinimum: 0, maximum: 5 },
          allowNeural: { type: 'boolean' },
          allowFactoryFallback: { type: 'boolean' },
          providerId: { type: 'string', maxLength: 80 }
        },
        required: ['brief'],
        additionalProperties: false
      },
      execute: async (input = {}) => {
        if (input.providerId && isForbiddenProvider(input.providerId)) fail('CREATIVE_PROVIDER_LICENSE_FORBIDDEN');
        const result = await runCreativeComputeJob({
          input: { ...input, projectId, missionId },
          projectCoordinator,
          neuralProvider,
          laboratory,
          godot,
          reserveBudget,
          settleBudget,
          listAssets: () => projectCoordinator.listProjectAssets({ projectId }),
          readAssetBytes: readProjectAssetBytes(projectCoordinator, projectId, bucket)
        });
        if (typeof emit === 'function' && result.winner) {
          emit({
            type: 'chat.asset_ready',
            assetId: result.winner.assetId,
            sha256: result.winner.sha256,
            doctor: result.winner.doctor,
            visualQuality: 'not_run',
            generationProof: result.winner.source
          });
        }
        return result;
      }
    },
    {
      name: 'creative_laboratory_probe',
      description: 'Probe the existing Linux execution computer for CPU Laboratory tools and emit a laboratory receipt with tool versions, packages and environment hash. Missing Godot, trimesh or glTF Validator stay missing. This is not rendering or gameplay proof.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: ['process'],
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => laboratory.probe()
    },
    {
      name: 'creative_compute_resume',
      description: 'Resume a frozen creative job from mission state plus a Cloudflare Container snapshot handle when the handle is present, unexpired and image-compatible. Restore does not revive processes or memory.',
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
      execute: async ({ freeze, imageIdentity = null }) => resumeMissionEnvironment({ freeze, imageIdentity })
    }
  ];
}
