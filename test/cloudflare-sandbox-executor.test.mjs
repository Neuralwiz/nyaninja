import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCloudflareRepairExecutor } from '../src/repair/cloudflare-sandbox-executor.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('Cloudflare repair executor forwards only complete hash-verified files to the pinned sandbox', async () => {
  const evaluatorSource = 'export const candidateContract = {};';
  const evaluatorSha256 = sha(evaluatorSource);
  const baselineFiles = [{ path: 'src/app.mjs', content: 'export const app = 1;', sha256: sha('export const app = 1;') }];
  const candidateFiles = [{ path: 'src/app.mjs', content: 'export const app = 2;', sha256: sha('export const app = 2;') }];
  const baselineDigest = sha(JSON.stringify([{ path: baselineFiles[0].path, sha256: baselineFiles[0].sha256 }]));
  let received;
  const evaluatorModule = {
    candidateContract: { file: 'src/app.mjs', exportName: 'app', testFiles: [] },
    createCases: async () => [{ args: [] }],
    verifyResults: async (_cases, results) => ({ passed: results[0]?.ok === true, passedCases: 1, totalCases: 1, failures: [] })
  };
  const executor = createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async input => {
      received = input;
      return { status: 'completed', exitCode: 0, results: [{ ok: true, value: 2 }], artifactDigest: 'a'.repeat(64), logsDigest: 'b'.repeat(64), sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } } };
    } },
    evaluatorId: 'pinned-contract-v1',
    evaluatorSha256,
    evaluatorSource,
    evaluatorModule
  });
  const result = await executor.evaluate({
    candidateId: 'candidate-1',
    evaluator: { id: 'pinned-contract-v1', sha256: evaluatorSha256 },
    baseline: { digest: baselineDigest, files: baselineFiles },
    candidate: { files: candidateFiles }
  });
  assert.equal(executor.requiresLocalWorkspace, false);
  assert.equal(received.candidateId, 'candidate-1');
  assert.equal(received.baseline.digest, baselineDigest);
  assert.deepEqual(received.candidate.files, candidateFiles);
  assert.deepEqual(received.contract, evaluatorModule.candidateContract);
  assert.deepEqual(received.cases, [{ args: [] }]);
  assert.equal(result.status, 'completed');
  assert.equal(result.testsPassed, true);
});

test('Cloudflare repair executor fails closed on unpinned evaluators, stale snapshots and sensitive files', async () => {
  const evaluatorSource = 'export const candidateContract = {};';
  const evaluatorSha256 = sha(evaluatorSource);
  const evaluatorModule = { candidateContract: { file: 'src/app.mjs', exportName: 'app', testFiles: [] }, createCases: async () => [{ args: [] }], verifyResults: async () => ({ passed: true }) };
  const sandbox = { evaluateCandidate: async () => ({ status: 'completed', exitCode: 0, results: [{ ok: true }], sandbox: { boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } } }) };
  assert.throws(() => createCloudflareRepairExecutor({
    sandbox, evaluatorId: 'contract', evaluatorSha256: '0'.repeat(64), evaluatorSource
  }), /EVALUATOR_NOT_PINNED/);
  const executor = createCloudflareRepairExecutor({ sandbox, evaluatorId: 'contract', evaluatorSha256, evaluatorSource, evaluatorModule });
  const baselineFiles = [{ path: 'src/app.mjs', content: 'x', sha256: sha('x') }];
  const baselineDigest = sha(JSON.stringify([{ path: 'src/app.mjs', sha256: sha('x') }]));
  await assert.rejects(executor.evaluate({
    evaluator: { id: 'contract', sha256: evaluatorSha256 },
    baseline: { digest: '0'.repeat(64), files: baselineFiles },
    candidate: { files: baselineFiles }
  }), /BASELINE_DIGEST_MISMATCH/);
  await assert.rejects(executor.evaluate({
    evaluator: { id: 'contract', sha256: evaluatorSha256 },
    baseline: { digest: baselineDigest, files: [{ path: '.env', content: 'x', sha256: sha('x') }] },
    candidate: { files: baselineFiles }
  }), /BASELINE_FILE_INVALID|SENSITIVE_PATH_DENIED/);
});


test('Cloudflare repair executor exposes only a fully pinned deadline-enforcing runtime diagnostic adapter', () => {
  const evaluatorSource = 'export const candidateContract = {};';
  const evaluatorModule = {
    candidateContract: { file: 'src/app.mjs', exportName: 'app', testFiles: [] },
    createCases: async () => [{ args: [] }],
    verifyResults: async () => ({ passed: true, passedCases: 1, totalCases: 1, failures: [] })
  };
  const diagnosticAdapter = { id: 'browser-run-v1', sha256: sha('browser-adapter'), enforcesDeadline: true };
  const diagnose = async input => ({ operationId: input.operationId });
  const executor = createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async () => ({}) },
    evaluatorId: 'pinned', evaluatorSha256: sha(evaluatorSource),
    evaluatorSource, evaluatorModule, diagnosticAdapter, diagnose
  });
  assert.deepEqual(executor.diagnosticAdapter, diagnosticAdapter);
  assert.equal(executor.diagnose, diagnose);
  assert.throws(() => createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async () => ({}) },
    evaluatorId: 'pinned', evaluatorSha256: sha(evaluatorSource),
    evaluatorSource, evaluatorModule, diagnosticAdapter
  }), /DIAGNOSTIC_ADAPTER_INVALID/);
  assert.throws(() => createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async () => ({}) },
    evaluatorId: 'pinned', evaluatorSha256: sha(evaluatorSource),
    evaluatorSource, evaluatorModule,
    diagnosticAdapter: { ...diagnosticAdapter, enforcesDeadline: false }, diagnose
  }), /DIAGNOSTIC_ADAPTER_INVALID/);
});
