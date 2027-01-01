import { randomUUID } from 'node:crypto';
import { modelCallCost, XAI_TEXT_PRICES } from '../core/xai-credits.mjs';
function parseSseFrame(frame) {
  let data = '';
  for (const line of frame.split(/\r?\n/)) if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trim();
  if (!data || data === '[DONE]') return null;
  try { return JSON.parse(data); } catch { return null; }
}
function streamFailure(event) {
  const detail = event?.response?.error ?? event?.error ?? {};
  const providerCode = typeof detail?.code === 'string' ? detail.code
    : typeof detail?.type === 'string' ? detail.type : null;
  const normalized = String(providerCode ?? '').toLowerCase();
  const code = /auth|api.?key|permission/.test(normalized) ? 'XAI_AUTHENTICATION_FAILED'
    : /invalid.?request|invalid.?prompt|bad.?request/.test(normalized) ? 'XAI_RESPONSE_REJECTED'
    : /rate.?limit|quota/.test(normalized) ? 'XAI_RATE_LIMITED'
    : /server.?error|temporar|unavailable|overloaded/.test(normalized) ? 'XAI_UPSTREAM_UNAVAILABLE'
    : 'XAI_RESPONSE_FAILED';
  const error = new Error(code);
  error.code = code;
  error.retryable = false; // Stream failures may already have incurred provider cost.
  if (typeof providerCode === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(providerCode)) {
    error.providerCode = providerCode;
  }
  return error;
}
async function readResponseStream(response, onEvent, signal, onTerminalFailure) {
  function checkFailure(event) {
    if (event?.type === 'error') throw streamFailure(event);
    if (event?.type !== 'response.failed' && event?.type !== 'response.incomplete') return;
    // Only the terminal response can attest cost. Never use a progress frame.
    onTerminalFailure(event.response?.usage ?? event.usage);
    if (event.type === 'response.failed') throw streamFailure(event);
    const error = new Error('XAI_RESPONSE_INCOMPLETE');
    error.code = 'XAI_RESPONSE_INCOMPLETE';
    error.retryable = false;
    throw error;
  }
  if (!response.body?.getReader) throw new Error('XAI_STREAM_BODY_MISSING');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  // Cancellation resolves pending reads even when the underlying transport
  // never acknowledges shutdown. Settlement must not wait on that transport.
  let cancelled = false;
  function cancelReader(reason) {
    if (cancelled) return;
    cancelled = true;
    try { void Promise.resolve(reader.cancel(reason)).catch(() => {}); } catch {}
  }
  const abortReader = () => cancelReader(signal.reason);
  signal?.addEventListener('abort', abortReader, { once: true });
  let buffer = '', finalResponse = null, reasoningAnnounced = false;
  const stats = { frames: 0, firstFrameMs: null, firstTextDeltaMs: null, types: {} }, startedAt = Date.now();
  try {
    signal?.throwIfAborted();
    stream: while (true) {
      const { value, done } = await reader.read();
      if (done) {
        signal?.throwIfAborted();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/); buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const event = parseSseFrame(frame); if (!event) continue;
        stats.frames++; stats.firstFrameMs ??= Date.now() - startedAt;
        const kind = String(event.type ?? 'unknown').slice(0, 60); stats.types[kind] = (stats.types[kind] ?? 0) + 1;
        // Any provider frame proves the stream is alive; the loop uses this for its idle timeout.
        onEvent?.({ type: 'stream_activity' });
        if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
          stats.firstTextDeltaMs ??= Date.now() - startedAt;
          onEvent?.({ type: 'text_delta', text: event.delta });
        }
        else if (event.type?.startsWith('response.web_search_call.')) onEvent?.({ type: 'web_search_progress', phase: event.type });
        else if (event.type === 'response.created' || event.type === 'response.in_progress') onEvent?.({ type: 'model_progress', phase: event.type });
        else if (typeof event.type === 'string' && event.type.startsWith('response.reasoning') && !reasoningAnnounced) {
          reasoningAnnounced = true;
          onEvent?.({ type: 'model_progress', phase: 'reasoning' });
        }
        else if (event.type === 'response.completed') {
          finalResponse = event.response ?? event;
          // Completion is authoritative even when the transport never closes cleanly.
          cancelReader();
          break stream;
        } else checkFailure(event);
      }
    }
    buffer += decoder.decode();
    if (!finalResponse && buffer.trim()) {
      const event = parseSseFrame(buffer);
      checkFailure(event);
      if (event?.type === 'response.completed') finalResponse = event.response ?? event;
    }
  } catch (error) {
    cancelReader(error);
    if (signal?.aborted || (typeof error?.code === 'string' && error.code.startsWith('XAI_'))) throw error;
    const normalized = new Error('XAI_NETWORK_ERROR');
    normalized.code = 'XAI_NETWORK_ERROR'; normalized.retryable = false;
    throw normalized;
  } finally {
    signal?.removeEventListener('abort', abortReader);
    reader.releaseLock();
  }
  if (!finalResponse) {
    const error = new Error('XAI_RESPONSE_INCOMPLETE');
    error.code = 'XAI_RESPONSE_INCOMPLETE';
    error.retryable = false;
    throw error;
  }
  finalResponse.streamStats = { ...stats, durationMs: Date.now() - startedAt, types: Object.fromEntries(Object.entries(stats.types).slice(0, 20)) };
  return finalResponse;
}
function outputText(result) {
  if (typeof result?.output_text === 'string') return result.output_text;
  return (result?.output ?? []).flatMap(item => Array.isArray(item.content) ? item.content : [])
    .filter(item => item.type === 'output_text' || item.type === 'text').map(item => item.text ?? '').join('\n');
}
function responseTools(tools) {
  return (tools ?? []).map(tool => ({
    type: 'function', name: tool.name, description: tool.description,
    parameters: tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false },
    strict: false
  }));
}
function responseInput(messages) {
  const input = [];
  for (const message of messages ?? []) {
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) {
      for (const call of message.toolCalls) input.push({
        type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments ?? {})
      });
    } else if (message.role === 'tool') {
      const output = Array.isArray(message.content)
        ? message.content
        : String(message.content ?? '');
      input.push({ type: 'function_call_output', call_id: message.toolCallId, output });
    } else {
      input.push({ role: message.role, content: message.content });
    }
  }
  return input;
}
function requestInputUpperBound(messages, tools) {
  let imageCount = 0;
  const stripImagePayloads = value => {
    if (Array.isArray(value)) return value.map(stripImagePayloads);
    if (!value || typeof value !== 'object') return value;
    if (value.type === 'input_image') {
      imageCount++;
      return { type: 'input_image', detail: value.detail ?? null };
    }
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === 'image_url' && typeof item === 'string') {
        imageCount++;
        output[key] = '[image payload omitted from text estimate]';
      } else {
        output[key] = stripImagePayloads(item);
      }
    }
    return output;
  };
  // Text bytes conservatively bound text tokens; raw base64 image bytes do not.
  // Reserve a fixed image-token allowance instead of treating every base64 character as a token.
  const textBytes = new TextEncoder().encode(JSON.stringify({
    input: stripImagePayloads(responseInput(messages)), tools: responseTools(tools)
  })).byteLength;
  return textBytes + imageCount * 8192;
}

function retryAfterMs(response) {
  const value = response.headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) ? Math.max(0, Math.min(30_000, Math.round(milliseconds))) : null;
}
function providerError(response, payload) {
  const status = Number(response.status) || 0;
  const code = status === 401 || status === 403 ? 'XAI_AUTHENTICATION_FAILED'
    : status === 404 ? 'XAI_MODEL_UNAVAILABLE'
    : status === 413 ? 'XAI_REQUEST_TOO_LARGE'
    : status === 402 ? 'XAI_CREDITS_EXHAUSTED'
    : status === 400 || status === 422 || (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 425 && status !== 429)
      ? 'XAI_REQUEST_REJECTED'
      : status === 429 ? 'XAI_RATE_LIMITED'
      : status === 408 || status === 409 || status === 425 || status >= 500
        ? 'XAI_UPSTREAM_UNAVAILABLE' : 'XAI_UPSTREAM_FAILED';
  const rawMessage = payload?.error?.message ?? payload?.message ?? (typeof payload?.error === 'string' ? payload.error : null);
  // Spent credits / spending limit is an account state, not a key problem; name it so the owner knows what to fix.
  const creditsExhausted = status === 402 ||
    (typeof rawMessage === 'string' && /credits|spending limit/i.test(rawMessage) && [402, 403, 429].includes(status));
  const finalCode = creditsExhausted ? 'XAI_CREDITS_EXHAUSTED' : code;
  const error = new Error(finalCode);
  error.code = finalCode;
  error.status = status || null;
  error.retryable = finalCode === 'XAI_RATE_LIMITED';
  error.retryAfterMs = retryAfterMs(response);
  const providerCode = payload?.error?.code ?? payload?.code ?? null;
  if (typeof providerCode === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(providerCode)) {
    error.providerCode = providerCode;
  }
  // A short, sanitized provider explanation is kept for diagnosis (never request content or keys).
  if (typeof rawMessage === 'string') error.providerMessage = rawMessage
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[id]')
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, '[…]').replace(/\s+/g, ' ').slice(0, 240);
  const requestId = response.headers?.get?.('x-request-id') ?? response.headers?.get?.('request-id');
  if (typeof requestId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(requestId)) error.requestId = requestId;
  return error;
}
function modelTelemetry(result, model) {
  const usage = result?.usage ?? {};
  const count = value => Number.isSafeInteger(value) ? value : null;
  const { costUsd, costSource } = modelCallCost({ model, usage });
  return {
    costUsd, costSource, cachedInputTokens: count(usage.input_tokens_details?.cached_tokens),
    durationMs: result?.streamStats?.durationMs ?? null, firstFrameMs: result?.streamStats?.firstFrameMs ?? null,
    firstTextDeltaMs: result?.streamStats?.firstTextDeltaMs ?? null,
    frames: result?.streamStats?.frames ?? null, frameTypes: result?.streamStats?.types ?? null,
    inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens),
    reasoningTokens: count(usage.output_tokens_details?.reasoning_tokens)
  };
}
export function createXaiResponsesModel({ apiKey, model = 'grok-4.7', fetchImpl = globalThis.fetch, maxOutputTokens = 2048, reasoningEffort = null, costBudget = null, requireCostBudget = false, costReservationMicroUsd = 10_000, allowEconomyFallback = false, creditsAvailable = null, readCredits = null } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('XAI_API_KEY_REQUIRED');
  if (typeof fetchImpl !== 'function') throw new Error('XAI_FETCH_REQUIRED');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 64 || maxOutputTokens > 8192) throw new Error('XAI_OUTPUT_LIMIT_INVALID');
  if (reasoningEffort !== null && !['low', 'medium', 'high'].includes(reasoningEffort)) throw new Error('XAI_REASONING_EFFORT_INVALID');
  if (costBudget !== null && (typeof costBudget.reserve !== 'function' || typeof costBudget.settle !== 'function')) throw new Error('XAI_COST_BUDGET_ADAPTER_INVALID');
  if (requireCostBudget === true && costBudget === null) throw new Error('XAI_COST_BUDGET_REQUIRED');
  if (!Number.isSafeInteger(costReservationMicroUsd) || costReservationMicroUsd < 1 || costReservationMicroUsd > 1_000_000_000) throw new Error('XAI_COST_RESERVATION_INVALID');
  const reservationEstimate = (messages, tools, requestModel) => {
    const inputBytes = requestInputUpperBound(messages, tools);
    const price = XAI_TEXT_PRICES[requestModel] ?? { input: 2, output: 6, longAt: 200_000, longMultiplier: 2 };
    const multiplier = inputBytes >= price.longAt ? price.longMultiplier : 1;
    const estimate = outputTokens => Math.max(costReservationMicroUsd,
      Math.ceil((inputBytes * price.input + outputTokens * price.output) * multiplier * 1.25));
    return { inputBytes, price, multiplier, estimate };
  };
  const assertPaidCallAllowed = async () => {
    if (creditsAvailable === false) {
      const error = new Error('ZERO_CREDITS');
      error.code = 'ZERO_CREDITS';
      error.retryable = false;
      throw error;
    }
    if (typeof readCredits === 'function') {
      let credits = null;
      try { credits = await readCredits(); } catch { credits = null; }
      const available = Number.isFinite(credits?.availableUsd) ? credits.availableUsd
        : Number.isFinite(credits?.remainingUsd) ? credits.remainingUsd : null;
      if (credits?.connected === true && available !== null && available <= 0) {
        const error = new Error('ZERO_CREDITS');
        error.code = 'ZERO_CREDITS';
        error.retryable = false;
        throw error;
      }
    }
    if (typeof costBudget?.remaining === 'function') {
      const remaining = await costBudget.remaining();
      if (Number.isSafeInteger(remaining) && remaining <= 0) {
        const error = new Error('COST_CEILING_EXCEEDED');
        error.code = 'COST_CEILING_EXCEEDED';
        error.budget = { remainingMicroUsd: remaining };
        error.reservationReason = 'MISSION_COST_CEILING_EXCEEDED';
        error.requestedMicroUsd = costReservationMicroUsd;
        throw error;
      }
    }
  };
  const reserveCall = async ({ messages, tools, requestModel }) => {
    await assertPaidCallAllowed();
    if (!costBudget) return null;
    // UTF-8 bytes conservatively bound text-token count. Reserve against the full request
    // and maximum output before contacting the provider, so large contexts cannot silently
    // overrun the Mission ceiling.
    const { inputBytes, price, multiplier, estimate } = reservationEstimate(messages, tools, requestModel);
    const tryReserve = async () => {
      let outputTokens = maxOutputTokens;
      // Fit the output allowance to remaining Mission budget before the first
      // reservation. The reserved amount still covers the tokens actually sent.
      if (typeof costBudget.remaining === 'function') {
        const remaining = await costBudget.remaining();
        if (Number.isSafeInteger(remaining) && remaining >= costReservationMicroUsd && estimate(outputTokens) > remaining) {
          const affordable = Math.floor((remaining / (multiplier * 1.25) - inputBytes * price.input) / price.output);
          if (affordable >= 64) outputTokens = Math.min(outputTokens, affordable);
        }
      }
      let amountMicroUsd = estimate(outputTokens);
      let reservationId = randomUUID();
      let reservation = await costBudget.reserve({ reservationId, amountMicroUsd });
      // A denied reservation has not contacted xAI. Adapt the output allowance once,
      // preserving the full input, tool catalog and durable financial boundary.
      const remaining = reservation?.budget?.remainingMicroUsd;
      if (reservation?.reserved !== true && ['MISSION_COST_CEILING_EXCEEDED', 'MISSION_CONTINUATION_MODEL_COST_LIMIT', 'DELEGATED_AGENT_BUDGET_EXCEEDED'].includes(reservation?.reason) &&
          Number.isSafeInteger(remaining) && remaining >= costReservationMicroUsd) {
        const affordable = Math.floor((remaining / (multiplier * 1.25) - inputBytes * price.input) / price.output);
        if (affordable >= 64 && affordable < outputTokens) {
          outputTokens = affordable;
          amountMicroUsd = estimate(outputTokens);
          while (amountMicroUsd > remaining && outputTokens > 64) {
            outputTokens -= 1;
            amountMicroUsd = estimate(outputTokens);
          }
          if (amountMicroUsd <= remaining) {
            reservationId = randomUUID();
            reservation = await costBudget.reserve({ reservationId, amountMicroUsd });
          }
        }
      }
      return { reservation, reservationId, amountMicroUsd, outputTokens };
    };
    let attempt = await tryReserve();
    // Owner chat may open another bounded slice only after the smaller allowance
    // still cannot fit. Supervisor continuation does not expose this hook.
    if (attempt.reservation?.reserved !== true &&
        typeof costBudget.extendForOwnerRun === 'function' &&
        attempt.reservation?.reason === 'MISSION_COST_CEILING_EXCEEDED') {
      let extended = null;
      try { extended = await costBudget.extendForOwnerRun(); } catch { extended = null; }
      if (extended?.raised === true) attempt = await tryReserve();
    }
    if (attempt.reservation?.reserved !== true || attempt.reservation?.duplicate === true) {
      const error = new Error('COST_CEILING_EXCEEDED');
      error.code = 'COST_CEILING_EXCEEDED';
      error.budget = attempt.reservation?.budget ?? null;
      error.requestedMicroUsd = attempt.amountMicroUsd;
      error.reservationReason = attempt.reservation?.reason ?? null;
      error.inputBytes = inputBytes;
      error.minimumMicroUsd = estimate(64);
      error.inputOnlyMicroUsd = estimate(0);
      error.requestModel = requestModel;
      error.toolCount = tools.length;
      throw error;
    }
    return { reservationId: attempt.reservationId, amountMicroUsd: attempt.amountMicroUsd, outputTokens: attempt.outputTokens };
  };
  const settleCall = async (reservationId, actualMicroUsd, costSource, outcome = 'completed') => {
    if (!costBudget || !reservationId) return;
    try {
      const settled = await costBudget.settle({ reservationId, actualMicroUsd, costSource, outcome });
      if (settled?.settled !== true && settled?.duplicate !== true &&
          settled?.reason !== 'MISSION_COST_RESERVATION_EXPIRED') throw new Error('COST_RESERVATION_NOT_SETTLED');
    } catch {
      const error = new Error('COST_SETTLEMENT_UNAVAILABLE');
      error.code = 'COST_SETTLEMENT_UNAVAILABLE';
      throw error;
    }
  };
  // Dropped for the rest of this model's life if the provider rejects the parameter.
  let effort = reasoningEffort;
  return Object.freeze({
    provider: 'xai-responses', model, inputUpperBound: requestInputUpperBound,
    async budgetFit({ messages, tools = [] } = {}) {
      if (typeof costBudget?.remaining !== 'function') return null;
      const remainingMicroUsd = await costBudget.remaining();
      if (!Number.isSafeInteger(remainingMicroUsd) || remainingMicroUsd < 0) return null;
      const { estimate } = reservationEstimate(messages, tools, model);
      const minimumMicroUsd = estimate(64);
      let affordableOutputTokens = 0;
      if (minimumMicroUsd <= remainingMicroUsd) {
        let low = 64, high = maxOutputTokens;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          if (estimate(mid) <= remainingMicroUsd) low = mid;
          else high = mid - 1;
        }
        affordableOutputTokens = low;
      }
      return { remainingMicroUsd, minimumMicroUsd, fullMicroUsd: estimate(maxOutputTokens), inputOnlyMicroUsd: estimate(0), affordableOutputTokens };
    },
    async complete({ runId, messages, tools = [], signal, onEvent } = {}) {
      const definitions = responseTools(tools);
      let requestModel = model;
      let providerDispatched = false;
      const send = async () => {
        let reservation;
        try {
          reservation = await reserveCall({ messages, tools, requestModel });
        } catch (error) {
          if (!allowEconomyFallback || requestModel !== 'grok-4.7' ||
              error?.code !== 'COST_CEILING_EXCEEDED' ||
              !['MISSION_COST_CEILING_EXCEEDED', 'MISSION_CONTINUATION_MODEL_COST_LIMIT', 'DELEGATED_AGENT_BUDGET_EXCEEDED'].includes(error.reservationReason) ||
              !Number.isSafeInteger(error.budget?.remainingMicroUsd) || error.budget.remainingMicroUsd <= 0) {
            if (error?.code === 'COST_CEILING_EXCEEDED') error.safeContextRetry = !providerDispatched;
            throw error;
          }
          requestModel = 'grok-4.3';
          try {
            reservation = await reserveCall({ messages, tools, requestModel });
          } catch (error) {
            if (error?.code === 'COST_CEILING_EXCEEDED') error.safeContextRetry = !providerDispatched;
            throw error;
          }
          onEvent?.({ type: 'model_progress', phase: 'budget_economy_fallback' });
        }
        const reservationId = reservation?.reservationId ?? null;
        const reservedMicroUsd = reservation?.amountMicroUsd ?? costReservationMicroUsd;
        // An already-cancelled request has not been dispatched to the provider.
        if (signal?.aborted) {
          await settleCall(reservationId, 0, 'estimate', 'failed');
          signal.throwIfAborted();
        }
        try {
          providerDispatched = true;
          onEvent?.({ type: 'model_progress', phase: 'provider_dispatched' });
          const cacheKey = typeof runId === 'string' && runId.trim() ? ('nyaninja:' + runId).slice(0, 128) : null;
          const response = await fetchImpl('https://api.x.ai/v1/responses', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + apiKey, 'content-type': 'application/json',
              ...(cacheKey ? { 'x-grok-conv-id': cacheKey } : {})
            },
            body: JSON.stringify({
              model: requestModel, input: responseInput(messages), max_output_tokens: reservation?.outputTokens ?? maxOutputTokens,
              ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
              ...(effort ? { reasoning: { effort } } : {}),
              store: false, stream: true, ...(definitions.length ? { tools: definitions, tool_choice: 'auto' } : {})
            }),
            signal
          });
          onEvent?.({ type: 'model_progress', phase: 'provider_headers' });
          return { response, reservationId, reservedMicroUsd };
        } catch (cause) {
          // A cancelled in-flight request may already have reached the provider.
          // Settle conservatively at the reserved amount so the Mission ledger
          // does not keep a stale reservation that makes remaining budget look empty.
          if (signal?.aborted) {
            await settleCall(reservationId, reservedMicroUsd, 'conservative_estimate', 'unknown');
            throw cause;
          }
          await settleCall(reservationId, reservedMicroUsd, 'conservative_estimate', 'unknown');
          const error = new Error('XAI_NETWORK_ERROR');
          error.code = 'XAI_NETWORK_ERROR';
          error.retryable = false;
          throw error;
        }
      };
      const parseErrorPayload = async response => {
        try { return await response.clone().json(); } catch { return null; }
      };
      const settleRejected = async (reservationId, payload) => {
        const usage = payload?.usage ?? payload?.response?.usage;
        const measured = modelCallCost({ model: requestModel, usage });
        const policyViolation = /policy|guideline|violation/i.test(String(payload?.error?.message ?? payload?.message ?? ''));
        const actualMicroUsd = measured.costUsd == null
          ? (policyViolation ? 50_000 : 0)
          : Math.max(0, Math.round(measured.costUsd * 1_000_000));
        const costSource = measured.costSource === 'provider' ? 'provider' : 'estimate';
        await settleCall(reservationId, actualMicroUsd, costSource, 'failed');
      };
      const isEffortParameterRejection = payload => {
        const param = String(payload?.error?.param ?? payload?.param ?? '').toLowerCase();
        const message = String(payload?.error?.message ?? payload?.message ?? '').toLowerCase();
        return ['reasoning.effort', 'reasoning_effort'].includes(param) ||
          (/reasoning(?:\.effort)?/.test(message) && /(unsupported|not supported|unknown parameter|invalid parameter)/.test(message));
      };
      let response, reservationId, reservedMicroUsd;
      try {
        ({ response, reservationId, reservedMicroUsd } = await send());
      } catch (cause) {
        if (signal?.aborted || cause?.code === 'COST_CEILING_EXCEEDED' ||
            cause?.code === 'ZERO_CREDITS' || cause?.code === 'XAI_CREDITS_EXHAUSTED' ||
            cause?.code === 'COST_SETTLEMENT_UNAVAILABLE' || cause?.code === 'XAI_NETWORK_ERROR') throw cause;
        const error = new Error('XAI_NETWORK_ERROR');
        error.code = 'XAI_NETWORK_ERROR';
        error.retryable = false;
        throw error;
      }
      if (!response.ok) {
        const payload = await parseErrorPayload(response);
        // Retry only a positively identified unsupported reasoning parameter. A generic 400
        // (including prompt/policy errors) must not cause the same paid request to be sent again.
        if (response.status === 400 && effort && isEffortParameterRejection(payload)) {
          await settleRejected(reservationId, payload);
          effort = null;
          try {
            ({ response, reservationId, reservedMicroUsd } = await send());
          } catch (cause) {
            if (signal?.aborted || cause?.code === 'COST_CEILING_EXCEEDED' ||
                cause?.code === 'ZERO_CREDITS' || cause?.code === 'XAI_CREDITS_EXHAUSTED' ||
                cause?.code === 'COST_SETTLEMENT_UNAVAILABLE' || cause?.code === 'XAI_NETWORK_ERROR') throw cause;
            const error = new Error('XAI_NETWORK_ERROR');
            error.code = 'XAI_NETWORK_ERROR';
            error.retryable = false;
            throw error;
          }
        } else if ((response.status >= 400 && response.status < 500 && response.status !== 408) ||
            (response.status === 400 && /policy|guideline|violation/i.test(String(payload?.error?.message ?? payload?.message ?? '')))) {
          // Explicit client-side rejections cannot have completed a generation. Reconcile
          // their known fee (including the documented policy-violation fee) instead of
          // charging the full worst-case reservation.
          await settleRejected(reservationId, payload);
          throw providerError(response, payload);
        } else {
          await settleCall(reservationId, reservedMicroUsd, 'conservative_estimate', 'unknown');
          throw providerError(response, payload);
        }
      }
      if (!response.ok) {
        const payload = await parseErrorPayload(response);
        // Apply the same explicit rejection accounting after the effort fallback.
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          await settleRejected(reservationId, payload);
        } else {
          await settleCall(reservationId, reservedMicroUsd, 'conservative_estimate', 'unknown');
        }
        throw providerError(response, payload);
      }
      let result, terminalCost;
      try {
        result = await readResponseStream(response, onEvent, signal, usage => {
          const measured = modelCallCost({ model: requestModel, usage });
          if (measured.costSource === 'provider') terminalCost = Math.round(measured.costUsd * 1_000_000);
        });
      } catch (error) {
        if (Number.isSafeInteger(terminalCost) && terminalCost >= 0) {
          await settleCall(reservationId, terminalCost, 'provider', 'failed');
        } else {
          await settleCall(reservationId, reservedMicroUsd, 'conservative_estimate', 'unknown');
        }
        throw error;
      }
      const baseTelemetry = modelTelemetry(result, requestModel);
      const missingUsage = baseTelemetry.costUsd == null;
      const actualMicroUsd = missingUsage
        ? reservedMicroUsd : Math.max(0, Math.round(baseTelemetry.costUsd * 1_000_000));
      const costSource = missingUsage ? 'conservative_estimate'
        : baseTelemetry.costSource === 'provider' ? 'provider'
        : baseTelemetry.costSource === 'estimate' ? 'estimate' : 'conservative_estimate';
      await settleCall(reservationId, actualMicroUsd, costSource, missingUsage ? 'unknown' : 'completed');
      const calls = (result.output ?? []).filter(item => item.type === 'function_call').map(item => {
        let args;
        try { args = JSON.parse(item.arguments ?? '{}'); } catch { throw new Error('XAI_FUNCTION_ARGUMENTS_INVALID'); }
        return { id: item.call_id, name: item.name, arguments: args };
      });
      const telemetry = { ...baseTelemetry, requestedModel: model, effectiveModel: requestModel, reasoningEffort: effort ?? 'default' };
      if (calls.length) return { kind: 'tool_calls', calls, usage: result.usage ?? null, telemetry };
      const text = outputText(result);
      if (!text.trim()) {
        const error = new Error('XAI_RESPONSE_EMPTY');
        error.code = 'XAI_RESPONSE_EMPTY';
        error.retryable = false;
        error.telemetry = telemetry;
        error.usage = result.usage ?? null;
        throw error;
      }
      return { kind: 'final', text, usage: result.usage ?? null, telemetry };
    }
  });
}
