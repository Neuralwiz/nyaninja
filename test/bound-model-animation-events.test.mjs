import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { boundModelRuntimeSource } from '../src/core/chat-asset-bind.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { readGlb } from '../demo/studio/asset3d/asset-gltf-core.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);
const godotBin = ['godot', 'godot4', 'godot-headless'].map(name => {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.trim() : '';
}).find(Boolean) || '';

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

function attackGlb() {
  const positions = new Float32Array(24 * 3);
  const indices = new Uint16Array(36);
  const times = new Float32Array([0, 0.5]);
  const translations = new Float32Array([0, 0, 0, 0.4, 0, 0]);
  const bin = concatBytes([positions, indices, times, translations]);
  return packGlb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + indices.byteLength, byteLength: times.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + indices.byteLength + times.byteLength, byteLength: translations.byteLength }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR', max: [0.5] },
      { bufferView: 3, componentType: 5126, count: 2, type: 'VEC3' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0, name: 'Boss' }],
    scenes: [{ nodes: [0] }],
    scene: 0,
    animations: [{
      name: 'Attack',
      extras: {
        loop: true,
        events: [
          { name: 'hit', time: 0.18 },
          { name: 'sfx', time: 0.18 },
          { name: 'vfx', time: 0.18 }
        ]
      },
      samplers: [{ input: 2, output: 3 }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
    }]
  }, bin);
}

async function loadScene(glb) {
  const sha256 = createHash('sha256').update(glb).digest('hex');
  const manifest = { schema: 'nyaninja/bound-models/v1', models: [{ assetId: 'boss-1', path: 'public/assets/models/boss-1.glb', sha256, gameObjectId: 'boss' }] };
  const scene = { isScene: true, children: [], add(node) { this.children.push(node); } };
  const context = {
    window: { scene },
    crypto: globalThis.crypto,
    requestAnimationFrame: callback => setTimeout(() => callback(Date.now()), 16),
    fetch: async url => {
      if (url === 'assets/bound-models.json') return { ok: true, json: async () => manifest };
      if (url === 'public/assets/models/boss-1.glb' || url === 'assets/models/boss-1.glb') {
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
    context, scene,
    stop() {
      const node = scene.children[0];
      if (node?.animationPlayer) node.animationPlayer.running = false;
    }
  };
}

test('bound Attack clip events drive hitbox, sound and VFX in the running game', async () => {
  const glb = attackGlb();
  const loaded = await loadScene(glb);
  try {
    const node = loaded.scene.children[0];
    assert.ok(node?.animationPlayer, 'bound model must expose an animation player');
    const deadline = Date.now() + 800;
    while (Date.now() < deadline && !(node.firedAnimationEvents ?? []).some(event => event.name === 'hit')) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(node.animationPlayer.clips[0].events?.some(event => event.name === 'hit' && event.time === 0.18), true);
    assert.equal(node.firedAnimationEvents.some(event => event.name === 'hit'), true);
    assert.equal(node.pendingSfx, 'sfx');
    assert.equal(node.pendingVfx, 'vfx');
    assert.equal(node.lastAnimationEvent === 'hit' || node.lastAnimationEvent === 'sfx' || node.lastAnimationEvent === 'vfx', true);
  } finally {
    loaded.stop();
  }
});

test('Blender Attack action events survive GLB export and Godot import', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-action-events-'));
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    const built = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      resetScene: true,
      operations: [
        { op: 'reset_scene', args: {} },
        { op: 'add_primitive', args: { kind: 'cube', name: 'Body', location: [0, 0, 0.6], scale: [0.7, 0.45, 0.9] } },
        { op: 'add_armature', args: {
          name: 'Rig',
          bones: [
            { name: 'root', head: [0, 0, 0.1], tail: [0, 0, 0.7] },
            { name: 'spine', parent: 'root', head: [0, 0, 0.7], tail: [0, 0, 1.15] }
          ]
        } },
        { op: 'bind_mesh', args: { mesh: 'Body', armature: 'Rig' } },
        { op: 'add_action', args: {
          armature: 'Rig',
          name: 'Attack',
          loop: false,
          events: [{ name: 'hit', time: 0.26 }, { name: 'sfx', time: 0.26 }, { name: 'vfx', time: 0.26 }],
          keyframes: [
            { bone: 'spine', frame: 1, rotation: [0, 0, 0] },
            { bone: 'spine', frame: 8, rotation: [0.4, 0, 0] },
            { bone: 'spine', frame: 16, rotation: [0, 0, 0] }
          ]
        } },
        { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
      ]
    }, { timeoutMs: 120000 });
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 800));
    const exported = built.result?.receipts?.findLast(item => item.op === 'export_glb')?.output;
    assert.ok(exported?.path);
    const bytes = await readFile(path.join(workspace, exported.path));
    const { doc } = readGlb(bytes);
    const attack = (doc.animations || []).find(clip => clip.name === 'Attack');
    assert.ok(attack, 'exported GLB must contain the Attack clip');
    assert.equal(attack.extras?.events?.some(event => event.name === 'hit' && event.time === 0.26), true);

    if (!godotBin) {
      assert.equal(godotBin, '', 'Godot import stays not_run when the binary is absent');
      return;
    }
    const project = path.join(workspace, 'godot');
    await mkdir(project, { recursive: true });
    await writeFile(path.join(project, 'project.godot'), 'config_version=5\n[application]\nconfig/name="EventImport"\n');
    await writeFile(path.join(project, 'candidate.glb'), bytes);
    await writeFile(path.join(project, 'check_anim.gd'), [
      'extends SceneTree',
      'func _init():',
      '  var packed = load("res://candidate.glb")',
      '  if packed == null:',
      '    push_error("GLB_LOAD_FAILED")',
      '    quit(1)',
      '    return',
      '  var node = packed.instantiate()',
      '  var player = node.find_child("AnimationPlayer", true, false)',
      '  if player == null:',
      '    push_error("ANIMATION_PLAYER_MISSING")',
      '    quit(1)',
      '    return',
      '  var names = player.get_animation_list()',
      '  print("GODOT_CLIPS=" + ",".join(names))',
      '  quit(0 if names.size() > 0 else 1)',
      ''
    ].join('\n'));
    const imported = spawnSync(godotBin, ['--headless', '--path', project, '--import'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(imported.status, 0, (imported.stderr || imported.stdout || '').slice(-400));
    const checked = spawnSync(godotBin, ['--headless', '--path', project, '--script', 'check_anim.gd'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(checked.status, 0, (checked.stderr || checked.stdout || '').slice(-400));
    assert.match(checked.stdout + checked.stderr, /GODOT_CLIPS=.*Attack/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
