import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectNavGrid, proveNavGrid } from '../src/core/game-nav-grid.mjs';

const open = [
  [1, 1, 1, 1, 1],
  [1, 0, 0, 0, 1],
  [1, 0, 1, 0, 1],
  [1, 0, 0, 0, 1],
  [1, 1, 1, 1, 1]
];

test('nav grid proves a walkable path and rejects a sealed target', () => {
  const passed = proveNavGrid({ grid: open, starts: [{ x: 1, y: 1 }], targets: [{ x: 3, y: 3 }], clearance: 1 });
  assert.equal(passed.status, 'topology_valid');
  const sealed = open.map(row => row.slice());
  sealed[3][3] = 1;
  const failed = proveNavGrid({ grid: sealed, starts: [{ x: 1, y: 1 }], targets: [{ x: 3, y: 3 }], clearance: 1 });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.reason, 'NAV_UNREACHABLE');
});

test('missing nav grids stay not_run', () => {
  assert.equal(inspectNavGrid(null).status, 'not_run');
  assert.equal(inspectNavGrid({ schema: 'nyaninja/game-nav-grid/v1', grid: open, starts: [{ x: 1, y: 1 }], targets: [{ x: 3, y: 3 }] }).status, 'topology_valid');
});
