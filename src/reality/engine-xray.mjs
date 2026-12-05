import { createHash } from 'node:crypto';

export const ENGINE_XRAY_CAPABILITY_SCHEMA = 'nyaninja/engine-xray-capabilities/v1';
export const ENGINE_XRAY_SNAPSHOT_SCHEMA = 'nyaninja/engine-xray-snapshot/v1';
export const ENGINE_XRAY_OVERLAY_SCHEMA = 'nyaninja/engine-xray-overlay/v1';
const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const finite = Number.isFinite;
const vector3 = value => value && [value.x, value.y, value.z].every(finite);
const cloneVector = value => ({ x: value.x, y: value.y, z: value.z });

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function normalizeQuaternion(value = { x: 0, y: 0, z: 0, w: 1 }) {
  if (!value || ![value.x, value.y, value.z, value.w].every(finite)) {
    throw new Error('ENGINE_XRAY_ROTATION_INVALID');
  }
  const length = Math.hypot(value.x, value.y, value.z, value.w);
  if (length < 0.999 || length > 1.001) throw new Error('ENGINE_XRAY_ROTATION_NOT_NORMALIZED');
  return { x: value.x, y: value.y, z: value.z, w: value.w };
}

function normalizeCollider(collider) {
  if (!collider) return null;
  if (!['aabb', 'box', 'sphere', 'capsule', 'mesh'].includes(collider.shape)) {
    throw new Error('ENGINE_XRAY_COLLIDER_SHAPE_INVALID');
  }
  const normalized = { shape: collider.shape };
  if (collider.shape === 'aabb' || collider.shape === 'box') {
    if (!vector3(collider.halfExtents) ||
        [collider.halfExtents.x, collider.halfExtents.y, collider.halfExtents.z].some(value => value <= 0)) {
      throw new Error('ENGINE_XRAY_COLLIDER_EXTENTS_INVALID');
    }
    normalized.halfExtents = cloneVector(collider.halfExtents);
  }
  if (collider.shape === 'sphere' || collider.shape === 'capsule') {
    if (!finite(collider.radius) || collider.radius <= 0) throw new Error('ENGINE_XRAY_COLLIDER_RADIUS_INVALID');
    normalized.radius = collider.radius;
  }
  if (collider.shape === 'capsule') {
    if (!finite(collider.height) || collider.height <= 0) throw new Error('ENGINE_XRAY_COLLIDER_HEIGHT_INVALID');
    normalized.height = collider.height;
  }
  if (collider.shape === 'mesh') {
    if (!digestPattern.test(collider.meshDigest ?? '')) throw new Error('ENGINE_XRAY_MESH_DIGEST_INVALID');
    normalized.meshDigest = collider.meshDigest;
  }
  if (collider.offset != null) {
    if (!vector3(collider.offset)) throw new Error('ENGINE_XRAY_COLLIDER_OFFSET_INVALID');
    normalized.offset = cloneVector(collider.offset);
  }
  return normalized;
}

export function createEngineXrayCapabilities({
  adapterId, engine, engineVersion,
  authoritativeStateRead, deterministic, readOnly,
  supportsColliders, supportsCollisionEvents,
  supportsRaycasts, supportsVelocityVectors, supportsDepth
} = {}) {
  if (typeof adapterId !== 'string' || !adapterId.trim() || adapterId.length > 120 ||
      typeof engine !== 'string' || !engine.trim() || engine.length > 80 ||
      typeof engineVersion !== 'string' || !engineVersion.trim() || engineVersion.length > 80 ||
      authoritativeStateRead !== true || deterministic !== true || readOnly !== true ||
      ![supportsColliders, supportsCollisionEvents, supportsRaycasts,
        supportsVelocityVectors, supportsDepth].every(value => typeof value === 'boolean')) {
    throw new Error('ENGINE_XRAY_CAPABILITIES_INVALID');
  }
  return Object.freeze({
    schema: ENGINE_XRAY_CAPABILITY_SCHEMA,
    adapterId, engine, engineVersion,
    authoritativeStateRead: true, deterministic: true, readOnly: true,
    supportsColliders, supportsCollisionEvents,
    supportsRaycasts, supportsVelocityVectors, supportsDepth,
    trust: 'adapter_declared_requires_runtime_probe'
  });
}

function normalizeCollision(event, tick) {
  if (!event || !Number.isSafeInteger(event.seq) || event.seq < 1 ||
      event.tick !== tick || !Number.isFinite(event.timestampMs) ||
      typeof event.entityA !== 'string' || !event.entityA.trim() ||
      typeof event.entityB !== 'string' || !event.entityB.trim() ||
      !['begin', 'stay', 'end'].includes(event.phase) ||
      !vector3(event.normal) || !finite(event.penetration) || event.penetration < 0 ||
      !finite(event.impulse) || event.impulse < 0) {
    throw new Error('ENGINE_XRAY_COLLISION_EVENT_INVALID');
  }
  return Object.freeze({
    seq: event.seq, tick, timestampMs: event.timestampMs,
    entityA: event.entityA, entityB: event.entityB, phase: event.phase,
    normal: cloneVector(event.normal), penetration: event.penetration, impulse: event.impulse
  });
}

function normalizeRay(ray) {
  if (!ray || typeof ray.id !== 'string' || !ray.id.trim() ||
      !vector3(ray.origin) || !vector3(ray.direction) ||
      !finite(ray.maxDistance) || ray.maxDistance <= 0 ||
      typeof ray.hit !== 'boolean') throw new Error('ENGINE_XRAY_RAY_INVALID');
  const directionLength = Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z);
  if (directionLength < 0.999 || directionLength > 1.001) throw new Error('ENGINE_XRAY_RAY_DIRECTION_INVALID');
  if (ray.hit) {
    if (typeof ray.entityId !== 'string' || !ray.entityId.trim() ||
        !finite(ray.distance) || ray.distance < 0 || ray.distance > ray.maxDistance ||
        !vector3(ray.point) || !vector3(ray.normal)) throw new Error('ENGINE_XRAY_RAY_HIT_INVALID');
  } else if (ray.entityId != null || ray.distance != null || ray.point != null || ray.normal != null) {
    throw new Error('ENGINE_XRAY_RAY_MISS_INVALID');
  }
  return Object.freeze({
    id: ray.id, origin: cloneVector(ray.origin), direction: cloneVector(ray.direction),
    maxDistance: ray.maxDistance, hit: ray.hit,
    entityId: ray.entityId ?? null, distance: ray.distance ?? null,
    point: ray.point ? cloneVector(ray.point) : null,
    normal: ray.normal ? cloneVector(ray.normal) : null
  });
}

/** Normalize one authoritative engine snapshot. No pixel or model inference is performed. */
export function createEngineXraySnapshot({
  capabilities, tick, timestampMs, worldDigest,
  entities = [], collisionEvents = [], rays = []
} = {}) {
  if (!capabilities || capabilities.schema !== ENGINE_XRAY_CAPABILITY_SCHEMA ||
      capabilities.authoritativeStateRead !== true || capabilities.deterministic !== true ||
      capabilities.readOnly !== true ||
      !Number.isSafeInteger(tick) || tick < 0 || !finite(timestampMs) || timestampMs < 0 ||
      !digestPattern.test(worldDigest ?? '') ||
      !Array.isArray(entities) || entities.length > 10_000 ||
      !Array.isArray(collisionEvents) || collisionEvents.length > 20_000 ||
      !Array.isArray(rays) || rays.length > 10_000 ||
      (entities.length && !capabilities.supportsColliders && entities.some(entity => entity.collider)) ||
      (collisionEvents.length && !capabilities.supportsCollisionEvents) ||
      (rays.length && !capabilities.supportsRaycasts)) {
    throw new Error('ENGINE_XRAY_SNAPSHOT_INPUT_INVALID');
  }

  const ids = new Set();
  const normalizedEntities = entities.map(entity => {
    if (!entity || typeof entity.id !== 'string' || !entity.id.trim() || entity.id.length > 160 ||
        ids.has(entity.id) || !['player', 'enemy', 'obstacle', 'projectile', 'trigger', 'other'].includes(entity.kind) ||
        !vector3(entity.position) || !vector3(entity.scale) ||
        [entity.scale.x, entity.scale.y, entity.scale.z].some(value => value <= 0) ||
        (entity.velocity != null && !vector3(entity.velocity)) ||
        (entity.zDepth != null && !finite(entity.zDepth))) {
      throw new Error('ENGINE_XRAY_ENTITY_INVALID');
    }
    ids.add(entity.id);
    const velocity = entity.velocity ? cloneVector(entity.velocity) : null;
    if (velocity && !capabilities.supportsVelocityVectors &&
        (velocity.x !== 0 || velocity.y !== 0 || velocity.z !== 0)) {
      throw new Error('ENGINE_XRAY_VELOCITY_CAPABILITY_MISMATCH');
    }
    if (entity.zDepth != null && !capabilities.supportsDepth) {
      throw new Error('ENGINE_XRAY_DEPTH_CAPABILITY_MISMATCH');
    }
    return Object.freeze({
      id: entity.id, kind: entity.kind,
      position: cloneVector(entity.position),
      rotation: normalizeQuaternion(entity.rotation),
      scale: cloneVector(entity.scale),
      velocity,
      zDepth: entity.zDepth ?? null,
      collider: normalizeCollider(entity.collider)
    });
  }).sort((a, b) => a.id.localeCompare(b.id));

  const normalizedCollisions = collisionEvents.map(event => normalizeCollision(event, tick))
    .sort((a, b) => a.seq - b.seq);
  if (normalizedCollisions.some((event, index) => index > 0 && event.seq <= normalizedCollisions[index - 1].seq)) {
    throw new Error('ENGINE_XRAY_COLLISION_SEQUENCE_INVALID');
  }
  for (const event of normalizedCollisions) {
    if (!ids.has(event.entityA) || !ids.has(event.entityB)) throw new Error('ENGINE_XRAY_COLLISION_ENTITY_UNKNOWN');
  }

  const normalizedRays = rays.map(normalizeRay).sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(normalizedRays.map(ray => ray.id)).size !== normalizedRays.length) {
    throw new Error('ENGINE_XRAY_RAY_ID_DUPLICATE');
  }
  for (const ray of normalizedRays) if (ray.hit && !ids.has(ray.entityId)) {
    throw new Error('ENGINE_XRAY_RAY_ENTITY_UNKNOWN');
  }

  const body = {
    schema: ENGINE_XRAY_SNAPSHOT_SCHEMA,
    mode: 'engine_truth',
    authority: 'engine_authoritative',
    capabilities,
    tick, timestampMs, worldDigest,
    entities: normalizedEntities,
    collisionEvents: normalizedCollisions,
    rays: normalizedRays
  };
  return Object.freeze({ ...body, snapshotSha256: sha256(canonical(body)) });
}

export function verifyEngineXraySnapshot(snapshot) {
  try {
    if (!snapshot || snapshot.schema !== ENGINE_XRAY_SNAPSHOT_SCHEMA ||
        snapshot.mode !== 'engine_truth' || snapshot.authority !== 'engine_authoritative' ||
        !digestPattern.test(snapshot.snapshotSha256 ?? '')) return false;
    const { snapshotSha256, ...body } = snapshot;
    return sha256(canonical(body)) === snapshotSha256;
  } catch {
    return false;
  }
}

/** Build renderable primitives directly from engine state, never from image segmentation. */
export function createEngineXrayOverlay(snapshot, {
  showColliders = true, showVelocityVectors = true,
  showDepth = true, velocityScale = 1
} = {}) {
  if (!verifyEngineXraySnapshot(snapshot) ||
      ![showColliders, showVelocityVectors, showDepth].every(value => typeof value === 'boolean') ||
      !finite(velocityScale) || velocityScale <= 0 || velocityScale > 100) {
    throw new Error('ENGINE_XRAY_OVERLAY_INPUT_INVALID');
  }
  const primitives = [];
  for (const entity of snapshot.entities) {
    if (showColliders && entity.collider) primitives.push({
      type: 'collider-wireframe', entityId: entity.id,
      shape: entity.collider.shape, position: entity.position,
      rotation: entity.rotation, scale: entity.scale, geometry: entity.collider
    });
    if (showVelocityVectors && entity.velocity &&
        (entity.velocity.x !== 0 || entity.velocity.y !== 0 || entity.velocity.z !== 0)) {
      primitives.push({
        type: 'velocity-vector', entityId: entity.id,
        from: entity.position,
        to: {
          x: entity.position.x + entity.velocity.x * velocityScale,
          y: entity.position.y + entity.velocity.y * velocityScale,
          z: entity.position.z + entity.velocity.z * velocityScale
        }
      });
    }
    if (showDepth && entity.zDepth != null) primitives.push({
      type: 'depth-marker', entityId: entity.id,
      position: entity.position, zDepth: entity.zDepth
    });
  }
  for (const event of snapshot.collisionEvents) {
    const entity = snapshot.entities.find(item => item.id === event.entityA);
    primitives.push({
      type: 'collision-normal', eventSeq: event.seq,
      entityA: event.entityA, entityB: event.entityB,
      origin: entity?.position ?? null, normal: event.normal,
      penetration: event.penetration, impulse: event.impulse, phase: event.phase
    });
  }
  for (const ray of snapshot.rays) primitives.push({
    type: 'raycast', rayId: ray.id,
    from: ray.origin,
    to: ray.hit ? ray.point : {
      x: ray.origin.x + ray.direction.x * ray.maxDistance,
      y: ray.origin.y + ray.direction.y * ray.maxDistance,
      z: ray.origin.z + ray.direction.z * ray.maxDistance
    },
    hit: ray.hit, entityId: ray.entityId, normal: ray.normal, distance: ray.distance
  });

  const body = {
    schema: ENGINE_XRAY_OVERLAY_SCHEMA,
    tick: snapshot.tick, timestampMs: snapshot.timestampMs,
    sourceSnapshotSha256: snapshot.snapshotSha256,
    primitives
  };
  return Object.freeze({ ...body, overlaySha256: sha256(canonical(body)) });
}
