/**
 * Deterministic room-and-door topology for exploration-driven action RPGs.
 *
 * Adapted from Neuralwiz/Ninja `src/game-dungeon-graph.mjs` at
 * `74e0d348326542cc99519e1c717c904483ec071c`. This is a topology receipt, not
 * gameplay proof and not a second Game Bible or project registry.
 */
export const DUNGEON_GRAPH_SCHEMA = 'nyaninja/game-dungeon-graph/v1';
const ROOM_KINDS = new Set(['entrance', 'hub', 'combat', 'altar', 'treasure', 'boss', 'secret']);
const EDGE_KINDS = new Set(['corridor', 'bridge', 'locked_gate', 'secret_passage']);
const text = (value, max = 100) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function createDungeonGraph({ seed = 1, landmarks = [], boss = 'Gravväktaren', topology = 'branching_catacomb' } = {}) {
  const mirror = (Number(seed) >>> 0) & 1 ? -1 : 1;
  const names = Array.isArray(landmarks) ? landmarks.filter(item => typeof item === 'string' && item.trim()).slice(0, 4) : [];
  const room = (id, kind, label, x, z, width, depth, encounterId = null) => ({
    id, kind, label: text(label, 100), x: x * mirror, z, width, depth, ...(encounterId ? { encounterId } : {})
  });
  const rooms = [
    room('entrance', 'entrance', 'Den förseglade ingången', 0, 0.72, 0.28, 0.18),
    room('nexus', 'hub', 'Benvalvets korsning', 0, 0.30, 0.25, 0.19),
    room('chapel', 'altar', names[0] || 'Askaltaret', -0.48, -0.02, 0.27, 0.22, 'encounter_chapel'),
    room('ossuary', 'combat', names[1] || 'Benhålan', 0.48, -0.02, 0.27, 0.22, 'encounter_ossuary'),
    room('treasury', 'treasure', names[2] || 'Den glömda skattkammaren', 0.48, 0.43, 0.22, 0.17),
    room('boss', 'boss', text(boss, 100) || 'Gravväktaren', 0, -0.60, 0.36, 0.27, 'encounter_boss')
  ];
  const edges = [
    { id: 'entry-nexus', from: 'entrance', to: 'nexus', kind: 'corridor', width: 3.4, initialState: 'open' },
    { id: 'nexus-chapel', from: 'nexus', to: 'chapel', kind: 'corridor', width: 3.2, initialState: 'open' },
    { id: 'nexus-ossuary', from: 'nexus', to: 'ossuary', kind: 'corridor', width: 3.2, initialState: 'open' },
    { id: 'ossuary-treasury', from: 'ossuary', to: 'treasury', kind: 'secret_passage', width: 2.8, initialState: 'closed' },
    { id: 'chapel-boss', from: 'chapel', to: 'boss', kind: 'locked_gate', width: 4, initialState: 'locked', requiresKey: 'ash_seal' }
  ];
  return {
    schema: DUNGEON_GRAPH_SCHEMA,
    topology: text(topology, 60) || 'branching_catacomb',
    startRoomId: 'entrance',
    bossRoomId: 'boss',
    rooms,
    edges,
    keys: [{ id: 'ash_seal', roomId: 'chapel', label: 'Sigillet från Askaltaret' }]
  };
}

export function validateDungeonGraph(value) {
  const errors = [];
  if (!value || typeof value !== 'object' || value.schema !== DUNGEON_GRAPH_SCHEMA) {
    return { valid: false, errors: ['DUNGEON_SCHEMA_INVALID'] };
  }
  const rooms = Array.isArray(value.rooms) ? value.rooms : [];
  const edges = Array.isArray(value.edges) ? value.edges : [];
  if (rooms.length < 4 || rooms.length > 12 || edges.length < rooms.length - 1 || edges.length > 24) errors.push('DUNGEON_SIZE_INVALID');
  const ids = new Set();
  for (const room of rooms) {
    if (!room || typeof room.id !== 'string' || !/^[a-z0-9_-]{1,48}$/i.test(room.id) || ids.has(room.id) ||
        !ROOM_KINDS.has(room.kind) || !Number.isFinite(room.x) || !Number.isFinite(room.z) || Math.abs(room.x) > 0.9 || Math.abs(room.z) > 0.9 ||
        !Number.isFinite(room.width) || room.width < 0.08 || room.width > 0.6 || !Number.isFinite(room.depth) || room.depth < 0.08 || room.depth > 0.6 ||
        typeof room.label !== 'string' || !room.label.trim()) errors.push('DUNGEON_ROOM_INVALID');
    else ids.add(room.id);
  }
  if (!ids.has(value.startRoomId) || !ids.has(value.bossRoomId)) errors.push('DUNGEON_ANCHOR_INVALID');
  const adjacency = new Map([...ids].map(id => [id, []]));
  const edgeIds = new Set();
  for (const edge of edges) {
    if (!edge || typeof edge.id !== 'string' || edgeIds.has(edge.id) || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to ||
        !EDGE_KINDS.has(edge.kind) || !Number.isFinite(edge.width) || edge.width < 1.5 || edge.width > 8 ||
        !['open', 'closed', 'locked'].includes(edge.initialState) ||
        (edge.initialState === 'locked' && (typeof edge.requiresKey !== 'string' || !edge.requiresKey))) {
      errors.push('DUNGEON_EDGE_INVALID');
    } else {
      edgeIds.add(edge.id);
      adjacency.get(edge.from).push(edge.to);
      adjacency.get(edge.to).push(edge.from);
    }
  }
  if (ids.has(value.startRoomId)) {
    const seen = new Set([value.startRoomId]);
    const queue = [value.startRoomId];
    while (queue.length) {
      for (const id of adjacency.get(queue.shift()) || []) if (!seen.has(id)) { seen.add(id); queue.push(id); }
    }
    if (seen.size !== ids.size) errors.push('DUNGEON_DISCONNECTED');
  }
  const keys = Array.isArray(value.keys) ? value.keys : [];
  const keyIds = new Set();
  const keysByRoom = new Map();
  for (const key of keys) {
    if (!key || typeof key.id !== 'string' || keyIds.has(key.id) || !ids.has(key.roomId) || typeof key.label !== 'string') errors.push('DUNGEON_KEY_INVALID');
    else {
      keyIds.add(key.id);
      const held = keysByRoom.get(key.roomId) ?? [];
      held.push(key.id);
      keysByRoom.set(key.roomId, held);
    }
  }
  for (const edge of edges) if (edge?.requiresKey && !keyIds.has(edge.requiresKey)) errors.push('DUNGEON_KEY_MISSING');
  if (ids.has(value.startRoomId) && !errors.includes('DUNGEON_DISCONNECTED')) {
    const unlocked = new Map([...ids].map(id => [id, []]));
    for (const edge of edges) {
      if (!edgeIds.has(edge?.id) || !ids.has(edge.from) || !ids.has(edge.to)) continue;
      unlocked.get(edge.from).push(edge);
      unlocked.get(edge.to).push({ ...edge, from: edge.to, to: edge.from });
    }
    const reachable = new Set([value.startRoomId]);
    const heldKeys = new Set();
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const roomId of [...reachable]) {
        for (const keyId of keysByRoom.get(roomId) ?? []) {
          if (!heldKeys.has(keyId)) { heldKeys.add(keyId); progressed = true; }
        }
      }
      for (const roomId of [...reachable]) {
        for (const edge of unlocked.get(roomId) ?? []) {
          if (reachable.has(edge.to)) continue;
          if (edge.initialState === 'locked' && !heldKeys.has(edge.requiresKey)) continue;
          reachable.add(edge.to);
          progressed = true;
        }
      }
    }
    if (reachable.size !== ids.size) errors.push('DUNGEON_KEY_INACCESSIBLE');
  }
  return { valid: errors.length === 0, errors: [...new Set(errors)] };
}

export function inspectDungeonTopology(raw) {
  if (raw == null || raw === '') {
    return {
      status: 'not_run',
      reason: 'DUNGEON_GRAPH_ABSENT',
      caveat: 'A missing dungeon graph is not a failed game. Topology stays not_run until a graph is present and checked.'
    };
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); }
    catch { return { status: 'failed', reason: 'DUNGEON_GRAPH_INVALID_JSON', errors: ['DUNGEON_GRAPH_INVALID_JSON'] }; }
  }
  const result = validateDungeonGraph(parsed);
  return {
    status: result.valid ? 'topology_valid' : 'failed',
    reason: result.valid ? null : result.errors[0],
    errors: result.errors,
    roomCount: Array.isArray(parsed?.rooms) ? parsed.rooms.length : 0,
    startRoomId: typeof parsed?.startRoomId === 'string' ? parsed.startRoomId : null,
    bossRoomId: typeof parsed?.bossRoomId === 'string' ? parsed.bossRoomId : null,
    caveat: 'A valid dungeon graph proves room, gate and key topology only. It does not prove movement, combat, loot or a boss fight.'
  };
}
