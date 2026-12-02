import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const load = async name => JSON.parse(await readFile(new URL('../schemas/' + name, import.meta.url), 'utf8'));

test('Product Twin schema is versioned and requires explicit intent and acceptance context', async () => {
  const schema = await load('product-twin.schema.json');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.schema.const, 'nyaninja/product-twin/v1');
  for (const key of ['intent', 'users', 'journeys', 'constraints', 'qualityTargets', 'assumptions']) {
    assert.ok(schema.required.includes(key), 'missing required Product Twin field: ' + key);
  }
  assert.ok(schema.$defs.journey.required.includes('acceptance'));
});

test('Evidence schema preserves unknown and not-run as distinct non-success states', async () => {
  const schema = await load('evidence-record.schema.json');
  assert.equal(schema.properties.schema.const, 'nyaninja/evidence-record/v1');
  assert.deepEqual(schema.properties.status.enum, ['not_run', 'passed', 'failed', 'inconclusive', 'unknown']);
  assert.ok(schema.required.includes('producer'));
  assert.ok(schema.required.includes('subject'));
  assert.ok(schema.required.includes('environment'));
  assert.ok(schema.required.includes('integrity'));
});

test('Evidence records bind claims to a revision and a producer', async () => {
  const schema = await load('evidence-record.schema.json');
  assert.ok(schema.properties.subject.required.includes('revision'));
  assert.ok(schema.properties.producer.required.includes('capability'));
  assert.ok(schema.properties.producer.required.includes('version'));
  assert.equal(schema.properties.integrity.properties.algorithm.const, 'sha256');
});

test('Mission event schema defines explicit event and optimistic concurrency fields', async () => {
  const schema = await load('mission-event.schema.json');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.ok(schema.required.includes('seq'));
  assert.ok(schema.required.includes('expectedVersion'));
  assert.ok(schema.properties.type.enum.includes('mission.input_satisfied'));
});

test('Mission event schema requires actor, correlation and idempotency provenance', async () => {
  const schema = await load('mission-event.schema.json');
  assert.equal(schema.properties.schema.const, 'nyaninja/mission-event/v1');
  for (const key of ['eventId', 'actor', 'correlationId', 'causationId', 'idempotencyKey']) {
    assert.ok(schema.required.includes(key), 'missing event provenance field: ' + key);
  }
  assert.deepEqual(schema.properties.actor.properties.kind.enum, ['owner', 'operator', 'capability', 'system']);
});
