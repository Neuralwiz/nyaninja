import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { boundModelRuntimeSource } from '../src/core/chat-asset-bind.mjs';
import { buildPlaytestScenarioCode } from '../src/adapters/game/artifact-playtest.mjs';
import { collectBoundModelRuntimeEvidence } from '../src/core/project-asset-audit.mjs';

const URL_ = 'https://nyaninja.example/v1/projects/p/artifacts/x/y/dist/index.html';

function packGlb(doc, bin) {
  const jsonBytes = Buffer.from(JSON.stringify(doc));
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

function riggedGlb() {
  const positions = new Float32Array(24 * 3);
  const indices = new Uint16Array(36);
  const times = new Float32Array([0, 0.5]);
  const bin = new Uint8Array(positions.byteLength + indices.byteLength + times.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength);
  bin.set(new Uint8Array(times.buffer), positions.byteLength + indices.byteLength);
  return packGlb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + indices.byteLength, byteLength: times.byteLength }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR', max: [0.5] }
    ],
    materials: [{ name: 'Hide', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 1], metallicFactor: 0.1, roughnessFactor: 0.7 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    animations: [{ name: 'Stride', samplers: [{ input: 2, output: 2 }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }]
  }, bin);
}

async function loadScene(glb) {
  const sha256 = createHash('sha256').update(glb).digest('hex');
  const manifest = { schema: 'nyaninja/bound-models/v1', models: [{ assetId: 'hero-1', path: 'public/assets/models/hero-1.glb', sha256, gameObjectId: 'hero' }] };
  const scene = { isScene: true, children: [], add(node) { this.children.push(node); } };
  const context = {
    window: { scene },
    crypto: globalThis.crypto,
    requestAnimationFrame: callback => setTimeout(() => callback(Date.now()), 16),
    fetch: async url => {
      if (url === 'assets/bound-models.json') return { ok: true, json: async () => manifest };
      if (url === 'public/assets/models/hero-1.glb' || url === 'assets/models/hero-1.glb') {
        return { ok: true, arrayBuffer: async () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) };
      }
      return { ok: false };
    }
  };
  runInNewContext(boundModelRuntimeSource({ sha256 }), context);
  for (let i = 0; i < 40 && context.window.__NYANINJA_BOUND_MODELS__?.status === 'not_run'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return { context, scene, sha256, manifest, stop() { const player = scene.children[0] && scene.children[0].animationPlayer; if (player) player.running = false; } };
}

async function probe(context, glb) {
  const page = {
    location: new URL(URL_),
    crypto: globalThis.crypto,
    TextDecoder,
    fetch: async url => url === 'public/assets/models/hero-1.glb' || url === 'assets/models/hero-1.glb'
      ? { ok: true, arrayBuffer: async () => glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) }
      : { ok: false },
    window: {
      ...context.window,
      __nyaPlaytest: { frames: 2 },
      __NYANINJA_GAMEPLAY__: { snapshot: () => ({ scene: 'playing' }) }
    },
    setTimeout
  };
  const code = buildPlaytestScenarioCode(URL_, 'boot', [{ op: 'snap', label: 'after' }]);
  assert.ok(code.length < 24000);
  const boot = await runInNewContext(code, {
    browser: {
      cdp: async ({ method, params: { expression } }) => {
        assert.equal(method, 'Runtime.evaluate');
        const value = runInNewContext(expression, page);
        return { result: { value: value && typeof value.then === 'function' ? await value : value } };
      }
    },
    setTimeout
  })();
  return boot;
}

test('bound-model loader carries GLB materials and advancing clips into the live scene', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.status, 'loaded');
  const node = scene.children[0];
  assert.equal(node.material.name, 'Hide');
  assert.equal(node.material.color.join(','), '0.2,0.4,0.6,1');
  assert.equal(node.animationPlayer.bound, true);
  assert.equal(node.animations[0].name, 'Stride');
  assert.equal(node.animations[0].duration, 0.5);
  const boot = await probe(context, glb);
  const row = boot.boundModels.models[0];
  assert.equal(row.material.name, 'Hide');
  assert.equal(row.clips[0].name, 'Stride');
  assert.equal(row.instantiated, true);
  assert.equal(collectBoundModelRuntimeEvidence({ scenarios: { boot } }).length, 1);
  loaded.stop();
});

test('probe fails closed when the loader strips the GLB material', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  scene.children[0].material = null;
  const boot = await probe(context, glb);
  loaded.stop();
  assert.equal(boot.boundModels.models[0].instantiated, false);
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
});

test('probe fails closed when GLB clips are present but not bound', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  loaded.stop();
  scene.children[0].animationPlayer = null;
  scene.children[0].animations = null;
  const boot = await probe(context, glb);
  assert.equal(boot.boundModels.models[0].instantiated, false);
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
});

test('probe fails closed when a bound clip never advances', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  loaded.stop();
  const player = scene.children[0].animationPlayer;
  player.time = 0;
  player.pose = 0;
  scene.children[0].animationPlayer = { ...player, bound: true, clips: player.clips, time: 0, pose: 0 };
  const boot = await probe(context, glb);
  assert.equal(boot.boundModels.models[0].instantiated, false);
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
});
