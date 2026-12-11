import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('GitHub connection page JavaScript parses as a browser module', () => {
  const path = fileURLToPath(new URL('../demo/studio/connections.js', import.meta.url));
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' }));
});
