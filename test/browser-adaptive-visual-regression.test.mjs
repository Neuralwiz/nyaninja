import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeVisualSummary, evaluateVisualAttention } from '../src/adapters/browser/browser-visual-attention.mjs';

const frame = (width = 390, height = 844) => ({
  ok: true, width, height, grid: Array(24 * 24).fill(128)
});

test('normalized prior observation can be reused for identical pixels', () => {
  const current = frame();
  const result = evaluateVisualAttention({ previous: normalizeVisualSummary(current), current });
  assert.equal(result.reason, 'UNCHANGED');
  assert.equal(result.reuseCached, true);
});

test('viewport changes invalidate visual cache even with identical luminance', () => {
  const result = evaluateVisualAttention({ previous: normalizeVisualSummary(frame()), current: frame(844, 390) });
  assert.equal(result.reason, 'VIEWPORT_CHANGED');
  assert.equal(result.reuseCached, false);
  assert.deepEqual(result.changedRegion, { x: 0, y: 0, w: 844, h: 390 });
});

test('prediction mismatch prevents reuse of an unchanged frame', () => {
  const current = frame();
  const result = evaluateVisualAttention({ previous: normalizeVisualSummary(current), current, prediction: { status: 'mismatch' } });
  assert.equal(result.level, 'reason');
  assert.equal(result.reuseCached, false);
});
