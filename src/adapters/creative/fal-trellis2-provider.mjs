/**
 * Hosted TRELLIS.2 adapter for fal.ai (`fal-ai/trellis-2`).
 * There is no separate hosted Turbo endpoint; draft quality maps to resolution 512
 * and a reduced sampling step count on the same model.
 * Hunyuan3D 2.1 is rejected before any network call.
 */
import {
  assertNeuralJobInput,
  createNeuralProviderReceipt
} from './neural-geometry-provider.mjs';
import {
  createLicenseReceipt,
  isPublicHttpsUrl,
  sha256Hex
} from '../../core/creative-compute-contract.mjs';

export const FAL_TRELLIS2_PROVIDER_ID = 'fal-ai/trellis-2';
export const FAL_TRELLIS2_QUEUE_URL = 'https://queue.fal.run/fal-ai/trellis-2';
export const FAL_TRELLIS2_LICENSE = Object.freeze({
  providerId: FAL_TRELLIS2_PROVIDER_ID,
  license: 'fal-hosted-trellis-2-commercial-use',
  commercialUse: true,
  source: 'https://fal.ai/models/fal-ai/trellis-2'
});

const RESULT_HOSTS = Object.freeze(['fal.media', 'fal.ai', 'fal.run']);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('CREATIVE_PROVIDER_CANCELLED'));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function allowedResultUrl(value) {
  if (!isPublicHttpsUrl(value)) return false;
  const host = new URL(value).hostname.toLowerCase();
  return RESULT_HOSTS.some(item => host === item || host.endsWith('.' + item));
}

function qualityToInput(quality, seed) {
  if (quality === 'high') return { resolution: 1536, ss_sampling_steps: 12, decimation_target: 80000, texture_size: 2048 };
  if (quality === 'standard') return { resolution: 1024, ss_sampling_steps: 12, decimation_target: 50000, texture_size: 2048 };
  return { resolution: 512, ss_sampling_steps: 8, decimation_target: 20000, texture_size: 1024, seed };
}

async function readJson(response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { throw new Error('CREATIVE_PROVIDER_RESPONSE_INVALID'); }
}

export function createFalTrellis2Provider({
  apiKey,
  fetchImpl = fetch,
  timeoutMs = 120_000,
  pollIntervalMs = 1500,
  now = () => Date.now()
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('FAL_KEY_NOT_CONFIGURED');
  if (typeof fetchImpl !== 'function') throw new Error('CREATIVE_FETCH_REQUIRED');

  const headers = () => ({
    Authorization: 'Key ' + apiKey.trim(),
    Accept: 'application/json',
    'Content-Type': 'application/json'
  });

  return Object.freeze({
    id: FAL_TRELLIS2_PROVIDER_ID,
    kind: 'neural_geometry',
    hosted: true,
    cuda: true,
    license: FAL_TRELLIS2_LICENSE,

    async generate({
      imageUrl,
      quality = 'draft',
      seed = null,
      budgetUsd,
      signal = null,
      timeoutMs: timeoutOverride = timeoutMs
    } = {}) {
      const started = now();
      const startedAt = new Date(started).toISOString();
      const mapped = qualityToInput(quality, seed);
      const licenseReceipt = createLicenseReceipt(FAL_TRELLIS2_LICENSE);
      const finish = (partial) => createNeuralProviderReceipt({
        providerId: FAL_TRELLIS2_PROVIDER_ID,
        licenseReceipt,
        timeoutMs: timeoutOverride,
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        imageUrl,
        resolution: mapped.resolution,
        ...partial
      });

      let reservedCost;
      try {
        reservedCost = assertNeuralJobInput({
          providerId: FAL_TRELLIS2_PROVIDER_ID,
          imageUrl,
          resolution: mapped.resolution,
          budgetUsd,
          timeoutMs: timeoutOverride
        });
      } catch (error) {
        return {
          status: 'rejected',
          reason: String(error?.message || 'CREATIVE_PROVIDER_PREFLIGHT_FAILED'),
          bytes: null,
          receipt: finish({ status: 'rejected', reason: String(error?.message || 'CREATIVE_PROVIDER_PREFLIGHT_FAILED'), costUsd: 0 })
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutOverride);
      const onAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        const submit = await fetchImpl(FAL_TRELLIS2_QUEUE_URL, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({
            image_url: imageUrl,
            resolution: mapped.resolution,
            ss_sampling_steps: mapped.ss_sampling_steps,
            decimation_target: mapped.decimation_target,
            texture_size: mapped.texture_size,
            remesh: true,
            ...(Number.isInteger(seed) ? { seed } : {})
          }),
          signal: controller.signal
        });
        if (!submit.ok) {
          return {
            status: 'rejected',
            reason: 'CREATIVE_PROVIDER_SUBMIT_FAILED',
            bytes: null,
            receipt: finish({
              status: 'rejected',
              reason: 'CREATIVE_PROVIDER_SUBMIT_FAILED',
              costUsd: reservedCost,
              costSource: 'estimate'
            })
          };
        }
        const queued = await readJson(submit);
        const requestId = typeof queued.request_id === 'string' ? queued.request_id : null;
        if (!requestId) {
          return {
            status: 'rejected',
            reason: 'CREATIVE_PROVIDER_REQUEST_ID_MISSING',
            bytes: null,
            receipt: finish({ status: 'rejected', reason: 'CREATIVE_PROVIDER_REQUEST_ID_MISSING', costUsd: reservedCost })
          };
        }

        const statusUrl = 'https://queue.fal.run/fal-ai/trellis-2/requests/' + encodeURIComponent(requestId) + '/status';
        const resultUrl = 'https://queue.fal.run/fal-ai/trellis-2/requests/' + encodeURIComponent(requestId);
        const cancelUrl = 'https://queue.fal.run/fal-ai/trellis-2/requests/' + encodeURIComponent(requestId) + '/cancel';

        let completed = false;
        while (now() - started < timeoutOverride) {
          if (controller.signal.aborted) throw new Error(signal?.aborted ? 'CREATIVE_PROVIDER_CANCELLED' : 'CREATIVE_PROVIDER_TIMEOUT');
          const statusResponse = await fetchImpl(statusUrl, { method: 'GET', headers: headers(), signal: controller.signal });
          const statusBody = await readJson(statusResponse);
          if (statusBody.status === 'COMPLETED') {
            completed = true;
            break;
          }
          if (statusBody.status === 'FAILED' || statusBody.status === 'CANCELLED') {
            return {
              status: 'rejected',
              reason: statusBody.status === 'CANCELLED' ? 'CREATIVE_PROVIDER_CANCELLED' : 'CREATIVE_PROVIDER_FAILED',
              bytes: null,
              receipt: finish({
                requestId,
                status: 'rejected',
                reason: statusBody.status === 'CANCELLED' ? 'CREATIVE_PROVIDER_CANCELLED' : 'CREATIVE_PROVIDER_FAILED',
                costUsd: reservedCost
              })
            };
          }
          await sleep(pollIntervalMs, controller.signal);
        }
        if (!completed) {
          try { await fetchImpl(cancelUrl, { method: 'PUT', headers: headers() }); } catch {}
          throw new Error('CREATIVE_PROVIDER_TIMEOUT');
        }

        const resultResponse = await fetchImpl(resultUrl, { method: 'GET', headers: headers(), signal: controller.signal });
        const resultBody = await readJson(resultResponse);
        const glbUrl = resultBody?.model_glb?.url || resultBody?.model_mesh?.url || resultBody?.glb?.url || null;
        if (!allowedResultUrl(glbUrl)) {
          return {
            status: 'rejected',
            reason: 'CREATIVE_PROVIDER_RESULT_URL_INVALID',
            bytes: null,
            receipt: finish({ requestId, status: 'rejected', reason: 'CREATIVE_PROVIDER_RESULT_URL_INVALID', costUsd: reservedCost })
          };
        }
        const glbResponse = await fetchImpl(glbUrl, { method: 'GET', signal: controller.signal });
        if (!glbResponse.ok) {
          return {
            status: 'rejected',
            reason: 'CREATIVE_PROVIDER_DOWNLOAD_FAILED',
            bytes: null,
            receipt: finish({ requestId, status: 'rejected', reason: 'CREATIVE_PROVIDER_DOWNLOAD_FAILED', costUsd: reservedCost })
          };
        }
        const bytes = new Uint8Array(await glbResponse.arrayBuffer());
        if (bytes.byteLength < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'glTF') {
          return {
            status: 'rejected',
            reason: 'CREATIVE_PROVIDER_GLB_INVALID',
            bytes: null,
            receipt: finish({ requestId, status: 'rejected', reason: 'CREATIVE_PROVIDER_GLB_INVALID', costUsd: reservedCost })
          };
        }
        const glbSha256 = sha256Hex(bytes);
        return {
          status: 'produced',
          reason: null,
          bytes,
          sha256: glbSha256,
          receipt: finish({
            requestId,
            status: 'produced',
            glbSha256,
            bytes: bytes.byteLength,
            costUsd: reservedCost,
            costSource: 'estimate'
          })
        };
      } catch (error) {
        const reason = controller.signal.aborted
          ? (signal?.aborted ? 'CREATIVE_PROVIDER_CANCELLED' : 'CREATIVE_PROVIDER_TIMEOUT')
          : String(error?.message || 'CREATIVE_PROVIDER_FAILED');
        return {
          status: reason.endsWith('CANCELLED') ? 'cancelled' : 'rejected',
          reason,
          bytes: null,
          receipt: finish({ status: 'rejected', reason, costUsd: reservedCost })
        };
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }
  });
}
