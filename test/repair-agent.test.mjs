import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('repair agent turns model hypotheses into scoped patches and selects only independently verified candidate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-agent-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export function slug(value) { return String(value).trim(); }\n';
    await writeFile(join(root, 'src', 'slug.mjs'), source);
    const evaluatorSha = sha('frozen-evaluator-v1');
    const result = await runRepairAgent({
      goal: 'Reject path traversal in route slugs',
      projectRoot: root, inspectPaths: ['src/slug.mjs'], writablePaths: ['src'],
      evaluator: { id: 'slug-contract-v1', sha256: evaluatorSha, command: ['frozen-check'] },
      model: { propose: async ({ files }) => ({
        candidates: [
          { id: 'candidate-fix', hypothesis: 'Reject separators and dot segments', edits: [{
            path: 'src/slug.mjs', expectedSha256: files[0].sha256,
            find: 'return String(value).trim();',
            replace: "const text = String(value).trim(); if (!text || text === '..' || /[\\\\/]/.test(text)) throw new Error('INVALID'); return text;"
          }] },
          { id: 'candidate-weak', hypothesis: 'Trim only', edits: [{
            path: 'src/slug.mjs', expectedSha256: files[0].sha256,
            find: 'return String(value).trim();', replace: 'return String(value).trim();'
          }] }
        ]
      }) },
      executor: { evaluate: async ({ candidateId, evaluator }) => ({
        status: 'completed', exitCode: 0, evaluatorSha256: evaluator.sha256,
        testsPassed: candidateId === 'candidate-fix'
      }) }
    });
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.selectedCandidateId, 'candidate-fix');
    assert.equal(result.candidates.find(c => c.id === 'candidate-weak').eligible, false);
    assert.equal(verifyChangeCapsule(result.capsule), true);
    assert.equal(result.capsule.promotion.status, 'not_run');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('repair agent rejects protected test paths and evaluator digest mismatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-agent-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src', 'x.mjs'), source);
    const evaluatorSha = sha('trusted-evaluator');
    const result = await runRepairAgent({
      goal: 'Repair', projectRoot: root, inspectPaths: ['src/x.mjs'], writablePaths: ['src', 'test'],
      evaluator: { id: 'frozen', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [
        { id: 'protected', hypothesis: 'tamper tests', edits: [{ path: 'test/x.test.mjs', expectedSha256: files[0].sha256, find: 'x', replace: 'y' }] },
        { id: 'untrusted-evaluator', hypothesis: 'wrong runner', edits: [{ path: 'src/x.mjs', expectedSha256: files[0].sha256, find: '1', replace: '2' }] }
      ] }) },
      executor: { evaluate: async () => ({ status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: sha('different') }) }
    });
    assert.equal(result.candidates[0].eligible, false);
    assert.equal(result.candidates[0].reason, 'WRITE_SCOPE_DENIED');
    assert.equal(result.candidates[1].eligible, false);
    assert.equal(result.candidates[1].evaluation.evaluatorTrusted, false);
    assert.equal(result.status, 'no_candidate');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('repair agent refuses to run without an independent sandbox executor', async () => {
  await assert.rejects(runRepairAgent({ goal: 'repair', projectRoot: '.', inspectPaths: ['README.md'],
    writablePaths: ['src'], model: { propose: async () => ({ candidates: [] }) },
    evaluator: { id: 'e', sha256: sha('e') } }), /REPAIR_AGENT_ADAPTERS_REQUIRED/);
});
