const canvas = document.querySelector('#arena');
const context = canvas.getContext('2d');
const status = document.querySelector('#status');

let state;
let currentOverlay = null;
let collisionSequence = 0;

function reset(seed = 1) {
  collisionSequence = 0;
  currentOverlay = null;
  state = {
    seed: Number.isSafeInteger(seed) ? seed : 1,
    tick: 0,
    clockMs: 0,
    attacks: 0,
    cooldownUntil: 0,
    inputEvents: 0,
    lastAttackAt: null,
    player: { x: 1, y: 0, vx: 0, vy: 0, radius: 0.4 },
    wall: { x: 3, y: 0, halfWidth: 0.5, halfHeight: 1 },
    wasColliding: false,
    collisionEvents: []
  };
  render();
  return getState();
}

function step(input = {}) {
  if (Number.isFinite(input.advanceMs) && input.advanceMs >= 0) {
    state.clockMs += input.advanceMs;
  }
  state.tick += 1;
  const moveX = Number.isFinite(input.moveX) ? input.moveX : 0;
  state.player.vx = moveX;
  state.player.vy = 0;
  state.player.x += moveX * 0.9;

  if (input.attack === true) {
    // BUG (intentional): the cooldown deadline is written but never enforced.
    state.attacks += 1;
    state.lastAttackAt = state.clockMs;
    state.cooldownUntil = state.clockMs + 500;
  }

  const dx = state.player.x - state.wall.x;
  const overlapX = Math.abs(dx) < state.player.radius + state.wall.halfWidth;
  const overlapY = Math.abs(state.player.y) < state.wall.halfHeight;
  if (overlapX && overlapY) {
    collisionSequence += 1;
    state.collisionEvents = [{
      seq: collisionSequence,
      tick: state.tick,
      timestampMs: state.clockMs,
      entityA: 'player-1',
      entityB: 'wall-1',
      phase: state.wasColliding ? 'stay' : 'begin',
      normal: { x: dx < 0 ? -1 : 1, y: 0, z: 0 },
      penetration: state.player.radius + state.wall.halfWidth - Math.abs(dx),
      impulse: Math.abs(moveX)
    }];
    state.wasColliding = true;
  } else {
    state.collisionEvents = [];
    state.wasColliding = false;
  }
  render();
  return getState();
}

function getState() {
  return structuredClone(state);
}

function getEngineXrayState() {
  return {
    engine: 'NyaNinjaFixture2D',
    engineVersion: '1',
    tick: state.tick,
    timestampMs: state.clockMs,
    entities: [
      {
        id: 'player-1', kind: 'player',
        position: { x: state.player.x, y: state.player.y, z: 0 },
        velocity: { x: state.player.vx, y: state.player.vy, z: 0 },
        scale: { x: 1, y: 1, z: 1 }, zDepth: 0,
        collider: { shape: 'sphere', radius: state.player.radius }
      },
      {
        id: 'wall-1', kind: 'obstacle',
        position: { x: state.wall.x, y: state.wall.y, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 }, zDepth: 0,
        collider: { shape: 'aabb', halfExtents: {
          x: state.wall.halfWidth, y: state.wall.halfHeight, z: 1
        } }
      }
    ],
    collisionEvents: state.collisionEvents.map(event => structuredClone(event))
  };
}

function worldToCanvas(position) {
  return { x: 160 + position.x * 80, y: 180 - position.y * 80 };
}

function renderXrayOverlay(overlay) {
  if (!overlay || overlay.tick !== state.tick || overlay.timestampMs !== state.clockMs ||
      typeof overlay.overlaySha256 !== 'string') {
    throw new Error('FIXTURE_XRAY_OVERLAY_CLOCK_MISMATCH');
  }
  currentOverlay = structuredClone(overlay);
  render();
}

function render() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#283444';
  context.fillRect(0, 0, canvas.width, canvas.height);

  const wall = worldToCanvas(state.wall);
  context.fillStyle = '#596273';
  context.fillRect(wall.x - state.wall.halfWidth * 80,
    wall.y - state.wall.halfHeight * 80,
    state.wall.halfWidth * 160, state.wall.halfHeight * 160);

  const player = worldToCanvas(state.player);
  context.fillStyle = '#f97316';
  context.beginPath();
  context.arc(player.x, player.y, state.player.radius * 80, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = '#f4f4f5';
  context.font = '16px system-ui';
  context.fillText('Attacks: ' + state.attacks, 24, 28);
  context.fillText('Cooldown: ' + Math.max(0, state.cooldownUntil - state.clockMs) + 'ms', 24, 52);
  context.fillText('Tick: ' + state.tick, 24, 76);
  status.textContent = 'Attacks: ' + state.attacks;

  if (currentOverlay) {
    context.save();
    context.lineWidth = 2;
    for (const primitive of currentOverlay.primitives) {
      if (primitive.type === 'collider-wireframe') {
        const center = worldToCanvas(primitive.position);
        context.strokeStyle = primitive.entityId === 'player-1' ? '#86efac' : '#facc15';
        if (primitive.shape === 'sphere') {
          context.beginPath();
          context.arc(center.x, center.y, primitive.geometry.radius * 80, 0, Math.PI * 2);
          context.stroke();
        } else if (primitive.shape === 'aabb') {
          const half = primitive.geometry.halfExtents;
          context.strokeRect(center.x - half.x * 80, center.y - half.y * 80,
            half.x * 160, half.y * 160);
        }
      } else if (primitive.type === 'velocity-vector') {
        const from = worldToCanvas(primitive.from);
        const to = worldToCanvas(primitive.to);
        context.strokeStyle = '#86efac';
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
      } else if (primitive.type === 'collision-normal') {
        if (!primitive.origin) continue;
        const origin = worldToCanvas(primitive.origin);
        context.strokeStyle = '#fb7185';
        context.beginPath();
        context.moveTo(origin.x, origin.y);
        context.lineTo(origin.x + primitive.normal.x * 54, origin.y - primitive.normal.y * 54);
        context.stroke();
      }
    }
    context.fillStyle = '#86efac';
    context.font = '11px monospace';
    context.fillText('ENGINE X-RAY  ' + currentOverlay.sourceSnapshotSha256.slice(0, 12), 24, 350);
    context.restore();
  }
}

window.__NINJA_GAME__ = Object.freeze({
  reset, step, getState, getEngineXrayState, renderXrayOverlay
});

window.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.repeat) return;
  event.preventDefault();
  state.inputEvents += 1;
  step({ attack: true, advanceMs: 100, moveX: state.tick === 0 ? 2 : 0 });
  window.dispatchEvent(new CustomEvent('ninja:game-state', { detail: getState() }));
});

reset(17);
