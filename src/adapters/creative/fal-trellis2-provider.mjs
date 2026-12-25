/**
 * Hosted Microsoft TRELLIS.2 via fal (`fal-ai/trellis-2`).
 * This is not TRELLIS.2 Turbo and not the original TRELLIS model.
 * Image-to-3D only. Output is a GLB. Queue submit/status/result/cancel.
 */
import {
  NEURAL_GEOMETRY_PROVIDER_SCHEMA,
  isPublicHttpsUrl
} from './neural-geometry-provider.mjs';
import {
  assertLicenseEligible,
  classifyProviderFailure,
  createLicenseDecision,
  createNeuralReceipt,
  sha256Hex,
  UNKNOWN
} from '../../core/creative-production-contract.mjs';

export const FAL_TRELLIS2_PROVIDER_ID = 'fal';
export const FAL_TRELLIS2_MODEL_ID = 'fal-ai/trellis-2';
export const FAL_TRELLIS2_QUEUE_ROOT = 'https://queue.fal.run/fal-ai/trellis-2';
export const FAL_TRELLIS2_LICENSE = createLicenseDecision({
  codeLicense: 'MIT',
  weightLicense: 'MIT',
  providerTerms: 'fal-commercial-use-label',
  outputRights: UNKNOWN,
  commercialUseRequired: true,
  commercialUseAllowed: true,
  region: UNKNOWN,
  sources: [
    'https://github.com/microsoft/TRELLIS.2/blob/main/LICENSE',
    'https://fal.ai/models/fal-ai/trellis-2'
  ]
});

const RESULT_HOSTS = Object.freeze(['fal.media', 'fal.ai', 'fal.run']);
const MAX_GLB_BYTES = 24 * 1024 * 1024;
const COST_BY_RESOLUTION = Object.freeze({ 512: 0.25, 1024: 0.30, 1536: 0.35 });

const fail = (code, extra = {}) => {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, extra);
  throw error;
};

function allowedResultUrl(value) {
  if (!isPublicHttpsUrl(value)) return false;
  const host = new URL(value).hostname.toLowerCase();
  return RESULT_HOSTS.some(item => host === item || host.endsWith('.' + item));
}

function reservationUsd(resolution) {
  return COST_BY_RESOLUTION[resolution] ?? COST_BY_RESOLUTION[1024];
}

async function readJson(response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { fail('CREATIVE_PROVIDER_RESPONSE_INVALID'); }
}

export function createFalTrellis2Provider({
  apiKey,
  fetchImpl = fetch,
  timeoutMs = 90_000,
  pollIntervalMs = 1500,
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  const configured = typeof apiKey === 'string' && apiKey.trim().length > 0;
  if (typeof fetchImpl !== 'function') fail('CREATIVE_FETCH_REQUIRED');

  const headers = () => ({
    Authorization: 'Key ' + apiKey.trim(),
    Accept: 'application/json',
    'Content-Type': 'application/json'
  });

  const request = async (url, init, signal) => {
    if (!configured) fail('FAL_KEY_NOT_CONFIGURED');
    const response = await fetchImpl(url, { ...init, signal });
    const payload = await readJson(response);
    return { ok: response.ok, status: response.status, payload };
  };

  return Object.freeze({
    schema: NEURAL_GEOMETRY_PROVIDER_SCHEMA,
    id: FAL_TRELLIS2_PROVIDER_ID,
    modelName: FAL_TRELLIS2_MODEL_ID,
    modelVersion: UNKNOWN,
    available: () => configured,
    license: FAL_TRELLIS2_LICENSE,
    async discover() {
      return {
        available: configured,
        reason: configured ? null : 'FAL_KEY_NOT_CONFIGURED',
        models: [{
          id: FAL_TRELLIS2_MODEL_ID,
          family: 'TRELLIS.2',
          variant: 'stock',
          notEquivalentTo: ['TRELLIS.2-Turbo', 'TRELLIS', 'trellis-turbo'],
          inputModalities: ['image'],
          outputFormats: ['model/gltf-binary'],
          license: FAL_TRELLIS2_LICENSE
        }]
      };
    },
    async estimateCost({ resolution = 1024 } = {}) {
      const estimatedCostUsd = reservationUsd(Number(resolution) || 1024);
      return { estimatedCostUsd, reservedCostUsd: estimatedCostUsd, currency: 'USD', source: 'fal-published-price' };
    },
    async submit({
      imageUrl,
      resolution = 1024,
      seed = null,
      missionId = null,
      taskId = null,
      executionClaim = null,
      inputDigest = null,
      requireCommercialUse = true,
      signal = null
    } = {}) {
      assertLicenseEligible({ ...FAL_TRELLIS2_LICENSE, commercialUseRequired: requireCommercialUse === true });
      if (typeof imageUrl !== 'string' || !(isPublicHttpsUrl(imageUrl) || imageUrl.startsWith('data:image/'))) {
        fail('NEURAL_IMAGE_INPUT_INVALID');
      }
      const started = now();
      const body = {
        image_url: imageUrl,
        resolution: [512, 1024, 1536].includes(Number(resolution)) ? Number(resolution) : 1024,
        texture_size: 1024,
        decimation_target: 40000,
        remesh: true
      };
      if (Number.isInteger(seed)) body.seed = seed;
      const submitted = await request(FAL_TRELLIS2_QUEUE_ROOT, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(body)
      }, signal);
      if (!submitted.ok || typeof submitted.payload?.request_id !== 'string') {
        fail('FAL_SUBMIT_FAILED', { status: submitted.status });
      }
      return {
        providerJobId: submitted.payload.request_id,
        status: 'queued',
        submittedAt: new Date(started).toISOString(),
        receipt: createNeuralReceipt({
          missionId, taskId, executionClaim,
          provider: FAL_TRELLIS2_PROVIDER_ID,
          providerJobId: submitted.payload.request_id,
          modelName: FAL_TRELLIS2_MODEL_ID,
          modelVersion: UNKNOWN,
          modelWeightDigest: UNKNOWN,
          inputArtifactDigests: inputDigest ? [inputDigest] : [],
          generationParameters: body,
          estimatedCostUsd: reservationUsd(body.resolution),
          reservedCostUsd: reservationUsd(body.resolution),
          settledCostUsd: UNKNOWN,
          currency: 'USD',
          license: FAL_TRELLIS2_LICENSE,
          startedAt: new Date(started).toISOString(),
          status: 'queued'
        })
      };
    },
    async status(providerJobId, { signal } = {}) {
      if (typeof providerJobId !== 'string' || providerJobId.length < 8) fail('FAL_REQUEST_ID_INVALID');
      const result = await request(
        FAL_TRELLIS2_QUEUE_ROOT + '/requests/' + encodeURIComponent(providerJobId) + '/status',
        { method: 'GET', headers: headers() },
        signal
      );
      if (!result.ok) fail('FAL_STATUS_FAILED', { status: result.status });
      return { providerJobId, status: result.payload?.status ?? UNKNOWN, payload: result.payload };
    },
    async cancel(providerJobId, { signal } = {}) {
      if (typeof providerJobId !== 'string' || providerJobId.length < 8) fail('FAL_REQUEST_ID_INVALID');
      const result = await request(
        FAL_TRELLIS2_QUEUE_ROOT + '/requests/' + encodeURIComponent(providerJobId) + '/cancel',
        { method: 'PUT', headers: headers() },
        signal
      );
      return { providerJobId, status: result.payload?.status ?? UNKNOWN, httpStatus: result.status };
    },
    async result(providerJobId, { signal } = {}) {
      if (typeof providerJobId !== 'string' || providerJobId.length < 8) fail('FAL_REQUEST_ID_INVALID');
      const result = await request(
        FAL_TRELLIS2_QUEUE_ROOT + '/requests/' + encodeURIComponent(providerJobId),
        { method: 'GET', headers: headers() },
        signal
      );
      if (!result.ok) fail('FAL_RESULT_FAILED', { status: result.status });
      const file = result.payload?.model_glb ?? result.payload?.data?.model_glb ?? null;
      const url = typeof file === 'string' ? file : file?.url;
      if (!allowedResultUrl(url)) fail('FAL_RESULT_URL_INVALID');
      const download = await fetchImpl(url, { signal });
      if (!download.ok) fail('FAL_RESULT_DOWNLOAD_FAILED');
      const bytes = new Uint8Array(await download.arrayBuffer());
      if (bytes.byteLength < 12 || bytes.byteLength > MAX_GLB_BYTES) fail('FAL_RESULT_SIZE_INVALID');
      if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'glTF') fail('FAL_RESULT_NOT_GLB');
      return { providerJobId, bytes, sha256: sha256Hex(bytes), url, contentType: 'model/gltf-binary' };
    },
    async waitForResult(providerJobId, { signal, timeoutMs: waitMs = timeoutMs } = {}) {
      const deadline = now() + waitMs;
      while (now() < deadline) {
        if (signal?.aborted) fail('CREATIVE_PROVIDER_CANCELLED');
        const current = await this.status(providerJobId, { signal });
        if (current.status === 'COMPLETED') return this.result(providerJobId, { signal });
        if (current.status === 'FAILED' || current.status === 'ERROR') fail('FAL_JOB_FAILED');
        await sleep(pollIntervalMs);
      }
      fail('CREATIVE_PROVIDER_TIMEOUT', { providerJobId, outcome: 'unknown' });
    },
    classifyFailure: classifyProviderFailure
  });
}
