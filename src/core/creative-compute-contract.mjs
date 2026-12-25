/**
 * Creative Compute Fabric contracts.
 * One Operator, one Mission journal, one project asset inventory.
 * This module is pure: it compiles jobs, licenses, budgets and fallbacks.
 * It does not call providers, spend money or write assets.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

export const CREATIVE_JOB_SCHEMA = 'nyaninja/creative-compute-job/v1';
export const CREATIVE_RECEIPT_SCHEMA = 'nyaninja/creative-compute-receipt/v1';
export const CREATIVE_PREFLIGHT_SCHEMA = 'nyaninja/creative-laboratory-preflight/v1';
export const LABORATORY_RECEIPT_SCHEMA = 'nyaninja/creative-laboratory-receipt/v1';
export const SNAPSHOT_HANDLE_SCHEMA = 'nyaninja/creative-snapshot-handle/v1';

export const CREATIVE_JOB_STATES = Object.freeze([
  'planned', 'queued', 'running', 'produced', 'rejected'
]);

export const CREATIVE_STEP_IDS = Object.freeze([
  'concept',
  'geometry_draft',
  'selection',
  'geometry_refine',
  'cpu_postprocess',
  'rigging',
  'animation'
]);

export const FORBIDDEN_NEURAL_MODELS = Object.freeze([
  'hunyuan3d',
  'hunyuan-3d',
  'hunyuan3d-2',
  'hunyuan3d-2.1',
  'tencent/hunyuan3d',
  'tencent/hunyuan3d-2.1'
]);

export const FAL_TRELLIS2_COSTS_USD = Object.freeze({
  512: 0.25,
  1024: 0.30,
  1536: 0.35
});

/** Conservative draft reservation until a verified Voyager credit-to-USD mapping exists. */
export const VOYAGER_TRELLIS_TURBO_RESERVATION_USD = 0.05;

export const TRELLIS2_LICENSE = Object.freeze({
  model: 'TRELLIS.2',
  license: 'MIT',
  territory: 'worldwide',
  source: 'https://github.com/microsoft/TRELLIS.2/blob/main/LICENSE',
  notes: 'Hosted inference does not change the MIT grant. nvdiffrast/nvdiffrec remain a separate commercial-use question for self-hosting; this fabric does not self-host those renderers.'
});

export const HUNYUAN3D_21_LICENSE = Object.freeze({
  model: 'Hunyuan3D 2.1',
  license: 'Tencent Hunyuan 3D 2.1 Community License',
  territory: 'excludes EU, UK and South Korea',
  source: 'https://huggingface.co/tencent/Hunyuan3D-2.1/raw/main/LICENSE',
  allowed: false
});

const SHA256 = /^[a-f0-9]{64}$/;
const JOB_ID = /^ccf-[a-f0-9]{32}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function conceptImageDataUri(bytes, contentType) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 4 * 1024 * 1024) {
    throw new Error('CREATIVE_CONCEPT_IMAGE_INVALID');
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) throw new Error('CREATIVE_CONCEPT_TYPE_INVALID');
  return 'data:' + contentType + ';base64,' + Buffer.from(bytes).toString('base64');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

export function creativeJobId(input) {
  return 'ccf-' + sha256Hex(canonicalJson(input)).slice(0, 32);
}

export function digestRecord(value) {
  return sha256Hex(canonicalJson(value));
}

export function isPublicHttpsUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (parsed.protocol !== 'https:') return false;
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return false;
    if (host === '[::1]' || host.startsWith('[')) return false;
    return true;
  } catch {
    return false;
  }
}

export function isAllowedConceptImageUrl(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 6_000_000) return false;
  if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return true;
  return isPublicHttpsUrl(value);
}

export function isForbiddenNeuralModel(value) {
  const text = String(value || '').toLowerCase();
  return FORBIDDEN_NEURAL_MODELS.some(token => text.includes(token));
}

export function assertNeuralModelAllowed(modelId) {
  if (isForbiddenNeuralModel(modelId)) fail('CREATIVE_MODEL_LICENSE_FORBIDDEN');
  if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 120) fail('CREATIVE_MODEL_ID_INVALID');
  return modelId.trim();
}

export function falTrellis2ReservationUsd(resolution) {
  const key = Number(resolution);
  const amount = FAL_TRELLIS2_COSTS_USD[key];
  if (typeof amount !== 'number') fail('CREATIVE_RESOLUTION_INVALID');
  return amount;
}

export function compileCreativeComputeJob({
  projectId,
  brief,
  conceptAssetId = null,
  conceptSha256 = null,
  mode = 'auto',
  refine = false,
  maxUsd = 1,
  seed = null,
  providerJobId = null
} = {}) {
  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) fail('CREATIVE_PROJECT_ID_INVALID');
  if (typeof brief !== 'string' || !brief.trim() || brief.length > 1200) fail('CREATIVE_BRIEF_INVALID');
  if (!['auto', 'neural', 'procedural'].includes(mode)) fail('CREATIVE_MODE_INVALID');
  if (typeof refine !== 'boolean') fail('CREATIVE_REFINE_INVALID');
  if (typeof maxUsd !== 'number' || !Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > 5) fail('CREATIVE_MAX_USD_INVALID');
  if (conceptAssetId != null && (typeof conceptAssetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(conceptAssetId))) {
    fail('CREATIVE_CONCEPT_ASSET_ID_INVALID');
  }
  if (conceptSha256 != null && !SHA256.test(conceptSha256)) fail('CREATIVE_CONCEPT_HASH_INVALID');
  if (seed != null && (!Number.isSafeInteger(seed) || seed < 0 || seed > 2_147_483_647)) fail('CREATIVE_SEED_INVALID');
  if (providerJobId != null && (typeof providerJobId !== 'string' || providerJobId.length < 8 || providerJobId.length > 120)) {
    fail('CREATIVE_PROVIDER_JOB_ID_INVALID');
  }

  const identity = {
    projectId,
    brief: brief.trim(),
    conceptAssetId,
    conceptSha256,
    mode,
    refine,
    seed
  };
  const jobId = creativeJobId(identity);
  return Object.freeze({
    schema: CREATIVE_JOB_SCHEMA,
    jobId,
    projectId,
    brief: brief.trim(),
    conceptAssetId,
    conceptSha256,
    mode,
    refine,
    maxUsd,
    seed,
    providerJobId,
    status: 'planned',
    steps: CREATIVE_STEP_IDS.map(id => Object.freeze({
      id,
      status: 'planned',
      evidence: null
    })),
    budget: Object.freeze({ maxUsd, reservedUsd: 0, spentUsd: 0 }),
    fallback: Object.freeze({ used: false, reason: null, path: 'procedural_factory' }),
    evidence: Object.freeze({
      visualQuality: 'not_run',
      gameplay: 'not_run',
      rigging: 'not_run',
      animation: 'not_run',
      license: null,
      hashes: Object.freeze([])
    })
  });
}

export function selectCreativePath({
  mode,
  neuralAvailable,
  conceptReady,
  remainingUsd,
  draftCostUsd
} = {}) {
  if (mode === 'procedural') {
    return Object.freeze({ path: 'procedural_factory', reason: 'PROCEDURAL_REQUESTED' });
  }
  if (neuralAvailable !== true) {
    return Object.freeze({
      path: mode === 'neural' ? 'rejected' : 'procedural_factory',
      reason: 'NEURAL_PROVIDER_UNAVAILABLE'
    });
  }
  if (conceptReady !== true) {
    return Object.freeze({
      path: mode === 'neural' ? 'rejected' : 'procedural_factory',
      reason: 'CONCEPT_IMAGE_REQUIRED'
    });
  }
  if (typeof remainingUsd !== 'number' || remainingUsd + 1e-9 < draftCostUsd) {
    return Object.freeze({
      path: mode === 'neural' ? 'rejected' : 'procedural_factory',
      reason: 'CREATIVE_BUDGET_INSUFFICIENT'
    });
  }
  return Object.freeze({ path: 'neural_progressive', reason: null });
}

export function transitionCreativeStatus(current, next) {
  if (!CREATIVE_JOB_STATES.includes(current) || !CREATIVE_JOB_STATES.includes(next)) {
    fail('CREATIVE_STATUS_INVALID');
  }
  const allowed = {
    planned: new Set(['queued', 'running', 'produced', 'rejected']),
    queued: new Set(['running', 'produced', 'rejected']),
    running: new Set(['queued', 'produced', 'rejected']),
    produced: new Set(['produced']),
    rejected: new Set(['rejected'])
  };
  if (!allowed[current].has(next)) fail('CREATIVE_STATUS_TRANSITION_INVALID');
  return next;
}

export function creativeReceipt({
  job,
  status,
  path,
  asset = null,
  doctor = null,
  license = null,
  laboratory = null,
  provider = null,
  costUsd = null,
  reason = null,
  godot = null,
  snapshot = null
} = {}) {
  if (!isRecord(job) || job.schema !== CREATIVE_JOB_SCHEMA || !JOB_ID.test(job.jobId)) fail('CREATIVE_JOB_INVALID');
  if (!CREATIVE_JOB_STATES.includes(status)) fail('CREATIVE_STATUS_INVALID');
  return Object.freeze({
    schema: CREATIVE_RECEIPT_SCHEMA,
    jobId: job.jobId,
    projectId: job.projectId,
    status,
    path,
    reason,
    asset,
    doctor,
    license,
    laboratory,
    provider,
    costUsd,
    visualQuality: 'not_run',
    gameplay: 'not_run',
    godot: godot ?? Object.freeze({ status: 'not_run', reason: 'GODOT_SMOKE_NOT_REQUESTED', gameplay: 'not_run', runtime: 'not_run' }),
    snapshot: snapshot ?? null,
    chatAsset: asset && status === 'produced' ? asset : null
  });
}
