import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectJournalStore } from '../src/core/durable-object-journal-store.mjs';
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
