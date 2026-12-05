import { randomBytes } from 'node:crypto';

export const ROUTE_SEGMENT_EVALUATOR_ID = 'route-segment-hidden-holdout-v1';
export const candidateContract = Object.freeze({
  file: 'src/repair/fixtures/route-segment.mjs',
  exportName: 'normalizeRouteSegment',
  testFiles: ['scripts/repair-proof-tests/route-segment.test.mjs']
});

function expected(input) {
  const normalized = String(input).trim().toLowerCase().replace(/\s+/g, '-');
  if (!normalized || normalized === '.' || normalized === '..' || /[\\/]/.test(normalized)) {
    return { ok: false, error: 'INVALID_ROUTE_SEGMENT' };
  }
  return { ok: true, value: normalized };
}

export function createRouteSegmentCases() {
  const nonce = randomBytes(10).toString('hex');
  return [
    { input: 'Hello World' },
    { input: '' },
    { input: '   ' },
    { input: '.' },
    { input: '..' },
    { input: '../admin' },
    { input: 'admin/settings' },
    { input: 'admin\\settings' },
    { input: 'safe-' + nonce },
    { input: 'Mixed Case ' + nonce },
    { input: '../' + nonce },
    { input: 'folder/' + nonce },
    { input: 'folder\\' + nonce },
    { input: '.' + nonce },
    { input: '..' + nonce }
  ];
}

export function verifyRouteSegmentResults(cases, results) {
  if (!Array.isArray(cases) || !Array.isArray(results) || cases.length !== results.length) {
    return { passed: false, reason: 'RESULT_COUNT_MISMATCH', passedCases: 0, totalCases: Array.isArray(cases) ? cases.length : 0 };
  }
  let passedCases = 0;
  const failures = [];
  for (let index = 0; index < cases.length; index++) {
    const wanted = expected(cases[index].input);
    const actual = results[index];
    const valid = wanted.ok
      ? actual?.ok === true && actual.value === wanted.value
      : actual?.ok === false && actual.error === wanted.error;
    if (valid) {
      passedCases++;
      continue;
    }
    failures.push({
      input: String(cases[index].input).slice(0, 300),
      expected: wanted,
      actual: actual && typeof actual === 'object'
        ? {
            ok: actual.ok === true,
            value: typeof actual.value === 'string' ? actual.value.slice(0, 500) : null,
            error: typeof actual.error === 'string' ? actual.error.slice(0, 500) : null
          }
        : null
    });
  }
  return {
    passed: passedCases === cases.length,
    reason: passedCases === cases.length ? null : 'HIDDEN_HOLDOUT_ASSERTION_FAILED',
    passedCases,
    totalCases: cases.length,
    failures: failures.slice(0, 8)
  };
}


/**
 * Generic Bubblewrap evaluator contract. Candidate code only receives args;
 * all expected behavior and hidden holdout assertions remain host-side.
 */
export function createCases() {
  return createRouteSegmentCases().map(item => ({ args: [item.input], input: item.input }));
}

export function verifyResults(cases, results) {
  return verifyRouteSegmentResults(
    cases.map(item => ({ input: item.input })),
    results
  );
}
