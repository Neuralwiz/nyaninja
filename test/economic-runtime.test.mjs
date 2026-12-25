import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionCostBudgetStore } from '../src/core/durable-object-mission-cost-budget-store.mjs';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';
import { resolveChatMissionRecovery } from '../src/core/chat-mission-recovery.mjs';
import { chatAgentPolicy, composeAdaptiveResourcePlan } from '../src/runner/chat-policy.mjs';
import { chatAssetCapabilityNote } from '../src/core/chat-asset-tools.mjs';
import { composeRuntimeCapabilitySnapshot, engineProbeFromCapabilitySnapshot } from '../src/core/runtime-capability-snapshot.mjs';

function storage() {
  const rows = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); }
    }
  };
}
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const sse = payload => new Response('data: ' + JSON.stringify(payload) + '\n\n', {
  headers: { 'content-type': 'text/event-stream' }
});

test('reservation larger than available budget is refused before provider contact', async () => {
  let requests = 0;
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.3',
    maxOutputTokens: 4096,
    costBudget: {
      async remaining() { return 10_000; },
      async reserve() { return { reserved: false, reason: 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: 10_000 } }; },
      async settle() { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { requests++; return sse({ type: 'response.completed', response: { output: [] } }); }
  });
  await assert.rejects(
    model.complete({ messages: [{ role: 'user', content: 'x'.repeat(200_000) }] }),
    error => error.code === 'COST_CEILING_EXCEEDED'
  );
  assert.equal(requests, 0);
});

test('adaptive smaller output reservation fits remaining budget without contacting a larger request', async () => {
  const reservations = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    model: 'grok-4.3',
    maxOutputTokens: 4096,
    costBudget: {
      async remaining() { return 12_000; },
      async reserve(input) {
        reservations.push(input);
        return { reserved: input.amountMicroUsd <= 12_000, reason: input.amountMicroUsd <= 12_000 ? null : 'MISSION_COST_CEILING_EXCEEDED', budget: { remainingMicroUsd: 12_000 } };
      },
      async settle() { return { settled: true }; }
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.ok(body.max_output_tokens < 4096);
      return sse({ type: 'response.completed', response: {
        usage: { cost_in_usd_ticks: 100_000 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'bounded' }] }]
      } });
    }
  });
  const result = await model.complete({ messages: [{ role: 'user', content: 'Keep this short.' }] });
  assert.equal(result.text, 'bounded');
  assert.equal(reservations.length, 1);
  assert.ok(reservations[0].amountMicroUsd <= 12_000);
});

test('cancellation during a provider request settles the open reservation conservatively', async () => {
  const settlements = [];
  const controller = new AbortController();
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async (_url, init) => {
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
  });
  await assert.rejects(model.complete({
    messages: [{ role: 'user', content: 'Start' }],
    signal: controller.signal
  }));
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].costSource, 'conservative_estimate');
  assert.equal(settlements[0].outcome, 'unknown');
});

test('duplicate settlement receipt is idempotent and does not double-count spend', () => {
  const store = createDurableObjectMissionCostBudgetStore({ storage: storage(), budgetMicroUsd: 2_000_000 });
  store.reserve({ missionId: 'mission-dup', reservationId: id(1), amountMicroUsd: 200_000 });
  const first = store.settle({ missionId: 'mission-dup', reservationId: id(1), actualMicroUsd: 40_000, costSource: 'provider' });
  const second = store.settle({ missionId: 'mission-dup', reservationId: id(1), actualMicroUsd: 40_000, costSource: 'provider' });
  assert.equal(first.settled, true);
  assert.equal(second.duplicate, true);
  assert.equal(store.get({ missionId: 'mission-dup' }).spentMicroUsd, 40_000);
  assert.equal(store.get({ missionId: 'mission-dup' }).reservedMicroUsd, 0);
});

test('missing usage information settles the reserved amount rather than zero', async () => {
  const settlements = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    maxOutputTokens: 64,
    costReservationMicroUsd: 10_000,
    costBudget: {
      async reserve(input) { return { reserved: true, amount: input.amountMicroUsd }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async () => sse({ type: 'response.completed', response: {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'no usage' }] }]
    } })
  });
  await model.complete({ messages: [{ role: 'user', content: 'Run' }] });
  assert.equal(settlements[0].costSource, 'conservative_estimate');
  assert.ok(settlements[0].actualMicroUsd >= 10_000);
});

test('failed provider request releases or conservatively settles instead of leaking a reservation', async () => {
  const settlements = [];
  const model = createXaiResponsesModel({
    apiKey: 'xai-test-secret',
    costBudget: {
      async reserve() { return { reserved: true }; },
      async settle(input) { settlements.push(input); return { settled: true }; }
    },
    fetchImpl: async () => new Response('{"error":{"message":"bad request"}}', {
      status: 400, headers: { 'content-type': 'application/json' }
    })
  });
  await assert.rejects(model.complete({ messages: [{ role: 'user', content: 'Bad' }] }));
  assert.equal(settlements.length, 1);
});

test('stale mission budget configuration stays on the stored ceiling until an owner grant', () => {
  const db = storage();
  const original = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 1_000_000 });
  original.reserve({ missionId: 'mission-stale', reservationId: id(9), amountMicroUsd: 100_000 });
  original.settle({ missionId: 'mission-stale', reservationId: id(9), actualMicroUsd: 100_000, costSource: 'provider' });
  const current = createDurableObjectMissionCostBudgetStore({ storage: db, budgetMicroUsd: 2_000_000 });
  assert.equal(current.get({ missionId: 'mission-stale' }).budgetMicroUsd, 1_000_000);
  const raised = current.continueOwnerRun({ missionId: 'mission-stale', grantKey: 'owner-run-1' });
  assert.equal(raised.raised, true);
  assert.equal(raised.budget.budgetMicroUsd, 2_000_000);
  assert.equal(raised.budget.spentMicroUsd, 100_000);
});

test('resume after a budget pause keeps the same mission identity', () => {
  const recovery = resolveChatMissionRecovery([
    { type: 'mission.accepted', seq: 1, payload: { goal: 'Skapa en boss' } },
    { type: 'mission.agent_run_started', seq: 2, payload: { runId: 'run-1' }, causationId: 'run-1' },
    { type: 'mission.agent_run_completed', seq: 3, payload: { runId: 'run-1', status: 'blocked', reason: 'COST_CEILING_EXCEEDED' }, causationId: 'run-1' },
    { type: 'mission.assistant_response', seq: 4, payload: { runId: 'run-1', reason: 'COST_CEILING_EXCEEDED' }, causationId: 'run-1' }
  ], 'Fortsätt samma uppdrag', { continuation: true });
  assert.equal(recovery.status, 'resume');
  assert.equal(recovery.runId, 'run-1');
});

test('construction turns compact the self-model without raising the budget ceiling', () => {
  const plan = composeAdaptiveResourcePlan({
    message: 'Skapa en original animerad AAA-stil boss och ett sparat 3D-asset',
    remainingUsd: 1.8
  });
  const policy = chatAgentPolicy({
    message: 'Skapa en original animerad AAA-stil boss och ett sparat 3D-asset',
    remainingUsd: 1.8
  });
  assert.equal(plan.raisesBudgetCeiling, false);
  assert.equal(policy.compactSelfModel, true);
  const full = chatAssetCapabilityNote([], 'Skapa en 3D-modell', { construction: true });
  const ordinary = chatAssetCapabilityNote([], 'Vad är klockan?', { construction: false });
  assert.ok(full.length > 1000);
  assert.equal(ordinary, null);
});

test('repeated environment discovery reuses a valid capability snapshot', () => {
  const snapshot = composeRuntimeCapabilitySnapshot({
    schema: 'nyaninja/linux-computer-observation/v1',
    digest: 'a'.repeat(64),
    imageIdentity: 'b'.repeat(64),
    os: 'Linux 6.12.0',
    arch: 'x86_64',
    cpuSlots: 2,
    availableMemoryBytes: 512 * 1024 * 1024,
    diskFreeBytes: 1024 * 1024 * 1024,
    toolchainReused: true,
    toolchain: [
      { name: 'blender', available: true, version: 'Blender 3.4.1', path: '/usr/bin/blender' },
      { name: 'python3', available: true, version: 'Python 3.11.2', path: '/usr/bin/python3' },
      { name: 'mujoco', available: true, version: '3.3.5', path: '/opt/mujoco/bin/python' }
    ]
  });
  const first = engineProbeFromCapabilitySnapshot(snapshot, 'inventory');
  const second = engineProbeFromCapabilitySnapshot(snapshot, 'blender');
  assert.equal(first.reused, true);
  assert.equal(second.reused, true);
});

test('conflicting terminal states prefer a persisted pause over a later cancel rewrite', () => {
  const recovery = resolveChatMissionRecovery([
    { type: 'mission.accepted', seq: 1, payload: { goal: 'Skapa en boss' } },
    { type: 'mission.agent_run_started', seq: 2, payload: { runId: 'run-2' }, causationId: 'run-2' },
    { type: 'mission.agent_run_completed', seq: 3, payload: { runId: 'run-2', status: 'blocked', reason: 'COST_CEILING_EXCEEDED' }, causationId: 'run-2' }
  ], 'Skapa en boss');
  assert.equal(recovery.status, 'resume');
});
