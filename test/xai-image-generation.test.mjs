import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  generateXaiGameImage,
  editXaiGameImage,
  detectXaiImageContentType,
  MAX_XAI_GAME_IMAGE_BYTES,
  XAI_GAME_IMAGE_MODEL,
  isXaiImageOutcomeUnknown
} from '../src/runner/xai-image-generation.mjs';

const pngBytes = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
const responseFor = (payload, { status = 200, ok = true, contentLength = null } = {}) => ({
  ok,
  status,
  headers: { get(name) { return name === 'content-length' ? contentLength : null; } },
  clone() { return this; },
  async json() { return payload; }
});

test('Grok Imagine generation requests one bounded base64 image and returns verified bytes', async () => {
  let request;
  const result = await generateXaiGameImage({
    apiKey: 'test-secret',
    prompt: 'A stylized dark-fantasy hero portrait with a consistent painterly game-art direction',
    aspectRatio: '3:4',
    resolution: '1k',
    quality: 'medium',
    fetchImpl: async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return responseFor({
        model: XAI_GAME_IMAGE_MODEL,
        data: [{ b64_json: pngBytes.toString('base64'), mime_type: 'image/png', revised_prompt: 'refined prompt' }],
        usage: { cost_in_usd_ticks: 600000000 }
      });
    }
  });

  assert.equal(request.url, 'https://api.x.ai/v1/images/generations');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.headers.authorization, 'Bearer test-secret');
  assert.deepEqual(request.body, {
    model: XAI_GAME_IMAGE_MODEL,
    prompt: 'A stylized dark-fantasy hero portrait with a consistent painterly game-art direction',
    n: 1,
    aspect_ratio: '3:4',
    resolution: '1k',
    quality: 'medium',
    response_format: 'b64_json'
  });
  assert.equal(result.contentType, 'image/png');
  assert.deepEqual(Buffer.from(result.bytes), pngBytes);
  assert.equal(result.model, XAI_GAME_IMAGE_MODEL);
  assert.equal(result.revisedPrompt, 'refined prompt');
  assert.equal(result.usage.costUsd, 0.06);
});

test('image MIME type is detected from bytes rather than trusted from provider metadata', () => {
  assert.equal(detectXaiImageContentType(pngBytes), 'image/png');
  assert.equal(detectXaiImageContentType(Buffer.from([0xff,0xd8,0xff,0x00])), 'image/jpeg');
  assert.equal(detectXaiImageContentType(Buffer.from('RIFF0000WEBP')), 'image/webp');
  assert.equal(detectXaiImageContentType(Buffer.from('0000ftypavif0000')), 'image/avif');
  assert.throws(() => detectXaiImageContentType(Buffer.from('not-an-image')), /XAI_IMAGE_FORMAT_UNSUPPORTED/);
});

test('generation rejects provider MIME spoofing and malformed base64', async () => {
  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({ data: [{ b64_json: pngBytes.toString('base64'), mime_type: 'image/jpeg' }] })
  }), /XAI_IMAGE_MIME_SIGNATURE_MISMATCH/);

  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({ data: [{ b64_json: '%%%not-base64%%%', mime_type: 'image/png' }] })
  }), /XAI_IMAGE_BASE64_INVALID/);
});

test('generation fails closed on moderation, HTTP errors, missing image data and oversized outputs', async () => {
  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({ respect_moderation: false, data: [{ b64_json: pngBytes.toString('base64'), mime_type: 'image/png' }] })
  }), /XAI_IMAGE_MODERATED/);

  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({}, { status: 429, ok: false })
  }), error => error.code === 'XAI_IMAGE_GENERATION_HTTP_429' && error.usage?.costUsd === 0);

  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({ data: [] })
  }), /XAI_IMAGE_RESPONSE_MISSING_BASE64/);

  const oversized = Buffer.alloc(MAX_XAI_GAME_IMAGE_BYTES + 1);
  pngBytes.copy(oversized, 0);
  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({ data: [{ b64_json: oversized.toString('base64'), mime_type: 'image/png' }] })
  }), /XAI_IMAGE_SIZE_OR_ENCODING_INVALID/);
});


test('failed image responses preserve provider-reported usage for accurate budget settlement', async () => {
  await assert.rejects(() => generateXaiGameImage({
    apiKey: 'key', prompt: 'test',
    fetchImpl: async () => responseFor({
      usage: { cost_in_usd_ticks: 500_000_000 },
      error: { message: 'request rejected' }
    }, { status: 400, ok: false })
  }), error => error.code === 'XAI_IMAGE_GENERATION_HTTP_400' &&
    error.retryable === false && error.usage?.costUsd === 0.05);
});

test('generation validates prompt and model controls before making a provider request', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return responseFor({}); };
  await assert.rejects(() => generateXaiGameImage({ apiKey: '', prompt: 'test', fetchImpl }), /XAI_IMAGE_API_KEY_NOT_CONFIGURED/);
  await assert.rejects(() => generateXaiGameImage({ apiKey: 'key', prompt: '  ', fetchImpl }), /XAI_IMAGE_PROMPT_INVALID/);
  await assert.rejects(() => generateXaiGameImage({ apiKey: 'key', prompt: 'test', aspectRatio: '8:7', fetchImpl }), /XAI_IMAGE_ASPECT_RATIO_INVALID/);
  await assert.rejects(() => generateXaiGameImage({ apiKey: 'key', prompt: 'test', resolution: '4k', fetchImpl }), /XAI_IMAGE_RESOLUTION_INVALID/);
  await assert.rejects(() => generateXaiGameImage({ apiKey: 'key', prompt: 'test', quality: 'ultra', fetchImpl }), /XAI_IMAGE_QUALITY_INVALID/);
  assert.equal(calls, 0);
});

test('Grok Imagine editing sends the verified reference image and returns a new verified image', async () => {
  let request;
  const result = await editXaiGameImage({
    apiKey: 'test-secret',
    prompt: 'Keep the same hero identity, armor silhouette, palette and painterly lighting; create a clean side-facing combat pose',
    sourceBytes: pngBytes,
    sourceContentType: 'image/png',
    aspectRatio: 'auto',
    resolution: '1k',
    quality: 'medium',
    fetchImpl: async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return responseFor({
        model: XAI_GAME_IMAGE_MODEL,
        data: [{ b64_json: pngBytes.toString('base64'), mime_type: 'image/png', revised_prompt: 'same hero, new pose' }],
        usage: { cost_in_usd_ticks: 600000000 }
      });
    }
  });
  assert.equal(request.url, 'https://api.x.ai/v1/images/edits');
  assert.equal(request.body.model, XAI_GAME_IMAGE_MODEL);
  assert.equal(request.body.image.type, 'image_url');
  assert.equal(request.body.image.url, 'data:image/png;base64,' + pngBytes.toString('base64'));
  assert.equal(request.body.n, 1);
  assert.equal(result.contentType, 'image/png');
  assert.deepEqual(Buffer.from(result.bytes), pngBytes);
  assert.equal(result.revisedPrompt, 'same hero, new pose');
  assert.equal(result.usage.costUsd, 0.06);
});

test('image editing forwards the caller abort signal to the provider request', async () => {
  const controller = new AbortController();
  controller.abort(new Error('MISSION_CANCELLED'));
  let receivedSignal;
  await editXaiGameImage({
    apiKey: 'key', prompt: 'edit', sourceBytes: pngBytes, sourceContentType: 'image/png',
    signal: controller.signal,
    fetchImpl: async (_url, init) => {
      receivedSignal = init.signal;
      return responseFor({ data: [{ b64_json: pngBytes.toString('base64'), mime_type: 'image/png' }] });
    }
  });
  assert.equal(receivedSignal.aborted, true);
});

test('image editing rejects unsupported, spoofed or oversized reference assets before network calls', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return responseFor({}); };
  await assert.rejects(() => editXaiGameImage({
    apiKey: 'key', prompt: 'edit', sourceBytes: pngBytes, sourceContentType: 'image/avif', fetchImpl
  }), /XAI_IMAGE_REFERENCE_FORMAT_INVALID/);
  await assert.rejects(() => editXaiGameImage({
    apiKey: 'key', prompt: 'edit', sourceBytes: Buffer.alloc(4 * 1024 * 1024 + 1), sourceContentType: 'image/png', fetchImpl
  }), /XAI_IMAGE_REFERENCE_SIZE_INVALID/);
  assert.equal(calls, 0);
});

test('ambiguous image-provider outcomes retain paid operation slots instead of inviting duplicate requests', () => {
  for (const code of [
    'XAI_IMAGE_GENERATION_UNAVAILABLE', 'XAI_IMAGE_EDIT_UNAVAILABLE',
    'XAI_IMAGE_RESPONSE_TOO_LARGE', 'XAI_IMAGE_RESPONSE_INVALID_JSON',
    'XAI_IMAGE_RESPONSE_MISSING_BASE64', 'XAI_IMAGE_SIZE_OR_ENCODING_INVALID',
    'XAI_IMAGE_BASE64_INVALID', 'XAI_IMAGE_MIME_SIGNATURE_MISMATCH',
    'XAI_IMAGE_FORMAT_UNSUPPORTED', 'XAI_IMAGE_MODERATED', 'XAI_IMAGE_GENERATION_HTTP_0', 'XAI_IMAGE_GENERATION_HTTP_408',
    'XAI_IMAGE_GENERATION_HTTP_500', 'XAI_IMAGE_EDIT_HTTP_502'
  ]) assert.equal(isXaiImageOutcomeUnknown(new Error(code)), true, code);
  for (const code of [
    'XAI_IMAGE_GENERATION_HTTP_400', 'XAI_IMAGE_GENERATION_HTTP_429',
    'XAI_IMAGE_PROMPT_INVALID', 'OTHER'
  ]) assert.equal(isXaiImageOutcomeUnknown(code), false, code);
});
