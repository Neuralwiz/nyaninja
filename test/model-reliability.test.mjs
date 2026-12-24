import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const jsonResponse = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers }
});

test('xAI permanent request errors are classified and are not marked retryable', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => jsonResponse(400, { error: { code: 'invalid_request_error' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_REQUEST_REJECTED' && error.status === 400 &&
      error.retryable === false && error.providerCode === 'invalid_request_error'
  );
});

test('xAI authentication failures are explicit and never retried as transient outages', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => jsonResponse(401, { error: { code: 'invalid_api_key' } })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_AUTHENTICATION_FAILED' && error.status === 401 && error.retryable === false
  );
});

test('xAI rate limits preserve bounded Retry-After guidance', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => jsonResponse(429, { error: { code: 'rate_limit_exceeded' } }, { 'retry-after': '2' })
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_RATE_LIMITED' && error.retryable === true && error.retryAfterMs === 2000
  );
});

test('xAI 5xx and network failures are ambiguous and not automatically retryable', async () => {
  let call = 0;
  const upstream = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => {
      call++;
      if (call === 1) return jsonResponse(503, { error: { code: 'temporarily_unavailable' } });
      throw new TypeError('network disconnected');
    }
  });
  await assert.rejects(
    upstream.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_UPSTREAM_UNAVAILABLE' && error.retryable === false && error.status === 503
  );
  await assert.rejects(
    upstream.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_NETWORK_ERROR' && error.retryable === false
  );
});

test('agent does not waste retries on permanent model request failures and reports the real code', async () => {
  let calls = 0;
  const model = { complete: async () => {
    calls++;
    const error = new Error('XAI_REQUEST_REJECTED');
    error.code = 'XAI_REQUEST_REJECTED';
    error.status = 400;
    throw error;
  }};
  const result = await runAgent({
    runId: 'model-permanent-failure',
    goal: 'Build a StarCraft-like RTS',
    model,
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 2, retryBaseDelayMs: 0 })
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'XAI_REQUEST_REJECTED');
  const failure = result.receipts.find(receipt => receipt.name === 'complete' && receipt.status === 'failed');
  assert.equal(failure.output.error, 'XAI_REQUEST_REJECTED');
  assert.equal(failure.output.providerStatus, 400);
});

test('agent retries a transient provider failure and then completes normally', async () => {
  let calls = 0;
  const model = { complete: async () => {
    calls++;
    if (calls === 1) {
      const error = new Error('XAI_RATE_LIMITED');
      error.code = 'XAI_RATE_LIMITED';
      error.retryable = true;
      error.retryAfterMs = 0;
      throw error;
    }
    return { kind: 'final', text: 'I can create an original RTS prototype.' };
  }};
  const result = await runAgent({
    runId: 'model-transient-recovery',
    goal: 'Build a StarCraft-like RTS',
    model,
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    policy: runPolicy({ maxModelRetries: 2, retryBaseDelayMs: 0 })
  });
  assert.equal(calls, 2);
  assert.equal(result.status, 'completed');
  assert.ok(result.receipts.some(receipt => receipt.name === 'retry' && receipt.status === 'scheduled'));
});

test('xAI failed stream events preserve permanent provider error classes', async () => {
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    fetchImpl: async () => new Response(
      'data: ' + JSON.stringify({
        type: 'response.failed',
        response: { error: { code: 'invalid_request_error' } }
      }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    )
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'Build a game' }] }),
    error => error.code === 'XAI_RESPONSE_REJECTED' &&
      error.providerCode === 'invalid_request_error' && error.retryable === false
  );
});


test('model timeout gets one concise recovery attempt instead of repeating the same request twice', async () => {
  const calls = [];
  const events = [];
  const model = { complete: async ({ messages, onEvent }) => {
    calls.push(messages.map(message => message.content).join('\n'));
    onEvent?.({ type: 'model_progress', phase: 'response.created' });
    const error = new Error('MODEL_TIMEOUT');
    error.code = 'MODEL_TIMEOUT';
    throw error;
  }};
  const result = await runAgent({
    runId: 'model-timeout-adaptive-recovery',
    goal: 'Build a polished RTS game',
    model,
    registry: new ToolRegistry(),
    authorizeTool: allow,
    answerPolicy,
    onEvent: event => events.push(event),
    policy: runPolicy({ maxModelRetries: 2, maxModelTimeoutRetries: 1, retryBaseDelayMs: 0 })
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1], /CONTINUATION RECOVERY/);
  assert.match(calls[1], /durable receipt as authoritative/);
  assert.match(calls[1], /Never repeat an acknowledged action/);
  assert.doesNotMatch(calls[1], /before any tool call was accepted/);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'MODEL_TIMEOUT');
  assert.equal(events.filter(event => event.type === 'agent.model_progress' && event.phase === 'response.created').length, 2);
  assert.equal(events.filter(event => event.type === 'agent.model_retry').length, 1);
  assert.equal(events.find(event => event.type === 'agent.model_retry').maxRetries, 1);
});
