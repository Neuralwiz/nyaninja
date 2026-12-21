/**
 * Walkability proof for top-down and action-RPG maps.
 *
 * Adapted from Neuralwiz/Ninja `src/game-playability.mjs` `proveNavGrid` at
 * `74e0d348326542cc99519e1c717c904483ec071c`. A reachable grid is not gameplay
 * proof: it does not show that the player can move, fight or pick up loot.
 */
export const NAV_GRID_SCHEMA = 'nyaninja/game-nav-grid/v1';
const LIMIT = 160 * 160;

export function proveNavGrid({ grid, starts = [], targets = [], clearance = 1 } = {}) {
  const h = Array.isArray(grid) ? grid.length : 0;
  const w = h ? grid[0].length : 0;
  if (!h || !w || w * h > LIMIT || grid.some(row => !Array.isArray(row) || row.length !== w)) {
    return { schema: NAV_GRID_SCHEMA, status: 'failed', reason: 'GRID_SHAPE' };
  }
  const dist = grid.map(row => row.map(cell => cell ? 0 : Infinity));
  for (let pass = 0; pass < 2; pass++) {
    const ys = pass ? [...Array(h).keys()].reverse() : [...Array(h).keys()];
    const xs = pass ? [...Array(w).keys()].reverse() : [...Array(w).keys()];
    for (const y of ys) for (const x of xs) {
      if (!dist[y][x]) continue;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const nx = x + dx, ny = y + dy;
        const d = nx < 0 || ny < 0 || nx >= w || ny >= h ? 1 : dist[ny][nx] + 1;
        if (d < dist[y][x]) dist[y][x] = d;
      }
    }
  }
  const inBounds = (x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < w && y < h;
  const fits = (x, y) => inBounds(x, y) && dist[y][x] >= clearance;
  const results = [];
  for (const start of starts) {
    const seen = new Uint8Array(w * h), queue = [];
    const startFits = fits(start?.x, start?.y);
    if (startFits) { seen[start.y * w + start.x] = 1; queue.push([start.x, start.y]); }
    for (let i = 0; i < queue.length; i++) {
      const [x, y] = queue[i];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (fits(nx, ny) && !seen[ny * w + nx]) { seen[ny * w + nx] = 1; queue.push([nx, ny]); }
      }
    }
    for (const target of targets) {
      const targetInBounds = inBounds(target?.x, target?.y);
      results.push({
        start, target,
        reachable: Boolean(startFits && targetInBounds && seen[target.y * w + target.x]),
        startFits,
        targetInBounds
      });
    }
  }
  const failed = results.filter(row => !row.reachable);
  const outOfBounds = results.some(row => !inBounds(row.start?.x, row.start?.y) || !row.targetInBounds);
  return {
    schema: NAV_GRID_SCHEMA,
    status: results.length && !failed.length ? 'topology_valid' : 'failed',
    reason: results.length ? (failed.length ? (outOfBounds ? 'NAV_POINT_OUT_OF_BOUNDS' : 'NAV_UNREACHABLE') : null) : 'NAV_NO_TARGETS',
    checked: results.length,
    failed,
    clearance,
    caveat: 'A reachable nav grid proves walkable cells only. It does not prove movement, combat, loot or a boss fight.'
  };
}

export function inspectNavGrid(raw) {
  if (raw == null || raw === '') {
    return {
      status: 'not_run',
      reason: 'NAV_GRID_ABSENT',
      caveat: 'A missing nav grid is not a failed game. Walkability stays not_run until a grid is present and checked.'
    };
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); }
    catch { return { status: 'failed', reason: 'NAV_GRID_INVALID_JSON' }; }
  }
  if (!parsed || parsed.schema !== NAV_GRID_SCHEMA) {
    return { status: 'failed', reason: 'NAV_SCHEMA_INVALID' };
  }
  return proveNavGrid(parsed);
}
