import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSlotProject } from '../src/adapters/slots/slot-project-inspector.mjs';

function fixture(files) {
  const reads = [];
  return {
    reads,
    readFile: async ({ path, maxChars }) => {
      reads.push(path);
      const content = files[path];
      return content === undefined ? null : {
        content: content.slice(0, maxChars),
        sha256: 'a'.repeat(64),
        version: 3,
        nextOffset: content.length > maxChars ? maxChars : null
      };
    }
  };
}

test('detects a Frankstudio-style slot architecture and keeps math claims unverified', async () => {
  const files = {
    'package.json': '{"name":"frankstudio-game","scripts":{"build":"vite build"}}',
    'Aurelion/src/math/engine.ts': \`
      export const REELS = 6;
      export const ROWS = 5;
      export const MATH_PROFILE = { id: 'AURELION-96', targetRtp: 0.96, rtpBandLow: 0.94, rtpBandHigh: 0.98, maxWinX: 10000 };
      export function evaluate(grid) { return grid; }
      export function fillGrid(opts, rng) { return rng(); }
    \`,
    'Aurelion/src/math/round.ts': 'export function playPaidSpin(bet, opts, rng) { return tumbleCycle(fillGrid(opts, rng), bet, 1, opts, rng); }',
    'Aurelion/src/math/rng.ts': 'export function mulberry32(seed) { return () => seed / 4294967296; }',
    'Aurelion/scripts/print-rtp.ts': 'for (let i=0; i<spins; i++) playPaidSpin(1, {}, rng);',
    'Aurelion/src/game/slot.ts': 'export class SlotGame { spin() {} }',
    'public/games/slots/aurelion/symbols/wild.png': 'image',
    'public/games/slots/aurelion/screens/reel-bg.webp': 'image',
    'public/games/slots/aurelion/audio/spin.wav': 'audio'
  };
  const f = fixture(files);
  const result = await inspectSlotProject({
    files: Object.keys(files).map(path => ({ path, sha256: 'b'.repeat(64), version: 2 })),
    readFile: f.readFile
  });

  assert.equal(result.detection.status, 'slot_domain_detected');
  assert.equal(result.detection.confidence, 'high');
  assert.ok(result.detection.matchedSignals.includes('reel_grid'));
  assert.ok(result.architecture.mathSources.some(file => file.path.endsWith('engine.ts')));
  assert.ok(result.architecture.runtimeSources.some(file => file.path.endsWith('slot.ts')));
  assert.ok(result.architecture.simulationSources.includes('Aurelion/scripts/print-rtp.ts'));
  assert.equal(result.architecture.declaredProfiles[0].declarations.targetRtp, 0.96);
  assert.equal(result.architecture.declaredProfiles[0].status, 'source_declared_unverified');
  assert.equal(result.assets.byRole.symbols, 1);
  assert.equal(result.assets.byRole.screens, 1);
  assert.equal(result.assets.byRole.audio, 1);
  assert.ok(result.limits.some(limit => limit.includes('not proof')));
  assert.ok(f.reads.includes('Aurelion/src/math/round.ts'));
});

test('does not classify a generic canvas game as a slot from incidental randomness', async () => {
  const files = {
    'src/game.js': 'const randomEnemy = Math.random(); function updateGrid() {}',
    'src/player.js': 'function movePlayer() {}'
  };
  const f = fixture(files);
  const result = await inspectSlotProject({ files: Object.keys(files).map(path => ({ path })), readFile: f.readFile });
  assert.equal(result.detection.status, 'not_detected');
  assert.equal(result.detection.confidence, 'none');
});

test('bounds source reads and excludes generated and vendor directories', async () => {
  const files = {
    'node_modules/slot-engine/index.js': 'REELS SYMBOLS RTP playPaidSpin mulberry32',
    'dist/slots/game.js': 'REELS SYMBOLS RTP playPaidSpin mulberry32',
    'slots/game/math.ts': 'export const REELS = 5; export const PAYS = {};',
    'slots/game/round.ts': 'export function playPaidSpin() { return tumble(); }',
    'slots/game/rng.ts': 'export function rng() { return 0.5; }',
    'scripts/print-rtp.ts': 'simulateRtp();'
  };
  const f = fixture(files);
  const result = await inspectSlotProject({ files: Object.keys(files).map(path => ({ path })), readFile: f.readFile });
  assert.equal(f.reads.includes('node_modules/slot-engine/index.js'), false);
  assert.equal(f.reads.includes('dist/slots/game.js'), false);
  assert.ok(result.inventory.inspectedChars <= 100000);
  assert.ok(result.inventory.inspectedFileCount <= 64);
});

test('rejects invalid inspector inputs', async () => {
  await assert.rejects(() => inspectSlotProject({ files: [], readFile: null }), /SLOT_PROJECT_INSPECTOR_INPUT_INVALID/);
});


test('samples independent slot titles instead of exhausting the first game folder', async () => {
  const files = {};
  for (const title of ['Aurelion', 'Moolympus', 'Ashfall Phoenix', 'Neon Kitsune', 'The Grift']) {
    files[title + '/src/math/engine.ts'] = 'export const REELS = 6; export const PAYS = {};';
    files[title + '/src/math/round.ts'] = 'export function playPaidSpin() { return tumble(); }';
    files[title + '/src/math/rng.ts'] = 'export function mulberry32() { return 0.5; }';
    files[title + '/scripts/print-rtp.ts'] = 'simulateRtp();';
  }
  const f = fixture(files);
  const result = await inspectSlotProject({
    files: Object.keys(files).map(path => ({ path })),
    readFile: f.readFile
  });
  const selectedTitles = new Set(result.inspectedFiles.map(file => file.path.split('/')[0]));
  assert.deepEqual([...selectedTitles].sort(), ['Ashfall Phoenix', 'Aurelion', 'Moolympus', 'Neon Kitsune', 'The Grift']);
});
