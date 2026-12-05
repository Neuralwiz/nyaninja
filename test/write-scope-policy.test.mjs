import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeWriteSet, getProtectedPaths, PROTECTED_PATHS, WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';

test('model-visible protected paths are the exact authoritative write-policy patterns', () => {
  assert.deepEqual(getProtectedPaths(), [...PROTECTED_PATHS]);
});

test('protected repair and verifier files remain denied inside a broad writable directory', () => {
  const result = authorizeWriteSet([
    'src/repair/repair-agent.mjs',
    'src/repair/bubblewrap-executor.mjs',
    'src/repair/route-segment-evaluator.mjs',
    'src/repair/ollama-model.mjs'
  ], { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src/repair'] });
  assert.equal(result.allowed, false);
  assert.equal(result.denied.length, 4);
  assert.ok(result.denied.every(item => item.reason === 'PROTECTED_PATH'));
});
