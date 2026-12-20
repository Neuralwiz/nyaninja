import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_IMAGE_LIMIT, chatEvent, chatSseResponse, validChatImage, validHistoryContent
} from '../src/runner/chat-http-contract.mjs';

test('chat image validation accepts supported image data URLs within the byte limit', () => {
  assert.equal(validChatImage('data:image/png;base64,AQ=='), true);
  assert.equal(validChatImage('data:image/jpeg;base64,AQ=='), true);
  assert.equal(validChatImage('data:image/webp;base64,AQ=='), true);
  assert.equal(validChatImage('data:image/svg+xml;base64,AQ=='), false);
  assert.equal(validChatImage('data:image/png;base64,not-base64!'), false);
  assert.equal(validChatImage(null), false);
  const oversized = 'data:image/png;base64,' + 'A'.repeat(Math.ceil((CHAT_IMAGE_LIMIT + 3) / 3) * 4);
  assert.equal(validChatImage(oversized), false);
});

test('chat history validation preserves text and image input shapes and size limits', () => {
  assert.equal(validHistoryContent('x'.repeat(12000)), true);
  assert.equal(validHistoryContent('x'.repeat(12001)), false);
  assert.equal(validHistoryContent([{ type: 'input_text', text: 'hello' }]), true);
  assert.equal(validHistoryContent([{ type: 'input_image', image_url: 'data:image/png;base64,AQ==' }]), true);
  assert.equal(validHistoryContent([
    { type: 'input_text', text: 'hello' },
    { type: 'input_image', image_url: 'data:image/png;base64,AQ==' }
  ]), true);
  assert.equal(validHistoryContent([{ type: 'input_text', text: 'x'.repeat(12001) }]), false);
  assert.equal(validHistoryContent([{ type: 'input_image', image_url: 'https://example.com/image.png' }]), false);
  assert.equal(validHistoryContent([{}, {}, {}]), false);
  assert.equal(validHistoryContent({ type: 'input_text', text: 'hello' }), false);
});

test('chat event encoding retains the SSE id, event name and JSON payload', () => {
  let encoded;
  chatEvent({ enqueue(value) { encoded = value; } }, 'mission.progress', { step: 2 }, 17);
  assert.equal(new TextDecoder().decode(encoded),
    'id: 17\nevent: mission.progress\ndata: {"step":2}\n\n');
});

test('chat SSE response keeps required streaming headers and caller overrides', async () => {
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: ready\n\n')); controller.close(); }
  });
  const response = chatSseResponse(stream, { 'x-test': 'yes' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-cache, no-store, no-transform');
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.equal(response.headers.get('x-test'), 'yes');
  assert.equal(await response.text(), 'data: ready\n\n');
});
