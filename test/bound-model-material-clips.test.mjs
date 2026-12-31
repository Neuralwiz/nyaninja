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

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const bin = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bin.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), at);
    at += part.byteLength;
  }
  return bin;
}

function meshBytes(vertexCount, indexCount) {
  return { positions: new Float32Array(vertexCount * 3), indices: new Uint16Array(indexCount) };
}

function riggedGlb({ materials, primitives, unnamedDefaults = false } = {}) {
  const first = meshBytes(24, 36);
  const second = meshBytes(12, 18);
  const times = new Float32Array([0, 0.5]);
  const translations = new Float32Array([0, 0, 0, 1.5, 0.25, 0]);
  const useSecond = Array.isArray(primitives) && primitives.length > 1;
  const parts = [first.positions, first.indices];
  if (useSecond) parts.push(second.positions, second.indices);
  parts.push(times, translations);
  const bin = concatBytes(parts);
  let offset = 0;
  const views = [];
  const pushView = length => {
    views.push({ buffer: 0, byteOffset: offset, byteLength: length });
    offset += length;
  };
  pushView(first.positions.byteLength);
  pushView(first.indices.byteLength);
  if (useSecond) {
    pushView(second.positions.byteLength);
    pushView(second.indices.byteLength);
  }
  pushView(times.byteLength);
  pushView(translations.byteLength);
  const timeView = useSecond ? 4 : 2;
  const translationView = timeView + 1;
  const accessors = [
    { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3' },
    { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }
  ];
  if (useSecond) {
    accessors.push(
      { bufferView: 2, componentType: 5126, count: 12, type: 'VEC3' },
      { bufferView: 3, componentType: 5123, count: 18, type: 'SCALAR' }
    );
  }
  accessors.push(
    { bufferView: timeView, componentType: 5126, count: 2, type: 'SCALAR', max: [0.5] },
    { bufferView: translationView, componentType: 5126, count: 2, type: 'VEC3' }
  );
  const defaultMaterials = unnamedDefaults
    ? [{ pbrMetallicRoughness: { baseColorFactor: [0.3, 0.5, 0.7, 1] } }]
    : [{ name: 'Hide', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 1], metallicFactor: 0.1, roughnessFactor: 0.7 } }];
  return packGlb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: views,
    accessors,
    materials: materials || defaultMaterials,
    meshes: [{ primitives: primitives || [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
    animations: [{
      name: 'Stride',
      samplers: [{ input: timeView, output: translationView }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
    }]
  }, bin);
}

function interpolatedGlb(interpolation) {
  const glb = riggedGlb();
  const jsonLen = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8').trim());
  const binAt = 20 + jsonLen;
  const binLen = glb.readUInt32LE(binAt);
  const bin = glb.subarray(binAt + 8, binAt + 8 + binLen);
  doc.animations[0].samplers[0].interpolation = interpolation;
  return packGlb(doc, bin);
}

function targetedGlb(targetNode, nodes) {
  const glb = riggedGlb();
  const jsonLen = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8').trim());
  const binAt = 20 + jsonLen;
  const binLen = glb.readUInt32LE(binAt);
  const bin = glb.subarray(binAt + 8, binAt + 8 + binLen);
  doc.nodes = nodes;
  doc.scenes = [{ nodes: [nodes.length - 1] }];
  doc.scene = 0;
  doc.animations[0].channels[0].target.node = targetNode;
  return packGlb(doc, bin);
}

function walkNodes(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walkNodes(child, visit);
}

function findMesh(scene) {
  let mesh = null;
  for (const child of scene.children || []) walkNodes(child, node => {
    if (!mesh && node.isMesh) mesh = node;
  });
  return mesh;
}

function findGltfNode(scene, index) {
  let hit = null;
  for (const child of scene.children || []) walkNodes(child, node => {
    if (!hit && node.gltfNode === index) hit = node;
  });
  return hit;
}

function twoMaterialGlb() {
  return riggedGlb({
    materials: [
      { name: 'Hide', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 1], metallicFactor: 0.1, roughnessFactor: 0.7 } },
      { name: 'Shell', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.1, 0.2, 1], metallicFactor: 0.4, roughnessFactor: 0.3 } }
    ],
    primitives: [
      { attributes: { POSITION: 0 }, indices: 1, material: 0 },
      { attributes: { POSITION: 2 }, indices: 3, material: 1 }
    ]
  });
}

function transformKey(node) {
  return JSON.stringify([node.position, node.rotation, node.scale, node.matrix, node.skeleton && node.skeleton.boneMatrices]);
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
  return {
    context, scene, sha256, manifest,
    stop() {
      for (const child of scene.children || []) walkNodes(child, node => {
        if (node.animationPlayer) node.animationPlayer.running = false;
      });
    }
  };
}

async function probe(context, glb, extras = {}) {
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
      __NYANINJA_GAMEPLAY__: { snapshot: () => ({ scene: 'playing' }) },
      ...extras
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

test('STEP animation holds its first pose until the next keyframe', async () => {
  const step = await loadScene(interpolatedGlb('STEP'));
  const linear = await loadScene(interpolatedGlb('LINEAR'));
  try {
    await new Promise(resolve => setTimeout(resolve, 110));
    const stepMesh = findMesh(step.scene);
    const linearMesh = findMesh(linear.scene);
    assert.ok(stepMesh && linearMesh);
    assert.equal(stepMesh.animationPlayer.bound, true);
    assert.equal(stepMesh.position[0], 0);
    assert.ok(linearMesh.position[0] > 0.1, 'LINEAR clip must interpolate while STEP holds');
  } finally {
    step.stop();
    linear.stop();
  }
});

test('unsupported CUBICSPLINE clips cannot masquerade as bound animation evidence', async () => {
  // CUBICSPLINE output accessors contain three values per key (tangent/pose/tangent).
  // LINEAR sampling over that layout would drive the wrong transforms.
  const glb = interpolatedGlb('CUBICSPLINE');
  const loaded = await loadScene(glb);
  try {
    const mesh = findMesh(loaded.scene);
    assert.ok(mesh);
    assert.equal(mesh.animationPlayer.bound, false);
    assert.equal(mesh.animationPlayer.running, false, 'Unsupported clip must not schedule playback');
    const before = transformKey(mesh);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(transformKey(mesh), before, 'Unsupported clip must not mutate scene nodes');
    const boot = await probe(loaded.context, glb);
    assert.equal(boot.boundModels.models[0].instantiated, false);
    assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
  } finally {
    loaded.stop();
  }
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

test('probe observes live node transforms changing for an advancing clip', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  const node = scene.children[0];
  const before = transformKey(node);
  await new Promise(resolve => setTimeout(resolve, 80));
  const after = transformKey(node);
  const boot = await probe(context, glb);
  loaded.stop();
  try {
    assert.notEqual(before, after);
    assert.equal(boot.boundModels.models[0].instantiated, true);
    assert.equal(collectBoundModelRuntimeEvidence({ scenarios: { boot } }).length, 1);
  } finally {
    loaded.stop();
  }
});

test('probe fails closed when clip time advances but node transforms stay static', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  loaded.stop();
  const node = scene.children[0];
  const clips = node.animationPlayer.clips;
  let time = 0;
  const timer = setInterval(() => { time += 0.02; }, 10);
  node.position = [0, 0, 0];
  node.rotation = [0, 0, 0, 1];
  node.scale = [1, 1, 1];
  node.animationPlayer = { bound: true, clips, get time() { return time; }, pose: 0 };
  const boot = await probe(context, glb);
  clearInterval(timer);
  loaded.stop();
  assert.equal(boot.boundModels.models[0].instantiated, false);
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
});

test('loader binds each primitive to its own GLB material index', async () => {
  const glb = twoMaterialGlb();
  const loaded = await loadScene(glb);
  const { scene } = loaded;
  try {
  loaded.stop();
  const meshes = [];
  for (const child of scene.children) walkNodes(child, node => { if (node.isMesh) meshes.push(node); });
  assert.equal(meshes.length, 2);
  assert.equal(meshes[0].material.name, 'Hide');
  assert.equal(meshes[1].material.name, 'Shell');
  assert.equal(meshes[0].material.metallic, 0.1);
  assert.equal(meshes[1].material.metallic, 0.4);
  } finally {
    loaded.stop();
  }
});

test('probe fails closed when primitive materials are swapped or collapsed', async () => {
  const glb = twoMaterialGlb();
  const swapped = await loadScene(glb);
  try {
    const meshes = [];
    for (const child of swapped.scene.children) walkNodes(child, node => { if (node.isMesh) meshes.push(node); });
    const first = meshes[0].material;
    meshes[0].material = meshes[1].material;
    meshes[1].material = first;
    const swappedBoot = await probe(swapped.context, glb);
    swapped.stop();
    assert.equal(swappedBoot.boundModels.models[0].instantiated, false);
    assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot: swappedBoot } }), []);
  } finally {
    swapped.stop();
  }

  const collapsed = await loadScene(glb);
  try {
    const meshes = [];
    for (const child of collapsed.scene.children) walkNodes(child, node => { if (node.isMesh) meshes.push(node); });
    meshes[1].material = meshes[0].material;
    const collapsedBoot = await probe(collapsed.context, glb);
    collapsed.stop();
    assert.equal(collapsedBoot.boundModels.models[0].instantiated, false);
    assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot: collapsedBoot } }), []);
  } finally {
    collapsed.stop();
  }
});

test('unnamed materials with omitted PBR factors instantiate using glTF defaults', async () => {
  const glb = riggedGlb({ unnamedDefaults: true });
  const loaded = await loadScene(glb);
  const { context, scene } = loaded;
  const material = scene.children[0].material;
  const boot = await probe(context, glb);
  loaded.stop();
  try {
  assert.equal(material.metallic, 1);
  assert.equal(material.roughness, 1);
  assert.equal(typeof material.name, 'string');
  assert.ok(material.name.length > 0);
  assert.equal(boot.boundModels.models[0].material.name, material.name);
  assert.equal(boot.boundModels.models[0].material.metallic, 1);
  assert.equal(boot.boundModels.models[0].material.roughness, 1);
  assert.equal(boot.boundModels.models[0].instantiated, true);
  assert.equal(collectBoundModelRuntimeEvidence({ scenarios: { boot } }).length, 1);
  } finally {
    loaded.stop();
  }
});

test('probe fails closed when a parent-targeted clip only moves the mesh local transform', async () => {
  const glb = targetedGlb(1, [{ mesh: 0 }, { children: [0] }]);
  const loaded = await loadScene(glb);
  const mesh = findMesh(loaded.scene) || loaded.scene.children[0];
  const parent = findGltfNode(loaded.scene, 1);
  const meshBefore = transformKey(mesh);
  await new Promise(resolve => setTimeout(resolve, 80));
  const meshAfter = transformKey(mesh);
  const boot = await probe(loaded.context, glb);
  loaded.stop();
  try {
    assert.equal(meshAfter, meshBefore);
    assert.ok(parent);
    assert.notEqual(transformKey(parent), JSON.stringify([[0, 0, 0], [0, 0, 0, 1], [1, 1, 1], null, null]));
    assert.equal(boot.boundModels.models[0].instantiated, true);
  } finally {
    loaded.stop();
  }
});

test('probe accepts a mesh-targeted clip that moves the mesh node', async () => {
  const glb = targetedGlb(0, [{ mesh: 0 }]);
  const loaded = await loadScene(glb);
  const mesh = findMesh(loaded.scene) || loaded.scene.children[0];
  const before = transformKey(mesh);
  await new Promise(resolve => setTimeout(resolve, 80));
  const after = transformKey(mesh);
  const boot = await probe(loaded.context, glb);
  loaded.stop();
  try {
    assert.notEqual(before, after);
    assert.equal(boot.boundModels.models[0].instantiated, true);
    assert.equal(collectBoundModelRuntimeEvidence({ scenarios: { boot } }).length, 1);
  } finally {
    loaded.stop();
  }
});

test('probe fails closed when a clip targets a node that is not in the scene', async () => {
  const glb = targetedGlb(3, [{ mesh: 0 }]);
  const loaded = await loadScene(glb);
  const boot = await probe(loaded.context, glb);
  loaded.stop();
  assert.equal(boot.boundModels.models[0].instantiated, false);
  assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
});

test('probe fails closed when the renderer has not drawn a frame', async () => {
  const glb = riggedGlb();
  const loaded = await loadScene(glb);
  try {
    const boot = await probe(loaded.context, glb, { renderer: { info: { render: { frame: 0 } } } });
    assert.equal(boot.boundModels.models[0].instantiated, false);
    assert.deepEqual(collectBoundModelRuntimeEvidence({ scenarios: { boot } }), []);
  } finally {
    loaded.stop();
  }
});
