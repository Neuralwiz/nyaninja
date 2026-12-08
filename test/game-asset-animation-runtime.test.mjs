import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameSpriteAnimator } from '../src/core/game-asset-animation-runtime.mjs';

const sequence = (name, count, frameDurationMs, loop = true) => ({
  name, frameDurationMs, loop,
  frames: Array.from({ length: count }, (_, index) => ({ src: name + '-' + index + '.png' }))
});
const animations = {
  idle: { ...sequence('idle', 4, 100), pivot: { x: 0.5, y: 0.94 } },
  walk: sequence('walk', 6, 80),
  attack: sequence('attack', 3, 70, false),
  hit: sequence('hit', 2, 60, false),
  death: sequence('death', 5, 90, false)
};

test('advances deterministically and loops without accumulating frame drift', () => {
  const animator = createGameSpriteAnimator({ animations });
  assert.equal(animator.getFrame().src, 'idle-0.png');
  assert.deepEqual(animator.getSnapshot().pivot, { x: 0.5, y: 0.94 });
  animator.update(250);
  assert.equal(animator.getSnapshot().frameIndex, 2);
  animator.update(250);
  assert.equal(animator.getSnapshot().frameIndex, 1);
  assert.equal(animator.getSnapshot().elapsedMs, 100);
});

test('supports aliases and action priority; hit interrupts attack', () => {
  const animator = createGameSpriteAnimator({ animations });
  animator.setState('run');
  assert.equal(animator.getSnapshot().state, 'walk');
  animator.setState('attack');
  animator.update(80);
  animator.setState('hurt');
  assert.equal(animator.getSnapshot().state, 'hit');
  animator.setState('walk');
  assert.equal(animator.getSnapshot().state, 'hit');
  animator.update(120);
  assert.equal(animator.getSnapshot().finished, true);
  animator.setState('walk');
  assert.equal(animator.getSnapshot().state, 'walk');
});

test('non-looping attack finishes on its last frame exactly once', () => {
  let completed = 0;
  const animator = createGameSpriteAnimator({ animations, onComplete: () => completed++ });
  animator.setState('attack');
  animator.update(210);
  assert.equal(animator.getSnapshot().frameIndex, 2);
  assert.equal(animator.getSnapshot().finished, true);
  animator.update(500);
  assert.equal(completed, 1);
  assert.equal(animator.getFrame().src, 'attack-2.png');
});

test('death is terminal unless explicitly forced and callbacks report frames', () => {
  const observed = [];
  const animator = createGameSpriteAnimator({ animations, onFrame: frame => observed.push(frame.state + ':' + frame.frameIndex) });
  animator.setState('death');
  animator.setState('idle');
  assert.equal(animator.getSnapshot().state, 'death');
  animator.setState('idle', { force: true });
  assert.equal(animator.getSnapshot().state, 'idle');
  assert.ok(observed.includes('death:0'));
  assert.ok(observed.includes('idle:0'));
});

test('rejects invalid animation data and negative or non-finite deltas', () => {
  assert.throws(() => createGameSpriteAnimator({ animations: { idle: { frames: [] } } }), /SPRITE_ANIMATION_SEQUENCE_INVALID/);
  assert.throws(() => createGameSpriteAnimator({ animations: { idle: { frames: [{ src: 'idle.png' }], pivot: { x: 2, y: 0.5 } } } }), /SPRITE_ANIMATION_PIVOT_INVALID/);
  const animator = createGameSpriteAnimator({ animations });
  assert.throws(() => animator.update(-1), /SPRITE_DELTA_INVALID/);
  assert.throws(() => animator.update(Number.NaN), /SPRITE_DELTA_INVALID/);
  assert.throws(() => animator.setState('missing'), /SPRITE_ANIMATION_STATE_UNKNOWN/);
});
