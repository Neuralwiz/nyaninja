/**
 * Hosted Fal TRELLIS.2 adapter.
 * Queue API: submit, poll, result, cancel. No CUDA on the Worker or Container.
 * Docs: https://fal.ai/docs/model-api-reference/3d-api/trellis-2
 * Queue: https://fal.ai/docs/documentation/model-apis/inference/queue
 */
import {
  TRELLIS2_LICENSE,
  assertNeuralModelAllowed,
  falTrellis2ReservationUsd,
  isAllowedConceptImageUrl
} from '../../core/creative-compute-contract.mjs';
import {
  NEURAL_GEOMETRY_ADAPTER_SCHEMA,
  downloadNeuralGlb
} from './neural-geometry-adapter.mjs';

export const FAL_TRELLIS2_MODEL_ID = 'fal-ai/trellis-2';
export const FAL_TRELLIS2_APP = 'fal-ai/trellis-2';
const QUEUE_ROOT = 'https://queue.fal.run/' + FAL_TRELLIS2_APP;
const DEFAULT_TIMEOUT_MS = 75_000;
const POLL_MS = 1_500;

const fail = (code, extra = {}) => {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, extra);
  throw error;
};

function authHeaders(apiKey) {
  return { Authorization: 'Key ' + apiKey, 'Content-Type': 'application/json', Accept: 'application/json' };
}

function falStatusUrl(requestId) {
  return QUEUE_ROOT + '/requests/' + encodeURIComponent(requestId) + '/status';
}
function falResultUrl(requestId) {
  return QUEUE_ROOT + '/requests/' + encodeURIComponent(requestId);
}
function falCancelUrl(requestId) {
  return QUEUE_ROOT + '/requests/' + encodeURIComponent(requestId) + '/cancel';
}

function glbUrlFromResult(payload) {
  const file = payload?.model_glb ?? payload?.data?.model_glb ?? payload?.model_mesh ?? null;
  const url = typeof file === 'string' ? file : file?.url;
  return typeof url === 'string' ? url : null;
}

export function createFalTrellis2Adapter({
  apiKey = '',
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now()
} = {}) {
  assertNeuralModelAllowed(FAL_TRELLIS2_MODEL_ID);
  const configured = typeof apiKey === 'string' && apiKey.trim().length > 0;

  const requestJson = async (url, init, signal) => {
    const response = await fetchImpl(url, { ...init, signal });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = { raw: text.slice(0, 200) }; }
    return { ok: response.ok, status: response.status, payload };
  };

  return Object.freeze({
    schema: NEURAL_GEOMETRY_ADAPTER_SCHEMA,
    provider: 'fal',
    modelId: FAL_TRELLIS2_MODEL_ID,
    license: TRELLIS2_LICENSE,
    available() { return configured; },
    reservationUsd({ resolution = 512 } = {}) {
      return falTrellis2ReservationUsd(resolution);
    },
    async cancel(requestId, { signal } = {}) {
      if (!configured) fail('FAL_KEY_NOT_CONFIGURED');
      if (typeof requestId !== 'string' || requestId.length < 8) fail('FAL_REQUEST_ID_INVALID');
      const result = await requestJson(falCancelUrl(requestId), {
        method: 'PUT',
        headers: authHeaders(apiKey.trim())
      }, signal);
      return Object.freeze({
        requestId,
        cancelled: result.ok === true,
        providerStatus: result.payload?.status ?? null
      });
    },
    async generate({
      imageUrl,
      resolution = 512,
      seed = null,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      signal,
      requestId = null,
      decimationTarget = 40_000,
      textureSize = '1024'
    } = {}) {
      if (!configured) fail('FAL_KEY_NOT_CONFIGURED');
      if (!isAllowedConceptImageUrl(imageUrl)) fail('FAL_IMAGE_URL_INVALID');
      if (![512, 1024, 1536].includes(Number(resolution))) fail('CREATIVE_RESOLUTION_INVALID');
      if (![1024, 2048, 4096].includes(Number(textureSize))) fail('FAL_TEXTURE_SIZE_INVALID');
      if (!Number.isSafeInteger(decimationTarget) || decimationTarget < 5000 || decimationTarget > 80_000) {
        fail('FAL_DECIMATION_INVALID');
      }
      if (typeof fetchImpl !== 'function') fail('CREATIVE_FETCH_UNAVAILABLE');

      const started = now();
      const deadline = started + Math.max(5_000, Math.min(timeoutMs, 110_000));
      let activeId = requestId;
      let queue = { status: activeId ? 'queued' : 'planned' };

      const abortIfNeeded = async () => {
        if (signal?.aborted) {
          if (activeId) {
            try { await this.cancel(activeId, { signal: undefined }); } catch {}
          }
          fail('CREATIVE_CANCELLED', { requestId: activeId });
        }
      };

      if (!activeId) {
        await abortIfNeeded();
        const body = {
          image_url: imageUrl,
          resolution: Number(resolution),
          decimation_target: decimationTarget,
          texture_size: Number(textureSize),
          remesh: true
        };
        if (Number.isSafeInteger(seed)) body.seed = seed;
        const submitted = await requestJson(QUEUE_ROOT, {
          method: 'POST',
          headers: authHeaders(apiKey.trim()),
          body: JSON.stringify(body)
        }, signal);
        if (!submitted.ok || typeof submitted.payload?.request_id !== 'string') {
          fail('FAL_SUBMIT_FAILED', { httpStatus: submitted.status });
        }
        activeId = submitted.payload.request_id;
        queue = { status: 'queued', requestId: activeId, queuePosition: submitted.payload.queue_position ?? null };
      }

      while (now() < deadline) {
        await abortIfNeeded();
        const status = await requestJson(falStatusUrl(activeId), {
          method: 'GET',
          headers: authHeaders(apiKey.trim())
        }, signal);
        const state = status.payload?.status;
        if (state === 'IN_QUEUE') queue = { status: 'queued', requestId: activeId, queuePosition: status.payload?.queue_position ?? null };
        else if (state === 'IN_PROGRESS') queue = { status: 'running', requestId: activeId };
        else if (state === 'COMPLETED') {
          if (status.payload?.error) fail('FAL_GENERATION_FAILED', { requestId: activeId, providerError: String(status.payload.error).slice(0, 200) });
          const result = await requestJson(falResultUrl(activeId), {
            method: 'GET',
            headers: authHeaders(apiKey.trim())
          }, signal);
          if (!result.ok) fail('FAL_RESULT_FAILED', { requestId: activeId, httpStatus: result.status });
          const url = glbUrlFromResult(result.payload);
          if (!url) fail('FAL_GLB_URL_MISSING', { requestId: activeId });
          const glb = await downloadNeuralGlb({ url, fetchImpl, signal });
          return Object.freeze({
            status: 'produced',
            provider: 'fal',
            modelId: FAL_TRELLIS2_MODEL_ID,
            requestId: activeId,
            resolution: Number(resolution),
            bytes: glb.bytes,
            sha256: glb.sha256,
            byteLength: glb.byteLength,
            costUsd: falTrellis2ReservationUsd(resolution),
            costSource: 'estimate',
            license: TRELLIS2_LICENSE,
            elapsedMs: now() - started
          });
        } else if (!status.ok) {
          fail('FAL_STATUS_FAILED', { requestId: activeId, httpStatus: status.status });
        }
        await sleep(POLL_MS);
      }

      return Object.freeze({
        status: queue.status === 'running' ? 'running' : 'queued',
        provider: 'fal',
        modelId: FAL_TRELLIS2_MODEL_ID,
        requestId: activeId,
        resolution: Number(resolution),
        bytes: null,
        sha256: null,
        costUsd: null,
        license: TRELLIS2_LICENSE,
        elapsedMs: now() - started
      });
    }
  });
}
