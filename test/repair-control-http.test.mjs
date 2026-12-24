import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertRoleCredentialSeparation,
  errorResponse,
  jobFromPath,
  projectFromPath,
  readJson,
  response,
  statusFor
} from '../src/runner/repair-control-http.mjs';

test('JSON responses stay no-store and fail closed on oversized or non-object bodies', async () => {
  const ok = response(200, { ok: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ok.json(), { ok: true });

  await assert.rejects(
    () => readJson(new Request('https://repair.example/jobs', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}'
    })),
    /REPAIR_CONTROL_JSON_REQUIRED/
  );
  await assert.rejects(
    () => readJson(new Request('https://repair.example/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '[]'
    })),
    /REPAIR_CONTROL_JSON_OBJECT_REQUIRED/
  );
  await assert.rejects(
    () => readJson(new Request('https://repair.example/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload: 'x'.repeat(70 * 1024) })
    })),
    /REPAIR_CONTROL_BODY_TOO_LARGE/
  );
});

test('path identifiers and credential maps keep the existing fail-closed contract', () => {
  assert.equal(projectFromPath('project-1'), 'project-1');
  assert.throws(() => projectFromPath('%2e%2e'), /REPAIR_CONTROL_PROJECT_ID_INVALID/);
  assert.equal(jobFromPath('a'.repeat(32)), 'a'.repeat(32));
  assert.throws(() => jobFromPath('not-a-job'), /REPAIR_CONTROL_JOB_ID_INVALID/);

  const token = 'o'.repeat(32);
  const runner = 'r'.repeat(32);
  const verifier = 'v'.repeat(32);
  assert.deepEqual(assertRoleCredentialSeparation({
    OPERATOR_API_TOKEN: token,
    RUNNER_CREDENTIALS_JSON: JSON.stringify({ 'runner-a': runner }),
    VERIFIER_CREDENTIALS_JSON: JSON.stringify({ 'verifier-a': verifier })
  }), {
    runners: { 'runner-a': runner },
    verifiers: { 'verifier-a': verifier }
  });
  assert.throws(() => assertRoleCredentialSeparation({
    OPERATOR_API_TOKEN: token,
    RUNNER_CREDENTIALS_JSON: JSON.stringify({ 'runner-a': token }),
    VERIFIER_CREDENTIALS_JSON: JSON.stringify({ 'verifier-a': verifier })
  }), /REPAIR_CONTROL_ROLE_CREDENTIALS_CONFIG_INVALID/);
});

test('error mapping preserves authorization, missing-resource and validation status codes', async () => {
  assert.equal(statusFor('REPAIR_CONTROL_UNAUTHORIZED'), 401);
  assert.equal(statusFor('MISSION_NOT_FOUND'), 404);
  assert.equal(statusFor('REPAIR_CONTROL_BODY_TOO_LARGE'), 400);
  const denied = errorResponse(new Error('REPAIR_CONTROL_UNAUTHORIZED'));
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), { ok: false, error: 'REPAIR_CONTROL_UNAUTHORIZED' });
});
