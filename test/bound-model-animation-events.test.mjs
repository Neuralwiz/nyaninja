import { checkGodotBinding } from './godot-binding-helper.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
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
const requireGodot = process.env.NYANINJA_REQUIRE_GODOT === '1';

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

function attackGlb({ events, loop = true, clips } = {}) {
  const positions = new Float32Array(24 * 3);
  const indices = new Uint16Array(36);
  const times = new Float32Array([0, 0.5]);
  const translations = new Float32Array([0, 0, 0, 0.4, 0, 0]);
  const bin = concatBytes([positions, indices, times, translations]);
  const defaultEvents = events === undefined ? [
    { name: 'hit', time: 0.18 },
    { name: 'sfx', time: 0.18 },
    { name: 'vfx', time: 0.18 },
    { name: 'hit_end', time: 0.32 }
  ] : events;
  const animations = clips || [{
    name: 'Attack',
    extras: { loop, events: defaultEvents },
    samplers: [{ input: 2, output: 3 }],
    channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
  }, {
    name: 'Idle',
    extras: { loop: true, events: [] },
    samplers: [{ input: 2, output: 3 }],
    channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
  }];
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
    animations
  }, bin);
}

function installKit(window) {
  const audio = { played: 0, kinds: Object.create(null) };
  const vfx = { emitted: 0, drawn: 0 };
  window.NyaKit = {
    sfx(kind) {
      audio.played += 1;
      audio.kinds[kind] = (audio.kinds[kind] || 0) + 1;
      return true;
    },
    particles: {
      emit() { vfx.emitted += 1; }
    },
    drawVfxEntity() { vfx.drawn += 1; }
  };
  return { audio, vfx };
}

async function loadScene(glb, extras = {}) {
  const sha256 = createHash('sha256').update(glb).digest('hex');
  const manifest = { schema: 'nyaninja/bound-models/v1', models: [{ assetId: 'boss-1', path: 'public/assets/models/boss-1.glb', sha256, gameObjectId: 'boss' }] };
  const scene = { isScene: true, children: [], add(node) { this.children.push(node); } };
  const window = { scene, ...extras.window };
  const kit = extras.kit === false ? null : installKit(window);
  if (extras.hurtbox) window.__NYANINJA_HURTBOXES__ = [extras.hurtbox];
  const context = {
    window,
    crypto: globalThis.crypto,
    requestAnimationFrame: extras.raf === false ? undefined : (callback => setTimeout(() => callback(Date.now()), 16)),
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
  const node = scene.children[0];
  if (node?.animationPlayer) {
    node.animationPlayer.running = false;
    node.animationPlayer.play('Attack');
    node.animationPlayer.running = false;
  }
  return {
    context, scene, node, kit,
    stop() {
      if (node?.animationPlayer) node.animationPlayer.running = false;
    }
  };
}

function hitCount(node) {
  return (node.firedAnimationEvents || []).filter(event => event.name === 'hit').length;
}

test('bound Attack clip events drive hitbox, sound and VFX in the running game', async () => {
  const loaded = await loadScene(attackGlb(), { raf: true, hurtbox: { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 } });
  try {
    const node = loaded.node;
    assert.ok(node?.animationPlayer, 'bound model must expose an animation player');
    node.animationPlayer.running = true;
    const deadline = Date.now() + 800;
    while (Date.now() < deadline && !(node.firedAnimationEvents ?? []).some(event => event.name === 'hit')) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(node.animationPlayer.clips[0].events?.some(event => event.name === 'hit' && event.time === 0.18), true);
    assert.equal(node.firedAnimationEvents.some(event => event.name === 'hit'), true);
    assert.equal(loaded.kit.audio.played >= 1, true);
    assert.equal(loaded.kit.vfx.emitted >= 1, true);
    assert.equal(node.consumedSfx >= 1, true);
    assert.equal(node.consumedVfx >= 1, true);
  } finally {
    loaded.stop();
  }
});

test('hitbox activates, damages an overlapping hurtbox, then deactivates on hit_end', async () => {
  const hurtbox = { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 };
  const loaded = await loadScene(attackGlb({ loop: false }), { hurtbox });
  try {
    const { node } = loaded;
    node.animationPlayer.play('Attack');
    node.animationPlayer.step(0.1);
    assert.equal(node.hitboxActive, false);
    assert.equal(hurtbox.hp, 40);
    node.animationPlayer.step(0.1);
    assert.equal(node.hitboxActive, true);
    assert.equal(hurtbox.hp, 30);
    assert.equal(node.lastDamage, 10);
    node.animationPlayer.step(0.2);
    assert.equal(node.hitboxActive, false);
    assert.equal(hurtbox.hp, 30);
  } finally {
    loaded.stop();
  }
});

test('interrupted Attack deactivates the hitbox and does not apply later damage', async () => {
  const hurtbox = { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 };
  const loaded = await loadScene(attackGlb({ loop: false }), { hurtbox });
  try {
    const { node } = loaded;
    node.animationPlayer.play('Attack');
    node.animationPlayer.step(0.1);
    node.animationPlayer.stop();
    node.animationPlayer.step(0.3);
    assert.equal(node.hitboxActive, false);
    assert.equal(hitCount(node), 0);
    assert.equal(hurtbox.hp, 40);
  } finally {
    loaded.stop();
  }
});

test('looping Attack fires each hit once per cycle and does not duplicate within a cycle', async () => {
  const hurtbox = { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 };
  const loaded = await loadScene(attackGlb({ loop: true }), { hurtbox });
  try {
    const { node } = loaded;
    node.animationPlayer.play('Attack');
    node.animationPlayer.step(0.2);
    node.animationPlayer.step(0.05);
    assert.equal(hitCount(node), 1);
    node.animationPlayer.step(0.45);
    assert.equal(hitCount(node), 2);
    assert.equal(hurtbox.hp, 20);
  } finally {
    loaded.stop();
  }
});

test('changed playback speed still fires the hit event and a large frame does not miss it', async () => {
  const loaded = await loadScene(attackGlb({ loop: false }));
  try {
    const { node } = loaded;
    node.animationPlayer.play('Attack');
    node.animationPlayer.setSpeed(2);
    node.animationPlayer.step(0.1);
    assert.equal(hitCount(node), 1);
    node.animationPlayer.play('Attack');
    node.animationPlayer.setSpeed(1);
    node.animationPlayer.step(0.4);
    assert.equal(hitCount(node), 1);
    assert.equal(node.hitboxActive, false);
  } finally {
    loaded.stop();
  }
});

test('clip transition clears the previous hitbox and does not carry Attack events into Idle', async () => {
  const hurtbox = { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 };
  const loaded = await loadScene(attackGlb({ loop: false }), { hurtbox });
  try {
    const { node } = loaded;
    node.animationPlayer.play('Attack');
    node.animationPlayer.step(0.2);
    assert.equal(node.hitboxActive, true);
    assert.equal(hitCount(node), 1);
    node.animationPlayer.play('Idle');
    assert.equal(node.animationPlayer.clip, 'Idle');
    assert.equal(node.hitboxActive, false);
    node.animationPlayer.step(0.3);
    assert.equal(hitCount(node), 0);
    assert.equal(hurtbox.hp, 30);
  } finally {
    loaded.stop();
  }
});

test('missing events, malformed events and a distant hurtbox do not invent damage', async () => {
  const far = { id: 'hero', hp: 40, position: [8, 0, 0], radius: 0.4 };
  const silent = await loadScene(attackGlb({ events: [] }), { hurtbox: far });
  try {
    silent.node.animationPlayer.play('Attack');
    silent.node.animationPlayer.step(0.4);
    assert.equal(hitCount(silent.node), 0);
    assert.equal(silent.node.hitboxActive, false);
    assert.equal(far.hp, 40);
    assert.equal(silent.kit.audio.played, 0);
  } finally {
    silent.stop();
  }

  const malformed = await loadScene(attackGlb({
    events: [{ name: '', time: 0.1 }, { name: 'hit', time: -1 }, { time: 0.2 }, null]
  }), { hurtbox: { id: 'hero', hp: 40, position: [0, 0, 0], radius: 0.6 } });
  try {
    malformed.node.animationPlayer.play('Attack');
    malformed.node.animationPlayer.step(0.4);
    assert.equal(hitCount(malformed.node), 0);
    assert.equal(malformed.node.animationPlayer.clips[0].events.length, 0);
  } finally {
    malformed.stop();
  }

  const missed = await loadScene(attackGlb({ loop: false }), { hurtbox: far });
  try {
    missed.node.animationPlayer.play('Attack');
    missed.node.animationPlayer.step(0.2);
    assert.equal(missed.node.hitboxActive, true);
    assert.equal(far.hp, 40);
  } finally {
    missed.stop();
  }
});

async function runGodotGameplay(glb, caseName) {
  assert.ok(godotBin, 'Godot headless is required for gameplay proof');
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-godot-events-'));
  try {
    await writeFile(path.join(workspace, 'project.godot'), 'config_version=5\n[application]\nconfig/name="EventGameplay"\nrun/main_scene="res://gameplay.tscn"\n');
    await writeFile(path.join(workspace, 'candidate.glb'), glb);
    await copyFile(path.join(repoRoot, 'src/adapters/game/godot-animation-event-runtime.gd'), path.join(workspace, 'gameplay.gd'));
    await writeFile(path.join(workspace, 'gameplay.tscn'), '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://gameplay.gd" id="1"]\n\n[node name="Gameplay" type="Node3D"]\nscript = ExtResource("1")\n');
    const imported = spawnSync(godotBin, ['--headless', '--path', workspace, '--import'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(imported.status, 0, (imported.stderr || imported.stdout || '').slice(-400));
    const ran = spawnSync(godotBin, ['--headless', '--path', workspace, '--quit-after', '300'], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, NYANINJA_EVENT_CASE: caseName }
    });
    const output = `${ran.stdout || ''}\n${ran.stderr || ''}`;
    const line = output.split('\n').find(item => item.startsWith('GODOT_GAMEPLAY='));
    assert.ok(line, output.slice(-600));
    const receipt = JSON.parse(line.slice('GODOT_GAMEPLAY='.length));
    assert.equal(ran.status, 0, JSON.stringify(receipt));
    assert.equal(receipt.status, 'passed', JSON.stringify(receipt));
    return receipt;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

test('Godot gameplay runtime consumes GLB events for collision, damage, SFX and VFX', { skip: !godotBin && !requireGodot }, async () => {
  const positive = await runGodotGameplay(attackGlb({ loop: true }), 'positive');
  assert.equal(positive.damageDealt >= 10, true);
  assert.equal(positive.hp <= 30, true);
  assert.equal(positive.sfxConsumed >= 1, true);
  assert.equal(positive.vfxConsumed >= 1, true);
  assert.equal(positive.overlapping, true);
  assert.equal(positive.events.Attack.events.some(event => event.name === 'hit'), true);

  const looped = await runGodotGameplay(attackGlb({ loop: true }), 'loop');
  assert.equal(looped.cycle >= 1, true);
  assert.equal(looped.damageDealt >= 20, true);

  const sped = await runGodotGameplay(attackGlb({ loop: true }), 'speed');
  assert.equal(sped.damageDealt >= 10, true);

  const low = await runGodotGameplay(attackGlb({ loop: true }), 'lowfps');
  assert.equal(low.damageDealt >= 10, true);

  const moved = await runGodotGameplay(attackGlb({ loop: true }), 'transition');
  assert.equal(moved.clip, 'Idle');
  assert.equal(moved.hitboxActive, false);
});

test('Godot gameplay runtime rejects missing events, missed collisions and interrupted attacks', { skip: !godotBin && !requireGodot }, async () => {
  const silent = await runGodotGameplay(attackGlb({ events: [] }), 'no_events');
  assert.equal(silent.damageDealt, 0);
  assert.equal(silent.hp, 40);
  assert.equal(silent.sfxConsumed, 0);
  assert.equal(silent.vfxConsumed, 0);

  const missed = await runGodotGameplay(attackGlb({ loop: true }), 'miss');
  assert.equal(missed.damageDealt, 0);
  assert.equal(missed.hp, 40);
  assert.equal(missed.sfxConsumed >= 1, true);

  const interrupted = await runGodotGameplay(attackGlb({ loop: false }), 'interrupt');
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.damageDealt, 0);
  assert.equal(interrupted.hp, 40);
  assert.equal(interrupted.hitboxActive, false);
});

test('Blender Attack action events survive GLB export and reach Godot gameplay', { skip: !blenderAvailable }, async () => {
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
          events: [
            { name: 'hit', time: 0.26 },
            { name: 'sfx', time: 0.26 },
            { name: 'vfx', time: 0.26 },
            { name: 'hit_end', time: 0.4 }
          ],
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
      assert.equal(requireGodot, false, 'Godot headless is required for gameplay proof');
      return;
    }
    const hydrated = await checkGodotBinding(bytes, path.join(workspace, 'bound'), godotBin);
    const receipt = await runGodotGameplay(hydrated, 'positive');
    assert.equal(receipt.events.Attack.events.some(event => event.name === 'hit'), true);
    assert.equal(receipt.damageDealt >= 10, true);
    assert.equal(receipt.sfxConsumed >= 1, true);
    assert.equal(receipt.vfxConsumed >= 1, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
