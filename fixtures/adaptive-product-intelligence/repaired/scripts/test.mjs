import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';

assert.equal(existsSync('server.mjs'), true);
assert.equal(existsSync('public/index.html'), true);
