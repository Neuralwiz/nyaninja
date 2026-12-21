import test from 'node:test';
import assert from 'node:assert/strict';
import { countExactMatches, locateUniqueExactMatch } from '../src/core/exact-edit-match.mjs';

test('overlapping exact matches are ambiguous rather than silently unique', () => {
  assert.deepEqual(locateUniqueExactMatch('aaa', 'aa'), { status: 'ambiguous', index: 0 });
  assert.equal(countExactMatches('aaa', 'aa'), 2);
  assert.deepEqual(locateUniqueExactMatch('token aaa', 'aaa'), { status: 'unique', index: 6 });
  assert.deepEqual(locateUniqueExactMatch('abc', 'zz'), { status: 'missing', index: -1 });
});
