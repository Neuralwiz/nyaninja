import { randomUUID } from 'node:crypto';
import { createAgentModelPayload } from './agent-model-contract.mjs';

const DEFAULT_GATEWAY_RESERVATION_MICRO_USD = 150_000;

export async function reserveAgentModelGatewayCall(costBudget, amountMicroUsd = DEFAULT_GATEWAY_RESERVATION_MICRO_USD) {
  if (!costBudget || typeof costBudget.reserve !== 'function' || typeof costBudget.settle !== 'function') {
    throw new Error('MODEL_COST_BUDGET_REQUIRED');
  }
  const reservationId = randomUUID();
  const reserved = await costBudget.reserve({ reservationId, amountMicroUsd });
  if (reserved?.reserved !== true || reserved?.duplicate === true) {
    throw new Error('COST_CEILING_EXCEEDED');
  }
  return { reservationId, amountMicroUsd };
}

export async function settleAgentModelGatewayCall(costBudget, reservation, { actualMicroUsd, costSource, outcome }) {
  if (!costBudget || !reservation?.reservationId) return;
  await costBudget.settle({
    reservationId: reservation.reservationId,
    actualMicroUsd,
    costSource,
    outcome
  });
}

export async function completeAgentModelTurn(input, {
  apiKey,
  fetchImpl = fetch,
  costBudget = null
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey) throw new Error('MODEL_NOT_CONFIGURED');
  const reservation = await reserveAgentModelGatewayCall(costBudget);
  const payload = createAgentModelPayload(input);
  let response;
  try {
    response = await fetchImpl('https://api.x.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90_000)
    });
  } catch (error) {
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: reservation.amountMicroUsd,
      costSource: 'conservative_estimate',
      outcome: 'unknown'
    });
    if (error?.name === 'TimeoutError') throw new Error('MODEL_TIMEOUT');
    throw new Error('MODEL_UPSTREAM_UNAVAILABLE');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* release upstream resources */ }
    const clientRejected = response.status >= 400 && response.status < 500 && response.status !== 408;
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: clientRejected ? 0 : reservation.amountMicroUsd,
      costSource: clientRejected ? 'estimate' : 'conservative_estimate',
      outcome: clientRejected ? 'failed' : 'unknown'
    });
    throw new Error(response.status === 401 ? 'MODEL_AUTH_FAILED' :
      response.status === 429 ? 'MODEL_RATE_LIMITED' : 'MODEL_UPSTREAM_FAILED');
  }
  const data = await response.json().catch(() => null);
  const choice = data?.choices?.[0];
  if (!choice?.message || typeof choice.message !== 'object') {
    await settleAgentModelGatewayCall(costBudget, reservation, {
      actualMicroUsd: reservation.amountMicroUsd,
      costSource: 'conservative_estimate',
      outcome: 'unknown'
    });
    throw new Error('MODEL_RESPONSE_EMPTY');
  }
  await settleAgentModelGatewayCall(costBudget, reservation, {
    actualMicroUsd: reservation.amountMicroUsd,
    costSource: 'conservative_estimate',
    outcome: 'unknown'
  });
  return { message: choice.message, finishReason: choice.finish_reason || 'unknown' };
}
