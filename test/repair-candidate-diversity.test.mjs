import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('identical repair patches are recorded once and never consume duplicate sandbox executions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-diversity-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const evaluatorSha = sha('repair-diversity-evaluator');
    const calls = [];
    const result = await runRepairAgent({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'repair-diversity', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({
        candidates: [
          {
            id: 'first-candidate',
            hypothesis: 'Replace the literal with two',
            edits: [{
              path: 'src/value.mjs',
              expectedSha256: files[0].sha256,
              find: 'value = 1',
              replace: 'value = 2'
            }]
          },
          {
            id: 'duplicate-candidate',
            hypothesis: 'Use a different explanation for the same patch',
            edits: [{
              path: 'src/value.mjs',
              expectedSha256: files[0].sha256,
              find: 'value = 1',
              replace: 'value = 2'
            }]
          }
        ]
      }) },
      executor: { evaluate: async input => {
        calls.push(input.candidateId);
        return {
          status: 'completed',
          exitCode: 0,
          testsPassed: true,
          evaluatorSha256: input.evaluator.sha256,
          sandbox: { holdoutPassed: 4, holdoutTotal: 4 }
        };
      } }
    });

    assert.deepEqual(calls, ['first-candidate']);
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.selectedCandidateId, 'first-candidate');
    assert.equal(result.candidates.length, 2);
    assert.equal(result.candidates[0].eligible, true);
    assert.equal(result.candidates[1].eligible, false);
    assert.equal(result.candidates[1].reason, 'DUPLICATE_PATCH');
    assert.equal(result.candidates[1].duplicateOf, 'first-candidate');
    assert.equal(result.candidates[1].evaluation.status, 'not_run');
    assert.equal(result.selection.ranking.find(item => item.candidateId === 'duplicate-candidate').rejection, 'DUPLICATE_PATCH');
    assert.equal(result.capsule.candidates[1].reason, 'DUPLICATE_PATCH');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
