import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { redactSensitiveText } from '../src/core/secret-redaction.mjs';

test('shared secret redactor removes common credentials but preserves integrity digests', () => {
  const digest = createHash('sha256').update('artifact identity').digest('hex');
  const input = [
    'Bearer private-bearer-token',
    'GITHUB_PAT=github_pat_abcdefghijklmnopqrstuvwxyz',
    'DATABASE_URL=postgres://private-user:private-pass@db.example/app',
    'xai-abcdefghijklmnop123456',
    'artifactDigest=' + digest,
    'build completed'
  ].join('\n');
  const output = redactSensitiveText(input);
  assert.doesNotMatch(output, /private-bearer-token|github_pat_abcdefghijklmnopqrstuvwxyz|private-user|private-pass|xai-abcdefghijklmnop123456/);
  assert.ok(output.includes(digest), 'SHA-256 evidence must remain intact');
  assert.ok(output.includes('build completed'));
});
