import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProjectEngine } from '../src/adapters/game/project-engine-detection.mjs';

test('detects a root Godot project before generic package or HTML entrypoints', () => {
  assert.deepEqual(detectProjectEngine([
    { path: 'package.json' }, { path: 'index.html' }, { path: 'project.godot' },
    { path: 'export_presets.cfg' }
  ]), {
    engine: 'godot', status: 'declared', projectFile: 'project.godot', exportPresets: true, reason: null
  });
});

test('keeps Godot project identity when export presets are missing', () => {
  assert.deepEqual(detectProjectEngine([{ path: 'project.godot' }, { path: 'index.html' }]), {
    engine: 'godot', status: 'declared', projectFile: 'project.godot', exportPresets: false,
    reason: 'GODOT_EXPORT_PRESETS_MISSING'
  });
});

test('does not classify nested project.godot files as the workspace engine', () => {
  assert.equal(detectProjectEngine([{ path: 'examples/project.godot' }, { path: 'index.html' }]).engine, 'web');
});

test('reports invalid and unknown snapshots without guessing an engine', () => {
  assert.equal(detectProjectEngine(null).status, 'inconclusive');
  assert.equal(detectProjectEngine([{ path: 'README.md' }]).engine, 'unknown');
});

test('production project_build gates root Godot projects before the generic build runner', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  const godotGate = source.indexOf("if (projectEngine.engine === 'godot')");
  const assetHydration = source.indexOf('loadProjectBinaryAssetsForExecution(projectCoordinator, env.GAME_ASSETS', godotGate);
  const genericBuild = source.indexOf('result = await runNinjaBuildPlan({', godotGate);
  assert.ok(godotGate >= 0, 'Godot routing guard must be present');
  assert.ok(assetHydration > godotGate, 'Godot projects must be gated before asset hydration');
  assert.ok(genericBuild > assetHydration, 'Godot projects must be gated before generic build execution');
  const guard = source.slice(godotGate, assetHydration);
  assert.match(guard, /GODOT_PRODUCTION_TOOLCHAIN_NOT_CONFIGURED/);
  assert.match(guard, /exportStatus: 'not_run'/);
  assert.match(guard, /publicationStatus: 'not_run'/);
  assert.match(guard, /runtimeStatus: 'not_run'/);
  assert.match(guard, /gameplayStatus: 'not_run'/);
});
