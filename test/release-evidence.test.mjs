import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { verifyReleaseEvidence } from '../scripts/release-evidence.mjs';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const now = 1800000000000;
const expected = { repository: 'Neuralwiz/nyaninja', target: 'production', releaseId: 'release-1', commit: 'a'.repeat(40), tree: 'b'.repeat(40), policy: 'c'.repeat(64), environment: 'd'.repeat(64), artifact: 'e'.repeat(64) };
const requiredChecks = ['syntax', 'integration'];
const evidence = { schema: 'nyaninja/release-evidence/v1', ...expected, issuedAt: now - 1000, expiresAt: now + 60000, checks: requiredChecks.map(name => ({ name, status: 'passed' })) };
const signatureFor = value => sign(null, Buffer.from(canonicalJson(value)), privateKey).toString('base64');
const check = (value = evidence, overrides = {}) => verifyReleaseEvidence({ evidence: value, signature: signatureFor(value), publicKey, expected, requiredChecks, now, ...overrides });
test('valid evidence binds all required checks and identities', () => assert.equal(check().status, 'passed'));
test('signed but mismatched identities and missing or failed checks are rejected', () => {
  for (const field of Object.keys(expected)) assert.equal(check({ ...evidence, [field]: '0'.repeat(expected[field].length) }).status, 'failed');
  for (const checks of [[], [evidence.checks[0], evidence.checks[0]], [{ name: 'syntax', status: 'passed' }, { name: 'integration', status: 'failed' }]]) assert.equal(check({ ...evidence, checks }).status, 'failed');
});
test('forged signature and empty trusted policy fail closed', () => {
  assert.equal(check(evidence, { signature: 'invalid' }).status, 'failed');
  assert.equal(check(evidence, { signature: signatureFor(evidence) + '\n' }).status, 'failed');
  assert.equal(check(evidence, { requiredChecks: [] }).status, 'failed');
  assert.equal(check(evidence, { publicKey: generateKeyPairSync('ed25519').publicKey }).status, 'failed');
});

test('release scope and validity prevent cross-target and expired evidence', () => {
  for (const change of [{ repository: 'other/repo' }, { target: 'staging' }, { releaseId: 'old-release' }, { expiresAt: now }, { issuedAt: now + 1 }, { expiresAt: now + 7200000 }]) assert.equal(check({ ...evidence, ...change }).status, 'failed');
  assert.equal(check(evidence, { publicKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey }).status, 'failed');
});
