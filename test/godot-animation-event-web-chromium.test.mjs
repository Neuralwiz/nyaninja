import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, copyFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireGodot = process.env.NYANINJA_REQUIRE_GODOT === '1';
const requireChromium = process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true';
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

function attackGlb() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const times = new Float32Array([0, 0.5]);
  const translations = new Float32Array([0, 0, 0, 0.4, 0, 0]);
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(times.buffer), Buffer.from(translations.buffer)]);
  return packGlb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: times.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + times.byteLength, byteLength: translations.byteLength }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', max: [0.5] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0, name: 'Boss' }],
    scenes: [{ nodes: [0] }],
    scene: 0,
    animations: [{
      name: 'Attack',
      extras: {
        loop: false,
        events: [
          { name: 'hit', time: 0.18 },
          { name: 'sfx', time: 0.18 },
          { name: 'vfx', time: 0.18 },
          { name: 'hit_end', time: 0.32 }
        ]
      },
      samplers: [{ input: 1, output: 2 }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
    }]
  }, bin);
}

function readGlbEvents(bytes) {
  const jsonLen = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  const clips = {};
  for (const clip of doc.animations || []) {
    clips[clip.name] = {
      events: Array.isArray(clip.extras?.events) ? clip.extras.events : [],
      loop: clip.extras?.loop === true
    };
  }
  return clips;
}

function mediaType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.wasm')) return 'application/wasm';
  if (filePath.endsWith('.pck')) return 'application/octet-stream';
  if (filePath.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch (error) {
    if (requireChromium || requireGodot) throw error;
    return null;
  }
}

async function exportGameplayProject() {
  const provided = process.env.NYANINJA_GODOT_EXPORT_DIR;
  if (provided && existsSync(path.join(provided, 'index.html'))) return { exportDir: provided, cleanup: null };
  if (!godotBin) return null;
  const root = await mkdtemp(path.join(tmpdir(), 'nyaninja-godot-web-events-'));
  const glb = attackGlb();
  await writeFile(path.join(root, 'project.godot'), [
    'config_version=5',
    '[application]',
    'config/name="EventGameplayWeb"',
    'run/main_scene="res://gameplay.tscn"',
    '[display]',
    'window/size/viewport_width=320',
    'window/size/viewport_height=180',
    '[rendering]',
    'renderer/rendering_method="gl_compatibility"',
    'renderer/rendering_method.mobile="gl_compatibility"',
    ''
  ].join('\n'));
  await writeFile(path.join(root, 'candidate.glb'), glb);
  await writeFile(path.join(root, 'candidate.events.json'), JSON.stringify(readGlbEvents(glb)));
  await copyFile(path.join(repoRoot, 'src/adapters/game/godot-animation-event-runtime.gd'), path.join(root, 'gameplay.gd'));
  await writeFile(path.join(root, 'gameplay.tscn'), '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://gameplay.gd" id="1"]\n\n[node name="Gameplay" type="Node3D"]\nscript = ExtResource("1")\n');
  await writeFile(path.join(root, 'export_presets.cfg'), [
    '[preset.0]',
    'name="Web"',
    'platform="Web"',
    'runnable=true',
    'export_filter="all_resources"',
    'include_filter="*.glb,*.json"',
    'export_path="dist/index.html"',
    '[preset.0.options]',
    'variant/thread_support=false',
    'vram_texture_compression/for_desktop=true',
    'vram_texture_compression/for_mobile=false',
    ''
  ].join('\n'));
  await mkdir(path.join(root, 'dist'), { recursive: true });
  const imported = spawnSync(godotBin, ['--headless', '--path', root, '--import'], { encoding: 'utf8', timeout: 90000 });
  assert.equal(imported.status, 0, (imported.stderr || imported.stdout || '').slice(-500));
  const exported = spawnSync(godotBin, ['--headless', '--path', root, '--export-release', 'Web', path.join(root, 'dist/index.html')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(exported.status, 0, (exported.stderr || exported.stdout || '').slice(-800));
  assert.equal(existsSync(path.join(root, 'dist/index.html')), true);
  assert.equal(existsSync(path.join(root, 'dist/index.wasm')), true);
  assert.equal(existsSync(path.join(root, 'dist/index.pck')), true);
  return { exportDir: path.join(root, 'dist'), cleanup: root };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

test('Chromium Godot Web gameplay consumes input, hitbox events, damage, SFX and VFX', {
  timeout: 180_000,
  skip: !requireGodot && !godotBin && !process.env.NYANINJA_GODOT_EXPORT_DIR
}, async () => {
  const chromium = await loadChromium();
  if (!chromium) {
    assert.equal(requireChromium || requireGodot, false, 'Chromium is required for Godot Web gameplay proof');
    return;
  }
  const exported = await exportGameplayProject();
  if (!exported) {
    assert.equal(requireGodot, false, 'Godot Web export requires Godot, matching templates, or NYANINJA_GODOT_EXPORT_DIR');
    return;
  }
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\//, '') || 'index.html';
    const file = path.join(exported.exportDir, name);
    if (!file.startsWith(exported.exportDir) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      res.end('missing');
      return;
    }
    res.writeHead(200, { 'content-type': mediaType(file), 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
  const port = await listen(server);
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      const handshake = window.__NYANINJA_GODOT__;
      return Boolean(canvas && canvas.width > 0 && handshake?.state === 'ready' && window.__NYANINJA_GODOT_GAMEPLAY__);
    }, null, { timeout: 60000 });
    const before = await page.evaluate(() => window.__NYANINJA_GODOT_GAMEPLAY__);
    assert.equal(before.awaitingInput, true);
    assert.equal(before.inputStarted, false);
    assert.equal(before.hitboxActive, false);
    assert.equal(before.hp, 40);
    assert.equal(before.damageDealt, 0);
    assert.equal(before.sfxConsumed, 0);
    assert.equal(before.vfxConsumed, 0);
    assert.equal(before.events?.Attack?.events?.some(event => event.name === 'hit' && event.time === 0.18), true);

    await page.locator('canvas').click();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__NYANINJA_GODOT_GAMEPLAY__?.inputStarted === true, null, { timeout: 15000 });
    const started = await page.evaluate(() => window.__NYANINJA_GODOT_GAMEPLAY__);
    assert.equal(started.inputStarted, true);
    assert.equal(started.awaitingInput, false);

    await page.waitForFunction(() => window.__NYANINJA_GODOT_GAMEPLAY__?.hitboxActivated === true, null, { timeout: 15000 });
    await page.waitForFunction(() => {
      const state = window.__NYANINJA_GODOT_GAMEPLAY__;
      return Boolean(state && state.hitboxDeactivated === true && state.hitboxActive === false);
    }, null, { timeout: 15000 });
    const after = await page.evaluate(() => window.__NYANINJA_GODOT_GAMEPLAY__);
    assert.equal(after.hitboxActivated, true);
    assert.equal(after.hitboxDeactivated, true);
    assert.equal(after.hitboxActive, false);
    assert.equal(after.overlapping, true);
    assert.equal(after.damageDealt >= 10, true);
    assert.equal(after.hp <= 30, true);
    assert.equal(after.sfxConsumed >= 1, true);
    assert.equal(after.vfxConsumed >= 1, true);
    assert.equal(after.events.Attack.events.some(event => event.name === 'hit_end'), true);
  } finally {
    await browser.close();
    server.close();
    if (exported.cleanup) await rm(exported.cleanup, { recursive: true, force: true });
  }
});
