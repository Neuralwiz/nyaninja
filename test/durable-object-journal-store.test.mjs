import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectJournalStore } from '../src/core/durable-object-journal-store.mjs';
import { createDurableObjectAgentIdempotencyStore } from '../src/core/durable-object-agent-idempotency-store.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runPolicy } from '../src/core/agent-loop.mjs';
import { createProjectNyaNinjaRuntime } from '../src/runner/runtime-factory.mjs';

function mockSqliteStorage() {
  const rows = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
      put(key, value) { rows.set(key, structuredClone(value)); },
      list({ prefix }) {
        return new Map([...rows.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key, structuredClone(value)]));
      }
    }
  };
}

test('project runtime hydrates and appends the same RunJournal through Durable Object SQLite storage', async () => {
  const storage = mockSqliteStorage();
  const localStore = createDurableObjectJournalStore({
    storage,
    prefix: 'project:alpha:journal:'
  });
  const coordinator = {
    appendJournalEntry: ({ key, value }) => localStore.append(key, value),
    listJournalEntries: ({ prefix }) => localStore.list(prefix)
  };

  const firstRuntime = await createProjectNyaNinjaRuntime({
    runId: 'durable-runtime-test',
    coordinator
  });
  const firstReceipt = await firstRuntime.journal.append({
    kind: 'test',
    name: 'first_event',
    status: 'recorded',
    input: { value: 1 }
  });
  assert.equal(firstReceipt.seq, 1);
  assert.equal(await firstRuntime.journal.verify(), true);

  const restartedRuntime = await createProjectNyaNinjaRuntime({
    runId: 'durable-runtime-test',
    coordinator
  });
  assert.equal(restartedRuntime.journal.entries.length, 1);
  assert.equal(restartedRuntime.journal.entries[0].hash, firstReceipt.hash);
  const secondReceipt = await restartedRuntime.journal.append({
    kind: 'test',
    name: 'after_restart',
    status: 'recorded',
    input: { value: 2 }
  });

  assert.equal(secondReceipt.seq, 2);
  assert.equal(await restartedRuntime.journal.verify(), true);
  assert.equal(restartedRuntime.journal.entries.length, 2);
  await assert.rejects(
    localStore.append('run:durable-runtime-test:000001', { forged: true }),
    /JOURNAL_APPEND_ONLY/
  );
});

test('Durable Object journal prefixes isolate projects', async () => {
  const storage = mockSqliteStorage();
  const alpha = createDurableObjectJournalStore({ storage, prefix: 'project:alpha:journal:' });
  const beta = createDurableObjectJournalStore({ storage, prefix: 'project:beta:journal:' });

  await alpha.append('run:one:000001', { project: 'alpha' });
  assert.deepEqual(await alpha.list('run:one:'), [{ project: 'alpha' }]);
  assert.deepEqual(await beta.list('run:one:'), []);
});

test('project runtime keeps agent tool idempotency across a full runtime restart', async () => {
  const storage = mockSqliteStorage();
  const journalStore = createDurableObjectJournalStore({
    storage,
    prefix: 'project:agent-restart:journal:'
  });
  const idempotencyStore = createDurableObjectAgentIdempotencyStore({
    storage,
    prefix: 'project:agent-restart:idempotency:'
  });
  const coordinator = {
    appendJournalEntry: ({ key, value }) => journalStore.append(key, value),
    listJournalEntries: ({ prefix }) => journalStore.list(prefix),
    getAgentIdempotency: ({ key }) => idempotencyStore.get(key),
    createAgentIdempotency: ({ key, value }) => idempotencyStore.create(key, value),
    updateAgentIdempotency: ({ key, value }) => idempotencyStore.update(key, value)
  };
  let executions = 0;
  const registry = new ToolRegistry().register({
    name: 'read_data',
    description: 'Read one record',
    risk: 'read',
    execute: async () => { executions += 1; return { value: 'persisted' }; }
  });
  const model = {
    complete: async () => ({
      kind: 'tool_calls',
      calls: [{ name: 'read_data', arguments: { id: 'record-1' } }]
    })
  };
  const input = {
    goal: 'Read the record',
    model,
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 1 })
  };

  const firstRuntime = await createProjectNyaNinjaRuntime({
    runId: 'agent-loop-durable',
    coordinator
  });
  const first = await firstRuntime.runAgent(input);
  assert.equal(first.status, 'blocked');
  assert.equal(executions, 1);

  const restartedRuntime = await createProjectNyaNinjaRuntime({
    runId: 'agent-loop-durable',
    coordinator
  });
  const second = await restartedRuntime.runAgent(input);
  assert.equal(second.status, 'blocked');
  assert.equal(executions, 1);
  assert.ok(second.receipts.some(receipt => receipt.status === 'duplicate'));
  assert.equal(await restartedRuntime.journal.verify(), true);
});
