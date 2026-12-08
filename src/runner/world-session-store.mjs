import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const ROOM_PREFIX = 'nyaninja:world-room:v1:';
const ROOM_ID = /^[a-f0-9-]{36}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_PLAYERS = 12;
const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const PRESENCE_TTL_MS = 45_000;
const WORLD_SIZE = 10_000;
const clone = value => structuredClone(value);
const digest = value => createHash('sha256').update('nyaninja:world-session:v1:' + value).digest();
const safeName = value => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20) || 'Player'
  : 'Player';

function matchesToken(value, expectedHex) {
  if (typeof value !== 'string' || !TOKEN.test(value) || typeof expectedHex !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actual = digest(value);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function publicState(room, now) {
  const players = Object.values(room.players)
    .filter(player => player.status === 'active' && now - player.lastSeenAt <= PRESENCE_TTL_MS)
    .map(({ playerId, displayName, role, x, y, activityId }) => ({ playerId, displayName, role, x, y, activityId }));
  return {
    schema: 'nyaninja/world-state/v1',
    roomId: room.roomId,
    revision: room.revision,
    status: room.status,
    createdAt: room.createdAt,
    expiresAt: room.expiresAt,
    world: { width: WORLD_SIZE, height: WORLD_SIZE },
    players
  };
}

export function createWorldSessionStore({ storage } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function') throw new Error('WORLD_SESSION_STORAGE_INVALID');

  function read(roomId) {
    if (typeof roomId !== 'string' || !ROOM_ID.test(roomId)) return null;
    return storage.kv.get(ROOM_PREFIX + roomId) ?? null;
  }

  return Object.freeze({
    create({ now = Date.now(), displayName = 'Host' } = {}) {
      if (!Number.isSafeInteger(now) || now < 0) throw new Error('WORLD_SESSION_TIME_INVALID');
      const roomId = randomUUID();
      const inviteCode = randomBytes(32).toString('base64url');
      const playerToken = randomBytes(32).toString('base64url');
      const playerId = randomUUID();
      const room = {
        schema: 'nyaninja/world-room/v1',
        roomId,
        revision: 1,
        status: 'open',
        createdAt: new Date(now).toISOString(),
        expiresAt: now + ROOM_TTL_MS,
        inviteCodeSha256: digest(inviteCode).toString('hex'),
        ownerPlayerId: playerId,
        players: {
          [playerId]: {
            playerId,
            tokenSha256: digest(playerToken).toString('hex'),
            displayName: safeName(displayName),
            role: 'owner',
            status: 'active',
            x: 5000,
            y: 5000,
            activityId: null,
            lastSeenAt: now,
            lastClientSeq: 0
          }
        }
      };
      storage.transactionSync(() => storage.kv.put(ROOM_PREFIX + roomId, room));
      return { roomId, inviteCode, playerToken, playerId, state: publicState(room, now) };
    },

    join({ roomId, inviteCode, displayName = 'Player', now = Date.now() } = {}) {
      if (!Number.isSafeInteger(now) || now < 0 || typeof inviteCode !== 'string' || !TOKEN.test(inviteCode)) {
        return { ok: false, error: 'WORLD_INVITE_INVALID' };
      }
      const playerToken = randomBytes(32).toString('base64url');
      const playerId = randomUUID();
      let result = { ok: false, error: 'WORLD_ROOM_UNAVAILABLE' };
      storage.transactionSync(() => {
        const room = read(roomId);
        if (!room || room.schema !== 'nyaninja/world-room/v1' || room.status !== 'open' || room.expiresAt <= now) return;
        if (!matchesToken(inviteCode, room.inviteCodeSha256)) {
          result = { ok: false, error: 'WORLD_INVITE_INVALID' };
          return;
        }
        const active = Object.values(room.players).filter(player => player.status === 'active' && now - player.lastSeenAt <= PRESENCE_TTL_MS).length;
        if (active >= MAX_PLAYERS) {
          result = { ok: false, error: 'WORLD_ROOM_FULL' };
          return;
        }
        room.players[playerId] = {
          playerId,
          tokenSha256: digest(playerToken).toString('hex'),
          displayName: safeName(displayName),
          role: 'player',
          status: 'active',
          x: 5000,
          y: 5000,
          activityId: null,
          lastSeenAt: now,
          lastClientSeq: 0
        };
        room.revision += 1;
        storage.kv.put(ROOM_PREFIX + roomId, room);
        result = { ok: true, roomId, playerId, playerToken, state: publicState(room, now) };
      });
      return result;
    },

    state({ roomId, playerToken, now = Date.now() } = {}) {
      if (!Number.isSafeInteger(now) || now < 0) return { ok: false, error: 'WORLD_SESSION_TIME_INVALID' };
      let result = { ok: false, error: 'WORLD_PLAYER_UNAUTHORIZED' };
      storage.transactionSync(() => {
        const room = read(roomId);
        if (!room || room.schema !== 'nyaninja/world-room/v1' || room.status !== 'open' || room.expiresAt <= now) {
          result = { ok: false, error: 'WORLD_ROOM_UNAVAILABLE' };
          return;
        }
        const player = Object.values(room.players).find(item => matchesToken(playerToken, item.tokenSha256));
        if (!player || player.status !== 'active') return;
        player.lastSeenAt = now;
        storage.kv.put(ROOM_PREFIX + roomId, room);
        result = { ok: true, state: publicState(room, now) };
      });
      return result;
    },

    act({ roomId, playerToken, clientSeq, action, now = Date.now() } = {}) {
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(clientSeq) || clientSeq < 1 ||
          !action || typeof action !== 'object') return { ok: false, error: 'WORLD_ACTION_INVALID' };
      if (action.type === 'move') {
        if (!Number.isSafeInteger(action.x) || !Number.isSafeInteger(action.y) ||
            action.x < 0 || action.x > WORLD_SIZE || action.y < 0 || action.y > WORLD_SIZE) {
          return { ok: false, error: 'WORLD_POSITION_INVALID' };
        }
      } else if (action.type === 'activity') {
        if (typeof action.activityId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(action.activityId)) {
          return { ok: false, error: 'WORLD_ACTIVITY_INVALID' };
        }
      } else return { ok: false, error: 'WORLD_ACTION_UNSUPPORTED' };

      let result = { ok: false, error: 'WORLD_PLAYER_UNAUTHORIZED' };
      storage.transactionSync(() => {
        const room = read(roomId);
        if (!room || room.schema !== 'nyaninja/world-room/v1' || room.status !== 'open' || room.expiresAt <= now) {
          result = { ok: false, error: 'WORLD_ROOM_UNAVAILABLE' };
          return;
        }
        const player = Object.values(room.players).find(item => matchesToken(playerToken, item.tokenSha256));
        if (!player || player.status !== 'active') return;
        if (clientSeq <= player.lastClientSeq) {
          result = clientSeq === player.lastClientSeq
            ? { ok: true, duplicate: true, state: publicState(room, now) }
            : { ok: false, error: 'WORLD_ACTION_REPLAYED' };
          return;
        }
        if (action.type === 'move') {
          player.x = action.x;
          player.y = action.y;
          player.activityId = null;
        } else player.activityId = action.activityId;
        player.lastClientSeq = clientSeq;
        player.lastSeenAt = now;
        room.revision += 1;
        storage.kv.put(ROOM_PREFIX + roomId, room);
        result = { ok: true, duplicate: false, state: publicState(room, now) };
      });
      return result;
    },

    close({ roomId, playerToken, now = Date.now() } = {}) {
      if (!Number.isSafeInteger(now) || now < 0) return { ok: false, error: 'WORLD_SESSION_TIME_INVALID' };
      let result = { ok: false, error: 'WORLD_PLAYER_UNAUTHORIZED' };
      storage.transactionSync(() => {
        const room = read(roomId);
        if (!room || room.schema !== 'nyaninja/world-room/v1' || room.status !== 'open') {
          result = { ok: false, error: 'WORLD_ROOM_UNAVAILABLE' };
          return;
        }
        const owner = room.players[room.ownerPlayerId];
        if (!owner || !matchesToken(playerToken, owner.tokenSha256)) return;
        room.status = 'closed';
        room.closedAt = new Date(now).toISOString();
        room.revision += 1;
        storage.kv.put(ROOM_PREFIX + roomId, room);
        result = { ok: true, state: publicState(room, now) };
      });
      return result;
    }
  });
}
