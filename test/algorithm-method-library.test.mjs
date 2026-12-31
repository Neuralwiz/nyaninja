import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALGORITHM_METHOD_MAX_AGE_MS, assessAlgorithmMethodReuse, createAlgorithmMethodLibrary, createAlgorithmMethodRecord,
  renderAlgorithmMethodSummary
} from '../src/core/algorithm-method-library.mjs';
import { createAlgorithmMethodTool, evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable } from '../src/core/isolated-capability-runner.mjs';
import { deriveEnvironmentDigest, sha256Text } from '../src/core/capability-identity.mjs';
import { createDurableObjectProjectMemoryStore, selectProjectMemoryForMission } from '../src/core/project-memory.mjs';

const source = 'def solve(data):\n    values = data.get("values")\n    if not isinstance(values, list):\n        raise ValueError("values")\n    return {"total": sum(values)}\n';
const first = {
  fixtures: [
    { id: 'a', input: { values: [1, 2] }, expected: { total: 3 } },
    { id: 'b', input: { values: [5] }, expected: { total: 5 } }
  ],
  holdout: [{ id: 'c', input: { values: [] }, expected: { total: 0 } }],
  negatives: [{ id: 'd', input: { values: 'x' } }]
};
const second = {
  fixtures: [
    { id: 'e', input: { values: [7, 8, 9] }, expected: { total: 24 } },
    { id: 'f', input: { values: [-1, 1] }, expected: { total: 0 } }
  ],
  holdout: [{ id: 'g', input: { values: [100] }, expected: { total: 100 } }],
  negatives: [{ id: 'h', input: { values: null } }]
};

function memory() {
  const rows = [];
  return {
    rows,
    async remember(record) { rows.push({ ...record, status: 'active' }); return record; },
    async list() { return rows; }
  };
}

test('a verified python method is stored, re-verified on a new task, and refused when stale', { skip: !bubblewrapAvailable() }, async () => {
  const environmentDigest = deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: 'a'.repeat(64) });
  const evaluation = await evaluateDeclaredAlgorithm({ algorithmId: 'sum_values', language: 'python', source, ...first });
  assert.equal(evaluation.status, 'passed');
  const store = memory();
  const library = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId: 'p1' });
  const record = createAlgorithmMethodRecord({
    algorithmId: 'sum_values', language: 'python', source, evaluation, environmentDigest,
    applicability: ['sum_numeric_list'], limitations: ['fixture_declared'], dependencies: []
  });
  await library.remember(record);

  const restored = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId: 'p1' });
  assert.equal(await restored.hydrate(), 1);
  const found = restored.list().find(item => item.applicability.includes('sum_numeric_list'));
  assert.equal(restored.assess(found.identity, { source: found.source, environmentDigest, language: 'python' }).reusable, true);

  const reuse = await evaluateDeclaredAlgorithm({ algorithmId: 'sum_values', language: 'python', source: found.source, ...second });
  assert.equal(reuse.status, 'passed');
  assert.equal(reuse.sourceDigest, record.sourceDigest);

  assert.equal(assessAlgorithmMethodReuse(record, { source, environmentDigest: 'b'.repeat(64) }).reason, 'ALGORITHM_ENVIRONMENT_CHANGED');
  assert.equal(assessAlgorithmMethodReuse(record, { source: source + '\n', environmentDigest }).reason, 'ALGORITHM_SOURCE_CHANGED');
  assert.equal(assessAlgorithmMethodReuse(record, { source, environmentDigest, language: 'javascript' }).reason, 'ALGORITHM_LANGUAGE_MISMATCH');
  await restored.revoke(record.identity, 'superseded');
  assert.equal(restored.assess(record.identity, { source, environmentDigest }).reason, 'ALGORITHM_METHOD_REVOKED');
});

test('project memory accepts a method record and keeps it available to a later mission', { skip: !bubblewrapAvailable() }, async () => {
  let rows = new Map();
  const storage = {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) { return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator](); }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
  const projectId = 'c'.repeat(32);
  const store = createDurableObjectProjectMemoryStore({ storage });
  const environmentDigest = deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: 'a'.repeat(64) });
  const evaluation = await evaluateDeclaredAlgorithm({ algorithmId: 'sum_values', language: 'python', source, ...first });
  const library = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-a' });
  const record = createAlgorithmMethodRecord({
    algorithmId: 'sum_values', language: 'python', source, evaluation, environmentDigest,
    applicability: ['sum_numeric_list'], limitations: ['fixture_declared'], dependencies: []
  });
  await library.remember(record);
  const later = selectProjectMemoryForMission(await store.list({ projectId }), { missionId: 'mission-b' });
  assert.equal(later.some(item => item.metadata?.schema === 'nyaninja/algorithm-method/v1' && item.metadata.method.identity === record.identity), true);
  const restored = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-b' });
  assert.equal(await restored.hydrate(), 1);
});

test('discover reports measured reuse history and keeps refusals separate', async () => {
  const environmentDigest = deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: 'a'.repeat(64) });
  const evaluation = {
    status: 'passed', language: 'python', sourceDigest: sha256Text(source), fixtureDigest: 'f'.repeat(64),
    logsDigest: '1'.repeat(64), evaluatorId: 'NyaNinjaRepairSandbox',
    contract: { input: { type: 'object', fields: { values: 'array' } }, output: { type: 'object', fields: { total: 'number' } } }
  };
  const rows = [];
  const store = {
    async remember(record) {
      const index = rows.findIndex(row => row.text === record.text);
      if (index >= 0) rows[index] = { ...record, status: 'active' };
      else rows.push({ ...record, status: 'active' });
      return record;
    },
    async list() { return rows; }
  };
  const library = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId: 'p1', missionId: 'm1' });
  const record = createAlgorithmMethodRecord({
    algorithmId: 'sum_values', language: 'python', source, evaluation, environmentDigest, storedAt: Date.now()
  });
  await library.remember(record);
  await library.recordUse(record.identity, { status: 'failed', reason: 'ALGORITHM_FIXTURES_FAILED', fixtureDigest: '2'.repeat(64), applicability: 'sum' });
  await library.recordUse(record.identity, { status: 'failed', reason: 'ALGORITHM_FIXTURES_FAILED', fixtureDigest: '2'.repeat(64) });
  assert.equal(rows.length, 1);
  const later = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId: 'p1', missionId: 'm2' });
  const tool = createAlgorithmMethodTool({
    library: later, environmentDigest,
    getReceipts: () => [{
      kind: 'tool', name: 'algorithm_method_reuse', status: 'ok',
      output: { identity: record.identity, status: 'refused', reason: 'ALGORITHM_METHOD_NOT_APPLICABLE' }
    }]
  });
  const discovered = await tool.execute({ action: 'discover' });
  const evidence = discovered.methods[0].priorEvidence;
  assert.equal(evidence.successfulReuses, 0);
  assert.equal(evidence.failedReuses, 1);
  assert.equal(evidence.lastReuseStatus, 'failed');
  assert.equal(evidence.failedUses[0].reason, 'ALGORITHM_FIXTURES_FAILED');
  assert.equal(evidence.refusals[0].reason, 'ALGORITHM_METHOD_NOT_APPLICABLE');
  assert.equal(discovered.methods[0].reuse.reusable, true);
  assert.equal(discovered.grantsPermission, false);
  assert.match(renderAlgorithmMethodSummary(rows, { environmentDigest }), /reuse history: 0 passed, 1 failed/);
});

test('an unverified evaluation cannot be stored as a method', () => {
  assert.throws(() => createAlgorithmMethodRecord({
    algorithmId: 'sum_values', language: 'python', source,
    evaluation: { status: 'failed', sourceDigest: 'a'.repeat(64) },
    environmentDigest: 'b'.repeat(64)
  }), /ALGORITHM_METHOD_EVIDENCE_REQUIRED/);
});

test('superseded, stale and tampered methods are refused', () => {
  const environmentDigest = 'e'.repeat(64);
  const evaluation = {
    status: 'passed', language: 'python', sourceDigest: sha256Text(source), fixtureDigest: 'f'.repeat(64),
    logsDigest: '1'.repeat(64), evaluatorId: 'NyaNinjaRepairSandbox',
    contract: { input: { type: 'object', fields: { values: 'array' } }, output: { type: 'object', fields: { total: 'number' } } }
  };
  const record = createAlgorithmMethodRecord({ algorithmId: 'sum_values', language: 'python', source, evaluation, environmentDigest, storedAt: 0 });
  assert.equal(assessAlgorithmMethodReuse(record, { source, environmentDigest, now: 1 }).reusable, true);
  assert.equal(assessAlgorithmMethodReuse(record, { source, environmentDigest, now: ALGORITHM_METHOD_MAX_AGE_MS + 1 }).reason, 'ALGORITHM_METHOD_STALE');
  assert.equal(assessAlgorithmMethodReuse({ ...record, applicability: ['anything'] }, { source, environmentDigest, now: 1 }).reason, 'ALGORITHM_METHOD_TAMPERED');
  assert.equal(assessAlgorithmMethodReuse(record, { source, environmentDigest, now: 1, input: { other: 1 } }).reason, 'ALGORITHM_CONTRACT_MISMATCH');
  return (async () => {
    const library = createAlgorithmMethodLibrary({ projectMemoryStore: memory(), projectId: 'p1' });
    await library.remember(record);
    assert.equal(library.nextVersion('sum_values'), '1.1.0');
    const next = createAlgorithmMethodRecord({ algorithmId: 'sum_values', version: '1.1.0', language: 'python', source, evaluation, environmentDigest, storedAt: 0 });
    await library.remember(next);
    assert.equal(library.assess(record.identity, { source, environmentDigest, now: 1 }).reason, 'ALGORITHM_METHOD_SUPERSEDED');
    assert.equal(library.assess(next.identity, { source, environmentDigest, now: 1 }).reusable, true);
  })();
});

test('a revoked method stays revoked when its revocation note is removed', async () => {
  const environmentDigest = deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: 'a'.repeat(64) });
  const evaluation = {
    status: 'passed', language: 'python', sourceDigest: sha256Text(source), fixtureDigest: 'f'.repeat(64),
    logsDigest: '1'.repeat(64), evaluatorId: 'NyaNinjaRepairSandbox'
  };
  const projectId = 'c'.repeat(32);
  const removals = {
    forget: (store, note) => store.forget({ projectId, id: note.id, by: 'agent' }),
    resolve: (store, note) => store.resolve({ projectId, id: note.id, by: 'agent' }),
    supersede: (store, note) => store.remember({ projectId, kind: 'lesson', text: 'Replaced note', by: 'agent', supersedes: note.id }),
    erase: store => store.eraseMission({ projectId, missionId: 'mission-b' })
  };
  for (const legacy of [false, true]) {
    for (const [name, remove] of Object.entries(removals)) {
      const rows = new Map();
      const store = createDurableObjectProjectMemoryStore({ storage: {
        kv: {
          get: key => structuredClone(rows.get(key)),
          put: (key, value) => rows.set(key, structuredClone(value)),
          delete: key => rows.delete(key),
          list: ({ prefix = '' } = {}) => [...rows.entries()].filter(([key]) => key.startsWith(prefix))[Symbol.iterator]()
        },
        transactionSync: callback => callback()
      } });
      const record = createAlgorithmMethodRecord({ algorithmId: 'sum_values', language: 'python', source, evaluation, environmentDigest });
      const library = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-a', runId: 'chat-a' });
      await library.remember(record);
      const later = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-b' });
      await later.hydrate();
      await later.recordUse(record.identity, { status: 'passed', fixtureDigest: '2'.repeat(64) });
      await later.hydrate();
      assert.deepEqual(later.provenance(record.identity).origin, { missionId: 'mission-a', runId: 'chat-a' });
      await later.revoke(record.identity);
      if (legacy) {
        for (const [key, row] of rows) {
          if (row?.schema === 'nyaninja/project-memory/v1' && row.source?.missionId === 'mission-a') {
            rows.set(key, { ...row, metadata: { ...row.metadata, lifecycle: 'stored' } });
          }
        }
      }
      const note = (await store.list({ projectId })).find(row => row.source.missionId === 'mission-b');
      await remove(store, note);
      const after = createAlgorithmMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-c' });
      assert.equal(await after.hydrate(), 0, name);
      assert.equal(after.assess(record.identity, { source, environmentDigest }).reason, 'ALGORITHM_METHOD_REVOKED');
      await assert.rejects(after.remember(record), /PROJECT_MEMORY_ALGORITHM_METHOD_REVOKED/);
    }
  }
});
