import test from 'node:test';
import assert from 'node:assert/strict';
import { createRouteSegmentCases, verifyRouteSegmentResults } from '../src/repair/route-segment-evaluator.mjs';

test('route segment evaluator returns bounded, actionable holdout failures for repair feedback', () => {
  const cases = createRouteSegmentCases();
  const results = cases.map(() => ({ ok: true, value: 'wrong-result' }));
  const verification = verifyRouteSegmentResults(cases, results);
  assert.equal(verification.passed, false);
  assert.equal(verification.reason, 'HIDDEN_HOLDOUT_ASSERTION_FAILED');
  assert.equal(verification.totalCases, cases.length);
  assert.equal(verification.failures.length, Math.min(8, cases.length));
  assert.equal(typeof verification.failures[0].input, 'string');
  assert.ok(verification.failures[0].expected);
  assert.ok(verification.failures[0].actual);
});

test('route segment evaluator reports no failures for correct results', () => {
  const cases = createRouteSegmentCases();
  const results = cases.map(({ input }) => {
    const normalized = String(input).trim().toLowerCase().replace(/\s+/g, '-');
    if (!normalized || normalized === '.' || normalized === '..' || /[\\/]/.test(normalized)) {
      return { ok: false, error: 'INVALID_ROUTE_SEGMENT' };
    }
    return { ok: true, value: normalized };
  });
  const verification = verifyRouteSegmentResults(cases, results);
  assert.equal(verification.passed, true);
  assert.deepEqual(verification.failures, []);
});
