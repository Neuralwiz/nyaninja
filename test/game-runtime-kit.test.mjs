import test from 'node:test';
import assert from 'node:assert/strict';
import { installNyaKit, gameRuntimeKitSource, GAME_RUNTIME_KIT_PATH } from '../src/core/game-runtime-kit.mjs';

const fakeRoot = () => ({ performance: { now: () => 1000 }, addEventListener() {} });

function spriteRoot({ busyBackground = false, magentaBackground = false, spriteSheet = false, imageWidth = 20, imageHeight = 20 } = {}) {
  const makeCanvas = () => {
    const canvas = { width: 0, height: 0 };
    const context = {
      drawImage() {}, putImageData() {},
      getImageData() {
        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
        if (busyBackground) {
          for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
            const i = (y * canvas.width + x) * 4;
            data.set([(i * 53) % 256, (i * 97) % 256, (i * 31) % 256, 255], i);
          }
        } else if (magentaBackground) {
          for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
            const i = (y * canvas.width + x) * 4;
            data.set([255, 0, 255, 255], i);
          }
          for (let y = 4; y < Math.min(18, canvas.height); y++) for (let x = 5; x < Math.min(15, canvas.width); x++) {
            const i = (y * canvas.width + x) * 4;
            data.set([90, 90, 90, 255], i);
          }
        } else if (spriteSheet) {
          for (let band = 0; band < 4; band++) {
            const x0 = 2 + band * 20;
            for (let y = 4; y < Math.min(16, canvas.height); y++) for (let x = x0; x < x0 + 10 && x < canvas.width; x++) data[(y * canvas.width + x) * 4 + 3] = 255;
          }
        } else {
          for (let y = 4; y < Math.min(18, canvas.height); y++) for (let x = 5; x < Math.min(15, canvas.width); x++) data[(y * canvas.width + x) * 4 + 3] = 255;
        }
        return { data };
      }
    };
    canvas.getContext = () => context;
    return canvas;
  };
  class Image {
    naturalWidth = imageWidth;
    naturalHeight = imageHeight;
    set src(value) { this._src = value; queueMicrotask(() => this.onload?.()); }
    get src() { return this._src; }
  }
  return { ...fakeRoot(), Image, document: { createElement: name => name === 'canvas' ? makeCanvas() : {} } };
}

test('compiled sequence descriptors feed NyaKit and preserve authored frame pivots through trimming', async () => {
  const kit = installNyaKit(spriteRoot());
  const sequence = { schema: 'nyaninja/game-asset-animation-sequence/v1', name: 'walk', fps: 12, loop: false, pivot: { x: 0.5, y: 0.75 }, frames: [{ src: 'walk-0.png', assetId: 'hero-walk-0', sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, { src: 'walk-1.png', assetId: 'hero-walk-1', sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }] };
  const attackSequence = { schema: 'nyaninja/game-asset-animation-sequence/v1', name: 'attack', fps: 2, loop: true, frames: [{ src: 'attack-0.png' }, { src: 'attack-1.png' }] };
  const idleSequence = { schema: 'nyaninja/game-asset-animation-sequence/v1', name: 'idle', fps: 4, loop: true, frames: [{ src: 'idle-0.png' }] };
  const animation = await kit.loadAnimation('hero', { walk: sequence, attack: attackSequence, idle: idleSequence }, { height: 14 });
  assert.equal(animation.fpsByState.walk, 12);
  assert.equal(animation.loopByState.walk, false);
  assert.equal(animation.states.walk.length, 2);
  assert.equal(animation.states.walk[0].anchorX, 7);
  assert.equal(animation.states.walk[0].anchorY, 13);
  assert.equal(animation.states.walk[1].anchorY, 13);
  const drawn = [];
  const ctx = { globalAlpha: 1, save() {}, restore() {}, translate() {}, scale() {}, drawImage(image) { drawn.push(image); } };
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-attack-1', state: 'walk', t: 90000, shadow: false });
  assert.equal(drawn.at(-1), animation.states.walk[0].canvas, 'one-shot animation starts at its first frame even after a long-running session');
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-attack-1', state: 'walk', t: 91000, shadow: false });
  assert.equal(drawn.at(-1), animation.states.walk[1].canvas, 'non-looping sequence advances and holds its final frame');
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-attack-1', state: 'idle', t: 92000, shadow: false });
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-attack-1', state: 'walk', t: 93000, shadow: false });
  assert.equal(drawn.at(-1), animation.states.walk[0].canvas, 'returning to a one-shot state after idle starts a fresh playback');
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-loop', state: 'attack', t: 1000, shadow: false });
  assert.equal(drawn.at(-1), animation.states.attack[0].canvas, 'per-state FPS and looping are applied independently');
  kit.draw(ctx, 'hero', 0, 0, { type: 'hero', animationId: 'hero-loop', state: 'attack', t: 1500, shadow: false });
  assert.equal(drawn.at(-1), animation.states.attack[1].canvas);
  const render = kit.contract({ snapshot: () => ({}) }).snapshot().render;
  assert.deepEqual(render.animationFrames.hero.walk.frameIndices, [0, 1]);
  assert.equal(render.animationFrames.hero.walk.animated, true, 'render telemetry proves two distinct walk frames were actually drawn');
  assert.deepEqual(render.animationFrames.hero.walk.assets, [
    { frameIndex: 0, assetId: 'hero-walk-0', sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', sequenceId: 'walk' },
    { frameIndex: 1, assetId: 'hero-walk-1', sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', sequenceId: 'walk' }
  ], 'rendered frames retain their exact immutable asset identities and hashes');
  assert.equal(render.animationFrames.hero.attack.animated, true, 'looping animation frame changes are visible in the proof contract');
  assert.equal(render.animationFrames.hero.attack.frameCount, 2);
  await assert.rejects(() => kit.loadAnimation('bad-fps', { walk: { frames: [{ src: 'a.png' }], fps: 40 } }, { height: 14 }), /NYAKIT_ANIMATION_FPS_INVALID/);
  await assert.rejects(() => kit.loadSprite('bad-evidence', 'bad.png', { height: 14, assetEvidence: { assetId: 'hero', sha256: 'not-a-hash' } }), /NYAKIT_ASSET_EVIDENCE_INVALID/);
  await assert.rejects(() => kit.loadAnimation('bad-loop', { walk: { frames: [{ src: 'a.png' }], loop: 'yes' } }, { height: 14 }), /NYAKIT_ANIMATION_LOOP_INVALID/);
  await assert.rejects(() => kit.loadSprite('bad-pivot', 'bad.png', { height: 14, pivot: { x: 2, y: 0.5 } }), /NYAKIT_SPRITE_PIVOT_INVALID/);
});

test('procedural atlas descriptors load through one NyaKit animation clock with hash-bound frame telemetry', async () => {
  const kit = installNyaKit(spriteRoot({ imageWidth: 40, imageHeight: 20 }));
  const atlas = {
    schema: 'ninja-sprite/v1', width: 40, height: 20, pivot: { x: 0.5, y: 0.9 },
    frames: [
      { name: 'walk_0', x: 0, y: 0, width: 20, height: 20, durationMs: 100 },
      { name: 'walk_1', x: 20, y: 0, width: 20, height: 20, durationMs: 100 }
    ],
    animations: { walk: { frames: ['walk_0', 'walk_1'], fps: 2, loop: true } }
  };
  const evidence = { assetId: 'procedural-hero', sha256: 'd'.repeat(64) };
  const animation = await kit.loadAtlasAnimation('hero-atlas', 'hero-atlas.png', atlas, { height: 14, assetEvidence: evidence });
  assert.equal(animation.states.walk.length, 2);
  assert.equal(animation.states.walk[0].anchorX, 7, 'pivot is transformed through the alpha-trimmed frame bounds');
  assert.equal(animation.states.walk[0].anchorY, 16, 'pivot remains stable after alpha trimming');
  const drawn = [];
  const ctx = { globalAlpha: 1, save() {}, restore() {}, translate() {}, scale() {}, drawImage(image) { drawn.push(image); } };
  kit.draw(ctx, 'hero-atlas', 0, 0, { type: 'hero', animationId: 'hero-atlas-walk', state: 'walk', t: 1000, shadow: false });
  kit.draw(ctx, 'hero-atlas', 0, 0, { type: 'hero', animationId: 'hero-atlas-walk', state: 'walk', t: 1500, shadow: false });
  assert.equal(drawn.at(-1), animation.states.walk[1].canvas);
  const report = kit.contract({ snapshot: () => ({}) }).snapshot().render.animationFrames.hero.walk;
  assert.equal(report.animated, true);
  assert.deepEqual(report.frameIndices, [0, 1]);
  assert.deepEqual(report.assets, [
    { frameIndex: 0, assetId: evidence.assetId, sha256: evidence.sha256, sequenceId: 'walk' },
    { frameIndex: 1, assetId: evidence.assetId, sha256: evidence.sha256, sequenceId: 'walk' }
  ]);
  await assert.rejects(() => kit.loadAtlasAnimation('missing-proof', 'atlas.png', atlas, { height: 14 }), /NYAKIT_ATLAS_ASSET_EVIDENCE_REQUIRED/);
  await assert.rejects(() => kit.loadAtlasAnimation('bad-dimensions', 'atlas.png', { ...atlas, width: 21 }, { height: 14, assetEvidence: evidence }), /NYAKIT_ATLAS_DIMENSIONS_MISMATCH/);
  await assert.rejects(() => kit.loadAtlasAnimation('bad-frame', 'atlas.png', { ...atlas, animations: { walk: { frames: ['missing'], fps: 2, loop: true } } }, { height: 14, assetEvidence: evidence }), /NYAKIT_ATLAS_FRAME_REFERENCE_INVALID/);
});

test('background removal keys out a flat border colour but keeps same-coloured interior pixels', () => {
  const kit = installNyaKit(fakeRoot());
  const w = 20, h = 20, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const inside = x >= 5 && x < 15 && y >= 4 && y < 18;
    const eye = x === 9 && y === 8; // magenta pixel enclosed by the figure must survive
    const [r, g, b] = inside && !eye ? [90, 110, 140] : [255, 0, 255];
    data.set([r, g, b, 255], i);
  }
  const res = kit._removeBackground(data, w, h);
  assert.equal(res.keyed, true);
  assert.equal(data[(0) * 4 + 3], 0, 'corner removed');
  assert.equal(data[(10 * w + 10) * 4 + 3], 255, 'figure kept');
  assert.equal(data[(8 * w + 9) * 4 + 3], 255, 'enclosed key-coloured pixel kept');
  const bounds = kit._alphaBounds(data, w, h);
  assert.deepEqual([bounds.x, bounds.y, bounds.w, bounds.h], [5, 4, 10, 14]);
});

test('a busy background is reported instead of being butchered', () => {
  const kit = installNyaKit(fakeRoot());
  const w = 16, h = 16, data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([(i * 53) % 256, (i * 97) % 256, (i * 31) % 256, 255], i * 4);
  const res = kit._removeBackground(data, w, h);
  assert.equal(res.keyed, false);
  assert.ok(res.borderUniformity < 0.45);
});

test('world sprites require a project-derived height and expose hash-bound alpha QA', async () => {
  const kit = installNyaKit(spriteRoot());
  await assert.rejects(() => kit.loadSprite('hero', 'hero.png'), /NYAKIT_SPRITE_WORLD_HEIGHT_REQUIRED/);
  const evidence = { assetId: 'hero-main', sha256: 'a'.repeat(64) };
  const sprite = await kit.loadSprite('hero', 'hero.png', { height: 12, assetEvidence: evidence });
  assert.ok(sprite.height < 20, 'the sprite is normalized to its declared world-space height, not its 20px source height');
  const report = kit.contract({ snapshot: () => ({}) }).snapshot().render.assets[0];
  assert.deepEqual(report.assetEvidence, evidence);
  assert.equal(report.hadAlpha, true);
  assert.deepEqual(report.issues, []);
});

test('magenta matte is removed before the sprite can be rendered', async () => {
  const kit = installNyaKit(spriteRoot({ magentaBackground: true }));
  await kit.loadSprite('hero', 'hero.png', {
    height: 12, assetEvidence: { assetId: 'hero-main', sha256: 'c'.repeat(64) }
  });
  const report = kit.contract({ snapshot: () => ({}) }).snapshot().render.assets[0];
  assert.equal(report.keyed, true);
  assert.equal(report.edgeOpaqueCoverage, 0);
  assert.deepEqual(report.issues, []);
});

test('a whole sprite sheet loaded as one sprite is reported without being treated as a clean figure', async () => {
  const kit = installNyaKit(spriteRoot({ spriteSheet: true, imageWidth: 80, imageHeight: 20 }));
  await kit.loadSprite('hero', 'sheet.png', {
    height: 12, assetEvidence: { assetId: 'hero-main', sha256: 'd'.repeat(64) }
  });
  const report = kit.contract({ snapshot: () => ({}) }).snapshot().render.assets[0];
  assert.ok(report.issues.includes('SPRITE_SHEET_LIKELY'));
});

test('sprite loader refuses to render a sprite when its background cannot be removed', async () => {
  const kit = installNyaKit(spriteRoot({ busyBackground: true }));
  await assert.rejects(
    () => kit.loadSprite('hero', 'busy.png', { height: 12, assetEvidence: { assetId: 'hero-main', sha256: 'b'.repeat(64) } }),
    /NYAKIT_SPRITE_BACKGROUND_NOT_REMOVED/
  );
  const report = kit.contract({ snapshot: () => ({}) }).snapshot().render.assets[0];
  assert.ok(report.issues.includes('BACKGROUND_NOT_REMOVED'));
  assert.equal(report.assetEvidence.assetId, 'hero-main');
});

test('contract merges game state with render telemetry the game cannot fake without drawing', () => {
  const root = fakeRoot();
  const kit = installNyaKit(root);
  const sprite = { canvas: { width: 10, height: 10 }, width: 10, height: 10, anchorX: 5, anchorY: 10, qa: { issues: [] } };
  const calls = [];
  const ctx = new Proxy({}, { get: (_, key) => key === 'globalAlpha' ? 1 : (...args) => calls.push(key) , set: () => true });
  kit.draw(ctx, sprite, 10, 10, { type: 'player', state: 'walk' });
  kit.draw(ctx, sprite, 10, 10, { type: 'player', state: 'attack' });
  kit.draw(ctx, 'missing-sprite', 10, 10, { type: 'enemy:hound' });
  kit.sfx('hit');
  const testPlan = { move: [{ op: 'key', key: 'KeyD', ms: 120 }, { op: 'snap', label: 'after-move' }] };
  const api = kit.contract({ snapshot: () => ({ scene: 'playing', player: { x: 1, y: 2 } }), arrange: name => name === 'low_hp', controls: { attack: 'mouse' }, testPlan, seed: 7 });
  assert.equal(root.__NYANINJA_GAMEPLAY__, api);
  assert.deepEqual(api.testPlan, testPlan, 'project-authored probes travel through the shared runtime contract');
  const snap = api.snapshot();
  assert.equal(snap.render.entityModes.player.mode, 'sprite');
  assert.equal(snap.render.entityModes['enemy:hound'].mode, 'shape');
  assert.deepEqual(snap.render.animStates.player.sort(), ['attack', 'walk']);
  assert.equal(snap.audio.played, 1);
  assert.equal(api.arrange('low_hp'), true);
  assert.equal(api.arrange('boss_arena'), false);
  assert.ok(calls.includes('drawImage'));
});

test('kit source is self-contained, installable and below the workspace write limit', () => {
  const source = gameRuntimeKitSource();
  assert.ok(source.length < 56000);
  assert.equal(GAME_RUNTIME_KIT_PATH, 'nyaninja-kit.js');
  const root = fakeRoot();
  new Function('window', 'globalThis', source)(root, root);
  assert.equal(typeof root.NyaKit.loadSprite, 'function');
  assert.ok(!/\bfetch\(|import\(|XMLHttpRequest/.test(source), 'no network');
});

test('readability: on-screen size comes from the real draw transform; colour is sampled only while a test measures', () => {
  let clock = 1000;
  const listeners = {};
  const root = { performance: { now: () => clock }, innerWidth: 390, innerHeight: 844, devicePixelRatio: 2, addEventListener: (name, fn) => { listeners[name] = fn; } };
  const kit = installNyaKit(root);
  const pixels = (w, h, rgba) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) d.set(rgba, i * 4); return d; };
  // A light sprite, 20 × 40 backing pixels.
  const spriteCanvas = { width: 20, height: 40, getContext: () => ({ getImageData: (x, y, w, h) => ({ data: pixels(w, h, [235, 220, 190, 255]) }) }) };
  const sprite = { canvas: spriteCanvas, width: 20, height: 40, anchorX: 10, anchorY: 40, qa: { issues: [] } };
  // The game canvas is 800 backing px wide shown at 400 CSS px, over a dark floor.
  const canvas = { width: 800, height: 600, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }) };
  let reads = 0;
  const makeCtx = () => {
    let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const stack = [];
    return {
      canvas, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '#000',
      save() { stack.push({ ...m }); }, restore() { m = stack.pop() ?? m; },
      translate(x, y) { m = { ...m, e: m.e + m.a * x + m.c * y, f: m.f + m.b * x + m.d * y }; },
      scale(x, y) { m = { ...m, a: m.a * x, b: m.b * x, c: m.c * y, d: m.d * y }; },
      rotate() {}, beginPath() {}, arc() {}, fill() {}, drawImage() {},
      getTransform() { return { ...m }; },
      getImageData(x, y, w, h) { reads++; return { data: pixels(w, h, [24, 22, 30, 255]) }; }
    };
  };
  const ctx = makeCtx();
  kit.draw(ctx, sprite, 100, 200, { type: 'player', scale: 2, state: 'idle', t: 0, shadow: false });
  let report = kit.readability();
  assert.equal(report.entities.player.cssHeight, 40, '40 px sprite × scale 2 = 80 backing px = 40 CSS px');
  assert.equal(report.entities.player.cssWidth, 20);
  assert.equal(report.entities.player.viewportShare, Math.round((40 / 844) * 1000) / 1000);
  assert.equal(report.entities.player.contrast, undefined, 'no colour without a measuring playtest');
  assert.equal(reads, 0, 'players never pay for canvas readbacks');

  assert.equal(kit.measureReadability(true), true);
  clock += 1000;
  kit.draw(ctx, sprite, 100, 200, { type: 'player', scale: 2, state: 'idle', t: 0, shadow: false });
  report = kit.readability();
  assert.equal(report.measuring, true);
  assert.ok(reads >= 1);
  assert.ok(report.entities.player.contrast > 10, 'light figure on a dark floor stands out: ' + report.entities.player.contrast);
  assert.ok(report.entities.player.colorDistance > 0.6);

  // A resize starts a fresh measurement so a phone result never mixes with the desktop one.
  listeners.resize();
  assert.deepEqual(kit.readability().entities, {});
});

test('optional controls, camera and action clock follow the game contract and stay unmounted by default', () => {
  const listeners = {};
  const root = {
    performance: { now: () => 1000 },
    addEventListener(type, handler) { listeners[type] = handler; }
  };
  const kit = installNyaKit(root);
  const controls = kit.createControls({
    move: { left: ['KeyA'], right: ['KeyD'], up: ['KeyW'], down: ['KeyS'] },
    actions: { strike: { keys: ['Space'], label: 'Hugg' } }
  });
  listeners.keydown({ code: 'KeyD' });
  assert.equal(controls.axis.x, 1);
  listeners.keydown({ code: 'Space' });
  assert.equal(controls.consume('strike'), true);
  assert.equal(controls.consume('strike'), false);
  listeners.keyup({ code: 'KeyD' });
  assert.equal(controls.axis.x, 0);

  const camera = kit.createCamera({ lerp: 1, bounds: { minX: 0, maxX: 100, minY: 0, maxY: 40 } });
  camera.follow({ x: 180, y: -20 }, 1);
  assert.deepEqual(camera.view, { x: 100, y: 0 });

  const clock = kit.createActionClock({ windupMs: 40, activeMs: 30, recoveryMs: 20 });
  clock.start();
  assert.equal(clock.step(10), 'windup');
  assert.equal(clock.canHit, false);
  assert.equal(clock.step(40), 'active');
  assert.equal(clock.canHit, true);
  assert.equal(clock.step(50), 'idle');
  const timed = kit.createActionClock({ windupMs: 10, activeMs: 40, recoveryMs: 10, hitstopMs: 30 });
  timed.start();
  timed.step(20);
  assert.equal(timed.canHit, true);
  timed.hit();
  assert.equal(timed.frozen, true);
  assert.equal(timed.canHit, false);
  timed.step(30);
  assert.equal(timed.frozen, false);
  assert.throws(() => kit.createActionClock({}), /NYAKIT_ACTION_CLOCK_INVALID/);
  assert.equal(root.document, undefined);
});

test('controls drop held input on focus loss, pointer cancel and destroy', () => {
  const listeners = {};
  const buttons = [];
  const root = {
    performance: { now: () => 1000 },
    addEventListener(type, handler) { listeners[type] = handler; },
    removeEventListener(type, handler) { if (listeners[type] === handler) delete listeners[type]; },
    document: {
      body: { appendChild(node) { buttons.push(...node.children); } },
      createElement(tag) {
        if (tag === 'div') return { style: {}, children: [], appendChild(child) { this.children.push(child); }, remove() { this.removed = true; } };
        const handlers = {};
        return { style: {}, handlers, addEventListener(type, handler) { handlers[type] = handler; }, setPointerCapture() {} };
      }
    }
  };
  const kit = installNyaKit(root);
  const controls = kit.createControls({
    move: { left: ['KeyA'], right: ['KeyD'], up: ['KeyW'], down: ['KeyS'] },
    actions: { strike: { keys: ['Space'], label: 'Hugg' } }
  });
  listeners.keydown({ code: 'KeyD' });
  listeners.keydown({ code: 'Space' });
  assert.equal(controls.axis.x, 1);
  listeners.blur();
  assert.equal(controls.axis.x, 0);
  assert.equal(controls.held('strike'), false);
  assert.equal(controls.consume('strike'), false);

  const touch = kit.createControls({ touch: true, actions: { strike: { keys: ['Space'], label: 'Hugg' } } });
  const button = buttons[0];
  button.handlers.pointerdown({ pointerId: 1, preventDefault() {} });
  assert.equal(touch.held('strike'), true);
  button.handlers.pointercancel({ preventDefault() {} });
  assert.equal(touch.held('strike'), false);
  button.handlers.pointerdown({ pointerId: 2, preventDefault() {} });
  assert.equal(touch.consume('strike'), true);

  touch.destroy();
  assert.equal(touch.axis.x, 0);
  assert.equal(listeners.keydown, undefined);
  assert.equal(listeners.blur, undefined);
});

test('animation poses share a foot anchor based on visible height, not transparent padding', () => {
  const source = gameRuntimeKitSource();
  assert.match(source, /const target = Number\(opts\.height\) > 0 \? Number\(opts\.height\) : b\.h;/);
  assert.match(source, /anchorY = opts\.pivot \? \(opts\.pivot\.y \* h - \(b\.y - pad\)\) \* s : opts\.anchor === 'center' \? canvas\.height \/ 2 : target;/);
});


