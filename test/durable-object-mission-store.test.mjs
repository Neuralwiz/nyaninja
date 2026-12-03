import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectMissionStore } from '../src/core/durable-object-mission-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    list({ prefix = '' } = {}) {
      return new Map([...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)]));
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}
const command = (overrides = {}) => ({
  projectId: 'project-1', missionId: 'mission-1', type: 'mission.accepted',
  actor: { kind: 'operator', id: 'commander' }, correlationId: 'correlation-1',
  idempotencyKey: 'accept-1', payload: { goal: 'Research and build a product' }, ...overrides
});

test('mission creation atomically appends the accepted event and projection', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  const result = await store.append(command());
  assert.equal(result.created, true);
  assert.equal(result.event.seq, 1);
  assert.equal(result.event.expectedVersion, 0);
  assert.equal(result.mission.state, 'accepted');
  assert.equal(result.mission.version, 1);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 1);
});

test('same idempotency key and same command returns the original event without a second append', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  const first = await store.append(command());
  const duplicate = await store.append(command());
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.event.eventId, first.event.eventId);
  assert.equal(duplicate.mission.version, 1);
  assert.equal((await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' })).length, 1);
});

test('reusing an idempotency key for different intent is rejected', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await assert.rejects(() => store.append(command({ payload: { goal: 'Different goal' } })), /MISSION_IDEMPOTENCY_CONFLICT/);
});

test('mission event sequence and expected version are allocated atomically', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  const message = await store.append(command({
    type: 'mission.message_received', idempotencyKey: 'message-1',
    payload: { message: 'Please include accessibility' }
  }));
  assert.equal(message.event.seq, 2);
  assert.equal(message.event.expectedVersion, 1);
  assert.equal(message.mission.version, 2);
  assert.equal(message.mission.messageCount, 1);
  assert.equal(message.mission.state, 'accepted');
});

test('unknown missions and cross-project reads never leak mission data', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  assert.equal(await store.getMission({ projectId: 'project-2', missionId: 'mission-1' }), null);
  assert.deepEqual(await store.listEvents({ projectId: 'project-2', missionId: 'mission-1' }), []);
});

test('reducer failure rolls back the event, projection and idempotency write together', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  await store.append(command());
  await assert.rejects(() => store.append(command({
    type: 'mission.completed', idempotencyKey: 'illegal-complete', payload: {}
  })), /MISSION_TRANSITION_DENIED/);
  const events = await store.listEvents({ projectId: 'project-1', missionId: 'mission-1' });
  assert.equal(events.length, 1);
  assert.equal((await store.getMission({ projectId: 'project-1', missionId: 'mission-1' })).version, 1);
});

test('malformed commands and missing idempotency keys fail closed', async () => {
  const store = createDurableObjectMissionStore({ storage: fakeStorage() });
  assert.throws(() => createDurableObjectMissionStore({ storage: {} }), /MISSION_DURABLE_OBJECT_STORAGE_INVALID/);
  await assert.rejects(() => store.append(command({ idempotencyKey: '' })), /MISSION_IDEMPOTENCY_REQUIRED/);
  await assert.rejects(() => store.append(command({ type: 'mission.completed' })), /MISSION_MUST_START_WITH_ACCEPTED/);
});
