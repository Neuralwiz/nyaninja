import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEngineXrayCapabilities, createEngineXraySnapshot,
  createEngineXrayOverlay, verifyEngineXraySnapshot
} from '../src/reality/engine-xray.mjs';

const digest = value => value.repeat(64);
const vector = (x, y, z) => ({ x, y, z });
const capabilities = () => createEngineXrayCapabilities({
  adapterId: 'rapier-readonly-v1', engine: 'Rapier', engineVersion: '0.19',
  authoritativeStateRead: true, deterministic: true, readOnly: true,
  supportsColliders: true, supportsCollisionEvents: true,
  supportsRaycasts: true, supportsVelocityVectors: true, supportsDepth: true
});

function snapshot() {
  return createEngineXraySnapshot({
    capabilities: capabilities(), tick: 42, timestampMs: 700,
    worldDigest: digest('a'),
    entities: [
      {
        id: 'player-1', kind: 'player',
        position: vector(1, 2, 0), velocity: vector(2, 0, 0),
        scale: vector(1, 1, 1), zDepth: 0,
        collider: { shape: 'capsule', radius: 0.4, height: 1.8 }
      },
      {
        id: 'wall-1', kind: 'obstacle',
        position: vector(3, 2, 0), velocity: vector(0, 0, 0),
        scale: vector(1, 1, 1), zDepth: -0.1,
        collider: { shape: 'aabb', halfExtents: vector(0.5, 1, 1) }
      }
    ],
    collisionEvents: [{
      seq: 9, tick: 42, timestampMs: 700,
      entityA: 'player-1', entityB: 'wall-1', phase: 'stay',
      normal: vector(-1, 0, 0), penetration: 0.12, impulse: 3.5
    }],
    rays: [{
      id: 'player-forward', origin: vector(1, 2, 0),
      direction: vector(1, 0, 0), maxDistance: 5,
      hit: true, entityId: 'wall-1', distance: 1.5,
      point: vector(2.5, 2, 0), normal: vector(-1, 0, 0)
    }]
  });
}

test('Engine-Truth snapshot preserves exact colliders, vectors, depth, collisions and raycasts', () => {
  const result = snapshot();
  assert.equal(result.mode, 'engine_truth');
  assert.equal(result.authority, 'engine_authoritative');
  assert.equal(result.entities.length, 2);
  assert.equal(result.entities[0].id, 'player-1');
  assert.equal(result.entities[0].collider.shape, 'capsule');
  assert.equal(result.entities[1].collider.shape, 'aabb');
  assert.equal(result.collisionEvents[0].entityB, 'wall-1');
  assert.equal(result.rays[0].entityId, 'wall-1');
  assert.equal(verifyEngineXraySnapshot(result), true);
});

test('Engine-Truth overlay emits collider wireframes and vectors from the exact source snapshot', () => {
  const source = snapshot();
  const overlay = createEngineXrayOverlay(source, { velocityScale: 0.5 });
  assert.equal(overlay.sourceSnapshotSha256, source.snapshotSha256);
  assert.ok(overlay.primitives.some(item => item.type === 'collider-wireframe' && item.entityId === 'player-1'));
  const velocity = overlay.primitives.find(item => item.type === 'velocity-vector');
  assert.deepEqual(velocity.from, vector(1, 2, 0));
  assert.deepEqual(velocity.to, vector(2, 2, 0));
  assert.ok(overlay.primitives.some(item => item.type === 'collision-normal'));
  assert.ok(overlay.primitives.some(item => item.type === 'raycast' && item.hit));
  assert.ok(overlay.primitives.some(item => item.type === 'depth-marker'));
  assert.equal(overlay.overlaySha256.length, 64);
});

test('Engine-Truth rejects declared-but-untrusted capabilities and malformed geometry', () => {
  assert.throws(() => createEngineXrayCapabilities({
    adapterId: 'fake', engine: 'Rapier', engineVersion: '0.19',
    authoritativeStateRead: false, deterministic: true, readOnly: true,
    supportsColliders: true, supportsCollisionEvents: true,
    supportsRaycasts: true, supportsVelocityVectors: true, supportsDepth: true
  }), /ENGINE_XRAY_CAPABILITIES_INVALID/);
  const caps = capabilities();
  assert.throws(() => createEngineXraySnapshot({
    capabilities: caps, tick: 1, timestampMs: 1, worldDigest: digest('a'),
    entities: [{
      id: 'bad', kind: 'player', position: vector(0, 0, 0),
      scale: vector(1, 1, 1), rotation: { x: 0, y: 0, z: 0, w: 2 },
      collider: { shape: 'sphere', radius: 1 }
    }]
  }), /ENGINE_XRAY_ROTATION_NOT_NORMALIZED/);
});

test('Engine-Truth rejects unknown collision and raycast entity references', () => {
  const caps = capabilities();
  const entities = [{
    id: 'player-1', kind: 'player', position: vector(0, 0, 0),
    scale: vector(1, 1, 1), velocity: vector(0, 0, 0)
  }];
  assert.throws(() => createEngineXraySnapshot({
    capabilities: caps, tick: 1, timestampMs: 1, worldDigest: digest('a'),
    entities, collisionEvents: [{
      seq: 1, tick: 1, timestampMs: 1, entityA: 'player-1', entityB: 'missing',
      phase: 'begin', normal: vector(1, 0, 0), penetration: 0, impulse: 0
    }]
  }), /ENGINE_XRAY_COLLISION_ENTITY_UNKNOWN/);
  assert.throws(() => createEngineXraySnapshot({
    capabilities: caps, tick: 1, timestampMs: 1, worldDigest: digest('a'),
    entities, rays: [{
      id: 'ray-1', origin: vector(0, 0, 0), direction: vector(1, 0, 0),
      maxDistance: 5, hit: true, entityId: 'missing',
      distance: 1, point: vector(1, 0, 0), normal: vector(-1, 0, 0)
    }]
  }), /ENGINE_XRAY_RAY_ENTITY_UNKNOWN/);
});

test('Engine-Truth snapshot digest detects mutation after capture', () => {
  const source = snapshot();
  const tampered = {
    ...source,
    entities: source.entities.map((entity, index) => index === 0
      ? { ...entity, position: vector(99, 2, 0) } : entity)
  };
  assert.equal(verifyEngineXraySnapshot(tampered), false);
});
