import test from 'node:test';
import assert from 'node:assert/strict';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';

async function exercise(events, { tail = '\n\n', disconnect = false } = {}) {
  const settlements = [];
  let reserved, sends = 0;
  const model = createXaiResponsesModel({
    apiKey: 'mock', requireCostBudget: true, costBudget: {
      reserve(input) { reserved = input; return { reserved: true }; },
      settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl() {
      sends++;
      const data = events.map(event => 'data: ' + JSON.stringify(event)).join('\n\n') + tail;
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode(data)); }
          else if (disconnect) controller.error(new Error('lost'));
          else controller.close();
        }
      }));
    }
  });
  const result = await model.complete({ messages: [{ role: 'user', content: 'hello' }] })
    .catch(error => error);
  assert.equal(sends, 1);
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].reservationId, reserved.reservationId);
  return { result, debit: settlements[0], ceiling: reserved.amountMicroUsd };
}

const usage = { cost_in_usd_ticks: '12000000' };
for (const type of ['response.failed', 'response.incomplete']) {
  for (const tail of ['', '\n\n']) {
    test(type + ' uses explicit terminal cost, tail length ' + tail.length, async () => {
      const { result, debit } = await exercise([{ type, response: { usage } }], { tail });
      assert.equal(result.code, type === 'response.failed' ? 'XAI_RESPONSE_FAILED' : 'XAI_RESPONSE_INCOMPLETE');
      assert.equal(result.retryable, false);
      assert.equal(debit.costSource, 'provider');
      assert.equal(debit.actualMicroUsd, 1200);
      assert.equal(debit.outcome, 'failed');
    });
  }
}
test('completed frame survives a transport failure after completion', async () => {
  const { result, debit } = await exercise([{ type: 'response.completed', response: { usage, output_text: 'ok' } }], { disconnect: true });
  assert.equal(result.text, 'ok');
  assert.equal(debit.actualMicroUsd, 1200);
});
test('partial, malformed and absent usage retain the full reservation', async () => {
  for (const event of [
    { type: 'response.in_progress', response: { usage } },
    { type: 'response.failed', response: { usage: { cost_in_usd_ticks: -1 } } },
    { type: 'response.incomplete', response: { usage: { input_tokens: 3 } } },
    { type: 'response.failed' }
  ]) {
    const { debit, ceiling } = await exercise([event]);
    assert.equal(debit.actualMicroUsd, ceiling);
    assert.equal(debit.outcome, 'unknown');
  }
});

for (const stage of ['waiting', 'headers']) {
  test('abort while ' + stage + ' closes a stalled body and settles once', async () => {
    const controller = new AbortController();
    const reason = new Error('MODEL_TIMEOUT');
    let sends = 0, cancels = 0, ceiling;
    const settlements = [];
    const model = createXaiResponsesModel({
      apiKey: 'mock',
      costBudget: {
        reserve({ amountMicroUsd }) { ceiling = amountMicroUsd; return { reserved: true }; },
        settle(input) { settlements.push(input); return { settled: true }; }
      },
      fetchImpl() {
        sends++;
        return new Response(new ReadableStream({
          start(stream) {
            stream.enqueue(new TextEncoder().encode('data: {"type":"response.in_progress"}\n\n'));
          },
          cancel() { cancels++; return new Promise(() => {}); }
        }));
      }
    });
    let timer;
    try {
      const result = await Promise.race([
        model.complete({ messages: [], signal: controller.signal, onEvent(event) {
          if (stage === 'headers' && event.phase === 'provider_headers') controller.abort(reason);
          if (stage === 'waiting' && event.type === 'stream_activity') queueMicrotask(() => controller.abort(reason));
        }}).catch(error => error),
        new Promise(resolve => { timer = setTimeout(() => resolve('stalled'), 500); })
      ]);
      assert.equal(result, reason);
      assert.equal(sends, 1);
      assert.equal(cancels, 1);
      assert.equal(settlements.length, 1);
      assert.equal(settlements[0].actualMicroUsd, ceiling);
      assert.equal(settlements[0].outcome, 'unknown');
    } finally { clearTimeout(timer); }
  });
}
