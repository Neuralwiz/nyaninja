/**
 * Creative Compute Fabric contracts.
 * One Operator, one Mission identity, one project asset inventory.
 * This module validates envelopes; it does not schedule work or store assets.
 */
import { createHash } from 'node:crypto';

export const CREATIVE_JOB_SCHEMA = 'nyaninja/creative-production-job/v1';
export const CREATIVE_STEP_SCHEMA = 'nyaninja/creative-production-step/v1';
export const NEURAL_PROVIDER_RECEIPT_SCHEMA = 'nyaninja/neural-provider-receipt/v1';
export const LABORATORY_RECEIPT_SCHEMA = 'nyaninja/creative-laboratory-receipt/v1';
export const SNAPSHOT_HANDLE_SCHEMA = 'nyaninja/creative-snapshot-handle/v1';

export const JOB_STATUSES = Object.freeze([
  'planned', 'queued', 'running', 'produced', 'rejected', 'cancelled', 'fallback'
]);
export const STEP_STATUSES = Object.freeze([
  'planned', 'queued', 'running', 'produced', 'rejected', 'not_run', 'fallback'
]);
export const PIPELINE_STEPS = Object.freeze([
  'concept',
  'geometry_candidate',
  'selection',
  'geometry_winner',
  'cpu_postprocess',
  'rigging',
  'animation',
  'validation',
  'runtime_evidence'
]);

export const FORBIDDEN_PROVIDERS = Object.freeze([
  'hunyuan3d',
  'hunyuan3d-2.1',
  'hunyuan-3d-2.1',
  'tencent/hunyuan3d-2.1'
]);

export const RESOLUTION_COST_USD = Object.freeze({
  512: 0.25,
  1024: 0.30,
  1536: 0.35
});

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const fail = code => { throw new Error(code); };

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function digestRecord(value) {
  return sha256Hex(canonicalJson(value));
}

export function isForbiddenProvider(providerId) {
  const id = String(providerId || '').trim().toLowerCase();
  if (!id) return false;
  return FORBIDDEN_PROVIDERS.some(item => id === item || id.includes('hunyuan3d') || id.includes('hunyuan-3d'));
}

export function assertProviderAllowed(providerId) {
  if (isForbiddenProvider(providerId)) fail('CREATIVE_PROVIDER_LICENSE_FORBIDDEN');
  if (typeof providerId !== 'string' || !providerId.trim() || providerId.length > 80) fail('CREATIVE_PROVIDER_ID_INVALID');
  return providerId.trim();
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

export function resolutionCostUsd(resolution) {
  const key = Number(resolution);
  if (!Object.hasOwn(RESOLUTION_COST_USD, key)) fail('CREATIVE_RESOLUTION_INVALID');
  return RESOLUTION_COST_USD[key];
}

export function normalizeCreativeJob(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('CREATIVE_JOB_INVALID');
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
  const missionId = typeof input.missionId === 'string' ? input.missionId.trim() : '';
  const brief = typeof input.brief === 'string' ? input.brief.trim() : '';
  if (!ID.test(projectId)) fail('CREATIVE_PROJECT_ID_INVALID');
  if (missionId && !ID.test(missionId)) fail('CREATIVE_MISSION_ID_INVALID');
  if (!brief || brief.length > 1200) fail('CREATIVE_BRIEF_INVALID');
  const imageUrl = input.imageUrl == null || input.imageUrl === '' ? null : String(input.imageUrl);
  if (imageUrl && !isPublicHttpsUrl(imageUrl)) fail('CREATIVE_IMAGE_URL_INVALID');
  const quality = ['draft', 'standard', 'high'].includes(input.quality) ? input.quality : 'draft';
  const budgetUsd = input.budgetUsd == null ? 1 : Number(input.budgetUsd);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 5) fail('CREATIVE_BUDGET_INVALID');
  const allowNeural = input.allowNeural !== false;
  const allowFactoryFallback = input.allowFactoryFallback !== false;
  const jobId = typeof input.jobId === 'string' && ID.test(input.jobId)
    ? input.jobId
    : 'ccj-' + sha256Hex(canonicalJson([projectId, missionId || '-', brief, imageUrl, quality])).slice(0, 24);
  return Object.freeze({
    schema: CREATIVE_JOB_SCHEMA,
    jobId,
    projectId,
    missionId: missionId || null,
    brief,
    imageUrl,
    quality,
    budgetUsd,
    allowNeural,
    allowFactoryFallback,
    idempotencyKey: sha256Hex(canonicalJson([projectId, missionId || '-', brief, imageUrl, quality, allowNeural, allowFactoryFallback]))
  });
}

export function createStepRecord({
  step, status = 'planned', reason = null, assetId = null, sha256 = null, costUsd = 0, receipt = null
} = {}) {
  if (!PIPELINE_STEPS.includes(step)) fail('CREATIVE_STEP_INVALID');
  if (!STEP_STATUSES.includes(status)) fail('CREATIVE_STEP_STATUS_INVALID');
  if (sha256 != null && !SHA256.test(sha256)) fail('CREATIVE_STEP_HASH_INVALID');
  return Object.freeze({
    schema: CREATIVE_STEP_SCHEMA,
    step,
    status,
    reason,
    assetId,
    sha256,
    costUsd: Number.isFinite(costUsd) ? costUsd : 0,
    receipt
  });
}

export function createLicenseReceipt({
  providerId, license, commercialUse, source, forbidden = false
} = {}) {
  assertProviderAllowed(providerId);
  return Object.freeze({
    schema: 'nyaninja/neural-license-receipt/v1',
    providerId,
    license: typeof license === 'string' ? license.slice(0, 120) : 'unspecified',
    commercialUse: commercialUse === true,
    source: typeof source === 'string' ? source.slice(0, 200) : null,
    hunyuan3d21: 'forbidden',
    forbidden: forbidden === true,
    recordedAt: new Date().toISOString()
  });
}

export function jobOverallStatus(steps) {
  const rows = Array.isArray(steps) ? steps : [];
  if (rows.some(row => row.status === 'rejected')) return 'rejected';
  if (rows.some(row => row.status === 'cancelled')) return 'cancelled';
  const validation = rows.find(row => row.step === 'validation');
  if (validation?.status === 'produced') {
    return rows.some(row => row.status === 'fallback') ? 'fallback' : 'produced';
  }
  if (rows.some(row => row.status === 'running' || row.status === 'queued')) return 'running';
  return 'planned';
}
