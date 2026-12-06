import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

test('runtime exposes the bounded repair loop through the same Pattern Engine and Repair Agent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-runtime-repair-loop-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src/value.mjs'), source, 'utf8');
    const evaluatorSha256 = sha256('runtime-frozen-evaluator');
    const runtime = createNyaNinjaRuntime({ runId: 'runtime-repair-loop-test', projectId: 'project-runtime-1', missionId: 'mission-runtime-1' });
    const result = await runtime.runRepairAgentLoop({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'runtime-evaluator', sha256: evaluatorSha256 },
      repairContext: { failureEvidence: { source: 'gameplay', artifactDigest: 'a'.repeat(64), mechanics: [{ mechanic: 'combat', status: 'failed' }] } },
      model: {
        provider: 'test',
        model: 'test-model',
        propose: async ({ files }) => ({
          candidates: [{
            id: 'runtime-fix',
            hypothesis: 'Update the exported value',
            edits: [{
              path: 'src/value.mjs',
              expectedSha256: files[0].sha256,
              find: 'value = 1',
              replace: 'value = 2'
            }]
          }]
        })
      },
      executor: {
        id: 'runtime-test-sandbox',
        environment: { network: 'unshared', filesystem: 'read-only' },
        evaluate: async ({ evaluator }) => ({
          status: 'completed',
          exitCode: 0,
          testsPassed: true,
          evaluatorSha256: evaluator.sha256,
          sandbox: { networkBlocked: true, workspaceReadOnly: true }
        })
      }
    }, { maxAttempts: 1 });

    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.selectedCandidateId, 'runtime-fix');
    assert.equal(result.patternLearning.status, 'recorded');
    assert.equal(runtime.journal.entries.filter(entry => entry.kind === 'repair_episode').length, 1);
    assert.equal(runtime.journal.entries.find(entry => entry.kind === 'repair_episode').input.episode.episodeId.startsWith('repair_'), true);
    assert.equal(await runtime.journal.verify(), true);
    assert.equal(result.repairLoopJournal.status, 'recorded');
    const loopReceipt = runtime.journal.entries.find(entry => entry.kind === 'repair_loop');
    assert.equal(loopReceipt.input.finalCapsuleSha256, result.capsule.capsuleSha256);
    assert.equal(loopReceipt.input.attempts[0].repairEpisodeSha256.length, 64);
    assert.equal(result.capsule.identity.projectId, 'project-runtime-1');
    assert.equal(result.capsule.identity.missionId, 'mission-runtime-1');
    assert.deepEqual(result.capsule.failureEvidence, { source: 'gameplay', artifactDigest: 'a'.repeat(64), mechanics: [{ mechanic: 'combat', status: 'failed' }] });
    assert.equal(result.capsule.environment.execution, 'runtime-test-sandbox');
    assert.equal(result.capsule.environment.repairLoop.attempts.length, 1);
    assert.equal(verifyChangeCapsule(result.capsule), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
