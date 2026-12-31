import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { logRedactedArtifactRequest } from '../src/runner/artifact-browser-contract.mjs';

test('Worker fetch logs artifact requests only after launch codes and grants are redacted', () => {
  const workerSource = readFileSync(new URL('../src/runner/worker.mjs', import.meta.url), 'utf8');
  assert.match(workerSource, /logRedactedArtifactRequest/);
  assert.match(workerSource, /observeArtifactRequest\(request\)/);

  const projectId = 'a'.repeat(32);
  const digest = 'd'.repeat(64);
  const code = 'c'.repeat(43);
  const grantId = 'g'.repeat(43);
  const accessJwt = 'cf-access-jwt-value-' + 'a'.repeat(24);
  const logs = [];
  const original = console.info;
  console.info = (...args) => { logs.push(args); };
  try {
    logRedactedArtifactRequest(new Request(
      'https://nyaninja.example/v1/projects/' + projectId + '/artifact-launch?code=' + code,
      { headers: { cookie: 'CF_Authorization=' + accessJwt + '; __Host-nyaninja_artifact=' + grantId } }
    ));
    logRedactedArtifactRequest(new Request(
      'https://artifacts.example/v1/projects/' + projectId + '/artifacts/' + digest + '/dist/%2e%2e/index.html?code=' + code,
      { headers: { cookie: '__Host-nyaninja_artifact=' + grantId } }
    ));
  } finally {
    console.info = original;
  }
  const serialized = JSON.stringify(logs);
  assert.equal(logs.length, 2);
  assert.equal(serialized.includes(code), false);
  assert.equal(serialized.includes(grantId), false);
  assert.equal(serialized.includes(accessJwt), false);
  assert.match(serialized, /artifact-launch/);
  assert.match(serialized, /CF_Authorization/);
  assert.match(serialized, /"cookiePresent":true/);
});
