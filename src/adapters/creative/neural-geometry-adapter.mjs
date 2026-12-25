/**
 * Neural geometry adapter contract.
 * Hosted GPU providers only. Cloudflare Containers have no CUDA.
 * Hunyuan3D is rejected before any network call.
 */
import { assertNeuralModelAllowed, sha256Hex } from '../../core/creative-compute-contract.mjs';

export const NEURAL_GEOMETRY_ADAPTER_SCHEMA = 'nyaninja/neural-geometry-adapter/v1';
export const MAX_NEURAL_GLB_BYTES = 24 * 1024 * 1024;
export const MAX_CONCEPT_IMAGE_BYTES = 4 * 1024 * 1024;

const ALLOWED_DOWNLOAD_HOSTS = Object.freeze([
  'fal.media',
  'fal.run',
  'queue.fal.run',
  'voyager.so',
  'api.voyager.so'
]);

const fail = code => {
  const error = new Error(code);
  error.code = code;
  throw error;
};

export function isAllowedNeuralDownloadUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_DOWNLOAD_HOSTS.some(allowed => host === allowed || host.endsWith('.' + allowed));
}

export async function downloadNeuralGlb({ url, fetchImpl = fetch, signal, maxBytes = MAX_NEURAL_GLB_BYTES } = {}) {
  if (!isAllowedNeuralDownloadUrl(url)) fail('CREATIVE_DOWNLOAD_URL_FORBIDDEN');
  if (typeof fetchImpl !== 'function') fail('CREATIVE_FETCH_UNAVAILABLE');
  const response = await fetchImpl(url, { method: 'GET', signal, redirect: 'error' });
  if (!response?.ok) fail('CREATIVE_DOWNLOAD_FAILED');
  const lengthHeader = response.headers?.get?.('content-length');
  if (lengthHeader && Number(lengthHeader) > maxBytes) fail('CREATIVE_GLB_TOO_LARGE');
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength < 12 || buffer.byteLength > maxBytes) fail('CREATIVE_GLB_SIZE_INVALID');
  if (String.fromCharCode(buffer[0], buffer[1], buffer[2], buffer[3]) !== 'glTF') fail('CREATIVE_GLB_SIGNATURE_INVALID');
  return Object.freeze({ bytes: buffer, sha256: sha256Hex(buffer), byteLength: buffer.byteLength });
}

export function validateNeuralGeometryAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') fail('NEURAL_ADAPTER_REQUIRED');
  if (adapter.schema !== NEURAL_GEOMETRY_ADAPTER_SCHEMA) fail('NEURAL_ADAPTER_SCHEMA_INVALID');
  assertNeuralModelAllowed(adapter.modelId);
  for (const method of ['available', 'reservationUsd', 'generate', 'cancel']) {
    if (typeof adapter[method] !== 'function') fail('NEURAL_ADAPTER_METHOD_MISSING:' + method);
  }
  return adapter;
}

export function createNeuralGeometryRegistry(adapters = []) {
  const rows = adapters.map(validateNeuralGeometryAdapter);
  return Object.freeze({
    list() { return rows.map(adapter => adapter.modelId); },
    get(modelId) {
      assertNeuralModelAllowed(modelId);
      return rows.find(adapter => adapter.modelId === modelId) ?? null;
    },
    firstAvailable() {
      return rows.find(adapter => adapter.available() === true) ?? null;
    }
  });
}
