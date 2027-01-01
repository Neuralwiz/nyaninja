/**
 * Progressive Creative Compute pipeline.
 * Runs as an Operator capability. It does not create a Mission, journal or Vault.
 * Default path falls back to the existing procedural Asset Factory.
 */
import { createHash } from 'node:crypto';
import { buildAsset, exportGlb } from '../assets/factory/asset-factory-core.js';
import { creatureGraphFromBrief, validateCreatureGraph } from './creature-graph.mjs';
import {
  compileCreativeComputeJob,
  creativeReceipt,
  selectCreativePath,
  sha256Hex,
  transitionCreativeStatus,
  conceptImageDataUri
} from './creative-compute-contract.mjs';
import { inspectCreativeComputeGlb, selectCreativeCandidate } from './creative-compute-doctor.mjs';
import { requiresNeuralCreativeProduction } from './creative-identity.mjs';
import { discoverNeuralGeometryProviders, qualityRequirementsFromText, selectNeuralGeometryProvider } from './neural-geometry-provider.mjs';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function log(emit, event) {
  if (typeof emit === 'function') emit(event);
}

function roleFor(jobId, provenance) {
  const prefix = 'creative-compute:' + jobId + ':' + provenance + ':';
  return (prefix + 'candidate').slice(0, 180);
}

async function storeGlb({
  projectCoordinator, projectId, jobId, bytes, doctor, provenance, name
}) {
  const sha256 = sha256Hex(bytes);
  const assetId = ('ccf-' + sha256.slice(0, 32)).slice(0, 64);
  const path = 'public/assets/models/' + assetId + '.glb';
  const existing = await projectCoordinator.getProjectAsset?.({ projectId, assetId });
  if (existing?.sha256 === sha256) {
    return {
      assetId, path, sha256, name, version: existing.version ?? 1,
      doctor: doctor.status, triangles: doctor.triangles, joints: doctor.joints, clips: doctor.clips,
      visualQuality: 'not_run', reused: true
    };
  }
  const saved = await projectCoordinator.putProjectAsset({
    projectId,
    scope: 'product',
    assetId,
    kind: 'model',
    role: roleFor(jobId, provenance),
    path,
    binding: null,
    contentType: 'model/gltf-binary',
    bytes,
    expectedSha256: existing?.sha256 ?? null
  });
  const stored = await projectCoordinator.getProjectAsset({ projectId, assetId: saved.assetId ?? assetId });
  if (!stored || stored.sha256 !== sha256) throw new Error('CREATIVE_STORED_HASH_MISMATCH');
  return {
    assetId: stored.assetId,
    path: stored.path,
    sha256: stored.sha256,
    name,
    version: stored.version ?? 1,
    doctor: doctor.status,
    triangles: doctor.triangles,
    joints: doctor.joints,
    clips: doctor.clips,
    visualQuality: 'not_run',
    reused: false
  };
}

async function produceProcedural({ brief, projectCoordinator, projectId, job, emit }) {
  const graph = validateCreatureGraph(creatureGraphFromBrief(brief));
  if (graph.unsupported?.length) {
    return creativeReceipt({
      job, status: 'rejected', path: 'procedural_factory',
      reason: 'FACTORY_CAPABILITY_MISMATCH'
    });
  }
  const bytes = exportGlb(buildAsset(graph.recipe));
  const doctor = inspectCreativeComputeGlb(bytes, { profile: 'procedural_rigged', category: graph.category });
  if (doctor.status !== 'passed') {
    log(emit, { type: 'creative.compute_rejected', jobId: job.jobId, reason: 'DOCTOR_FAILED', errors: doctor.errors });
    return creativeReceipt({ job, status: 'rejected', path: 'procedural_factory', doctor, reason: 'DOCTOR_FAILED' });
  }
  const asset = await storeGlb({
    projectCoordinator, projectId, jobId: job.jobId, bytes, doctor,
    provenance: 'factory', name: graph.name
  });
  log(emit, { type: 'creative.compute_produced', jobId: job.jobId, path: 'procedural_factory', sha256: asset.sha256 });
  return creativeReceipt({
    job, status: 'produced', path: 'procedural_factory', asset, doctor,
    license: { model: 'ninja-asset-factory', license: 'repository', territory: 'n/a' },
    godot: { status: 'not_run', reason: 'GODOT_SMOKE_NOT_REQUESTED', gameplay: 'not_run', runtime: 'not_run' },
    reason: null
  });
}

async function readConcept({ projectCoordinator, projectId, readBytes, conceptAssetId }) {
  if (!conceptAssetId) return null;
  const assets = await projectCoordinator.listProjectAssets({ projectId });
  const asset = assets.find(row => row.assetId === conceptAssetId);
  if (!asset || !IMAGE_TYPES.has(asset.contentType)) return null;
  const bytes = await readBytes(asset);
  if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('CREATIVE_CONCEPT_HASH_MISMATCH');
  return { asset, bytes, dataUri: conceptImageDataUri(bytes, asset.contentType) };
}

export async function runCreativeComputeJob({
  projectId,
  brief,
  conceptAssetId = null,
  mode = 'auto',
  refine = false,
  maxUsd = 1,
  seed = null,
  providerJobId = null,
  projectCoordinator,
  readProjectAssetBytes,
  neuralRegistry,
  laboratory = null,
  godot = null,
  reserveSpend = null,
  settleSpend = null,
  remainingUsd = null,
  emit = null,
  signal = null
} = {}) {
  const job = compileCreativeComputeJob({
    projectId, brief, conceptAssetId, mode, refine, maxUsd, seed, providerJobId
  });
  log(emit, { type: 'creative.compute_planned', jobId: job.jobId, mode });

  const inventory = await projectCoordinator.listProjectAssets({ projectId });
  const neuralConfigured = neuralRegistry?.get?.('fal-ai/trellis-2')?.available?.() === true ||
    neuralRegistry?.get?.('trellis-turbo')?.available?.() === true;
  // A brief may prefer neural geometry, but an unconfigured provider must not
  // block the authorized local construction path. Explicit neural mode still rejects.
  const neuralRequired = mode === 'neural' ||
    (mode !== 'procedural' && neuralConfigured && requiresNeuralCreativeProduction(brief));
  const reused = inventory.find(asset => asset.role?.startsWith('creative-compute:' + job.jobId + ':') && asset.contentType === 'model/gltf-binary');
  if (reused) {
    if (neuralRequired && reused.role.includes(':factory:')) {
      return creativeReceipt({
        job, status: 'rejected', path: 'neural_progressive', reason: 'FACTORY_CANDIDATE_NOT_ACCEPTABLE'
      });
    }
    log(emit, { type: 'creative.compute_reused', jobId: job.jobId, sha256: reused.sha256 });
    return creativeReceipt({
      job, status: 'produced', path: reused.role.includes(':factory:') ? 'procedural_factory' : 'neural_progressive',
      asset: {
        assetId: reused.assetId, path: reused.path, sha256: reused.sha256,
        name: brief.slice(0, 80), version: reused.version ?? 1, doctor: 'passed',
        visualQuality: 'not_run', reused: true
      },
      reason: 'IDEMPOTENT_REUSE'
    });
  }

  const remaining = typeof remainingUsd === 'number' ? remainingUsd : maxUsd;
  const discovered = discoverNeuralGeometryProviders({
    observation: { toolchain: [] },
    falConfigured: neuralRegistry?.get?.('fal-ai/trellis-2')?.available?.() === true,
    voyagerConfigured: neuralRegistry?.get?.('trellis-turbo')?.available?.() === true,
    paidBudgetAuthorized: typeof reserveSpend === 'function' && typeof settleSpend === 'function',
    remainingUsd: remaining
  });
  const selectedProvider = selectNeuralGeometryProvider({
    providers: discovered.providers,
    remainingUsd: remaining,
    maxUsd,
    qualityRequirements: qualityRequirementsFromText(brief)
  });
  const adapter = selectedProvider && selectedProvider.authorized === true
    ? neuralRegistry?.get?.(selectedProvider.id) ?? null
    : null;
  let concept = null;
  try {
    concept = await readConcept({
      projectCoordinator, projectId, readBytes: readProjectAssetBytes, conceptAssetId
    });
  } catch (error) {
    return creativeReceipt({ job, status: 'rejected', path: 'neural_progressive', reason: error.message });
  }

  const draftCost = adapter ? adapter.reservationUsd({ resolution: 512 }) : 0;
  const selected = selectCreativePath({
    mode,
    neuralAvailable: Boolean(adapter),
    conceptReady: Boolean(concept),
    remainingUsd: Math.min(remaining, maxUsd),
    draftCostUsd: draftCost,
    neuralRequired
  });

  if (selected.path === 'rejected') {
    return creativeReceipt({ job, status: 'rejected', path: 'neural_progressive', reason: selected.reason });
  }
  if (selected.path === 'procedural_factory') {
    log(emit, { type: 'creative.compute_fallback', jobId: job.jobId, reason: selected.reason });
    const receipt = await produceProcedural({ brief, projectCoordinator, projectId, job, emit });
    return Object.freeze({ ...receipt, fallback: { used: true, reason: selected.reason, path: 'procedural_factory' } });
  }

  if (typeof reserveSpend !== 'function' || typeof settleSpend !== 'function') {
    if (mode === 'neural' || neuralRequired) {
      return creativeReceipt({ job, status: 'rejected', path: 'neural_progressive', reason: 'MISSION_COST_BUDGET_UNAVAILABLE' });
    }
    const receipt = await produceProcedural({ brief, projectCoordinator, projectId, job, emit });
    return Object.freeze({ ...receipt, fallback: { used: true, reason: 'MISSION_COST_BUDGET_UNAVAILABLE', path: 'procedural_factory' } });
  }

  let reservation = null;
  let settled = false;
  const settle = async (usage, outcome) => {
    if (!reservation || settled) return;
    await settleSpend(reservation, usage, outcome);
    settled = true;
  };

  try {
    reservation = await reserveSpend(draftCost);
    log(emit, { type: 'creative.compute_queued', jobId: job.jobId, provider: adapter.provider, modelId: adapter.modelId });
    const generated = await adapter.generate({
      imageUrl: concept.dataUri,
      resolution: 512,
      seed,
      signal,
      requestId: providerJobId,
      idempotencyKey: job.jobId
    });
    if (generated.status === 'queued' || generated.status === 'running') {
      await settle({ costUsd: 0, costSource: 'estimate' }, 'failed');
      return creativeReceipt({
        job,
        status: generated.status,
        path: 'neural_progressive',
        provider: { provider: generated.provider, modelId: generated.modelId, requestId: generated.requestId },
        license: generated.license,
        reason: 'PROVIDER_STILL_RUNNING'
      });
    }
    const doctor = inspectCreativeComputeGlb(generated.bytes, { profile: 'neural_static' });
    if (doctor.status !== 'passed') {
      await settle({ costUsd: generated.costUsd, costSource: generated.costSource }, 'failed');
      return creativeReceipt({
        job, status: 'rejected', path: 'neural_progressive', doctor,
        provider: { provider: generated.provider, modelId: generated.modelId, requestId: generated.requestId },
        license: generated.license, costUsd: generated.costUsd, reason: 'DOCTOR_FAILED'
      });
    }

    let winner = {
      bytes: generated.bytes,
      sha256: generated.sha256,
      doctor,
      provider: generated
    };

    if (refine === true && adapter.provider === 'fal' && Math.min(remaining, maxUsd) >= draftCost + 0.30) {
      const refineReservation = await reserveSpend(0.30);
      try {
        const refined = await adapter.generate({
          imageUrl: concept.dataUri,
          resolution: 1024,
          seed,
          signal,
          idempotencyKey: job.jobId + '-refine'
        });
        if (refined.status === 'produced') {
          const refinedDoctor = inspectCreativeComputeGlb(refined.bytes, { profile: 'neural_static' });
          const selectedWinner = selectCreativeCandidate([
            { sha256: winner.sha256, doctor: winner.doctor, bytes: winner.bytes, provider: winner.provider },
            { sha256: refined.sha256, doctor: refinedDoctor, bytes: refined.bytes, provider: refined }
          ]);
          if (selectedWinner) winner = selectedWinner;
          await settleSpend(refineReservation, { costUsd: refined.costUsd, costSource: refined.costSource }, refinedDoctor.status === 'passed' ? 'completed' : 'failed');
        } else {
          await settleSpend(refineReservation, { costUsd: 0, costSource: 'estimate' }, 'failed');
        }
      } catch (error) {
        await settleSpend(refineReservation, { costUsd: 0.30, costSource: 'conservative_estimate' }, 'failed');
        log(emit, { type: 'creative.compute_refine_failed', jobId: job.jobId, reason: error.code || error.message });
      }
    }

    let laboratoryReceipt = null;
    if (laboratory?.available?.() === true) {
      laboratoryReceipt = await laboratory.preflight();
    }

    const asset = await storeGlb({
      projectCoordinator, projectId, jobId: job.jobId, bytes: winner.bytes, doctor: winner.doctor,
      provenance: winner.provider.provider, name: brief.slice(0, 80)
    });
    await settle({ costUsd: winner.provider.costUsd, costSource: winner.provider.costSource }, 'completed');
    log(emit, { type: 'creative.compute_produced', jobId: job.jobId, path: 'neural_progressive', sha256: asset.sha256 });
    const godotReceipt = godot && typeof godot.smoke === 'function'
      ? { status: 'not_run', reason: 'GODOT_SMOKE_NOT_REQUESTED', gameplay: 'not_run', runtime: 'not_run' }
      : { status: 'not_run', reason: 'GODOT_HEADLESS_UNAVAILABLE', gameplay: 'not_run', runtime: 'not_run' };
    return creativeReceipt({
      job, status: 'produced', path: 'neural_progressive', asset, doctor: winner.doctor,
      license: winner.provider.license, laboratory: laboratoryReceipt, godot: godotReceipt,
      provider: {
        provider: winner.provider.provider,
        modelId: winner.provider.modelId,
        requestId: winner.provider.requestId
      },
      costUsd: winner.provider.costUsd
    });
  } catch (error) {
    await settle({ costUsd: draftCost, costSource: 'conservative_estimate' }, 'failed');
    const cancelled = error?.code === 'CREATIVE_CANCELLED' || signal?.aborted;
    if (mode !== 'neural' && !neuralRequired) {
      log(emit, { type: 'creative.compute_fallback', jobId: job.jobId, reason: error.code || error.message });
      const receipt = await produceProcedural({ brief, projectCoordinator, projectId, job, emit });
      return Object.freeze({
        ...receipt,
        fallback: { used: true, reason: cancelled ? 'CREATIVE_CANCELLED' : (error.code || error.message), path: 'procedural_factory' }
      });
    }
    return creativeReceipt({
      job, status: 'rejected', path: 'neural_progressive',
      reason: cancelled ? 'CREATIVE_CANCELLED' : (error.code || error.message)
    });
  }
}

export { compileCreativeComputeJob, transitionCreativeStatus };
