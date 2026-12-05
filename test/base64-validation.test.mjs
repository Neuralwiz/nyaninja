import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { decodeCanonicalBase64 } from '../src/core/base64-validation.mjs';

test('canonical base64 decoding accepts valid payloads and returns bytes', () => {
  const encoded = Buffer.from('asset bytes').toString('base64');
  const result = decodeCanonicalBase64(encoded, 32);
  assert.equal(result.ok, true);
  assert.equal(Buffer.from(result.bytes).toString('utf8'), 'asset bytes');
});

test('canonical base64 decoding rejects malformed and non-canonical input', () => {
  assert.deepEqual(decodeCanonicalBase64('%%%=', 32), { ok: false, reason: 'invalid' });
  assert.deepEqual(decodeCanonicalBase64('YQ', 32), { ok: false, reason: 'invalid' });
  assert.deepEqual(decodeCanonicalBase64('', 32), { ok: false, reason: 'invalid' });
});

test('canonical base64 decoding rejects oversized input before decoding', () => {
  const encoded = Buffer.alloc(8 * 1024 * 1024 + 1, 0x41).toString('base64');
  assert.deepEqual(decodeCanonicalBase64(encoded, 8 * 1024 * 1024), { ok: false, reason: 'too_large' });
});

test('canonical base64 decoding handles multi-megabyte payloads without recursive regex backtracking', () => {
  const raw = Buffer.alloc(8 * 1024 * 1024, 0x41);
  const result = decodeCanonicalBase64(raw.toString('base64'), raw.byteLength);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.byteLength, raw.byteLength);
});
