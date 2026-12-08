import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldSessionStore } from '../src/runner/world-session-store.mjs';

function memoryStorage() {
  const values = new Map();
  return {
    kv: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, structuredClone(value))
    },
    transactionSync: operation => operation()
  };
}

test('world session is server-authoritative, invite-only and syncs bounded player state', () => {
  const store = createWorldSessionStore({ storage: memoryStorage() });
  const host = store.create({ now: 1_000, displayName: 'Host <script>' });
  assert.equal(host.state.players[0].displayName, 'Host script');
  assert.equal(host.state.players[0].role, 'owner');
  const guest = store.join({ roomId: host.roomId, inviteCode: host.inviteCode, displayName: 'Guest', now: 2_000 });
  assert.equal(guest.ok, true);
  assert.equal(guest.state.players.length, 2);
  const moved = store.act({
    roomId: host.roomId, playerToken: guest.playerToken, clientSeq: 1,
    action: { type: 'move', x: 6400, y: 3100 }, now: 3_000
  });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.state.players.find(player => player.playerId === guest.playerId && player.role === 'player') && {
    x: moved.state.players.find(player => player.playerId === guest.playerId).x,
    y: moved.state.players.find(player => player.playerId === guest.playerId).y
  }, { x: 6400, y: 3100 });
  assert.equal(store.state({ roomId: host.roomId, playerToken: host.playerToken, now: 4_000 }).state.players.length, 2);
});

test('world session rejects invalid invitations, forged actions, replay and out-of-bounds movement', () => {
  const store = createWorldSessionStore({ storage: memoryStorage() });
  const host = store.create({ now: 1_000 });
  assert.equal(store.join({ roomId: host.roomId, inviteCode: 'wrong', now: 2_000 }).error, 'WORLD_INVITE_INVALID');
  assert.equal(store.act({ roomId: host.roomId, playerToken: 'x'.repeat(43), clientSeq: 1, action: { type: 'move', x: 2, y: 2 }, now: 2_000 }).error, 'WORLD_PLAYER_UNAUTHORIZED');
  assert.equal(store.act({ roomId: host.roomId, playerToken: host.playerToken, clientSeq: 1, action: { type: 'move', x: 10_001, y: 2 }, now: 2_000 }).error, 'WORLD_POSITION_INVALID');
  assert.equal(store.act({ roomId: host.roomId, playerToken: host.playerToken, clientSeq: 1, action: { type: 'move', x: 2, y: 2 }, now: 2_000 }).ok, true);
  assert.equal(store.act({ roomId: host.roomId, playerToken: host.playerToken, clientSeq: 1, action: { type: 'move', x: 3, y: 3 }, now: 3_000 }).error, 'WORLD_ACTION_SEQUENCE_CONFLICT');
  assert.equal(store.act({ roomId: host.roomId, playerToken: host.playerToken, clientSeq: 1, action: { type: 'move', x: 2, y: 2 }, now: 3_000 }).duplicate, true);
  assert.equal(store.act({ roomId: host.roomId, playerToken: host.playerToken, clientSeq: 0, action: { type: 'move', x: 3, y: 3 }, now: 3_000 }).error, 'WORLD_ACTION_INVALID');
});

test('world session expires, enforces capacity, and only its owner can close it', () => {
  const store = createWorldSessionStore({ storage: memoryStorage() });
  const host = store.create({ now: 0 });
  const guest = store.join({ roomId: host.roomId, inviteCode: host.inviteCode, now: 1 });
  assert.equal(store.close({ roomId: host.roomId, playerToken: guest.playerToken, now: 2 }).error, 'WORLD_PLAYER_UNAUTHORIZED');
  assert.equal(store.close({ roomId: host.roomId, playerToken: host.playerToken, now: 2 }).ok, true);
  assert.equal(store.state({ roomId: host.roomId, playerToken: host.playerToken, now: 3 }).error, 'WORLD_ROOM_UNAVAILABLE');
  const expired = store.create({ now: 0 });
  assert.equal(store.join({ roomId: expired.roomId, inviteCode: expired.inviteCode, now: 24 * 60 * 60 * 1000 }).error, 'WORLD_ROOM_UNAVAILABLE');
});

test('world session supports shared placement with ownership and sequence integrity', () => {
  const store = createWorldSessionStore({ storage: memoryStorage() });
  const host = store.create({ now: 1_000 });
  const guest = store.join({ roomId: host.roomId, inviteCode: host.inviteCode, now: 2_000 });
  const placed = store.act({
    roomId: host.roomId, playerToken: guest.playerToken, clientSeq: 1,
    action: { type: 'place', assetId: 'lantern_blue', x: 1_130, y: 2_120 }, now: 3_000
  });
  assert.equal(placed.ok, true);
  assert.deepEqual(placed.state.objects[0], {
    objectId: placed.state.objects[0].objectId,
    assetId: 'lantern_blue',
    x: 1_250,
    y: 2_000,
    createdBy: guest.playerId
  });
  assert.equal(store.act({
    roomId: host.roomId, playerToken: guest.playerToken, clientSeq: 1,
    action: { type: 'place', assetId: 'lantern_blue', x: 1_130, y: 2_120 }, now: 4_000
  }).duplicate, true);
  assert.equal(store.act({
    roomId: host.roomId, playerToken: guest.playerToken, clientSeq: 2,
    action: { type: 'remove', objectId: placed.state.objects[0].objectId }, now: 5_000
  }).ok, true);
  assert.equal(store.state({ roomId: host.roomId, playerToken: host.playerToken, now: 6_000 }).state.objects.length, 0);
});

test('world session enforces room capacity and object ownership', () => {
  const store = createWorldSessionStore({ storage: memoryStorage() });
  const host = store.create({ now: 1_000 });
  const guests = [];
  for (let index = 0; index < 11; index += 1) {
    const guest = store.join({ roomId: host.roomId, inviteCode: host.inviteCode, displayName: 'Guest', now: 1_000 + index });
    assert.equal(guest.ok, true);
    guests.push(guest);
  }
  assert.equal(store.join({ roomId: host.roomId, inviteCode: host.inviteCode, now: 2_000 }).error, 'WORLD_ROOM_FULL');
  const ownerObject = store.act({
    roomId: host.roomId, playerToken: host.playerToken, clientSeq: 1,
    action: { type: 'place', assetId: 'garden_tree', x: 5_000, y: 5_000 }, now: 3_000
  }).state.objects[0];
  assert.equal(store.act({
    roomId: host.roomId, playerToken: guests[0].playerToken, clientSeq: 1,
    action: { type: 'remove', objectId: ownerObject.objectId }, now: 4_000
  }).error, 'WORLD_OBJECT_FORBIDDEN');
  assert.equal(store.act({
    roomId: host.roomId, playerToken: host.playerToken, clientSeq: 2,
    action: { type: 'remove', objectId: ownerObject.objectId }, now: 5_000
  }).ok, true);
});
