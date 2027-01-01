import { createAgentModelPayload } from "./agent-model-contract.mjs";
import { reserveAgentModelGatewayCall, settleAgentModelGatewayCall } from "./agent-model-gateway-dispatch.mjs";

const upstreamCode = status => status === 401 ? "MODEL_AUTH_FAILED"
  : status === 429 ? "MODEL_RATE_LIMITED" : "MODEL_UPSTREAM_FAILED";

/**
 * OpenAI-compatible xAI token stream. Returning a Response is intentional:
 * Cloudflare Worker RPC transports Response bodies as ReadableStreams with
 * backpressure, so the caller can forward real tokens without buffering.
 */
export async function createAgentModelStream(input, {
  apiKey,
  fetchImpl = fetch,
  timeoutMs = 120_000,
  costBudget = null
} = {}) {
  if (typeof apiKey !== "string" || !apiKey) throw new Error("MODEL_NOT_CONFIGURED");
  const reservation = await reserveAgentModelGatewayCall(costBudget);
  const payload = { ...createAgentModelPayload(input), stream: true };
  let upstream;
  try {
    upstream = await fetchImpl("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "text/event-stream"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: reservation.amountMicroUsd,
      costSource: "conservative_estimate",
      outcome: "unknown"
    });
    if (error && typeof error === "object" && error.name === "TimeoutError") throw new Error("MODEL_TIMEOUT");
    throw new Error("MODEL_UPSTREAM_UNAVAILABLE");
  }
  if (!upstream.ok) {
    try { await upstream.body?.cancel(); } catch { /* release upstream resources */ }
    const clientRejected = upstream.status >= 400 && upstream.status < 500 && upstream.status !== 408;
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: clientRejected ? 0 : reservation.amountMicroUsd,
      costSource: clientRejected ? "estimate" : "conservative_estimate",
      outcome: clientRejected ? "failed" : "unknown"
    });
    throw new Error(upstreamCode(upstream.status));
  }
  if (!upstream.body) {
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: reservation.amountMicroUsd,
      costSource: "conservative_estimate",
      outcome: "unknown"
    });
    throw new Error("MODEL_RESPONSE_EMPTY");
  }
  await settleAgentModelGatewayCall(costBudget, reservation, {
    actualMicroUsd: reservation.amountMicroUsd,
    costSource: "conservative_estimate",
    outcome: "unknown"
  });
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform"
    }
  });
}
