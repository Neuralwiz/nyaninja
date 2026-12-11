import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createDurableObjectJournalStore } from '../src/core/durable-object-journal-store.mjs';
import { canonicalJson, RunJournal } from '../src/core/journal.mjs';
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
      delete(key) { rows.delete(key); },
      list({ prefix, limit = 1000, startAfter = null }) {
        return [...rows.entries()]
          .filter(([key]) => key.startsWith(prefix) && (startAfter === null || key > startAfter))
          .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
          .slice(0, limit)
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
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
  const idempotencyStore = createDurableObjectAgentIdempotencyStore({
    storage,
    prefix: 'project:alpha:idempotency:'
  });
  const coordinator = {
    appendJournalEntry: ({ key, value }) => localStore.append(key, value),
    listJournalEntries: ({ prefix }) => localStore.list(prefix),
    getAgentIdempotency: ({ key }) => idempotencyStore.get(key),
    createAgentIdempotency: ({ key, value }) => idempotencyStore.create(key, value),
    updateAgentIdempotency: ({ key, value }) => idempotencyStore.update(key, value)
  };

  const firstRuntime = await createProjectNyaNinjaRuntime({
    runId: 'durable-runtime-test',
    coordinator,
    projectId: 'project-alpha', missionId: 'mission-42', attemptId: 'attempt-1'
  });
  const firstReceipt = await firstRuntime.journal.append({
    kind: 'test',
    name: 'first_event',
    status: 'recorded',
    input: { value: 1 }
  });
  assert.equal(firstReceipt.seq, 1);
  assert.equal(firstReceipt.projectId, 'project-alpha');
  assert.equal(firstReceipt.missionId, 'mission-42');
  assert.equal(firstReceipt.attemptId, 'attempt-1');
  assert.equal(await firstRuntime.journal.verify(), true);

  const restartedRuntime = await createProjectNyaNinjaRuntime({
    runId: 'durable-runtime-test',
    coordinator,
    projectId: 'project-alpha', missionId: 'mission-42', attemptId: 'attempt-2'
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
  assert.equal(secondReceipt.projectId, 'project-alpha');
  assert.equal(secondReceipt.missionId, 'mission-42');
  assert.equal(secondReceipt.attemptId, 'attempt-2');
  assert.equal(restartedRuntime.journal.entries[0].attemptId, 'attempt-1');
  assert.equal(await restartedRuntime.journal.verify(), true);
  assert.equal(restartedRuntime.journal.entries.length, 2);
  const replay = await restartedRuntime.getMissionReplaySnapshot({ missionId: 'mission-42' });
  assert.equal(replay.source, 'run-journal');
  assert.equal(replay.chainIntegrity, 'verified');
  assert.equal(replay.items.length, 2);
  assert.deepEqual(replay.items.map(item => item.seq), [1, 2]);
  assert.equal(replay.items[1].receiptHash, secondReceipt.hash);
  assert.equal(replay.outcomeVerification, 'not_asserted');
  await assert.rejects(
    localStore.append('run:durable-runtime-test:000001', { forged: true }),
    /JOURNAL_APPEND_ONLY/
  );
});

test('RunJournal hydration paginates Durable Object journal history beyond the KV list page size', async () => {
  const storage = mockSqliteStorage();
  const store = createDurableObjectJournalStore({ storage, prefix: 'project:long-run:journal:' });
  const first = new RunJournal({ runId: 'long-run', store });
  for (let index = 0; index < 1105; index += 1) {
    await first.append({ kind: 'test', name: 'entry-' + index, status: 'recorded', input: { index } });
  }
  assert.equal(first.entries.length, 1105);
  assert.equal(await first.verify(), true);
  const restarted = new RunJournal({ runId: 'long-run', store });
  await restarted.hydrate();
  assert.equal(restarted.entries.length, 1105);
  assert.equal(await restarted.verify(), true);
  assert.equal(restarted.entries[1104].input.index, 1104);
  const erased = await store.eraseRun('long-run');
  assert.equal(erased.erased, 1105);
  assert.deepEqual(await store.list('run:long-run:'), []);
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

test('a process restart reconciles a persisted started action to unknown without replay', async () => {
  const storage = mockSqliteStorage();
  const journalStore = createDurableObjectJournalStore({
    storage,
    prefix: 'project:crash-recovery:journal:'
  });
  const idempotencyStore = createDurableObjectAgentIdempotencyStore({
    storage,
    prefix: 'project:crash-recovery:idempotency:'
  });
  const coordinator = {
    appendJournalEntry: ({ key, value }) => journalStore.append(key, value),
    listJournalEntries: ({ prefix }) => journalStore.list(prefix),
    getAgentIdempotency: ({ key }) => idempotencyStore.get(key),
    createAgentIdempotency: ({ key, value }) => idempotencyStore.create(key, value),
    updateAgentIdempotency: ({ key, value }) => idempotencyStore.update(key, value)
  };
  const runId = 'crash-recovery-run';
  const args = { resourceId: 'resource-9' };
  const toolName = 'mutate_resource';
  const key = 'act_' + createHash('sha256')
    .update(runId + ':' + toolName + ':' + canonicalJson(args))
    .digest('hex').slice(0, 32);
  await idempotencyStore.create(key, {
    status: 'started',
    executionId: 'crashed-execution',
    leaseExpiresAt: new Date(0).toISOString(),
    tool: toolName,
    arguments: args
  });

  let executions = 0;
  const registry = new ToolRegistry().register({
    name: toolName,
    description: 'Mutate one resource',
    risk: 'write',
    execute: async () => { executions += 1; return { mutated: true }; }
  });
  const runtime = await createProjectNyaNinjaRuntime({ runId, coordinator });
  const result = await runtime.runAgent({
    goal: 'Resume interrupted work',
    model: { complete: async () => ({
      kind: 'tool_calls',
      calls: [{ name: toolName, arguments: args }]
    }) },
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    policy: runPolicy({ maxSteps: 1 })
  });

  assert.equal(executions, 0);
  assert.equal((await idempotencyStore.get(key)).status, 'unknown');
  assert.equal((await idempotencyStore.get(key)).recoveryReason, 'EXECUTION_LEASE_EXPIRED_OUTCOME_UNKNOWN');
  assert.ok(result.receipts.some(receipt => receipt.status === 'unknown'));
  assert.equal(await runtime.journal.verify(), true);
});

test('concurrent project runtimes serialize RunJournal appends through the DO store', async () => {
  const storage = mockSqliteStorage();
  const journalStore = createDurableObjectJournalStore({
    storage,
    prefix: 'project:concurrent:journal:'
  });
  const idempotencyStore = createDurableObjectAgentIdempotencyStore({
    storage,
    prefix: 'project:concurrent:idempotency:'
  });
  const coordinator = {
    appendJournalEntry: ({ key, value }) => journalStore.append(key, value),
    listJournalEntries: ({ prefix }) => journalStore.list(prefix),
    getAgentIdempotency: ({ key }) => idempotencyStore.get(key),
    createAgentIdempotency: ({ key, value }) => idempotencyStore.create(key, value),
    updateAgentIdempotency: ({ key, value }) => idempotencyStore.update(key, value)
  };
  const [runtimeA, runtimeB] = await Promise.all([
    createProjectNyaNinjaRuntime({ runId: 'concurrent-run', coordinator }),
    createProjectNyaNinjaRuntime({ runId: 'concurrent-run', coordinator })
  ]);
  const receipts = await Promise.all([
    runtimeA.journal.append({ kind: 'concurrency', name: 'writer-a', status: 'recorded' }),
    runtimeB.journal.append({ kind: 'concurrency', name: 'writer-b', status: 'recorded' })
  ]);
  assert.deepEqual(receipts.map(receipt => receipt.seq).sort(), [1, 2]);

  const recovered = await createProjectNyaNinjaRuntime({
    runId: 'concurrent-run',
    coordinator
  });
  assert.equal(recovered.journal.entries.length, 2);
  assert.equal(await recovered.journal.verify(), true);
  assert.equal(recovered.journal.entries[0].previousHash, 'GENESIS');
  assert.equal(recovered.journal.entries[1].previousHash, recovered.journal.entries[0].hash);
});
