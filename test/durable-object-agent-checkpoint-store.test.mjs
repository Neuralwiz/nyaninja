import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDurableObjectAgentCheckpointStore,
  createRemoteDurableObjectAgentCheckpointStore
} from '../src/core/durable-object-agent-checkpoint-store.mjs';

function storage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { rows.delete(key); }
    }
  };
}
const checkpoint = (runId, sequence = 1) => ({
  schema: 'nyaninja/agent-checkpoint/v1', runId, sequence, nextStep: 2,
  goalDigest: 'a'.repeat(64), messages: [{ role: 'user', content: 'Continue safely' }],
  mission: null, toolCalls: 1, stalled: 0, openPlanContinuations: 0,
  forceFinal: null, timeNoteSent: false
});

test('agent checkpoints survive store recreation and are versioned', async () => {
  const db = storage();
  const first = createDurableObjectAgentCheckpointStore({ storage: db });
  assert.equal(await first.get({ runId: 'run-1' }), null);
  assert.deepEqual(await first.save({ runId: 'run-1', checkpoint: checkpoint('run-1') }), { saved: true, version: 1 });
  const resumed = createDurableObjectAgentCheckpointStore({ storage: db });
  const loaded = await resumed.get({ runId: 'run-1' });
  assert.equal(loaded.version, 1);
  assert.deepEqual(loaded.checkpoint.messages, [{ role: 'user', content: 'Continue safely' }]);
  assert.deepEqual(await resumed.save({
    runId: 'run-1', expectedVersion: 1, checkpoint: checkpoint('run-1', 2)
  }), { saved: true, version: 2 });
});

test('checkpoint compare-and-swap prevents a stale attempt overwriting newer progress', async () => {
  const store = createDurableObjectAgentCheckpointStore({ storage: storage() });
  await store.save({ runId: 'run-cas', checkpoint: checkpoint('run-cas') });
  const result = await store.save({
    runId: 'run-cas', expectedVersion: 0, checkpoint: checkpoint('run-cas', 2)
  });
  assert.deepEqual(result, { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version: 1 });
  assert.equal((await store.get({ runId: 'run-cas' })).checkpoint.sequence, 1);
});

test('checkpoint validation rejects cross-run, malformed, oversized and invalid identities', async () => {
  const store = createDurableObjectAgentCheckpointStore({ storage: storage() });
  await assert.rejects(() => store.save({ runId: 'run-a', checkpoint: checkpoint('run-b') }), /AGENT_CHECKPOINT_VALUE_INVALID/);
  await assert.rejects(() => store.save({ runId: 'run-a', checkpoint: { ...checkpoint('run-a'), messages: [{ role: 'user', content: 'x'.repeat(200 * 1024) }] } }), /AGENT_CHECKPOINT_VALUE_TOO_LARGE/);
  await assert.rejects(() => store.get({ runId: '../escape' }), /AGENT_CHECKPOINT_RUN_ID_INVALID/);
});

test('checkpoint clear is guarded by expected version', async () => {
  const store = createDurableObjectAgentCheckpointStore({ storage: storage() });
  await store.save({ runId: 'run-clear', checkpoint: checkpoint('run-clear') });
  assert.deepEqual(await store.clear({ runId: 'run-clear', expectedVersion: 2 }), { cleared: false });
  assert.deepEqual(await store.clear({ runId: 'run-clear', expectedVersion: 1 }), { cleared: true });
  assert.equal(await store.get({ runId: 'run-clear' }), null);
});

test('remote checkpoint adapter delegates to the same coordinator', async () => {
  const calls = [];
  const coordinator = {
    async getAgentCheckpoint(input) { calls.push(['get', input]); return null; },
    async saveAgentCheckpoint(input) { calls.push(['save', input]); return { saved: true, version: 1 }; },
    async clearAgentCheckpoint(input) { calls.push(['clear', input]); return { cleared: true }; }
  };
  const store = createRemoteDurableObjectAgentCheckpointStore({ coordinator });
  await store.get({ runId: 'run-remote' });
  await store.save({ runId: 'run-remote', checkpoint: checkpoint('run-remote') });
  await store.clear({ runId: 'run-remote' });
  assert.deepEqual(calls.map(([name]) => name), ['get', 'save', 'clear']);
  assert.throws(() => createRemoteDurableObjectAgentCheckpointStore({ coordinator: {} }), /AGENT_CHECKPOINT_COORDINATOR_INVALID/);
});


test('checkpoint content is SHA-256 verified when read back', async () => {
  const db = storage();
  const store = createDurableObjectAgentCheckpointStore({ storage: db });
  const saved = await store.save({ runId: 'run-integrity', checkpoint: checkpoint('run-integrity') });
  assert.match(saved.checkpointDigest, /^[a-f0-9]{64}$/);
  const loaded = await store.get({ runId: 'run-integrity' });
  assert.equal(loaded.integrity, 'verified');
  assert.deepEqual(loaded.checkpoint, checkpoint('run-integrity'));
});

test('tampered checkpoint content is rejected before recovery', async () => {
  const { createHash } = await import('node:crypto');
  const db = storage();
  const store = createDurableObjectAgentCheckpointStore({ storage: db });
  await store.save({ runId: 'run-tamper', checkpoint: checkpoint('run-tamper') });
  const key = 'nyaninja:agent-checkpoint:' + createHash('sha256').update('run-tamper').digest('hex');
  const row = db.kv.get(key);
  row.checkpoint.messages[0].content = 'silently modified';
  db.kv.put(key, row);
  await assert.rejects(() => store.get({ runId: 'run-tamper' }), /AGENT_CHECKPOINT_INTEGRITY_MISMATCH/);
});

test('pre-integrity checkpoints remain readable but are explicitly unverified', async () => {
  const { createHash } = await import('node:crypto');
  const db = storage();
  const key = 'nyaninja:agent-checkpoint:' + createHash('sha256').update('run-legacy').digest('hex');
  db.kv.put(key, { version: 3, checkpoint: checkpoint('run-legacy') });
  const loaded = await createDurableObjectAgentCheckpointStore({ storage: db }).get({ runId: 'run-legacy' });
  assert.equal(loaded.version, 3);
  assert.equal(loaded.integrity, 'legacy_unverified');
  assert.deepEqual(loaded.checkpoint, checkpoint('run-legacy'));
});

test('checkpoint structure is bounded independently of serialized byte size', async () => {
  const store = createDurableObjectAgentCheckpointStore({ storage: storage() });
  let nested = 'leaf';
  for (let i = 0; i < 40; i++) nested = { child: nested };
  await assert.rejects(() => store.save({
    runId: 'run-depth',
    checkpoint: { ...checkpoint('run-depth'), extra: nested }
  }), /AGENT_CHECKPOINT_STRUCTURE_TOO_COMPLEX/);
});
