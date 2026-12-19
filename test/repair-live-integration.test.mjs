import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/repair/change-capsule.mjs';
import { resolveTrustedRepairEvaluator } from '../src/repair/evaluator-registry.mjs';
import { createXaiRepairProposalModel } from '../src/repair/xai-repair-proposal-model.mjs';
import { createCloudflareRepairExecutor } from '../src/repair/cloudflare-sandbox-executor.mjs';

test('trusted evaluator registry selects only frozen baseline Node tests', () => {
  const files = [
    { path: 'src/feature.mjs', content: 'export const value = 1;', sha256: sha256('export const value = 1;') },
    { path: 'test/feature.test.mjs', content: "import test from 'node:test';", sha256: sha256("import test from 'node:test';") },
    { path: 'node_modules/pkg/test/index.test.mjs', content: '', sha256: sha256('') }
  ];
  const result = resolveTrustedRepairEvaluator({ snapshotFiles: files });
  assert.equal(result.status, 'available');
  assert.deepEqual(result.testFiles, ['test/feature.test.mjs']);
  assert.equal(result.verification, 'pinned-project-tests-only');
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(resolveTrustedRepairEvaluator({ snapshotFiles: [files[0]] }).reason, 'NO_FROZEN_NODE_TEST_FILES');
  const oversizedSuite = Array.from({ length: 41 }, (_, index) => ({
    path: `test/case-${index}.test.mjs`, content: '', sha256: sha256('')
  }));
  assert.equal(resolveTrustedRepairEvaluator({ snapshotFiles: oversizedSuite }).reason, 'FROZEN_TEST_SUITE_TOO_LARGE');
});

test('xAI repair proposal adapter uses the live model without tools or shell execution', async () => {
  let request;
  const adapter = createXaiRepairProposalModel({
    model: {
      provider: 'xai-responses', model: 'grok-4.7',
      complete: async input => {
        request = input;
        return { kind: 'final', text: JSON.stringify({ candidates: [{
          id: 'repair-1', hypothesis: 'Fix exact source defect',
          counterHypothesis: 'The test fixture may not represent the live defect.',
          falsificationPlan: 'Run the frozen evaluator before and after the exact edit.',
          sourceEvidence: [{ path: 'src/feature.mjs', relation: 'supports', excerpt: 'export const value = 1;' }],
          edits: [{ path: 'src/feature.mjs', expectedSha256: 'a'.repeat(64), find: 'value = 1', replace: 'value = 2' }]
        }] }) };
      }
    }
  });
  const result = await adapter.propose({
    goal: 'Fix feature',
    files: [{ path: 'src/feature.mjs', content: 'export const value = 1;', sha256: 'a'.repeat(64) }],
    constraints: { allowedWritePaths: ['src/feature.mjs'] }
  });
  assert.equal(result.candidates[0].id, 'repair-1');
  assert.equal(request.tools, undefined);
  assert.equal(request.messages.length, 2);
});

test('Cloudflare executor supports frozen project-test evaluation without claiming hidden holdouts', async () => {
  const source = 'export const value = 1;';
  const testSource = "import test from 'node:test';";
  const files = [
    { path: 'src/feature.mjs', content: source, sha256: sha256(source) },
    { path: 'test/feature.test.mjs', content: testSource, sha256: sha256(testSource) }
  ];
  const digest = sha256(JSON.stringify(files.map(({ path, sha256: fileSha }) => ({ path, sha256: fileSha }))));
  const evaluator = resolveTrustedRepairEvaluator({ snapshotFiles: files });
  const executor = createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async () => ({
      status: 'completed', exitCode: 0, results: [],
      artifactDigest: sha256('artifact'), logsDigest: sha256('logs'),
      sandbox: {
        boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true },
        testSuite: { passed: true, exitCode: 0, errorCode: null }
      }
    }) },
    evaluatorId: evaluator.id, evaluatorSha256: evaluator.sha256, evaluatorSource: evaluator.source,
    evaluatorModule: evaluator.module, candidateContract: evaluator.contract
  });
  const result = await executor.evaluate({
    candidateId: 'candidate-1',
    evaluator: { id: evaluator.id, sha256: evaluator.sha256 },
    baseline: { digest, files }, candidate: { files }
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.testsPassed, true);
  assert.equal(result.sandbox.verificationMode, 'pinned-project-test-suite');
  assert.equal(Object.hasOwn(result.sandbox, 'holdoutPassed'), false);
  assert.equal(Object.hasOwn(result.sandbox, 'holdoutTotal'), false);
  assert.equal(result.sandbox.testSuite.passed, true);
});

test('Cloudflare executor fails closed when frozen project tests do not pass', async () => {
  const source = 'export const value = 1;';
  const testSource = "import test from 'node:test';";
  const files = [
    { path: 'src/feature.mjs', content: source, sha256: sha256(source) },
    { path: 'test/feature.test.mjs', content: testSource, sha256: sha256(testSource) }
  ];
  const digest = sha256(JSON.stringify(files.map(({ path, sha256: fileSha }) => ({ path, sha256: fileSha }))));
  const evaluator = resolveTrustedRepairEvaluator({ snapshotFiles: files });
  const executor = createCloudflareRepairExecutor({
    sandbox: { evaluateCandidate: async () => ({
      status: 'completed', exitCode: 0, results: [],
      sandbox: {
        boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true },
        testSuite: { passed: false, exitCode: 1, errorCode: 'PROJECT_TEST_SUITE_FAILED' }
      }
    }) },
    evaluatorId: evaluator.id, evaluatorSha256: evaluator.sha256, evaluatorSource: evaluator.source,
    evaluatorModule: evaluator.module, candidateContract: evaluator.contract
  });
  const result = await executor.evaluate({
    candidateId: 'candidate-2',
    evaluator: { id: evaluator.id, sha256: evaluator.sha256 },
    baseline: { digest, files }, candidate: { files }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.testsPassed, false);
  assert.equal(result.errorCode, 'PROJECT_TEST_SUITE_FAILED');
});
