/**
 * Neural geometry provider interface.
 * Hosted GPU jobs only. Cloudflare Containers have no CUDA.
 * Every call must pass license, budget and timeout gates before network I/O.
 */
import {
  NEURAL_PROVIDER_RECEIPT_SCHEMA,
  assertProviderAllowed,
  createLicenseReceipt,
  digestRecord,
  isPublicHttpsUrl,
  resolutionCostUsd
} from '../../core/creative-compute-contract.mjs';

export function createNeuralProviderReceipt({
  providerId,
  requestId = null,
  status,
  reason = null,
  resolution = null,
  imageUrl = null,
  glbSha256 = null,
  bytes = 0,
  costUsd = null,
  costSource = 'estimate',
  licenseReceipt,
  timeoutMs,
  startedAt,
  finishedAt
} = {}) {
  const receipt = {
    schema: NEURAL_PROVIDER_RECEIPT_SCHEMA,
    providerId,
    requestId,
    status,
    reason,
    resolution,
    imageUrl,
    glbSha256,
    bytes,
    costUsd,
    costSource,
    licenseReceipt,
    timeoutMs,
    startedAt,
    finishedAt,
    cudaHost: 'external_provider'
  };
  receipt.receiptSha256 = digestRecord(receipt);
  return Object.freeze(receipt);
}

export function assertNeuralJobInput({ providerId, imageUrl, resolution, budgetUsd, timeoutMs }) {
  assertProviderAllowed(providerId);
  if (!isPublicHttpsUrl(imageUrl)) throw new Error('CREATIVE_IMAGE_URL_INVALID');
  const cost = resolutionCostUsd(resolution);
  if (!Number.isFinite(budgetUsd) || budgetUsd < cost) throw new Error('CREATIVE_BUDGET_PREFLIGHT_FAILED');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 180_000) throw new Error('CREATIVE_TIMEOUT_INVALID');
  return cost;
}

export function createUnavailableNeuralProvider({ providerId, reason = 'PROVIDER_NOT_CONFIGURED' } = {}) {
  const id = providerId || 'unconfigured';
  return Object.freeze({
    id,
    kind: 'neural_geometry',
    hosted: true,
    cuda: true,
    async generate() {
      if (id !== 'unconfigured') assertProviderAllowed(id);
      return {
        status: 'not_run',
        reason,
        bytes: null,
        receipt: createNeuralProviderReceipt({
          providerId: id,
          status: 'not_run',
          reason,
          licenseReceipt: id === 'unconfigured' ? null : createLicenseReceipt({
            providerId: id, license: 'unconfigured', commercialUse: false, source: 'adapter'
          }),
          timeoutMs: 0,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        })
      };
    }
  });
}

export function selectNeuralProvider({ falKey, fetchImpl, timeoutMs } = {}) {
  if (typeof falKey === 'string' && falKey.trim()) {
    return { configured: true, providerId: 'fal-ai/trellis-2', falKey: falKey.trim(), fetchImpl, timeoutMs };
  }
  return { configured: false, providerId: null, reason: 'FAL_KEY_NOT_CONFIGURED' };
}
