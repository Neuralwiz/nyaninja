/**
 * Hosted Voyager TRELLIS.2 Turbo adapter.
 * Jobs API: POST /v1/jobs, GET /v1/jobs/{id}?wait=N, POST /v1/jobs/{id}/cancel.
 * Docs: https://docs.voyager.so/api/jobs
 * Credit-to-USD is not independently verified here; reservation is conservative.
 */
import {
  TRELLIS2_LICENSE,
  VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
  assertNeuralModelAllowed
} from '../../core/creative-compute-contract.mjs';
import {
  NEURAL_GEOMETRY_ADAPTER_SCHEMA,
  downloadNeuralGlb
} from './neural-geometry-adapter.mjs';

export const VOYAGER_TRELLIS_TURBO_MODEL_ID = 'trellis-turbo';
const API_ROOT = 'https://api.voyager.so/v1';
const DEFAULT_TIMEOUT_MS = 75_000;

const fail = (code, extra = {}) => {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, extra);
  throw error;
};

function authHeaders(apiKey, idempotencyKey = null) {
  const headers = {
    Authorization: 'Bearer ' + apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return headers;
}

function glbUrlFromJob(job) {
  const outputs = Array.isArray(job?.outputs) ? job.outputs : [];
  for (const output of outputs) {
    const formats = Array.isArray(output?.formats) ? output.formats : [];
    const glbFormat = formats.find(item => String(item?.format || item?.content_type || '').toLowerCase().includes('glb') || String(item?.url || '').includes('.glb'));
    if (typeof glbFormat?.url === 'string') return glbFormat.url;
    if (typeof output?.url === 'string' && (output.type === '3d' || String(output.file_name || '').endsWith('.glb') || String(output.content_type || '').includes('gltf'))) {
      return output.url;
    }
  }
  return null;
}

export function createVoyagerTrellisTurboAdapter({
  apiKey = '',
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now()
} = {}) {
  assertNeuralModelAllowed(VOYAGER_TRELLIS_TURBO_MODEL_ID);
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
    provider: 'voyager',
    modelId: VOYAGER_TRELLIS_TURBO_MODEL_ID,
    license: TRELLIS2_LICENSE,
    available() { return configured; },
    reservationUsd() { return VOYAGER_TRELLIS_TURBO_RESERVATION_USD; },
    async cancel(jobId, { signal } = {}) {
      if (!configured) fail('VOYAGER_API_KEY_NOT_CONFIGURED');
      if (typeof jobId !== 'string' || jobId.length < 8) fail('VOYAGER_JOB_ID_INVALID');
      const result = await requestJson(API_ROOT + '/jobs/' + encodeURIComponent(jobId) + '/cancel', {
        method: 'POST',
        headers: authHeaders(apiKey.trim())
      }, signal);
      return Object.freeze({
        requestId: jobId,
        cancelled: result.ok === true,
        providerStatus: result.payload?.status ?? null
      });
    },
    async generate({
      imageUrl,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      signal,
      requestId = null,
      idempotencyKey = null
    } = {}) {
      if (!configured) fail('VOYAGER_API_KEY_NOT_CONFIGURED');
      if (typeof imageUrl !== 'string' || imageUrl.length < 8) fail('VOYAGER_IMAGE_URL_INVALID');
      const started = now();
      const deadline = started + Math.max(5_000, Math.min(timeoutMs, 110_000));
      let jobId = requestId;
      let job = null;

      const abortIfNeeded = async () => {
        if (signal?.aborted) {
          if (jobId) {
            try { await this.cancel(jobId); } catch {}
          }
          fail('CREATIVE_CANCELLED', { requestId: jobId });
        }
      };

      if (!jobId) {
        await abortIfNeeded();
        const created = await requestJson(API_ROOT + '/jobs', {
          method: 'POST',
          headers: authHeaders(apiKey.trim(), idempotencyKey),
          body: JSON.stringify({
            model: VOYAGER_TRELLIS_TURBO_MODEL_ID,
            operation: 'image-to-3d',
            input: { image: imageUrl }
          })
        }, signal);
        if (!created.ok || typeof created.payload?.id !== 'string') {
          fail('VOYAGER_SUBMIT_FAILED', { httpStatus: created.status });
        }
        job = created.payload;
        jobId = job.id;
      }

      while (now() < deadline) {
        await abortIfNeeded();
        const wait = Math.max(1, Math.min(25, Math.ceil((deadline - now()) / 1000)));
        const polled = await requestJson(API_ROOT + '/jobs/' + encodeURIComponent(jobId) + '?wait=' + wait, {
          method: 'GET',
          headers: authHeaders(apiKey.trim())
        }, signal);
        if (!polled.ok) fail('VOYAGER_STATUS_FAILED', { requestId: jobId, httpStatus: polled.status });
        job = polled.payload;
        if (job?.status === 'succeeded') {
          const url = glbUrlFromJob(job);
          if (!url) fail('VOYAGER_GLB_URL_MISSING', { requestId: jobId });
          const glb = await downloadNeuralGlb({ url, fetchImpl, signal });
          const charged = job?.credits?.charged;
          return Object.freeze({
            status: 'produced',
            provider: 'voyager',
            modelId: VOYAGER_TRELLIS_TURBO_MODEL_ID,
            requestId: jobId,
            bytes: glb.bytes,
            sha256: glb.sha256,
            byteLength: glb.byteLength,
            costUsd: VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
            costSource: 'estimate',
            creditsCharged: typeof charged === 'number' ? charged : null,
            license: TRELLIS2_LICENSE,
            elapsedMs: now() - started
          });
        }
        if (job?.status === 'failed' || job?.status === 'canceled') {
          fail(job.status === 'canceled' ? 'CREATIVE_CANCELLED' : 'VOYAGER_GENERATION_FAILED', {
            requestId: jobId,
            providerError: job?.error?.code ?? null
          });
        }
        if (job?.status !== 'queued' && job?.status !== 'running') {
          fail('VOYAGER_STATUS_INVALID', { requestId: jobId });
        }
        const pause = Number.isSafeInteger(job?.poll_after_ms) ? Math.min(5_000, Math.max(250, job.poll_after_ms)) : 1_000;
        if (now() + pause >= deadline) break;
        await sleep(pause);
      }

      return Object.freeze({
        status: job?.status === 'running' ? 'running' : 'queued',
        provider: 'voyager',
        modelId: VOYAGER_TRELLIS_TURBO_MODEL_ID,
        requestId: jobId,
        bytes: null,
        sha256: null,
        costUsd: null,
        license: TRELLIS2_LICENSE,
        elapsedMs: now() - started
      });
    }
  });
}
