import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameSpriteAnimator } from '../src/core/game-asset-animation-runtime.mjs';

const sequence = (name, count, frameDurationMs, loop = true) => ({
  name, frameDurationMs, loop,
  frames: Array.from({ length: count }, (_, index) => ({ src: name + '-' + index + '.png' }))
});
const animations = {
  idle: { ...sequence('idle', 4, 100), priority: 0, pivot: { x: 0.5, y: 0.94 } },
  walk: { ...sequence('walk', 6, 80), priority: 1 },
  attack: { ...sequence('attack', 3, 70, false), priority: 2 },
  hit: { ...sequence('hit', 2, 60, false), priority: 3 },
  death: { ...sequence('death', 5, 90, false), priority: 4, terminal: true }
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

test('supports explicit project aliases and per-state action priority; hit interrupts attack', () => {
  const animator = createGameSpriteAnimator({ animations, stateAliases: { run: 'walk', hurt: 'hit' } });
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

test('terminal behavior is explicit per animation rather than hardcoded to a death state', () => {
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

test('supports arbitrary project-defined animation states and explicit state policies', () => {
  const customAnimations = {
    fishing: { ...sequence('fishing', 3, 120), priority: 0 },
    cast_spell: { ...sequence('cast_spell', 4, 80, false), priority: 5 },
    stunned: { ...sequence('stunned', 2, 100, false), priority: 8, terminal: true }
  };
  const animator = createGameSpriteAnimator({
    animations: customAnimations,
    initialState: 'fishing',
    stateAliases: { fish: 'fishing', cast: 'cast_spell' }
  });
  assert.deepEqual(animator.states(), ['fishing','cast_spell','stunned']);
  animator.setState('cast');
  assert.equal(animator.getSnapshot().state, 'cast_spell');
  animator.setState('fishing');
  assert.equal(animator.getSnapshot().state, 'cast_spell', 'lower priority cannot interrupt active cast');
  animator.update(320);
  assert.equal(animator.getSnapshot().finished, true);
  animator.setState('stunned');
  animator.setState('fishing');
  assert.equal(animator.getSnapshot().state, 'stunned', 'terminal policy blocks implicit transitions');
  animator.setState('fishing', { force: true });
  assert.equal(animator.getSnapshot().state, 'fishing');
});

test('rejects invalid animation state identifiers, priorities and aliases', () => {
  assert.throws(() => createGameSpriteAnimator({ animations: { 'bad state': sequence('bad', 1, 100) } }), /SPRITE_ANIMATION_STATE_INVALID/);
  assert.throws(() => createGameSpriteAnimator({ animations: { cast: { ...sequence('cast', 1, 100), priority: 1001 } } }), /SPRITE_ANIMATION_PRIORITY_INVALID/);
  assert.throws(() => createGameSpriteAnimator({ animations: { cast: { ...sequence('cast', 1, 100), terminal: 'yes' } } }), /SPRITE_ANIMATION_TERMINAL_INVALID/);
  assert.throws(() => createGameSpriteAnimator({ animations: { cast: sequence('cast', 1, 100) }, stateAliases: { cast: 'cast' } }), /SPRITE_ANIMATION_ALIASES_INVALID/);
});

test('does not silently assume universal run or hurt aliases', () => {
  const animator = createGameSpriteAnimator({ animations });
  assert.equal(animator.hasState('run'), false);
  assert.throws(() => animator.setState('run'), /SPRITE_ANIMATION_STATE_UNKNOWN/);
});
