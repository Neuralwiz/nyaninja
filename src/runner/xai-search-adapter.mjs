import { randomUUID } from 'node:crypto';
import { modelCallCost, XAI_TEXT_PRICES } from '../core/xai-credits.mjs';

const MODEL = 'grok-4.7';
const WEB_DISCOVERY_MODEL = 'grok-4.3';
const MAX_OUTPUT_TOKENS = 1200;
const TOOL_ALLOWANCE_MICRO_USD = Object.freeze({ web_search: 20_000, x_search: 150_000 });

function makeError(code, { status = null, retryable = false, retryAfterMs = null } = {}) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  error.retryable = retryable;
  if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
  return error;
}

function readRetryAfter(response) {
  const value = response.headers?.get?.('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) ? Math.max(0, Math.min(30_000, Math.round(milliseconds))) : null;
}

async function settle(costBudget, reservationId, actualMicroUsd, costSource, outcome) {
  if (!costBudget || !reservationId) return;
  try {
    const result = await costBudget.settle({ reservationId, actualMicroUsd, costSource, outcome });
    if (result?.settled !== true && result?.duplicate !== true &&
        result?.reason !== 'MISSION_COST_RESERVATION_EXPIRED') throw new Error('not_settled');
  } catch {
    throw makeError('COST_SETTLEMENT_UNAVAILABLE');
  }
}

/**
 * Executes one xAI server-side search request under the same durable Mission budget as chat.
 * Ambiguous transport/5xx outcomes remain reserved and are never automatically replayed.
 */
export async function runXaiSearchRequest({
  apiKey, query, signal, tool = 'web_search', costBudget, runId,
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('XAI_API_KEY_REQUIRED');
  if (typeof query !== 'string' || !query.trim() || query.length > 400) throw new Error('SEARCH_QUERY_INVALID');
  if (!['web_search', 'x_search'].includes(tool)) throw new Error('XAI_SEARCH_TOOL_INVALID');
  if (!costBudget || typeof costBudget.reserve !== 'function' || typeof costBudget.settle !== 'function') {
    throw makeError('XAI_COST_BUDGET_REQUIRED');
  }
  if (typeof fetchImpl !== 'function') throw new Error('XAI_FETCH_REQUIRED');

  // Do not reserve or submit paid work after the caller has already cancelled.
  signal?.throwIfAborted();
  const prompt = tool === 'x_search'
    ? 'Search X (Twitter) for this query. Return a short summary and up to 8 relevant individual posts, each as: author — exact post URL — one line on what it says. Prefer official, expert and first-hand accounts; flag rumours as unconfirmed. Fetch a thread only when its parent context materially changes interpretation. Query: '
    : 'Search the web for this query. Return a short factual summary and up to 8 relevant results with title, exact URL and why each result matches. For a login or self-assessment task, first identify the named service, preserve any exact domain the user supplied, and search only for that service official site or first-party portal. Distinguish a search candidate from a verified official destination. Never invent a URL. Exclude app-store listings, app marketing pages, unrelated regional authorities and third-party directories as login destinations. If you cannot establish a plausible first-party candidate, say so and ask for the missing service detail rather than browsing unrelated results. Query: ';
  const input = [{ role: 'user', content: prompt + query.trim() }];
  const requestModel = tool === 'web_search' ? WEB_DISCOVERY_MODEL : MODEL;
  const body = {
    model: requestModel,
    input,
    tools: [{ type: tool }],
    tool_choice: 'auto',
    ...(tool === 'web_search' ? { include: ['web_search_call.action.sources'] } : {}),
    max_output_tokens: MAX_OUTPUT_TOKENS,
    max_turns: tool === 'x_search' ? 2 : 3,
    store: false,
    ...(typeof runId === 'string' && runId.trim()
      ? { prompt_cache_key: ('nyaninja:' + runId + ':search:' + tool).slice(0, 128) } : {})
  };
  const price = XAI_TEXT_PRICES[requestModel];
  const toolAllowance = TOOL_ALLOWANCE_MICRO_USD[tool];
  const requestBytes = new TextEncoder().encode(JSON.stringify(body)).byteLength;
  const amountMicroUsd = Math.ceil((requestBytes * price.input + MAX_OUTPUT_TOKENS * price.output + toolAllowance) * 1.25);
  const reservationId = randomUUID();
  const reserved = await costBudget.reserve({ reservationId, amountMicroUsd });
  if (reserved?.reserved !== true || reserved?.duplicate === true) throw makeError('COST_CEILING_EXCEEDED');

  if (signal?.aborted) {
    await settle(costBudget, reservationId, 0, 'estimate', 'failed');
    signal.throwIfAborted();
  }
  let response;
  try {
    response = await fetchImpl('https://api.x.ai/v1/responses', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + apiKey,
        'content-type': 'application/json',
        'x-client-request-id': reservationId
      },
      body: JSON.stringify(body),
      signal
    });
  } catch (cause) {
    // The provider may have accepted the request before the connection failed.
    // Charge the reserved upper bound as unknown spend; never replay automatically.
    await settle(costBudget, reservationId, amountMicroUsd, 'conservative_estimate', 'unknown');
    if (signal?.aborted) throw cause;
    throw makeError('XAI_NETWORK_ERROR');
  }

  if (!response.ok) {
    let payload = null;
    try { payload = await response.clone().json(); } catch {}
    const message = payload?.error?.message ?? payload?.message ?? '';
    if ((response.status >= 400 && response.status < 500 && response.status !== 408) ||
        (response.status === 400 && /policy|guideline|violation/i.test(String(message)))) {
      const measured = modelCallCost({ model: requestModel, usage: payload?.usage ?? payload?.response?.usage });
      const policyViolation = response.status === 400 && /policy|guideline|violation/i.test(String(message));
      const actualMicroUsd = measured.costUsd == null
        ? (policyViolation ? 50_000 : 0)
        : Math.max(0, Math.round(measured.costUsd * 1_000_000));
      await settle(costBudget, reservationId, actualMicroUsd,
        measured.costSource === 'provider' ? 'provider' : 'estimate', 'failed');
    }
    const creditsExhausted = response.status === 402 ||
      (/credits|spending limit/i.test(String(message)) && [402, 403, 429].includes(response.status));
    if (!(response.status >= 400 && response.status < 500 && response.status !== 408) &&
        !(response.status === 400 && /policy|guideline|violation/i.test(String(message)))) {
      await settle(costBudget, reservationId, amountMicroUsd, 'conservative_estimate', 'unknown');
    }
    const code = creditsExhausted ? 'XAI_CREDITS_EXHAUSTED'
      : response.status === 429 ? 'XAI_RATE_LIMITED'
        : tool === 'x_search' ? 'XAI_X_SEARCH_FAILED' : 'XAI_WEB_SEARCH_FAILED';
    throw makeError(code, {
      status: response.status,
      retryable: code === 'XAI_RATE_LIMITED',
      retryAfterMs: readRetryAfter(response)
    });
  }

  let result;
  try { result = await response.json(); }
  catch {
    await settle(costBudget, reservationId, amountMicroUsd, 'conservative_estimate', 'unknown');
    throw makeError('XAI_SEARCH_RESPONSE_INVALID');
  }
  const usage = result?.usage;
  const measured = modelCallCost({ model: requestModel, usage });
  const details = usage?.server_side_tool_usage_details;
  const hasXCounts = Number.isFinite(details?.x_posts_fetched) && Number.isFinite(details?.x_users_fetched);
  const webCalls = Number.isFinite(details?.web_search_calls)
    ? details.web_search_calls
    : (Array.isArray(result?.output) ? result.output.filter(item => item?.type === 'web_search_call').length : null);
  const toolMicroUsd = tool === 'web_search'
    ? (webCalls === null ? toolAllowance : Math.max(0, webCalls) * 5_000)
    : hasXCounts
      ? (Math.max(0, details.x_posts_fetched) * 5_000 + Math.max(0, details.x_users_fetched) * 10_000)
      : toolAllowance;
  const actualMicroUsd = measured.costUsd == null
    ? amountMicroUsd
    : Math.max(0, Math.round(measured.costUsd * 1_000_000)) +
      (measured.costSource === 'provider' ? 0 : toolMicroUsd);
  const costSource = measured.costSource === 'provider' ? 'provider' : 'conservative_estimate';
  await settle(costBudget, reservationId, actualMicroUsd, costSource, 'completed');
  return {
    ...result,
    nyaninjaCost: {
      costUsd: actualMicroUsd / 1_000_000,
      costSource,
      reservedUsd: amountMicroUsd / 1_000_000,
      model: requestModel,
      tool
    }
  };
}
