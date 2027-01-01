import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDurableObjectAgentIdempotencyStore,
  createRemoteDurableObjectAgentIdempotencyStore
} from '../src/core/durable-object-agent-idempotency-store.mjs';

function mockSqliteStorage() {
  let rows = new Map();
  return {
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); }
      catch (error) { rows = before; throw error; }
    },
    kv: {
      delete(key) { rows.delete(key); },
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) {
        return new Map([...rows.entries()].filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key, structuredClone(value)]));
      }
    }
  };
}

test('tool idempotency survives a new store instance and preserves completed output', async () => {
  const storage = mockSqliteStorage();
  const first = createDurableObjectAgentIdempotencyStore({ storage });
  await first.create('act_123', {
    status: 'started',
    executionId: 'exec-read-1',
    leaseExpiresAt: new Date(Date.now()+30_000).toISOString(),
    tool: 'read_file',
    arguments: { path: 'README.md' }
  });
  assert.deepEqual(await first.get('act_123'), {
    status: 'started',
    executionId: 'exec-read-1',
    leaseExpiresAt: (await first.get('act_123')).leaseExpiresAt,
    tool: 'read_file',
    arguments: { path: 'README.md' }
  });

  await first.update('act_123', {
    status: 'completed',
    executionId: 'exec-read-1',
    tool: 'read_file',
    arguments: { path: 'README.md' },
    output: { text: 'durable result' }
  });

  const afterRestart = createDurableObjectAgentIdempotencyStore({ storage });
  assert.deepEqual(await afterRestart.get('act_123'), {
    status: 'completed',
    executionId: 'exec-read-1',
    tool: 'read_file',
    arguments: { path: 'README.md' },
    output: { text: 'durable result' }
  });
});

test('atomic create rejects a concurrent duplicate instead of permitting a second execution', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  const value = { status: 'started', executionId: 'exec-same', leaseExpiresAt: new Date(Date.now()+30_000).toISOString(), tool: 'write_file', arguments: { path: 'a' } };
  const outcomes = await Promise.allSettled([
    store.create('act_same', value),
    store.create('act_same', value)
  ]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(item => item.status === 'rejected' &&
    item.reason.message === 'IDEMPOTENCY_ALREADY_EXISTS').length, 1);
});

test('unknown after crash remains unknown and cannot be overwritten by a duplicate create', async () => {
  const storage = mockSqliteStorage();
  const store = createDurableObjectAgentIdempotencyStore({ storage });
  await store.create('act_crash', { status: 'started', executionId: 'exec-crash', leaseExpiresAt: new Date(0).toISOString(), tool: 'publish', arguments: { target: 'prod' } });
  await store.update('act_crash', { status: 'unknown', executionId: 'exec-crash', tool: 'publish', arguments: { target: 'prod' } });
  const resumed = createDurableObjectAgentIdempotencyStore({ storage });
  assert.equal((await resumed.get('act_crash')).status, 'unknown');
  await assert.rejects(() => resumed.create('act_crash', {
    status: 'started', executionId: 'exec-retry', leaseExpiresAt: new Date(0).toISOString(), tool: 'publish', arguments: { target: 'prod' }
  }), /IDEMPOTENCY_ALREADY_EXISTS/);
});

test('unknown effects can become completed only with provider reconciliation evidence', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  await store.create('act_reconcile', {
    status: 'started', executionId: 'exec-reconcile', operationId: 'act_reconcile',
    leaseExpiresAt: new Date(0).toISOString(), tool: 'publish', arguments: { target: 'prod' }
  });
  await store.update('act_reconcile', {
    status: 'unknown', executionId: 'exec-reconcile', operationId: 'act_reconcile',
    tool: 'publish', arguments: { target: 'prod' }
  });
  await assert.rejects(() => store.update('act_reconcile', {
    status: 'completed', executionId: 'exec-reconcile', tool: 'publish',
    output: { published: true }
  }), /AGENT_IDEMPOTENCY_TRANSITION_DENIED/);
  await store.update('act_reconcile', {
    status: 'completed', executionId: 'exec-reconcile', operationId: 'act_reconcile',
    tool: 'publish', arguments: { target: 'prod' }, output: { published: true },
    reconciliation: { status: 'completed', evidence: { provider: 'trusted-adapter', state: 'published' } }
  });
  assert.equal((await store.get('act_reconcile')).status, 'completed');
});

test('updates require an existing record and invalid payloads fail closed', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  await assert.rejects(() => store.update('act_missing', { status: 'completed' }), /IDEMPOTENCY_NOT_FOUND/);
  await assert.rejects(() => store.create('act_bad', null), /AGENT_IDEMPOTENCY_VALUE_INVALID/);
  await assert.rejects(() => store.create('act_large', { status: 'completed', payload: 'x'.repeat(70 * 1024) }),
    /AGENT_IDEMPOTENCY_VALUE_TOO_LARGE/);
  await store.create('act_terminal', { status: 'started', executionId: 'exec-terminal', leaseExpiresAt: new Date(Date.now()+30_000).toISOString() });
  await store.update('act_terminal', { status: 'completed', executionId: 'exec-terminal' });
  await assert.rejects(() => store.update('act_terminal', { status: 'started', executionId: 'exec-terminal', leaseExpiresAt: new Date(Date.now()+30_000).toISOString() }),
    /AGENT_IDEMPOTENCY_TRANSITION_DENIED/);
  await assert.rejects(() => store.get('../escape'), /AGENT_IDEMPOTENCY_KEY_INVALID/);
});

test('remote adapter delegates all idempotency operations to the same coordinator', async () => {
  const calls = [];
  const coordinator = {
    async getAgentIdempotency(input) { calls.push(['get', input]); return { status: 'started' }; },
    async createAgentIdempotency(input) { calls.push(['create', input]); },
    async updateAgentIdempotency(input) { calls.push(['update', input]); }
  };
  const store = createRemoteDurableObjectAgentIdempotencyStore({ coordinator });
  assert.deepEqual(await store.get('act_1'), { status: 'started' });
  await store.create('act_1', { status: 'started' });
  await store.update('act_1', { status: 'completed' });
  assert.deepEqual(calls.map(([name]) => name), ['get', 'create', 'update']);
  assert.throws(() => createRemoteDurableObjectAgentIdempotencyStore({ coordinator: {} }),
    /AGENT_IDEMPOTENCY_COORDINATOR_INVALID/);
});


test('pending owner holds can resume as a new started execution', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  await store.create('act_hold', { status: 'pending_approval', tool: 'browser_act', arguments: { action: 'click' } });
  await store.update('act_hold', {
    status: 'started', executionId: 'exec-hold',
    leaseExpiresAt: new Date(Date.now()+30_000).toISOString(),
    tool: 'browser_act', arguments: { action: 'click' }
  });
  await store.update('act_hold', {
    status: 'pending_input', executionId: 'exec-hold',
    tool: 'ask_owner', arguments: { prompt: 'Vilken miljö?' }
  });
  assert.equal((await store.get('act_hold')).status, 'pending_input');
});

test('not_applied reconciliation can close an unknown write and allow one later explicit retry', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  await store.create('act_unknown', {
    status: 'started', executionId: 'exec-1',
    leaseExpiresAt: new Date(Date.now()+30_000).toISOString(),
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' }
  });
  await store.update('act_unknown', {
    status: 'unknown', executionId: 'exec-1',
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' }
  });
  await store.update('act_unknown', {
    status: 'failed', executionId: 'exec-1',
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' },
    reconciliation: { status: 'not_applied', evidence: { state: 'not_applied' } }
  });
  await store.update('act_unknown', {
    status: 'started', executionId: 'exec-2',
    leaseExpiresAt: new Date(Date.now()+30_000).toISOString(),
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' }
  });
  assert.equal((await store.get('act_unknown')).executionId, 'exec-2');
});

test('cancelled is a valid terminal outcome for a tool whose execution was aborted', async () => {
  const store = createDurableObjectAgentIdempotencyStore({ storage: mockSqliteStorage() });
  await store.create('act_cancelled', {
    status: 'started', executionId: 'exec-cancelled',
    leaseExpiresAt: new Date(Date.now()+30_000).toISOString(),
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' }
  });
  await store.update('act_cancelled', {
    status: 'cancelled', executionId: 'exec-cancelled',
    tool: 'workspace_write_file', arguments: { path: 'src/game.js' }
  });
  assert.equal((await store.get('act_cancelled')).status, 'cancelled');
});

test('large completed observations survive replay, corruption fails closed and owner erasure removes payloads', async () => {
  const storage = mockSqliteStorage();
  const open = () => createDurableObjectAgentIdempotencyStore({ storage });
  const start = { status: 'started', runId: 'runA', executionId: 'a', leaseExpiresAt: new Date().toISOString() };
  const result = { ...start, status: 'completed', output: { data: 'å🦊'.repeat(24000) } };
  await open().create('action', start);
  await open().update('action', result);
  assert.deepEqual(await open().get('action'), result);
  const keys = [...storage.kv.list().keys()];
  assert.ok(keys.length > 1);
  storage.kv.delete(keys.find(key => key.includes(':output:')));
  await assert.rejects(open().get('action'), /CORRUPT/);
  await open().eraseRuns(['runA']);
  assert.equal(storage.kv.list().size, 0);
});

test('a completed observation larger than the chunk budget stays completed', async () => {
  const storage = mockSqliteStorage();
  const store = createDurableObjectAgentIdempotencyStore({ storage });
  const start = { status: 'started', runId: 'runB', executionId: 'b', leaseExpiresAt: new Date().toISOString() };
  const output = { data: 'x'.repeat(800_000) };
  await store.create('huge', start);
  await store.update('huge', { ...start, status: 'completed', output });
  const stored = await store.get('huge');
  assert.equal(stored.status, 'completed');
  assert.equal(stored.outputOmitted, true);
  assert.equal(stored.output, undefined);
  assert.match(stored.outputDigest, /^[a-f0-9]{64}$/);
  assert.equal(stored.outputBytes > 768 * 1024, true);
});
