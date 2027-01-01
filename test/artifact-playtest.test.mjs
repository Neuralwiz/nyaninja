import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { collectBoundModelRuntimeEvidence, collectRenderedAnimationAssetEvidence } from '../src/core/project-asset-audit.mjs';
import { buildPlaytestScenarioCode, buildPlaytestFrameFetchCode, runArtifactPlaytest, PLAYTEST_KEYS, ASSET_SCENARIO } from '../src/adapters/game/artifact-playtest.mjs';
import { PLAYTEST_SCENARIOS, SCENARIO_ORDER, extractGameClaims } from '../src/core/game-claim-ledger.mjs';
import { validateGameRequirementContract } from '../src/core/game-requirement-contract.mjs';

const digest = createHash('sha256').update('artifact').digest('hex');

function tinyGlb({ vertexCount = 24, indexCount = 36 } = {}) {
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint16Array(indexCount);
  const bin = new Uint8Array(positions.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  const json = JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: indexCount, type: 'SCALAR' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }]
  });
  const jsonBytes = Buffer.from(json);
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.byteLength + binPad;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length + jsonPad, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binAt = 20 + jsonBytes.length + jsonPad;
  out.writeUInt32LE(bin.byteLength + binPad, binAt);
  out.writeUInt32LE(0x004e4942, binAt + 4);
  Buffer.from(bin).copy(out, binAt + 8);
  return out;
}
const URL_ = 'https://nyaninja.example/v1/projects/p/artifacts/x/y/dist/index.html';
// A real 1x1 JPEG.
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=';

test('every scenario compiles to one bounded Browser Run program with real input only', () => {
  for (const id of SCENARIO_ORDER) {
    const code = buildPlaytestScenarioCode(URL_, id, PLAYTEST_SCENARIOS[id], { navigate: id === 'boot' });
    assert.ok(code.length < 24000, id + ' fits the Browser Run code limit');
    assert.doesNotThrow(() => new Function('return ' + code), id);
    assert.match(code, /Input\.dispatch(Key|Mouse)Event/);
    assert.ok(!/Runtime\.evaluate[^\n]*\.(x|hp)\s*=/.test(code), 'the playtester never writes game state');
  }
  assert.ok(buildPlaytestScenarioCode(URL_, 'boot', PLAYTEST_SCENARIOS.boot, { navigate: true }).includes('Page.navigate'));
  assert.ok(!buildPlaytestScenarioCode(URL_, 'move', PLAYTEST_SCENARIOS.move).includes('Page.navigate'));
  const moveCode = buildPlaytestScenarioCode(URL_, 'move', PLAYTEST_SCENARIOS.move);
  assert.ok(moveCode.indexOf('reloaded-after-death') < moveCode.indexOf('keyStart'));
  assert.match(moveCode, /p\.frames = 0; p\.maxGap = 0/);
  assert.doesNotThrow(() => new Function('return ' + buildPlaytestScenarioCode(URL_, 'assets', ASSET_SCENARIO)));
  assert.throws(() => buildPlaytestScenarioCode('javascript:alert(1)', 'boot', PLAYTEST_SCENARIOS.boot), /URL_INVALID/);
  assert.throws(() => buildPlaytestScenarioCode(URL_, 'move', [{ op: 'key', key: 'F12' }]), /KEY_NOT_ALLOWED/);
  assert.throws(() => buildPlaytestScenarioCode(URL_, 'move', [{ op: 'eval', code: 'x' }]), /OP_INVALID/);
  assert.throws(() => buildPlaytestFrameFetchCode('a"b'), /LABEL_INVALID/);
  assert.ok(PLAYTEST_KEYS.KeyI && PLAYTEST_KEYS.Tab && !PLAYTEST_KEYS.F12);
});

test('the compiled browser probe records instantiated bound-model identity from the running page', async () => {
  const glb = tinyGlb();
  const glbDigest = createHash('sha256').update(glb).digest('hex');
  const model = {
    assetId: 'boss-1', sha256: glbDigest, gameObjectId: 'boss-model', path: 'assets/boss-1.glb',
    loaded: true, instantiated: true, sceneAttached: true, meshCount: 1, status: 'instantiated'
  };
  const mesh = {
    isMesh: true, visible: true, assetId: 'boss-1', sha256: glbDigest, gameObjectId: 'boss-model',
    userData: { assetId: 'boss-1', sha256: glbDigest, gameObjectId: 'boss-model' },
    geometry: { attributes: { position: { count: 24, array: new Float32Array(72) } }, index: { count: 36 } },
    children: []
  };
  const page = extras => ({
    location: new URL(URL_),
    crypto: globalThis.crypto,
    TextDecoder,
    fetch: async url => url === 'assets/boss-1.glb'
      ? { ok: true, arrayBuffer: async () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) }
      : { ok: false },
    window: {
      __nyaPlaytest: { frames: 2 },
      __NYANINJA_GAMEPLAY__: { snapshot: () => ({ scene: 'playing', boss: { id: 'boss-model' } }) },
      ...extras
    }
  });
  const context = page({
    scene: { isScene: true, children: [mesh] },
    __NYANINJA_BOUND_MODELS__: { status: 'loaded', models: [model, { ...model, instantiated: false, sceneAttached: false, meshCount: 0, gameObjectId: 'idle-boss' }] }
  });
  const code = buildPlaytestScenarioCode(URL_, 'boot', [{ op: 'snap', label: 'after' }]);
  assert.ok(code.length < 24000);
  const evaluate = ctx => async ({ method, params: { expression } }) => {
    assert.equal(method, 'Runtime.evaluate');
    const value = runInNewContext(expression, ctx);
    return { result: { value: value && typeof value.then === 'function' ? await value : value } };
  };
  const boot = await runInNewContext(code, { browser: { cdp: evaluate(context) } })();
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), [{
    assetId: 'boss-1', sha256: glbDigest, gameObjectId: 'boss-model',
    loaded: true, instantiated: true, sceneAttached: true, meshCount: 1, status: 'instantiated'
  }]);
  const flagsBoot = await runInNewContext(code, { browser: { cdp: evaluate(page({
    __NYANINJA_BOUND_MODELS__: { status: 'loaded', models: [model] }
  })) } })();
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot: flagsBoot } }), []);
  const placeholder = {
    ...mesh,
    geometry: { attributes: { position: { count: 3, array: new Float32Array(9) } }, index: { count: 3 } }
  };
  const placeholderBoot = await runInNewContext(code, { browser: { cdp: evaluate(page({
    scene: { isScene: true, children: [placeholder] },
    __NYANINJA_BOUND_MODELS__: { status: 'loaded', models: [model] }
  })) } })();
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot: placeholderBoot } }), []);
  const detachedBoot = await runInNewContext(code, { browser: { cdp: evaluate(page({
    scene: { isScene: true, children: [] },
    detachedBoundModels: [mesh],
    __NYANINJA_BOUND_MODELS__: { status: 'loaded', models: [model] }
  })) } })();
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot: detachedBoot } }), []);
  const runtime = readFileSync(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(runtime, /collectBoundModelRuntimeEvidence\(playtest\.run\)/);
  assert.match(runtime, /boundModels: renderedBoundModels/);
});

test('the compiled browser probe preserves animation provenance across snapshot compaction', async () => {
  const asset = { assetId: 'hero-walk', sequenceId: 'walk', sha256: digest, frameIndex: 1 };
  const row = { assets: [asset], animated: true, framesDrawn: 2, frameIndices: [0, 1] };
  const state = { scene: 'playing', unused: 'x'.repeat(4000), render: { animationFrames: { player: { walk: row } } } };
  const context = { location: new URL(URL_), window: { __NYANINJA_GAMEPLAY__: { snapshot: () => state } } };
  const code = buildPlaytestScenarioCode(URL_, 'boot', [{ op: 'snap', label: 'after' }]);
  const browser = { cdp: async ({ method, params: { expression } }) => {
    assert.equal(method, 'Runtime.evaluate');
    const value = runInNewContext(expression, context);
    return { result: { value: value && typeof value.then === 'function' ? await value : value } };
  } };
  const observe = runInNewContext(code, { browser });
  const boot = await observe();
  assert.equal(boot.snaps[0].state.unused, undefined);
  assert.deepEqual(collectRenderedAnimationAssetEvidence({ scenarios: { boot } }),
    [{ ...asset, entityType: 'player', animationState: 'walk' }]);
  row.assets = Array(100).fill(asset);
  const oversized = await observe();
  assert.equal(oversized.snaps[0].state.scene, 'playing');
  assert.equal(oversized.snaps[0].state.render.animationFrames, undefined);
  assert.equal(state.render.animationFrames.player.walk.assets.length, 100);
});

test('replaying the recorded Chrome run through the orchestrator yields the same ledger and frames', async () => {
  const { claims, run } = JSON.parse(readFileSync(new URL('../fixtures/proof-game/recorded-run-ok.json', import.meta.url), 'utf8'));
  const events = [];
  const executeBrowser = async code => {
    const frame = /\[\\?"([a-z0-9-]+)\\?"\] \|\| /.exec(code);
    if (code.includes('browser_screenshot') && frame) return { status: 'completed', result: { type: 'browser_screenshot', mediaType: 'image/jpeg', data: JPEG } };
    const id = /scenario: "([a-z-]+)"/.exec(code)[1];
    const item = run.scenarios[id];
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: id, contract: true, pageLoaded: true, snaps: item.snaps, shots: item.shots.map(shot => shot.label), arranged: item.arranged, arrangeResults: item.arrangeResults, trace: item.trace, page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims, emit: event => events.push(event.type) });
  assert.equal(result.ledger.verdict, 'proven');
  assert.ok(result.frames.length >= 10 && result.frames.every(frame => /^[a-f0-9]{64}$/.test(frame.sha256)));
  assert.ok(result.frames.some(frame => frame.label === 'contact-sheet'));
  assert.equal(events[0], 'gameplay.playtest_started');
  assert.equal(events.at(-1), 'gameplay.playtest_completed');
});

test('a game without the contract stops after boot instead of burning the browser budget', async () => {
  let calls = 0;
  const executeBrowser = async () => { calls++; return { status: 'completed', result: { type: 'playtest_scenario', contract: false, pageLoaded: true, snaps: [], shots: [], page: {} } }; };
  const claims = extractGameClaims('Gör ett rollspel med boss, inventarie och loot');
  const { ledger } = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims });
  assert.equal(calls, 1);
  assert.equal(ledger.claims[0].reason, 'PLAYTEST_CONTRACT_MISSING');
  assert.ok(ledger.claims.slice(1).every(row => row.status === 'not_implemented'));
});

test('project-authored probes override legacy scenarios only after strict validation', async () => {
  const { claims } = { claims: [{ id: 'movement', label: 'movement', scenario: 'move' }] };
  const calls = [];
  const executeBrowser = async code => {
    calls.push(code);
    if (calls.length === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: { move: [{ op: 'key', key: 'KeyC', ms: 120 }, { op: 'snap', label: 'project-step' }] },
      snaps: [{ label: 'loaded', state: { seed: 1 } }], shots: [], page: { pageErrors: [] }
    } };
    const id = /scenario: "([a-z-]+)"/.exec(code)[1];
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: id, contract: true,
      snaps: [{ label: 'project-step', state: { player: { x: 1, y: 1 } } }], shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims });
  assert.match(calls[1], /"key":"KeyC","ms":120/);
  assert.equal(result.run.projectPlanStatus, 'accepted');
  assert.match(result.run.projectPlanDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.ledger.projectPlanStatus, 'accepted');
  assert.match(result.ledger.projectPlanDigest, /^[a-f0-9]{64}$/);
});

test('project-authored probes reject unbounded or executable operations', async () => {
  for (const testPlan of [
    { move: [{ op: 'eval', code: 'window.x=1' }] },
    { move: [{ op: 'key', key: 'F12', ms: 100 }] },
    { move: [{ op: 'wait', ms: 60000 }] },
    { move: [{ op: 'repeat', times: 999, body: [{ op: 'key', key: 'KeyD' }] }] },
    { move: [{ op: 'repeat', times: 12, body: [{ op: 'repeat', times: 12, body: [{ op: 'wait', ms: 5000 }] }] }] }
  ]) {
    let calls = 0;
    const executeBrowser = async code => {
      calls++;
      if (calls === 1) return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
        testPlan, snaps: [{ label: 'loaded', state: {} }], shots: [], page: { pageErrors: [] } } };
      return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'move', contract: true,
        snaps: [{ label: 'fallback', state: { player: { x: 1, y: 1 } } }], shots: [], page: { pageErrors: [] } } };
    };
    const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [{ id: 'movement', label: 'movement', scenario: 'move' }] });
    assert.equal(result.run.projectPlanStatus, 'rejected');
    assert.ok(result.run.scenarios.move, 'invalid project plan falls back to the bounded compatibility probe');
  }
});

test('project-defined claims can introduce a new bounded scenario and generic state assertion', async () => {
  const ownerGoal = 'Create a puzzle game. The player can open the ancient door and collect a relic.';
  const calls = [];
  const executeBrowser = async code => {
    calls.push(code);
    if (calls.length === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: { 'door-check': [{ op: 'key', key: 'KeyE', ms: 120 }, { op: 'wait', ms: 150 }] },
        claims: [{ id: 'door-opens', label: 'The ancient door opens', intent: 'open the ancient door', scenario: 'door-check',
          assertion: { op: 'equals', path: 'world.door.state', value: 'open' } }]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing' } }], shots: [], page: { pageErrors: [] }
    } };
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'door-check', contract: true,
      snaps: [{ label: 'before', state: { world: { door: { state: 'closed' } } } }, { label: 'after', state: { world: { door: { state: 'open' } } } }],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [{ id: 'game_starts', label: 'starts', scenario: 'boot' }], ownerGoal });
  assert.equal(result.run.projectPlanStatus, 'accepted');
  assert.ok(calls[1].includes('KeyE'));
  assert.match(calls[1], /scenario: "door-check"/);
  assert.equal(result.ledger.claims.find(row => row.id === 'project:door-opens').status, 'proven');
  assert.equal(result.ledger.projectClaimCount, 1);
});

test('registered owner requirements must each be covered by an exact-artifact project probe', async () => {
  const ownerGoal = 'Create a puzzle game. The player can open the ancient door and collect a relic.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'door-open', sourceText: 'open the ancient door', outcome: 'The ancient door opens', importance: 0.9 },
    { id: 'relic-collect', sourceText: 'collect a relic', outcome: 'The relic enters inventory', importance: 0.8 }
  ] }, ownerGoal);
  let calls = 0;
  const executeBrowser = async code => {
    calls++;
    if (calls === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: { 'door-check': [{ op: 'key', key: 'KeyE', ms: 120 }] },
        claims: [{ id: 'door-open', label: 'The ancient door opens', intent: 'open the ancient door',
          scenario: 'door-check', assertion: { op: 'equals', path: 'world.door.state', value: 'open' } }]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing' } }], shots: [], page: { pageErrors: [] }
    } };
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'door-check', contract: true,
      snaps: [{ label: 'before', state: { world: { door: { state: 'closed' } } } },
        { label: 'after', state: { world: { door: { state: 'open' } } } }],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [], ownerGoal, requirementContract });
  assert.equal(calls, 2);
  assert.equal(result.ledger.requirementCoverage.total, 2);
  assert.equal(result.ledger.requirementCoverage.covered, 1);
  assert.equal(result.ledger.requirementCoverage.missing, 1);
  assert.equal(result.ledger.requirementCoverage.status, 'gaps');
  assert.equal(result.ledger.claims.find(row => row.id === 'project:door-open').status, 'proven');
  const missing = result.ledger.claims.find(row => row.id === 'project:relic-collect');
  assert.equal(missing.status, 'not_run');
  assert.equal(missing.reason, 'PROJECT_REQUIREMENT_NOT_COVERED');
});

test('a proven generic movement claim does not cover a registered project requirement', async () => {
  const ownerGoal = 'Make a playable top-down action game. WASD movement. Mouse to attack.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD movement', outcome: 'The player moves with WASD', importance: 1 },
    { id: 'attack', sourceText: 'Mouse to attack', outcome: 'Mouse attack hits', importance: 0.8 }
  ] }, ownerGoal);
  const executeBrowser = async code => {
    const id = /scenario: "([a-z0-9_-]+)"/.exec(code)?.[1] ?? 'boot';
    const moved = id === 'move';
    return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: id, contract: true, pageLoaded: true,
      snaps: [
        { label: 'before', state: { scene: 'playing', player: { x: 10, y: 10 }, combat: { hits: 0 } } },
        { label: 'after', state: { scene: 'playing', player: { x: moved ? 40 : 10, y: 10 }, combat: { hits: id === 'attack' ? 1 : 0 } } }
      ],
      shots: [], page: { pageErrors: [] },
      runtime: { frames: 4, maxGapMs: 16, viewport: { w: 1280, h: 720 }, input: { keyDown: 2, keyUp: 2 }, canvases: [{ width: 960, height: 540, visible: true, inViewport: true }] }
    } };
  };
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest, ownerGoal, requirementContract,
    claims: [
      { id: 'game_starts', label: 'starts', scenario: 'boot' },
      { id: 'movement', label: 'movement', scenario: 'move' },
      { id: 'melee_attack', label: 'attack', scenario: 'attack' }
    ]
  });
  assert.equal(result.ledger.claims.find(row => row.id === 'movement').status, 'proven');
  assert.equal(result.ledger.claims.find(row => row.id === 'melee_attack').status, 'proven');
  for (const id of ['project:move', 'project:attack']) {
    const row = result.ledger.claims.find(item => item.id === id);
    assert.equal(row.status, 'not_run');
    assert.equal(row.reason, 'PROJECT_REQUIREMENT_NOT_COVERED');
  }
});

test('a submitted claim id cannot shadow a registered requirement or mark it covered', async () => {
  const ownerGoal = 'Make a playable top-down action game. WASD movement. Mouse to attack.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD movement', outcome: 'The player moves with WASD', importance: 1 },
    { id: 'attack', sourceText: 'Mouse to attack', outcome: 'Mouse attack hits', importance: 0.8 }
  ] }, ownerGoal);
  const executeBrowser = async code => {
    const id = /scenario: "([a-z0-9_-]+)"/.exec(code)?.[1] ?? 'boot';
    if (id === 'boot') return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: {
          shadowmove: [{ op: 'key', key: 'KeyD', ms: 450 }],
          shadowhit: [{ op: 'mouse', target: 'enemy' }, { op: 'wait', ms: 160 }]
        },
        claims: [
          { id: 'move', label: 'Generic movement', intent: 'movement', scenario: 'shadowmove', assertion: { path: 'player.x', op: 'changed' } },
          { id: 'attack', label: 'Generic attack', intent: 'to attack', scenario: 'shadowhit', assertion: { path: 'combat.hits', op: 'increased' } }
        ]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10 }, combat: { hits: 0 } } }],
      shots: [], page: { pageErrors: [] }
    } };
    const moved = id === 'shadowmove';
    return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: id, contract: true,
      snaps: [
        { label: 'before', state: { player: { x: 10 }, combat: { hits: 0 } } },
        { label: 'after', state: { player: { x: moved ? 48 : 10 }, combat: { hits: moved ? 0 : 1 } } }
      ],
      shots: [], page: { pageErrors: [] }
    } };
  };
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [], ownerGoal, requirementContract
  });
  for (const id of ['project:move', 'project:attack']) {
    const rows = result.ledger.claims.filter(row => row.id === id);
    assert.equal(rows.length, 1, id + ' must appear once');
    assert.equal(rows[0].status, 'not_run');
    assert.equal(rows[0].reason, 'PROJECT_REQUIREMENT_NOT_COVERED');
    assert.equal(rows[0].intent === 'WASD movement' || rows[0].intent === 'Mouse to attack', true);
  }
  assert.equal(result.ledger.requirementCoverage.covered, 0);
  assert.equal(result.ledger.requirementCoverage.missing, 2);
  assert.equal(result.ledger.requirementCoverage.status, 'gaps');
});

test('an exact source-text probe covers the registered row when a colliding claim uses a shorter excerpt', async () => {
  const ownerGoal = 'Make a playable top-down action game. WASD movement. Mouse to attack.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD movement', outcome: 'The player moves with WASD', importance: 1 }
  ] }, ownerGoal);
  let calls = 0;
  const executeBrowser = async () => {
    calls++;
    if (calls === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: {
          shadowmove: [{ op: 'key', key: 'KeyA', ms: 200 }],
          wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }]
        },
        claims: [
          { id: 'move', label: 'Generic movement', intent: 'movement', scenario: 'shadowmove', assertion: { path: 'player.x', op: 'changed' } },
          { id: 'wasd', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } }
        ]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10 } } }], shots: [], page: { pageErrors: [] }
    } };
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'wasdmove', contract: true,
      snaps: [{ label: 'before', state: { player: { x: 10 } } }, { label: 'after', state: { player: { x: 48 } } }],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [], ownerGoal, requirementContract });
  const rows = result.ledger.claims.filter(row => row.id === 'project:move');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'proven');
  assert.equal(rows[0].intent, 'WASD movement');
  assert.equal(result.ledger.requirementCoverage.status, 'covered');
});

test('an exact source-text probe still covers when its submitted id differs from the registered identity', async () => {
  const ownerGoal = 'Make a playable top-down action game. WASD movement. Mouse to attack.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD movement', outcome: 'The player moves with WASD', importance: 1 }
  ] }, ownerGoal);
  let calls = 0;
  const executeBrowser = async () => {
    calls++;
    if (calls === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: { wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }] },
        claims: [{ id: 'wasd', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } }]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10 } } }], shots: [], page: { pageErrors: [] }
    } };
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'wasdmove', contract: true,
      snaps: [{ label: 'before', state: { player: { x: 10 } } }, { label: 'after', state: { player: { x: 48 } } }],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [], ownerGoal, requirementContract });
  const rows = result.ledger.claims.filter(row => row.id === 'project:move');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'proven');
  assert.equal(rows[0].intent, 'WASD movement');
  assert.equal(result.ledger.claims.some(row => row.id === 'project:wasd'), false);
  assert.equal(result.ledger.requirementCoverage.status, 'covered');
});

test('Swedish registered requirements stay covered when English fixture claims reuse the same ids', async () => {
  const ownerGoal = 'Skapa ett 2D action RPG-spel i mörk fantasy med WASD-rörelse, musattacker, minst tre olika fiendetyper som jagar spelaren, hälsa, erfarenhet och nivåer, loot, inventarie, minst tre utrustningsföremål, minst tre sammanhängande områden, en boss med flera attackmönster, pausmeny, död och omstart, ljud och riktiga spelassets med animationer.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD-rörelse', outcome: 'Spelaren rör sig med WASD', importance: 1 },
    { id: 'attack', sourceText: 'musattacker', outcome: 'Musattack träffar', importance: 0.8 }
  ] }, ownerGoal);
  const executeBrowser = async code => {
    const id = /scenario: "([a-z0-9_-]+)"/.exec(code)?.[1] ?? 'boot';
    if (id === 'boot') return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: {
          wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }],
          mousehit: [{ op: 'arrange', name: 'near_enemy' }, { op: 'mouse', target: 'enemy' }, { op: 'wait', ms: 160 }]
        },
        claims: [
          { id: 'move', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } },
          { id: 'attack', label: 'Mouse attack hits', intent: 'Mouse to attack', scenario: 'mousehit', assertion: { path: 'combat.hits', op: 'increased' } },
          { id: 'wasd', label: 'WASD-rörelse flyttar spelaren', intent: 'WASD-rörelse', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } },
          { id: 'mus', label: 'Musattack träffar', intent: 'musattacker', scenario: 'mousehit', assertion: { path: 'combat.hits', op: 'increased' } }
        ]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10 }, combat: { hits: 0 } } }],
      shots: [], page: { pageErrors: [] }
    } };
    const moved = id === 'wasdmove';
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: id, contract: true,
      snaps: [
        { label: 'before', state: { player: { x: 10 }, combat: { hits: 0 } } },
        { label: 'after', state: { player: { x: moved ? 48 : 10 }, combat: { hits: moved ? 0 : 1 } } }
      ],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [], ownerGoal, requirementContract
  });
  assert.equal(result.ledger.projectPlanStatus, 'accepted');
  assert.match(result.ledger.scenarioDigest ?? '', /^[a-f0-9]{64}$/);
  for (const id of ['project:move', 'project:attack']) {
    const rows = result.ledger.claims.filter(row => row.id === id);
    assert.equal(rows.length, 1, id + ' must appear once');
    assert.equal(rows[0].status, 'proven');
  }
  assert.equal(result.ledger.claims.find(row => row.id === 'project:move').intent, 'WASD-rörelse');
  assert.equal(result.ledger.claims.find(row => row.id === 'project:attack').intent, 'musattacker');
  assert.equal(result.ledger.requirementCoverage.status, 'covered');
});

test('a registered requirement is covered only by a project probe whose intent equals its source text', async () => {
  const ownerGoal = 'Make a playable top-down action game. WASD movement. Mouse to attack.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'move', sourceText: 'WASD movement', outcome: 'The player moves with WASD', importance: 1 }
  ] }, ownerGoal);
  let calls = 0;
  const executeBrowser = async () => {
    calls++;
    if (calls === 1) return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      testPlan: {
        scenarios: { wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }] },
        claims: [{ id: 'move', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } }]
      },
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10 } } }], shots: [], page: { pageErrors: [] }
    } };
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'wasdmove', contract: true,
      snaps: [{ label: 'before', state: { player: { x: 10 } } }, { label: 'after', state: { player: { x: 48 } } }],
      shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest, claims: [], ownerGoal, requirementContract });
  assert.equal(result.ledger.projectPlanStatus, 'accepted');
  assert.equal(result.ledger.claims.find(row => row.id === 'project:move').status, 'proven');
  assert.equal(result.ledger.claims.find(row => row.id === 'project:move').evidence.path, 'player.x');
  assert.equal(result.ledger.requirementCoverage.status, 'covered');
});

test('registered requirements remain visible as not-run when the project provides no test plan', async () => {
  const ownerGoal = 'Create a puzzle game. Open the ancient door.';
  const requirementContract = validateGameRequirementContract({ objectives: [
    { id: 'door-open', sourceText: 'Open the ancient door', outcome: 'The door opens', importance: 1 }
  ] }, ownerGoal);
  const executeBrowser = async () => ({ status: 'completed', result: {
    type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
    snaps: [{ label: 'loaded', state: { scene: 'playing' } }], shots: [], page: { pageErrors: [] }
  } });
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [], ownerGoal, requirementContract });
  assert.equal(result.ledger.requirementCoverage.status, 'gaps');
  assert.equal(result.ledger.claims.find(row => row.id === 'project:door-open').status, 'not_run');
});

test('playtest revalidates a registered contract against its original owner intent', async () => {
  const intent = 'Create a puzzle game. Open the ancient door.';
  const requirementContract = validateGameRequirementContract({
    objectives: [{ id: 'door-open', sourceText: 'Open the ancient door', outcome: 'The door opens', importance: 1 }],
    gameDesign: {
      genre: 'puzzle', genreEvidence: 'puzzle game', certainty: 'explicit',
      coreLoop: 'open the ancient door', coreLoopEvidence: 'Open the ancient door',
      visualDirection: 'ancient stone', constraints: [], forbiddenPatterns: [],
      readiness: 'ready', blockingQuestion: null
    }
  }, intent);
  const executeBrowser = async () => ({ status: 'completed', result: {
    type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
    snaps: [{ label: 'loaded', state: { scene: 'playing' } }], shots: [], page: { pageErrors: [] }
  } });
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [], ownerGoal: 'Continue improving the existing game.', requirementContract
  });
  assert.equal(result.ledger.requirementCoverage.total, 1);
  assert.equal(result.ledger.claims.find(row => row.id === 'project:door-open').status, 'not_run');
});

test('the default Swedish proof prompt keeps a scenario digest when fixture claims use other excerpts', async () => {
  const ownerGoal = 'Skapa ett 2D action RPG-spel i mörk fantasy med WASD-rörelse, musattacker, minst tre olika fiendetyper som jagar spelaren, hälsa, erfarenhet och nivåer, loot, inventarie, minst tre utrustningsföremål, minst tre sammanhängande områden, en boss med flera attackmönster, pausmeny, död och omstart, ljud och riktiga spelassets med animationer.';
  const executeBrowser = async code => {
    const id = /scenario: "([a-z0-9_-]+)"/.exec(code)?.[1] ?? 'boot';
    return { status: 'completed', result: {
      type: 'playtest_scenario', scenario: id, contract: true, pageLoaded: true,
      testPlan: id === 'boot' ? {
        scenarios: {
          wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }],
          mousehit: [{ op: 'arrange', name: 'near_enemy' }, { op: 'mouse', target: 'enemy' }, { op: 'wait', ms: 160 }]
        },
        claims: [
          { id: 'move', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } },
          { id: 'attack', label: 'Mouse attack hits', intent: 'Mouse to attack', scenario: 'mousehit', assertion: { path: 'combat.hits', op: 'increased' } }
        ]
      } : null,
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 10, y: 10 } } }, { label: 'started', state: { scene: 'playing', player: { x: 10, y: 10 } } }],
      shots: [], page: { pageErrors: [] }
    } };
  };
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [{ id: 'game_starts', label: 'starts', scenario: 'boot' }],
    ownerGoal
  });
  assert.equal(result.ledger.projectPlanStatus === 'rejected', false);
  assert.match(result.ledger.scenarioDigest ?? '', /^[a-f0-9]{64}$/);
  assert.equal(result.ledger.claims.some(row => row.id === 'project:move' || row.id === 'project:attack'), false);
});

test('project claims outside the owner request are rejected, not silently trusted', async () => {
  let calls = 0;
  const executeBrowser = async () => ({ status: 'completed', result: {
    type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
    testPlan: { scenarios: { 'custom-test': [{ op: 'key', key: 'KeyE' }] },
      claims: [{ id: 'unasked', label: 'Unasked feature', intent: 'teleport to mars', scenario: 'custom-test', assertion: { op: 'truthy', path: 'player.teleport' } }] },
    snaps: [{ label: 'loaded', state: { scene: 'playing' } }], shots: [], page: { pageErrors: [] }
  } });
  const result = await runArtifactPlaytest({ executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [{ id: 'game_starts', label: 'starts', scenario: 'boot' }], ownerGoal: 'Create a puzzle game.' });
  assert.notEqual(result.run.projectPlanStatus, 'accepted');
  assert.equal(result.ledger.projectClaimCount, 0);
  assert.match(result.ledger.scenarioDigest ?? '', /^[a-f0-9]{64}$/);
});

test('the readability scenario measures in the page and switches to phone size through CDP, then back', () => {
  const code = buildPlaytestScenarioCode(URL_, 'readability', PLAYTEST_SCENARIOS.readability);
  assert.doesNotThrow(() => new Function('return ' + code));
  assert.match(code, /Emulation\.setDeviceMetricsOverride/);
  assert.match(code, /Emulation\.clearDeviceMetricsOverride/);
  assert.match(code, /NyaKit\.measureReadability/);
  assert.match(code, /readability: s\.render\.readability && s\.render\.readability\.measuring/, 'readability is only carried while measuring');
  assert.throws(() => buildPlaytestScenarioCode(URL_, 'readability', [{ op: 'viewport', width: 99999, height: 10 }]), /VIEWPORT_INVALID/);
});

test('playtest reads the kit harness first, so a game that replaces the contract keeps telemetry', async () => {
  const { buildPlaytestScenarioCode } = await import('../src/adapters/game/artifact-playtest.mjs');
  const { gameRuntimeKitSource } = await import('../src/core/game-runtime-kit.mjs');
  const code = buildPlaytestScenarioCode('https://example.test/index.html', 'attack', [{ op: 'arrange', name: 'near_enemy' }, { op: 'snap', label: 'x' }], { navigate: true });
  assert.match(code, /NyaKit\.harness \? window\.NyaKit\.harness\(\)/);
  assert.match(gameRuntimeKitSource(), /harnessApi = api/);
});


test('playtest stops scheduling scenarios when its time budget is exhausted', async () => {
  let clock = 0;
  let calls = 0;
  const executeBrowser = async () => {
    calls++;
    clock = 250;
    return { status: 'completed', result: { type: 'playtest_scenario', scenario: 'boot', contract: true, pageLoaded: true,
      snaps: [{ label: 'loaded', state: { scene: 'playing', player: { x: 0, y: 0 } } }], shots: [], page: { pageErrors: [] } } };
  };
  const result = await runArtifactPlaytest({
    executeBrowser, artifactUrl: URL_, artifactDigest: digest,
    claims: [{ id: 'game_starts', label: 'starts', scenario: 'boot' }, { id: 'movement', label: 'moves', scenario: 'move' }],
    maxMs: 100, now: () => clock
  });
  assert.equal(calls, 1, 'no more browser calls after the shared budget is exhausted');
  assert.equal(result.run.incompleteReason, 'PLAYTEST_TIME_BUDGET');
  assert.equal(result.run.scenarios.move.error, 'PLAYTEST_TIME_BUDGET');
  assert.equal(result.ledger.claims.find(row => row.id === 'movement').status, 'not_run');
});
