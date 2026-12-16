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
