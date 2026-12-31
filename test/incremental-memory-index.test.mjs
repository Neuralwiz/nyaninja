import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createIncrementalMemoryIndex, createMemoryIndexStorage, estimateTokens
} from '../src/core/incremental-memory-index.mjs';
import {
  assembleMinimalDecisionContext, compactContextSegments, countAvoidedModelCalls,
  measureContextQuality, projectMemorySegments
} from '../src/core/incremental-context.mjs';
import { createDurableObjectProjectMemoryStore, renderProjectMemoryRecords } from '../src/core/project-memory.mjs';
import { buildProjectMemoryContext } from '../src/runner/project-memory-projection.mjs';
import { createMissionMemory, missionBrief } from '../src/core/mission-memory.mjs';

const digest = (n) => n.toString(16).padStart(64, '0');

function source(id, revision, text, extra = {}) {
  return {
    memoryType: extra.memoryType ?? 'project',
    id,
    revision,
    digest: extra.digest ?? digest(revision + id.length),
    text,
    payload: { id, text, revision },
    authority: extra.authority ?? 'unverified',
    dependencies: extra.dependencies ?? [],
    seq: extra.seq
  };
}

test('incremental updates reuse unchanged entries and match a rebuild from authoritative sources', () => {
  const storage = createMemoryIndexStorage();
  const index = createIncrementalMemoryIndex({ storage });
  const first = [source('mem_a', 1, 'alpha', { seq: 1 }), source('mem_b', 1, 'beta', { seq: 2 })];
  index.applyChanges(first);
  const reused = index.applyChanges([
    source('mem_a', 1, 'alpha', { seq: 3 }),
    source('mem_b', 2, 'beta-2', { seq: 4 })
  ]);
  assert.equal(reused.reused >= 1, true);
  const incremental = index.snapshot();

  const rebuiltStorage = createMemoryIndexStorage();
  const rebuilt = createIncrementalMemoryIndex({ storage: rebuiltStorage });
  rebuilt.rebuildFromSources([
    source('mem_a', 1, 'alpha'),
    source('mem_b', 2, 'beta-2')
  ]);
  assert.equal(incremental.digest, rebuilt.snapshot().digest);
});

test('deletion writes a tombstone, invalidates dependents and blocks stale resurrection', () => {
  const index = createIncrementalMemoryIndex({ storage: createMemoryIndexStorage() });
  index.applyChanges([
    source('src_model', 1, 'model-v1', { memoryType: 'source', seq: 1 }),
    source('rel_1', 1, 'uses model', {
      memoryType: 'association', seq: 2,
      dependencies: [{ id: 'src_model', digest: digest(1 + 'src_model'.length), revision: 1 }]
    })
  ]);
  index.applyChanges([{ op: 'delete', memoryType: 'source', id: 'src_model', revision: 2, seq: 3 }]);
  assert.equal(index.get('source', 'src_model').status, 'tombstoned');
  assert.equal(index.get('association', 'rel_1').status, 'needs_reverification');
  const replay = index.applyChanges([
    source('src_model', 1, 'model-v1', { memoryType: 'source', seq: 4 })
  ]);
  assert.equal(replay.rejected >= 1, true);
  assert.equal(index.get('source', 'src_model').status, 'tombstoned');
  assert.equal(index.recall({ query: 'model-v1' }).some(entry => entry.id === 'src_model'), false);
});

test('changed upstream digest marks dependents needs_reverification without rewriting unrelated entries', () => {
  const index = createIncrementalMemoryIndex({ storage: createMemoryIndexStorage() });
  index.applyChanges([
    source('method_a', 1, 'refine', { memoryType: 'method', seq: 1 }),
    source('fact_unrelated', 1, 'keep me', { seq: 2 }),
    source('rel_method', 1, 'depends on method', {
      memoryType: 'association', seq: 3,
      dependencies: [{ id: 'method_a', revision: 1 }]
    })
  ]);
  index.applyChanges([source('method_a', 2, 'refine-v2', { memoryType: 'method', seq: 4 })]);
  assert.equal(index.get('association', 'rel_method').status, 'needs_reverification');
  assert.equal(index.get('project', 'fact_unrelated').status, 'active');
  assert.equal(index.get('project', 'fact_unrelated').digest, digest(1 + 'fact_unrelated'.length));
});

test('interruption rolls back the open batch and resume is idempotent', () => {
  const storage = createMemoryIndexStorage();
  const index = createIncrementalMemoryIndex({ storage });
  const changes = Array.from({ length: 12 }, (_, i) => source('mem_' + i, 1, 'row-' + i, { seq: i + 1 }));
  assert.throws(() => index.applyChanges(changes, { batchSize: 5, interruptAfter: 7 }), /INCREMENTAL_INDEX_INTERRUPTED/);
  const mid = index.checkpoint();
  assert.equal(mid.lastSeq, 5);
  const resumed = index.resume(changes, { batchSize: 5 });
  assert.equal(resumed.checkpoint.lastSeq, 12);
  const again = index.applyChanges(changes, { batchSize: 5 });
  assert.equal(again.reused >= 12, true);
  const rebuilt = createIncrementalMemoryIndex({ storage: createMemoryIndexStorage() });
  rebuilt.rebuildFromSources(changes);
  assert.equal(index.snapshot().digest, rebuilt.snapshot().digest);
});

test('project memory list stays contract-compatible and forgotten records cannot be revived by replay', async () => {
  const storage = createMemoryIndexStorage();
  const memory = createDurableObjectProjectMemoryStore({ storage });
  const projectId = 'a'.repeat(32);
  const sourceRef = { missionId: 'mission-1', runId: 'run-1' };
  const created = await memory.remember({ projectId, kind: 'fact', text: 'Spelet använder Vite', by: 'agent', source: sourceRef, now: 1000 });
  const listed = await memory.list({ projectId });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.record.id);
  await memory.forget({ projectId, id: created.record.id, by: 'agent' });
  assert.deepEqual(await memory.list({ projectId }), []);
  const index = createIncrementalMemoryIndex({ storage, prefix: 'nyaninja:project-memory:index:' });
  const replay = index.applyChanges([{
    op: 'upsert', memoryType: 'project', id: created.record.id, revision: 1,
    digest: 'a'.repeat(64), payload: created.record, text: created.record.text, seq: 99
  }]);
  assert.equal(replay.rejected >= 1, true);
  assert.deepEqual(await memory.list({ projectId }), []);
});

test('decision context keeps owner and verified facts, reuses unchanged segments and improves quality per token', () => {
  const records = [
    { id: 'mem_owner000001', kind: 'decision', by: 'owner', status: 'active', pinned: true, updatedAt: '2026-12-01T00:00:00.000Z', text: 'Spelet heter Lantern Tide', source: { missionId: 'm1' } },
    { id: 'mem_verified0001', kind: 'lesson', by: 'agent', status: 'active', pinned: false, updatedAt: '2026-12-02T00:00:00.000Z', text: 'Oberoende kontroll godkände sparningen', metadata: { schema: 'nyaninja/verified-experience-memory/v1' }, source: { missionId: 'm1' } },
    { id: 'mem_noise0000001', kind: 'fact', by: 'agent', status: 'active', pinned: false, updatedAt: '2026-12-03T00:00:00.000Z', text: 'Ovidkommande anteckning om bakgrundsfärg i ett annat uppdrag', source: { missionId: 'm0' } },
    { id: 'mem_claim0000001', kind: 'lesson', by: 'agent', status: 'active', pinned: false, updatedAt: '2026-12-04T00:00:00.000Z', text: 'Modellen tror att spelet redan är klart', source: { missionId: 'm0' } }
  ];
  const before = renderProjectMemoryRecords(records, { maxChars: 900 });
  const after = renderProjectMemoryRecords(records, { maxChars: 900, goal: 'Lantern Tide sparning' });
  const fixture = {
    relevant: ['Lantern Tide', 'Oberoende kontroll godkände sparningen'],
    relevantIds: ['mem_owner000001', 'mem_verified0001']
  };
  const beforeQuality = measureContextQuality({
    fixture,
    assembled: { content: before, tokens: estimateTokens(before), chars: before.length, selected: records.map(item => item.id) }
  });
  const afterQuality = measureContextQuality({
    fixture,
    assembled: {
      content: after,
      tokens: estimateTokens(after),
      chars: after.length,
      selected: projectMemorySegments(records).filter(segment => after.includes(segment.id)).map(segment => segment.id)
    }
  });
  assert.equal(afterQuality.relevantRetained, 2);
  assert.ok(afterQuality.tokens <= beforeQuality.tokens);
  assert.ok(afterQuality.qualityPerToken >= beforeQuality.qualityPerToken);
  const reused = compactContextSegments(projectMemorySegments(records), {
    previous: projectMemorySegments(records).map(segment => ({ ...segment, rendered: segment.rendered })),
    changedIds: [],
    goal: 'Lantern Tide',
    maxChars: 900
  });
  assert.equal(reused.reused >= 1, true);
  const lostBefore = fixture.relevant.filter(fact => !before.includes(fact)).length;
  const lostAfter = fixture.relevant.filter(fact => !after.includes(fact)).length;
  const calls = countAvoidedModelCalls({ lostFactsBefore: lostBefore, lostFactsAfter: lostAfter });
  assert.equal(calls.modelCallSitesNeededAfter, 0);
});

test('conversation context reuses an unchanged mission segment', () => {
  const projectId = 'a'.repeat(32);
  const missions = [{
    projectId, missionId: 'mission-old', goal: 'Bygg fyren', state: 'completed',
    updatedAt: '2026-12-01T00:00:00.000Z', lastSeq: 2, lastAgentRun: { status: 'completed' }
  }];
  const missionEvents = [{
    projectId, missionId: 'mission-old',
    events: [
      { projectId, missionId: 'mission-old', seq: 1, type: 'mission.accepted', payload: { goal: 'Bygg fyren' } },
      { projectId, missionId: 'mission-old', seq: 2, type: 'mission.assistant_response', payload: { message: 'Fyren står', status: 'completed' } }
    ]
  }];
  const first = buildProjectMemoryContext({
    projectId, currentMissionId: 'mission-now', missions, missionEvents
  });
  const second = buildProjectMemoryContext({
    projectId, currentMissionId: 'mission-now', missions, missionEvents
  });
  assert.equal(first.content, second.content);
  assert.match(second.content, /Bygg fyren/);
});

test('mission brief still reports receipts after incremental segment reuse', () => {
  const brief = missionBrief(createMissionMemory({ goal: 'Repair the save path' }), [
    { id: 'r1', seq: 1, hash: 'b'.repeat(64), kind: 'tool', name: 'workspace_read', status: 'ok', output: { path: 'src/save.mjs' } }
  ], { step: 2, maxSteps: 10, toolCalls: 1, maxToolCalls: 20, elapsedMs: 1000 });
  const again = missionBrief(createMissionMemory({ goal: 'Repair the save path' }), [
    { id: 'r1', seq: 1, hash: 'b'.repeat(64), kind: 'tool', name: 'workspace_read', status: 'ok', output: { path: 'src/save.mjs' } }
  ], { step: 2, maxSteps: 10, toolCalls: 1, maxToolCalls: 20, elapsedMs: 1000 });
  assert.equal(brief, again);
  assert.match(brief, /workspace_read/);
});

async function measureScale(count) {
  const storage = createMemoryIndexStorage();
  const index = createIncrementalMemoryIndex({ storage });
  const sources = Array.from({ length: count }, (_, i) => source('rec_' + i, 1, 'record ' + i + ' lantern', { seq: i + 1 }));
  const indexStarted = Date.now();
  index.applyChanges(sources, { batchSize: 256 });
  const indexMs = Date.now() - indexStarted;
  const incrementalStarted = Date.now();
  const changed = sources.map((item, i) => i === 0 ? { ...item, revision: 2, digest: digest(99), text: 'record 0 corrected', seq: count + 1 } : { ...item, seq: count + 1 + i });
  const update = index.applyChanges(changed, { batchSize: 256 });
  const incrementalMs = Date.now() - incrementalStarted;
  const recallStarted = Date.now();
  const hits = index.recall({ query: 'lantern', limit: 20 });
  const recallMs = Date.now() - recallStarted;
  const payload = hits.map(entry => entry.text).join('\n');
  const rebuilt = createIncrementalMemoryIndex({ storage: createMemoryIndexStorage() });
  rebuilt.rebuildFromSources(changed.map(item => ({ ...item, fromAuthoritativeRebuild: true })));
  return {
    records: count,
    indexMs,
    incrementalMs,
    reused: update.reused,
    recallMs,
    tokens: estimateTokens(payload),
    hits: hits.length,
    rebuildEquivalent: index.snapshot().digest === rebuilt.snapshot().digest
  };
}

test('benchmark harness records cost, recall latency, tokens and rebuild equivalence at parked scales', async () => {
  const rows = [];
  // 100_000 is intentionally not_run while this work is parked.
  for (const count of [100, 1000]) {
    rows.push(await measureScale(count));
  }
  for (const row of rows) {
    assert.equal(row.rebuildEquivalent, true, 'rebuild mismatch at ' + row.records);
    assert.equal(row.hits > 0, true);
    assert.equal(row.reused >= row.records - 1, true);
  }
  globalThis.__NYANINJA_INCREMENTAL_INDEX_BENCHMARK__ = rows;
});
