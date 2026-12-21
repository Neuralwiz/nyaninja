import { createHash } from 'node:crypto';
import { canonicalJson } from '../../core/journal.mjs';

export const BROWSER_VISUAL_SCHEMA = 'nyaninja/browser-visual/v1';
const GRID = 24;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

const finite = value => Number.isFinite(value);
const clampByte = value => Math.max(0, Math.min(255, Math.round(value)));

export function normalizeVisualSummary(visual) {
  if (!visual || visual.ok !== true || !Array.isArray(visual.grid) || visual.grid.length !== GRID * GRID) return null;
  if (!Number.isSafeInteger(visual.width) || !Number.isSafeInteger(visual.height) || visual.width < 1 || visual.height < 1) return null;
  const grid = visual.grid.map(clampByte);
  const meanLuminance = finite(visual.meanLuminance) ? visual.meanLuminance : grid.reduce((sum, value) => sum + value, 0) / (grid.length * 255);
  const luminanceStdDev = finite(visual.luminanceStdDev) ? visual.luminanceStdDev : 0;
  return {
    schema: BROWSER_VISUAL_SCHEMA,
    width: visual.width,
    height: visual.height,
    gridSize: GRID,
    grid,
    meanLuminance,
    luminanceStdDev,
    blackFrame: visual.blackFrame === true || (meanLuminance < 0.06 && luminanceStdDev < 0.04),
    digest: digest({ width: visual.width, height: visual.height, grid })
  };
}

function changedCells(previous, next, threshold = 18) {
  const cells = [];
  for (let index = 0; index < next.grid.length; index++) {
    if (Math.abs((previous.grid[index] ?? 0) - next.grid[index]) >= threshold) cells.push(index);
  }
  return cells;
}

function regionFromCells(cells, gridSize, width, height) {
  if (!cells.length) return null;
  let minX = gridSize, minY = gridSize, maxX = 0, maxY = 0;
  for (const index of cells) {
    const x = index % gridSize, y = Math.floor(index / gridSize);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const cellW = width / gridSize, cellH = height / gridSize;
  return {
    x: Math.round(minX * cellW),
    y: Math.round(minY * cellH),
    w: Math.round((maxX - minX + 1) * cellW),
    h: Math.round((maxY - minY + 1) * cellH)
  };
}

/**
 * System 1 attention: compare cached luminance grids and escalate only when the cheap
 * signal is missing, contradictory or visually broken. This never authorizes an action.
 */
export function evaluateVisualAttention({ previous = null, current = null, diagnostics = null, prediction = null } = {}) {
  const visual = normalizeVisualSummary(current);
  // Previous observations already contain a normalized summary, without the raw ok flag.
  const prior = normalizeVisualSummary(previous?.schema === BROWSER_VISUAL_SCHEMA
    ? { ...previous, ok: true }
    : previous?.gridSize === GRID && Array.isArray(previous.grid)
      ? { ...previous, ok: true }
      : previous);
  const consoleErrors = Array.isArray(diagnostics?.consoleErrors) ? diagnostics.consoleErrors.length : 0;
  const pageErrors = Array.isArray(diagnostics?.pageErrors) ? diagnostics.pageErrors.length : 0;
  const reasons = [];
  if (!visual) reasons.push('PIXELS_NOT_RUN');
  if (visual?.blackFrame) reasons.push('BLACK_FRAME');
  if (consoleErrors || pageErrors) reasons.push('PAGE_ERRORS');
  if (prediction?.status === 'mismatch') reasons.push('PREDICTION_MISMATCH');

  if (!visual) {
    return {
      schema: 'nyaninja/browser-attention/v1',
      level: 'reason',
      reason: reasons[0] ?? 'PIXELS_NOT_RUN',
      reasons,
      changedCells: 0,
      changedRegion: null,
      reuseCached: false
    };
  }
  if (!prior) {
    return {
      schema: 'nyaninja/browser-attention/v1',
      level: reasons.length ? 'reason' : 'reflex',
      reason: reasons[0] ?? 'FIRST_OBSERVATION',
      reasons,
      changedCells: visual.grid.length,
      changedRegion: { x: 0, y: 0, w: visual.width, h: visual.height },
      reuseCached: false,
      visualDigest: visual.digest
    };
  }
  if (prior.width !== visual.width || prior.height !== visual.height) {
    return {
      schema: 'nyaninja/browser-attention/v1', level: 'reason',
      reason: reasons[0] ?? 'VIEWPORT_CHANGED', reasons,
      changedCells: visual.grid.length,
      changedRegion: { x: 0, y: 0, w: visual.width, h: visual.height },
      reuseCached: false, visualDigest: visual.digest
    };
  }
  const cells = changedCells(prior, visual);
  const unchanged = cells.length === 0 && prior.digest === visual.digest;
  if (unchanged && !reasons.length) {
    return {
      schema: 'nyaninja/browser-attention/v1',
      level: 'reflex',
      reason: 'UNCHANGED',
      reasons,
      changedCells: 0,
      changedRegion: null,
      reuseCached: true,
      visualDigest: visual.digest
    };
  }
  const focused = cells.length > 0 && cells.length <= Math.ceil(visual.grid.length * 0.35);
  return {
    schema: 'nyaninja/browser-attention/v1',
    level: reasons.length || !focused ? 'reason' : 'reflex',
    reason: reasons[0] ?? (focused ? 'CHANGED_REGION' : 'WIDE_CHANGE'),
    reasons,
    changedCells: cells.length,
    changedRegion: regionFromCells(cells, visual.gridSize, visual.width, visual.height),
    reuseCached: false,
    visualDigest: visual.digest
  };
}
