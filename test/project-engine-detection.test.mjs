import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProjectEngine, deriveProjectRuntimeRequirements, selectProjectRuntimeTarget } from '../src/adapters/game/project-engine-detection.mjs';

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

test('runtime selection stays verification_required until adapters supply conformance receipts', () => {
  const web = selectProjectRuntimeTarget({
    files: [{ path: 'index.html' }],
    requirementContract: {
      intent: 'Create a playable game with keyboard controls',
      gameDesign: { coreLoop: 'move and solve the chamber' },
      objectives: [{ outcome: 'keyboard input moves the player' }]
    }
  });
  assert.equal(web.status, 'verification_required');
  assert.equal(web.reason, 'RUNTIME_CANDIDATES_UNAVAILABLE');
  assert.equal(web.selected, null);
  assert.deepEqual(web.requiredCapabilities, ['runtime.web_export', 'runtime.input']);
  const godot = deriveProjectRuntimeRequirements([{ path: 'project.godot' }]);
  assert.equal(godot.declaredEngine.engine, 'godot');
  assert.ok(godot.requiredCapabilities.includes('runtime.scene_graph'));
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
  assert.match(guard, /runGodotProductionBuild/);
  assert.match(guard, /godotSourceRevision\(snapshot\)/);
  assert.match(guard, /godotBuildAttemptId\(/);
  assert.match(guard, /executeProbe/);
  assert.match(guard, /executeBrowserScoped/);
  assert.doesNotMatch(guard, /publishArtifact:\s*(?:async\s*)?\(/);
  assert.match(source, /selectProjectRuntimeTarget/);
  assert.match(source, /runtimeSelection/);
});
