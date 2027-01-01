import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserRepairDiagnosticAdapter } from '../src/adapters/browser/repair-diagnostics.mjs';
import { artifactObservationUrlDigest } from '../src/runner/artifact-browser-contract.mjs';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';

const sha = value => createHash('sha256').update(value).digest('hex');
const artifact = { artifactDigest: sha('artifact'), workspaceRevision: 7, url: 'https://preview.example/artifact?token=bound' };
const identity = { artifactDigest: artifact.artifactDigest, workspaceRevision: artifact.workspaceRevision, sourceCommitSha: 'a'.repeat(40) };
const input = {
  operationId: 'reproduce_external_failure',
  budgetMs: 1000,
  baseline: { digest: sha('baseline') },
  evaluator: { sha256: sha('evaluator') },
  identity
};

test('Browser Run adapter reproduces errors only for the exact artifact and revision', async () => {
  let inspected = null;
  const adapter = createBrowserRepairDiagnosticAdapter({
    getArtifact: () => artifact,
    inspectArtifact: async value => {
      inspected = value;
      return {
        status: 'failed', artifactDigest: artifact.artifactDigest,
        workspaceRevision: artifact.workspaceRevision, url: artifact.url,
        pageErrors: ['TypeError: render is not a function'],
        consoleErrors: [], resourceErrors: [], failedImages: [],
        readyState: 'complete', screenshotCaptured: true
      };
    }
  });
  const result = await adapter.diagnose(input);
  assert.equal(result.outcome, 'supports_hypothesis');
  assert.equal(result.evidence.errorCount, 1);
  assert.equal(result.identity.workspaceRevision, 7);
  assert.equal(inspected.artifact.url, artifact.url);
  assert.equal(inspected.signal.aborted, false);
  assert.equal(adapter.diagnosticAdapter.enforcesDeadline, true);
  assert.match(adapter.diagnosticAdapter.sha256, /^[a-f0-9]{64}$/);
});

test('diagnostic evidence binds a signed artifact URL without returning its capability token', async () => {
  const digest = sha('signed-artifact');
  const projectId = 'a'.repeat(32);
  const token = Buffer.from(JSON.stringify({
    v: 1, projectId, executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: digest, expiresAt: Date.now() + 60_000
  })).toString('base64url') + '.' + 's'.repeat(43);
  const signed = { artifactDigest: digest, workspaceRevision: 7, url: 'https://preview.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + token + '/dist/index.html' };
  const adapter = createBrowserRepairDiagnosticAdapter({
    getArtifact: () => signed,
    inspectArtifact: async () => ({
      status: 'inspected', artifactDigest: digest, workspaceRevision: 7,
      url: 'v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html',
      urlDigest: artifactObservationUrlDigest(signed.url),
      readyState: 'complete', screenshotCaptured: true, pageErrors: [], consoleErrors: [],
      resourceErrors: [], failedImages: []
    })
  });
  const result = await adapter.diagnose({ ...input, identity: { ...identity, artifactDigest: digest } });
  assert.equal(result.outcome, 'refutes_hypothesis');
  assert.equal(result.evidence.urlDigest, artifactObservationUrlDigest(signed.url));
  assert.equal(JSON.stringify(result).includes(token), false);
  const wrongProject = Buffer.from(JSON.stringify({
    v: 1, projectId: 'b'.repeat(32), executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: digest, expiresAt: Date.now() + 60_000
  })).toString('base64url') + '.' + 's'.repeat(43);
  const wrongDigest = Buffer.from(JSON.stringify({
    v: 1, projectId, executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: sha('other-artifact'), expiresAt: Date.now() + 60_000
  })).toString('base64url') + '.' + 's'.repeat(43);
  for (const slot of ['not-a-token', 'garbage.token', token, wrongProject, wrongDigest]) {
    const leaked = createBrowserRepairDiagnosticAdapter({
      getArtifact: () => ({ ...signed, url: signed.url.replace(token, slot) }),
      inspectArtifact: async () => ({
        status: 'inspected', artifactDigest: digest, workspaceRevision: 7,
        url: 'v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html',
        readyState: 'complete', screenshotCaptured: true, pageErrors: [], consoleErrors: [],
        resourceErrors: [], failedImages: []
      })
    });
    const observed = await leaked.diagnose({ ...input, identity: { ...identity, artifactDigest: digest } });
    assert.equal(observed.outcome, 'inconclusive');
    assert.equal(JSON.stringify(observed).includes(slot), false);
  }
});

test('redacted diagnostic identity stays inconclusive for another origin, token, or forged payload', async () => {
  const digest = sha('signed-artifact');
  const projectId = 'a'.repeat(32);
  const tokenFor = extra => Buffer.from(JSON.stringify({
    v: 1, projectId, executionNamespaceId: 'exec-' + 'e'.repeat(64),
    artifactDigest: digest, expiresAt: Date.now() + 60_000, ...extra
  })).toString('base64url') + '.' + 's'.repeat(43);
  const token = tokenFor({});
  const otherToken = tokenFor({ expiresAt: Date.now() + 90_000 });
  const forged = tokenFor({ projectId: 'b'.repeat(32) });
  const signedUrl = slot => 'https://preview.example/v1/projects/' + projectId + '/artifacts/' + digest + '/' + slot + '/dist/index.html';
  const signed = { artifactDigest: digest, workspaceRevision: 7, url: signedUrl(token) };
  const cases = [
    { observed: signedUrl(token).replace('https://preview.example', 'https://other.example'), label: 'origin' },
    { observed: signedUrl(otherToken), label: 'token' },
    { observed: signedUrl(forged), label: 'forged' }
  ];
  for (const item of cases) {
    const adapter = createBrowserRepairDiagnosticAdapter({
      getArtifact: () => signed,
      inspectArtifact: async () => ({
        status: 'inspected', artifactDigest: digest, workspaceRevision: 7,
        url: 'v1/projects/' + projectId + '/artifacts/' + digest + '/dist/index.html',
        urlDigest: artifactObservationUrlDigest(item.observed),
        readyState: 'complete', screenshotCaptured: true, pageErrors: [], consoleErrors: [],
        resourceErrors: [], failedImages: []
      })
    });
    const result = await adapter.diagnose({ ...input, identity: { ...identity, artifactDigest: digest } });
    assert.equal(result.outcome, 'inconclusive', item.label);
    assert.equal(result.evidence.reason, 'BROWSER_DIAGNOSTIC_IDENTITY_MISMATCH');
    assert.equal(JSON.stringify(result).includes(token), false);
    assert.equal(JSON.stringify(result).includes(otherToken), false);
    assert.equal(JSON.stringify(result).includes(forged), false);
  }
});

test('a clean inspection refutes the browser-failure hypothesis but does not claim product tests passed', async () => {
  const adapter = createBrowserRepairDiagnosticAdapter({
    getArtifact: () => artifact,
    inspectArtifact: async () => ({
      status: 'inspected', artifactDigest: artifact.artifactDigest,
      workspaceRevision: 7, url: artifact.url, readyState: 'complete',
      screenshotCaptured: true, pageErrors: [], consoleErrors: [],
      resourceErrors: [], failedImages: []
    })
  });
  const result = await adapter.diagnose(input);
  assert.equal(result.outcome, 'refutes_hypothesis');
  assert.equal(result.evidence.errorCount, 0);
});

test('adapter refuses stale artifacts and mismatched workspace revisions without opening a browser', async () => {
  let calls = 0;
  const adapter = createBrowserRepairDiagnosticAdapter({
    getArtifact: () => ({ ...artifact, workspaceRevision: 6 }),
    inspectArtifact: async () => { calls++; throw new Error('must not inspect'); }
  });
  const result = await adapter.diagnose(input);
  assert.equal(result.outcome, 'inconclusive');
  assert.equal(result.evidence.reason, 'BROWSER_ARTIFACT_NOT_BOUND_TO_REPAIR_SNAPSHOT');
  assert.equal(calls, 0);
});

test('adapter enforces its deadline and returns inconclusive rather than a false pass', async () => {
  const adapter = createBrowserRepairDiagnosticAdapter({
    getArtifact: () => artifact,
    budgetMs: 1000,
    inspectArtifact: async ({ signal }) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(null), { once: true });
    })
  });
  const result = await adapter.diagnose(input);
  assert.equal(result.outcome, 'inconclusive');
  assert.equal(result.evidence.reason, 'BROWSER_DIAGNOSTIC_DEADLINE_EXCEEDED');
  assert.equal(result.deadlineEnforced, true);
});
