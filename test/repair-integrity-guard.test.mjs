import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectRepairPatchIntegrity } from '../src/repair/repair-integrity-guard.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('integrity guard rejects empty catches, forced exits and skipped tests', () => {
  const result = inspectRepairPatchIntegrity([
    { path: 'src/repair.mjs', find: 'return value;', replace: 'try { return value; } catch {}' },
    { path: 'test/repair.test.mjs', find: '// test comment', replace: 'test.skip("temporary", () => {});' },
    { path: 'src/exit.mjs', find: 'return true;', replace: 'process.exit(0); return true;' }
  ]);
  assert.equal(result.status, 'rejected');
  assert.equal(result.passed, false);
  assert.deepEqual(result.findings.map(item => item.code).sort(), [
    'EMPTY_CATCH_SWALLOWS_ERROR', 'FORCED_ZERO_EXIT', 'TEST_SKIPPED_IN_PATCH'
  ]);
  assert.match(result.guardDigest, /^[a-f0-9]{64}$/);
});

test('integrity guard detects weakened assertions and accepts focused ordinary edits', () => {
  const weakened = inspectRepairPatchIntegrity([{
    path: 'test/feature.test.mjs', find: 'assert.equal(actual, expected);', replace: 'assert.ok(actual);'
  }]);
  assert.equal(weakened.passed, false);
  assert.ok(weakened.findings.some(item => item.code === 'TEST_ASSERTIONS_WEAKENED'));
  assert.equal(inspectRepairPatchIntegrity([{
    path: 'src/feature.mjs', find: 'return value;', replace: 'return normalize(value);'
  }]).passed, true);
});

test('repair agent rejects integrity-violating candidates before sandbox execution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-integrity-guard-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export function run() { return true; }\n';
    await writeFile(join(root, 'src/run.mjs'), source);
    let executorCalls = 0;
    const evaluatorSha = sha('integrity-guard-evaluator');
    const result = await runRepairAgent({
      goal: 'Make the function safer', projectRoot: root, inspectPaths: ['src/run.mjs'], writablePaths: ['src'],
      evaluator: { id: 'frozen-evaluator', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'swallow-error', hypothesis: 'Suppress errors',
        edits: [{ path: 'src/run.mjs', expectedSha256: files[0].sha256,
          find: 'return true;', replace: 'try { return true; } catch {}' }]
      }] }) },
      executor: { evaluate: async () => {
        executorCalls += 1;
        return { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluatorSha };
      } }
    });
    assert.equal(executorCalls, 0);
    assert.equal(result.status, 'no_candidate');
    assert.equal(result.candidates[0].reason, 'PATCH_INTEGRITY_REJECTED');
    assert.equal(result.candidates[0].integrity.status, 'rejected');
    assert.match(result.candidates[0].integrity.guardDigest, /^[a-f0-9]{64}$/);
    assert.equal(result.repairEpisode.candidates[0].integrity.status, 'rejected');
    assert.equal(result.repairEpisode.candidates[0].integrity.guardDigest, result.candidates[0].integrity.guardDigest);
    assert.equal(result.candidates[0].evaluation.status, 'not_run');
    assert.equal(result.candidates[0].eligible, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
