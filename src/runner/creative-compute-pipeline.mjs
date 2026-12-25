/**
 * Progressive creative production on the existing Operator path.
 * Not a second Mission engine. Neural GPU work stays on a hosted provider.
 * Default fallback is the existing procedural Asset Factory.
 */
import { inspectChatAssetGlb } from '../core/chat-asset-doctor.mjs';
import { produceChatAsset } from '../core/chat-asset-produce.mjs';
import {
  createStepRecord,
  jobOverallStatus,
  normalizeCreativeJob,
  resolutionCostUsd,
  sha256Hex
} from '../core/creative-compute-contract.mjs';
import { freezeMissionEnvironment } from '../core/creative-snapshot-binding.mjs';
import { createUnavailableNeuralProvider } from '../adapters/creative/neural-geometry-provider.mjs';
import { createUnavailableCpuLaboratory } from '../adapters/creative/cpu-laboratory.mjs';
import { createUnavailableGodotAdapter } from '../adapters/creative/godot-headless-adapter.mjs';

const QUALITY_RESOLUTION = Object.freeze({ draft: 512, standard: 1024, high: 1536 });

function log(events, entry) {
  events.push(Object.freeze({ at: new Date().toISOString(), ...entry }));
}

async function storeGlb({
  projectCoordinator, projectId, bytes, name, parentId = null, profile = 'generic', role
}) {
  const sha256 = sha256Hex(bytes);
  const doctor = inspectChatAssetGlb(bytes, { profile });
  if (doctor.status !== 'passed') {
    return { status: 'rejected', reason: 'ASSET_DOCTOR_FAILED', doctor, sha256, assetId: null };
  }
  const assets = await projectCoordinator.listProjectAssets({ projectId });
  const existing = assets.find(asset => asset.sha256 === sha256 && asset.contentType === 'model/gltf-binary');
  if (existing) {
    return {
      status: 'produced',
      reused: true,
      assetId: existing.assetId,
      path: existing.path,
      sha256,
      doctor,
      bytes
    };
  }
  const assetId = ('ccf-' + sha256.slice(0, 20)).slice(0, 64);
  const path = 'public/assets/' + assetId + '.glb';
  const saved = await projectCoordinator.putProjectAsset({
    projectId,
    scope: 'product',
    assetId,
    kind: 'model',
    role: role || ('Creative compute candidate' + (parentId ? ':parent=' + parentId : '')),
    path,
    binding: null,
    contentType: 'model/gltf-binary',
    bytes,
    expectedSha256: null
  });
  const stored = await projectCoordinator.getProjectAsset({ projectId, assetId: saved.assetId });
  if (!stored || stored.sha256 !== sha256) {
    return { status: 'rejected', reason: 'ASSET_STORE_HASH_MISMATCH', doctor, sha256, assetId: null };
  }
  return {
    status: 'produced',
    reused: false,
    assetId: stored.assetId,
    path: stored.path,
    sha256,
    doctor,
    bytes,
    name
  };
}

export async function runCreativeComputeJob({
  input,
  projectCoordinator,
  putProjectAsset = null,
  neuralProvider = null,
  laboratory = null,
  godot = null,
  reserveBudget = null,
  settleBudget = null,
  signal = null,
  listAssets = null,
  readAssetBytes = null
} = {}) {
  const job = normalizeCreativeJob(input);
  const events = [];
  const steps = [];
  const coordinator = projectCoordinator;
  if (!coordinator || typeof coordinator.listProjectAssets !== 'function' || typeof coordinator.putProjectAsset !== 'function') {
    throw new Error('CREATIVE_ASSET_STORE_REQUIRED');
  }
  const provider = neuralProvider || createUnavailableNeuralProvider({ reason: 'FAL_KEY_NOT_CONFIGURED' });
  const lab = laboratory || createUnavailableCpuLaboratory();
  const engine = godot || createUnavailableGodotAdapter();
  let spentUsd = 0;
  let winner = null;
  let laboratoryReceipt = null;
  let snapshotHandle = null;

  const push = (step, status, extra = {}) => {
    const record = createStepRecord({ step, status, ...extra });
    const index = steps.findIndex(row => row.step === step);
    if (index >= 0) steps[index] = record;
    else steps.push(record);
    log(events, { step, status, reason: extra.reason ?? null, assetId: extra.assetId ?? null });
    return record;
  };
  const replaceStep = (step, status, extra = {}) => push(step, status, extra);

  if (signal?.aborted) {
    push('concept', 'rejected', { reason: 'CREATIVE_JOB_CANCELLED' });
    return finish('cancelled');
  }

  push('concept', 'produced', { reason: null });

  const neuralWanted = job.allowNeural && job.imageUrl && provider.id !== 'unconfigured';
  const draftResolution = QUALITY_RESOLUTION.draft;
  const draftCost = resolutionCostUsd(draftResolution);

  async function reserve(amountUsd) {
    if (typeof reserveBudget !== 'function') throw new Error('CREATIVE_BUDGET_GATE_REQUIRED');
    return reserveBudget(amountUsd);
  }
  async function settle(reservation, usage, outcome) {
    if (typeof settleBudget === 'function' && reservation) return settleBudget(reservation, usage, outcome);
    return null;
  }

  push('geometry_candidate', 'queued');
  let candidate = null;
  if (neuralWanted) {
    if (job.budgetUsd < draftCost) {
      push('geometry_candidate', 'rejected', { reason: 'CREATIVE_BUDGET_PREFLIGHT_FAILED' });
    } else {
      let reservation = null;
      try {
        reservation = await reserve(draftCost);
        push('geometry_candidate', 'running');
        const generated = await provider.generate({
          imageUrl: job.imageUrl,
          quality: 'draft',
          budgetUsd: job.budgetUsd,
          signal
        });
        if (generated.status === 'produced' && generated.bytes) {
          const stored = await storeGlb({
            projectCoordinator: coordinator,
            projectId: job.projectId,
            bytes: generated.bytes,
            name: job.brief.slice(0, 80),
            profile: 'generic',
            role: 'Creative neural geometry candidate'
          });
          spentUsd += generated.receipt?.costUsd || draftCost;
          await settle(reservation, { costUsd: generated.receipt?.costUsd ?? draftCost, costSource: 'estimate' }, stored.status === 'produced' ? 'completed' : 'failed');
          if (stored.status === 'produced') {
            candidate = { ...stored, source: 'neural', receipt: generated.receipt };
            replaceStep('geometry_candidate', 'produced', {
              assetId: stored.assetId, sha256: stored.sha256,
              costUsd: generated.receipt?.costUsd || draftCost, receipt: generated.receipt
            });
          } else {
            replaceStep('geometry_candidate', 'rejected', { reason: stored.reason, receipt: stored.doctor });
          }
        } else {
          await settle(reservation, { costUsd: generated.receipt?.costUsd ?? draftCost, costSource: 'estimate' }, 'failed');
          replaceStep('geometry_candidate', 'rejected', {
            reason: generated.reason || 'CREATIVE_PROVIDER_FAILED',
            receipt: generated.receipt
          });
        }
      } catch (error) {
        if (reservation) await settle(reservation, { costUsd: 0, costSource: 'estimate' }, 'failed');
        replaceStep('geometry_candidate', 'rejected', { reason: String(error?.message || 'CREATIVE_NEURAL_FAILED') });
      }
    }
  }

  if (!candidate && job.allowFactoryFallback) {
    const assets = typeof listAssets === 'function' ? await listAssets() : await coordinator.listProjectAssets({ projectId: job.projectId });
    const fallback = await produceChatAsset({
      message: job.brief,
      action: 'create',
      assets,
      projectId: job.projectId,
      putProjectAsset: putProjectAsset || (row => coordinator.putProjectAsset(row))
    });
    if (fallback?.chatAsset?.sha256) {
      let bytes = null;
      if (typeof readAssetBytes === 'function') {
        try { bytes = await readAssetBytes(fallback.chatAsset); } catch { bytes = null; }
      }
      candidate = {
        status: 'produced',
        assetId: fallback.chatAsset.assetId,
        path: fallback.chatAsset.path,
        sha256: fallback.chatAsset.sha256,
        bytes,
        doctor: { status: fallback.chatAsset.doctor, clips: fallback.chatAsset.clips, triangles: fallback.chatAsset.triangles, joints: fallback.chatAsset.joints },
        source: 'factory',
        receipt: { fallback: true, reason: neuralWanted ? 'NEURAL_CANDIDATE_UNAVAILABLE' : 'NEURAL_NOT_REQUESTED_OR_UNAVAILABLE' }
      };
      replaceStep('geometry_candidate', 'fallback', {
        assetId: candidate.assetId,
        sha256: candidate.sha256,
        reason: candidate.receipt.reason,
        receipt: candidate.receipt
      });
    } else if (!steps.some(row => row.step === 'geometry_candidate' && row.status !== 'queued' && row.status !== 'running')) {
      push('geometry_candidate', 'rejected', { reason: fallback?.reason || 'FACTORY_FALLBACK_FAILED' });
    }
  } else if (!candidate) {
    const existing = steps.find(row => row.step === 'geometry_candidate');
    if (!existing || existing.status === 'queued' || existing.status === 'running') {
      push('geometry_candidate', 'rejected', { reason: 'CREATIVE_NO_CANDIDATE' });
    }
  }

  if (!candidate) {
    push('selection', 'rejected', { reason: 'CREATIVE_NO_CANDIDATE' });
    push('validation', 'rejected', { reason: 'CREATIVE_NO_CANDIDATE' });
    return finish('rejected');
  }

  const selected = candidate.doctor?.status === 'passed' || candidate.source === 'factory';
  push('selection', selected ? 'produced' : 'rejected', {
    assetId: candidate.assetId,
    sha256: candidate.sha256,
    reason: selected ? null : 'ASSET_DOCTOR_FAILED'
  });
  if (!selected) {
    push('validation', 'rejected', { reason: 'ASSET_DOCTOR_FAILED' });
    return finish('rejected');
  }
  winner = candidate;

  const winnerQuality = job.quality === 'draft' ? 'draft' : job.quality;
  if (winner.source === 'neural' && winnerQuality !== 'draft' && job.imageUrl && spentUsd + resolutionCostUsd(QUALITY_RESOLUTION[winnerQuality]) <= job.budgetUsd) {
    push('geometry_winner', 'queued');
    let reservation = null;
    try {
      const cost = resolutionCostUsd(QUALITY_RESOLUTION[winnerQuality]);
      reservation = await reserve(cost);
      push('geometry_winner', 'running');
      const generated = await provider.generate({
        imageUrl: job.imageUrl,
        quality: winnerQuality,
        budgetUsd: job.budgetUsd - spentUsd,
        signal
      });
      if (generated.status === 'produced' && generated.bytes) {
        const stored = await storeGlb({
          projectCoordinator: coordinator,
          projectId: job.projectId,
          bytes: generated.bytes,
          parentId: winner.assetId,
          profile: 'generic',
          role: 'Creative neural geometry winner'
        });
        spentUsd += generated.receipt?.costUsd || cost;
        await settle(reservation, { costUsd: generated.receipt?.costUsd ?? cost, costSource: 'estimate' }, stored.status === 'produced' ? 'completed' : 'failed');
        if (stored.status === 'produced') {
          winner = { ...stored, source: 'neural', receipt: generated.receipt };
          replaceStep('geometry_winner', 'produced', {
            assetId: stored.assetId, sha256: stored.sha256, costUsd: cost, receipt: generated.receipt
          });
        } else {
          await settle(reservation, { costUsd: cost, costSource: 'estimate' }, 'failed');
          replaceStep('geometry_winner', 'fallback', { reason: stored.reason, assetId: winner.assetId, sha256: winner.sha256 });
        }
      } else {
        await settle(reservation, { costUsd: cost, costSource: 'estimate' }, 'failed');
        replaceStep('geometry_winner', 'fallback', { reason: generated.reason, assetId: winner.assetId, sha256: winner.sha256 });
      }
    } catch (error) {
      if (reservation) await settle(reservation, { costUsd: 0, costSource: 'estimate' }, 'failed');
      replaceStep('geometry_winner', 'fallback', {
        reason: String(error?.message || 'WINNER_REFINEMENT_FAILED'),
        assetId: winner.assetId, sha256: winner.sha256
      });
    }
  } else {
    push('geometry_winner', winner.source === 'factory' ? 'fallback' : 'produced', {
      assetId: winner.assetId,
      sha256: winner.sha256,
      reason: winner.source === 'factory' ? 'FACTORY_WINNER' : 'DRAFT_RETAINED'
    });
  }

  push('cpu_postprocess', 'queued');
  if (winner.bytes) {
    const processed = await lab.postprocess({ inputBytes: winner.bytes, inputSha256: winner.sha256 });
    laboratoryReceipt = processed.laboratoryReceipt ?? laboratoryReceipt;
    if (processed.status === 'produced' && processed.bytes) {
      const stored = await storeGlb({
        projectCoordinator: coordinator,
        projectId: job.projectId,
        bytes: processed.bytes,
        parentId: winner.assetId,
        profile: winner.source === 'factory' ? 'rigged-character' : 'generic',
        role: 'Creative CPU postprocess'
      });
      if (stored.status === 'produced') winner = { ...winner, ...stored, source: winner.source };
      replaceStep('cpu_postprocess', stored.status === 'produced' ? 'produced' : 'not_run', {
        reason: stored.status === 'produced' ? null : stored.reason,
        assetId: winner.assetId,
        sha256: winner.sha256,
        receipt: processed.laboratoryReceipt ?? null
      });
    } else {
      replaceStep('cpu_postprocess', processed.status === 'rejected' ? 'rejected' : 'not_run', {
        reason: processed.reason,
        assetId: winner.assetId,
        sha256: winner.sha256,
        receipt: processed.laboratoryReceipt ?? null
      });
    }
  } else {
    replaceStep('cpu_postprocess', 'not_run', {
      reason: 'CANDIDATE_BYTES_UNAVAILABLE',
      assetId: winner.assetId, sha256: winner.sha256
    });
  }

  push('rigging', winner.doctor?.joints ? 'produced' : 'not_run', {
    assetId: winner.assetId,
    sha256: winner.sha256,
    reason: winner.doctor?.joints ? 'FACTORY_OR_EXISTING_RIG' : 'SKINTOKENS_NOT_CONFIGURED'
  });
  push('animation', winner.doctor?.clips?.length ? 'produced' : 'not_run', {
    assetId: winner.assetId,
    sha256: winner.sha256,
    reason: winner.doctor?.clips?.length ? 'EXISTING_CLIPS' : 'KIMODO_DEFERRED'
  });

  const doctor = winner.bytes
    ? inspectChatAssetGlb(winner.bytes, { profile: winner.source === 'factory' ? 'rigged-character' : 'generic' })
    : winner.doctor;
  push('validation', doctor?.status === 'passed' ? 'produced' : 'rejected', {
    assetId: winner.assetId,
    sha256: winner.sha256,
    reason: doctor?.status === 'passed' ? null : 'ASSET_DOCTOR_FAILED',
    receipt: doctor
  });

  const runtime = winner.bytes
    ? await engine.smoke({ glbBytes: winner.bytes, glbSha256: winner.sha256 })
    : { status: 'not_run', reason: 'CANDIDATE_BYTES_UNAVAILABLE', gameplay: 'not_run', runtime: 'not_run' };
  push('runtime_evidence', runtime.status === 'produced' ? 'produced' : 'not_run', {
    assetId: winner.assetId,
    sha256: winner.sha256,
    reason: runtime.reason ?? null,
    receipt: runtime
  });

  try {
    const snap = await lab.snapshot({ kind: 'mission', jobId: job.jobId });
    snapshotHandle = snap.handle ?? null;
    laboratoryReceipt = snap.laboratoryReceipt ?? laboratoryReceipt;
  } catch {
    snapshotHandle = null;
  }

  return finish(jobOverallStatus(steps) === 'produced' || jobOverallStatus(steps) === 'fallback'
    ? jobOverallStatus(steps)
    : (doctor?.status === 'passed' ? (winner.source === 'factory' ? 'fallback' : 'produced') : 'rejected'));

  function finish(status) {
    const freeze = freezeMissionEnvironment({
      job: { ...job, status },
      missionState: { status, steps: steps.map(row => ({ step: row.step, status: row.status, sha256: row.sha256 })) },
      laboratoryReceipt,
      snapshotHandle
    });
    return Object.freeze({
      schema: job.schema,
      jobId: job.jobId,
      projectId: job.projectId,
      missionId: job.missionId,
      status,
      spentUsd,
      winner: winner ? {
        assetId: winner.assetId,
        path: winner.path,
        sha256: winner.sha256,
        source: winner.source,
        doctor: winner.doctor?.status ?? doctorStatus(winner)
      } : null,
      steps,
      events,
      laboratoryReceipt,
      snapshot: snapshotHandle,
      freeze,
      visualQuality: 'not_run',
      gameplay: 'not_run',
      runtime: steps.find(row => row.step === 'runtime_evidence')?.receipt?.runtime ?? 'not_run'
    });
  }
}

function doctorStatus(winner) {
  return winner?.doctor?.status ?? null;
}
