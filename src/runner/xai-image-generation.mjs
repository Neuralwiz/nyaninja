import { Buffer } from 'node:buffer';
import { decodeCanonicalBase64 } from '../core/base64-validation.mjs';

// Every image call is capped at 90 s, also when the caller passes its own (longer) signal.
const IMAGE_TIMEOUT_MS = 90_000;
const imageSignal = signal => signal ? AbortSignal.any([signal, AbortSignal.timeout(IMAGE_TIMEOUT_MS)]) : AbortSignal.timeout(IMAGE_TIMEOUT_MS);

const AMBIGUOUS_IMAGE_OUTCOMES = new Set([
  'XAI_IMAGE_GENERATION_UNAVAILABLE', 'XAI_IMAGE_EDIT_UNAVAILABLE',
  'XAI_IMAGE_RESPONSE_TOO_LARGE', 'XAI_IMAGE_RESPONSE_INVALID_JSON',
  'XAI_IMAGE_RESPONSE_MISSING_BASE64', 'XAI_IMAGE_SIZE_OR_ENCODING_INVALID',
  'XAI_IMAGE_BASE64_INVALID', 'XAI_IMAGE_MIME_SIGNATURE_MISMATCH',
  'XAI_IMAGE_FORMAT_UNSUPPORTED', 'XAI_IMAGE_MODERATED'
]);

/** Provider may have accepted/billed the request even though no usable image receipt returned. */
export function isXaiImageOutcomeUnknown(error) {
  const code = typeof error === 'string' ? error : error?.message;
  if (typeof code !== 'string') return false;
  if (AMBIGUOUS_IMAGE_OUTCOMES.has(code)) return true;
  const match = /^XAI_IMAGE_(?:GENERATION|EDIT)_HTTP_(\d{1,3})$/.exec(code);
  if (!match) return false;
  const status = Number(match[1]);
  return status === 0 || status === 408 || status >= 500;
}

export const XAI_GAME_IMAGE_MODEL = 'grok-imagine-image-2.0';
export const MAX_XAI_GAME_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_XAI_IMAGE_RESPONSE_BYTES = 12 * 1024 * 1024;
const ASPECT_RATIOS = new Set([
  'auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3',
  '2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20', '21:9', '5:2'
]);

export function detectXaiImageContentType(bytes) {
  const value = Buffer.from(bytes);
  if (value.length >= 8 && value.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (value.length >= 3 && value[0] === 0xff && value[1] === 0xd8 && value[2] === 0xff) return 'image/jpeg';
  if (value.length >= 12 && value.toString('ascii', 0, 4) === 'RIFF' && value.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (value.length >= 16 && value.toString('ascii', 4, 8) === 'ftyp' &&
      ['avif', 'avis'].includes(value.toString('ascii', 8, 12))) return 'image/avif';
  throw new Error('XAI_IMAGE_FORMAT_UNSUPPORTED');
}

function normalizedUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const ticks = usage.cost_in_usd_ticks;
  const directCost = usage.cost_usd;
  const costUsd = typeof directCost === 'number' && Number.isFinite(directCost) && directCost >= 0
    ? directCost
    : typeof ticks === 'number' && Number.isFinite(ticks) && ticks >= 0 ? ticks / 10_000_000_000 : null;
  return { costUsd, costSource: 'provider' };
}
function imageError(code, usage = null) {
  const error = new Error(code);
  error.code = code;
  error.retryable = false;
  if (usage) error.usage = usage;
  return error;
}


export async function editXaiGameImage({
  apiKey,
  prompt,
  sourceBytes,
  sourceContentType,
  aspectRatio = 'auto',
  resolution = '1k',
  quality = 'medium',
  signal,
  fetchImpl = fetch
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('XAI_IMAGE_API_KEY_NOT_CONFIGURED');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 3000) throw new Error('XAI_IMAGE_PROMPT_INVALID');
  if (!(sourceBytes instanceof Uint8Array) || sourceBytes.byteLength < 1 || sourceBytes.byteLength > 4 * 1024 * 1024) {
    throw new Error('XAI_IMAGE_REFERENCE_SIZE_INVALID');
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(sourceContentType) ||
      detectXaiImageContentType(sourceBytes) !== sourceContentType) {
    throw new Error('XAI_IMAGE_REFERENCE_FORMAT_INVALID');
  }
  if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error('XAI_IMAGE_ASPECT_RATIO_INVALID');
  if (!['1k', '2k'].includes(resolution)) throw new Error('XAI_IMAGE_RESOLUTION_INVALID');
  if (!['low', 'medium', 'auto'].includes(quality)) throw new Error('XAI_IMAGE_QUALITY_INVALID');
  if (typeof fetchImpl !== 'function') throw new Error('XAI_IMAGE_FETCH_UNAVAILABLE');

  const requestBody = {
    model: XAI_GAME_IMAGE_MODEL,
    prompt: prompt.trim(),
    n: 1,
    image: {
      url: 'data:' + sourceContentType + ';base64,' + Buffer.from(sourceBytes).toString('base64'),
      type: 'image_url'
    },
    aspect_ratio: aspectRatio,
    resolution,
    quality,
    response_format: 'b64_json'
  };
  let response;
  try {
    response = await fetchImpl('https://api.x.ai/v1/images/edits', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + apiKey.trim(),
        'content-type': 'application/json'
      },
      body: JSON.stringify(requestBody),
      signal: imageSignal(signal)
    });
  } catch {
    throw imageError('XAI_IMAGE_EDIT_UNAVAILABLE');
  }
  if (!response?.ok) {
    let payload = null;
    try { payload = await response.clone().json(); } catch {}
    throw imageError('XAI_IMAGE_EDIT_HTTP_' + String(response?.status ?? 0), normalizedUsage(payload?.usage) ?? (response?.status === 429 ? { costUsd: 0, costSource: 'estimate' } : null));
  }
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_XAI_IMAGE_RESPONSE_BYTES) {
    throw new Error('XAI_IMAGE_RESPONSE_TOO_LARGE');
  }
  let payload;
  try { payload = await response.json(); }
  catch { throw imageError('XAI_IMAGE_RESPONSE_INVALID_JSON'); }
  const usage = normalizedUsage(payload?.usage);
  const image = payload?.data?.[0];
  if (!image || typeof image.b64_json !== 'string') throw imageError('XAI_IMAGE_RESPONSE_MISSING_BASE64', usage);
  if (payload?.respect_moderation === false || image?.respect_moderation === false) {
    throw imageError('XAI_IMAGE_MODERATED', usage);
  }
  const decoded = decodeCanonicalBase64(image.b64_json, MAX_XAI_GAME_IMAGE_BYTES);
  if (!decoded.ok) throw imageError(decoded.reason === 'too_large' ? 'XAI_IMAGE_SIZE_OR_ENCODING_INVALID' : 'XAI_IMAGE_BASE64_INVALID', usage);
  const bytes = decoded.bytes;
  const contentType = detectXaiImageContentType(bytes);
  if (typeof image.mime_type === 'string' && image.mime_type !== contentType) {
    throw imageError('XAI_IMAGE_MIME_SIGNATURE_MISMATCH', usage);
  }
  return {
    bytes: new Uint8Array(bytes),
    contentType,
    model: typeof payload.model === 'string' ? payload.model : XAI_GAME_IMAGE_MODEL,
    revisedPrompt: typeof image.revised_prompt === 'string' ? image.revised_prompt.slice(0, 3000) : null,
    usage
  };
}

export async function generateXaiGameImage({
  apiKey,
  prompt,
  aspectRatio = '1:1',
  resolution = '1k',
  quality = 'medium',
  signal,
  fetchImpl = fetch
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('XAI_IMAGE_API_KEY_NOT_CONFIGURED');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 3000) throw new Error('XAI_IMAGE_PROMPT_INVALID');
  if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error('XAI_IMAGE_ASPECT_RATIO_INVALID');
  if (!['1k', '2k'].includes(resolution)) throw new Error('XAI_IMAGE_RESOLUTION_INVALID');
  if (!['low', 'medium', 'auto'].includes(quality)) throw new Error('XAI_IMAGE_QUALITY_INVALID');
  if (typeof fetchImpl !== 'function') throw new Error('XAI_IMAGE_FETCH_UNAVAILABLE');

  const requestBody = {
    model: XAI_GAME_IMAGE_MODEL,
    prompt: prompt.trim(),
    n: 1,
    aspect_ratio: aspectRatio,
    resolution,
    quality,
    response_format: 'b64_json'
  };
  let response;
  try {
    response = await fetchImpl('https://api.x.ai/v1/images/generations', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + apiKey.trim(),
        'content-type': 'application/json'
      },
      body: JSON.stringify(requestBody),
      signal: imageSignal(signal)
    });
  } catch {
    throw imageError('XAI_IMAGE_GENERATION_UNAVAILABLE');
  }

  if (!response?.ok) {
    let payload = null;
    try { payload = await response.clone().json(); } catch {}
    throw imageError('XAI_IMAGE_GENERATION_HTTP_' + String(response?.status ?? 0), normalizedUsage(payload?.usage) ?? (response?.status === 429 ? { costUsd: 0 } : null));
  }
  const contentLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_XAI_IMAGE_RESPONSE_BYTES) {
    throw new Error('XAI_IMAGE_RESPONSE_TOO_LARGE');
  }

  let payload;
  try { payload = await response.json(); }
  catch { throw imageError('XAI_IMAGE_RESPONSE_INVALID_JSON'); }
  const usage = normalizedUsage(payload?.usage);
  const image = payload?.data?.[0];
  if (!image || typeof image.b64_json !== 'string') throw imageError('XAI_IMAGE_RESPONSE_MISSING_BASE64', usage);
  if (payload?.respect_moderation === false || image?.respect_moderation === false) {
    throw imageError('XAI_IMAGE_MODERATED', usage);
  }
  const decoded = decodeCanonicalBase64(image.b64_json, MAX_XAI_GAME_IMAGE_BYTES);
  if (!decoded.ok) throw imageError(decoded.reason === 'too_large' ? 'XAI_IMAGE_SIZE_OR_ENCODING_INVALID' : 'XAI_IMAGE_BASE64_INVALID', usage);
  const bytes = decoded.bytes;
  const contentType = detectXaiImageContentType(bytes);
  if (typeof image.mime_type === 'string' && image.mime_type !== contentType) {
    throw imageError('XAI_IMAGE_MIME_SIGNATURE_MISMATCH', usage);
  }

  return {
    bytes: new Uint8Array(bytes),
    contentType,
    model: typeof payload.model === 'string' ? payload.model : XAI_GAME_IMAGE_MODEL,
    revisedPrompt: typeof image.revised_prompt === 'string' ? image.revised_prompt.slice(0, 3000) : null,
    usage
  };
}
