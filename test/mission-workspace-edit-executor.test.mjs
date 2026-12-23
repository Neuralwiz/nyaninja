import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMissionWorkspaceEditExecutor } from '../src/core/mission-workspace-edit-executor.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const taskWorkspace = {
  schema: 'nyaninja/mission-task-workspace/v1',
  missionId: 'mission-1', taskId: 'edit-ui', planDigest: 'a'.repeat(64),
  baseRevision: 4,
  snapshot: {
    files: [{
      path: 'src/app.js', content: 'export const value = 1;\n',
      sha256: sha256('export const value = 1;\n')
    }]
  }
};

test('workspace_apply_edits becomes a snapshot-bound candidate and never calls the shared tool', async () => {
  let reviewed = null;
  const executor = createMissionWorkspaceEditExecutor({
    reviewCandidate: async input => {
      reviewed = input;
      return { status: 'passed', reviewer: 'test-reviewer' };
    }
  });
  const result = await executor({
    task: { id: 'edit-ui', goal: 'Change one value' },
    tool: { name: 'workspace_apply_edits', effects: ['workspace.write'] },
    arguments: {
      edits: [{
        path: 'src/app.js',
        expected_sha256: sha256('export const value = 1;\n'),
        new_content: 'export const value = 2;\n'
      }]
    },
    taskWorkspace
  });
  assert.equal(result.output.status, 'applied');
  assert.equal(result.output.applied, true);
  assert.equal(result.edits.length, 1);
  assert.equal(result.edits[0].op, 'replace');
  assert.equal(result.edits[0].content, 'export const value = 2;\n');
  const review = await result.reviewCandidate({
    candidateDigest: 'b'.repeat(64), missionId: 'mission-1', taskId: 'edit-ui',
    planDigest: 'a'.repeat(64), baseRevision: 4
  });
  assert.equal(review.status, 'passed');
  assert.equal(reviewed.changedFiles[0].path, 'src/app.js');
  assert.equal(reviewed.changedFiles[0].content, 'export const value = 2;\n');
});

test('workspace_write_file becomes a snapshot-bound candidate and never calls the shared tool', async () => {
  const executor = createMissionWorkspaceEditExecutor({
    reviewCandidate: async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'test-reviewer' })
  });
  const created = await executor({
    task: { id: 'write-ui', goal: 'Create a file' },
    tool: { name: 'workspace_write_file', effects: ['workspace.write'] },
    arguments: { path: 'src/new.js', content: 'export const created = true;\n', mode: 'create', expectedSha256: null },
    taskWorkspace
  });
  assert.equal(created.output.path, 'src/new.js');
  assert.equal(created.output.sha256, sha256('export const created = true;\n'));
  assert.equal(created.edits[0].op, 'create');
  const replaced = await executor({
    task: { id: 'write-ui', goal: 'Replace a file' },
    tool: { name: 'workspace_write_file', effects: ['workspace.write'] },
    arguments: {
      path: 'src/app.js', content: 'export const value = 4;\n', mode: 'replace',
      expectedSha256: sha256('export const value = 1;\n')
    },
    taskWorkspace
  });
  assert.equal(replaced.edits[0].op, 'replace');
  await assert.rejects(() => executor({
    task: { id: 'write-ui' },
    tool: { name: 'workspace_write_file', effects: ['workspace.write'] },
    arguments: { path: 'src/app.js', content: 'stale', mode: 'replace', expectedSha256: '0'.repeat(64) },
    taskWorkspace
  }), /MISSION_WORKSPACE_WRITE_HASH_MISMATCH/);
});

test('workspace edit executor rejects unsupported tools and dry-run requests', async () => {
  const executor = createMissionWorkspaceEditExecutor({ reviewCandidate: async () => ({ status: 'passed' }) });
  await assert.rejects(() => executor({
    task: { id: 'edit-ui' }, tool: { name: 'workspace_edit_file', effects: ['workspace.write'] },
    arguments: {}, taskWorkspace
  }), /MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED/);
  await assert.rejects(() => executor({
    task: { id: 'edit-ui' }, tool: { name: 'workspace_apply_edits', effects: ['workspace.write'] },
    arguments: { dry_run: true, edits: [] }, taskWorkspace
  }), /MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED/);
});

test('workspace edit executor rejects stale file hashes against its pinned snapshot', async () => {
  const executor = createMissionWorkspaceEditExecutor({ reviewCandidate: async () => ({ status: 'passed' }) });
  await assert.rejects(() => executor({
    task: { id: 'edit-ui' }, tool: { name: 'workspace_apply_edits', effects: ['workspace.write'] },
    arguments: {
      edits: [{
        path: 'src/app.js', expected_sha256: '0'.repeat(64),
        new_content: 'export const value = 3;\n'
      }]
    },
    taskWorkspace
  }), /MISSION_WORKSPACE_EDIT_PLAN_REJECTED/);
});
