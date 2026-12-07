import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorkspaceEditTools } from '../src/tools/workspace-edit.mjs';

const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');

function memoryCoordinator(initial = {}) {
  const files = new Map(Object.entries(initial).map(([path, content]) => [path, {
    content, sha256: sha(content), version: 1
  }]));
  const commits = [];
  let revision = 0;
  return {
    files, commits,
    async readWorkspaceFile({ path, offset = 0, maxChars = 24000 }) {
      const file = files.get(path);
      if (!file) return null;
      const content = file.content.slice(offset, offset + maxChars);
      const nextOffset = offset + content.length < file.content.length ? offset + content.length : null;
      return { content, sha256: file.sha256, nextOffset };
    },
    async applyWorkspaceEdits({ batchId, edits }) {
      commits.push({ batchId, edits });
      const stored = [];
      for (const edit of edits) {
        if (edit.expectedSha256 !== (files.get(edit.path)?.sha256 ?? null)) {
          throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
        }
        if (edit.op === 'delete') files.delete(edit.path);
        else files.set(edit.path, {
          content: edit.content, sha256: sha(edit.content),
          version: (files.get(edit.path)?.version ?? 0) + 1
        });
        const file = files.get(edit.path);
        stored.push({ path: edit.path, sha256: file?.sha256 ?? null, version: file?.version ?? null, revision: revision + 1 });
      }
      const previousRevision = revision;
      revision++;
      return { files: stored, previousRevision, revision, appliedAt: '2026-12-07T00:00:00.000Z' };
    }
  };
}

test('workspace_edit_file is unavailable without the atomic workspace coordinator', () => {
  assert.deepEqual(createWorkspaceEditTools({ projectCoordinator: {} }), []);
});

test('registers a single-file exact replacement with the shared atomic edit engine', async () => {
  const coordinator = memoryCoordinator({ 'src/game.js': 'const speed = 1;\n' });
  const events = [];
  const [tool] = createWorkspaceEditTools({ projectCoordinator: coordinator, emit: event => events.push(event) });

  assert.equal(tool.name, 'workspace_edit_file');
  assert.equal(tool.risk, 'write');
  assert.deepEqual(tool.effects, ['workspace.write']);
  assert.deepEqual(tool.inputSchema.required, ['path', 'oldString', 'newString', 'expectedSha256']);

  const before = coordinator.files.get('src/game.js').sha256;
  const result = await tool.execute({
    path: 'src/game.js',
    oldString: 'speed = 1',
    newString: 'speed = 3',
    expectedSha256: before
  });

  assert.equal(result.status, 'applied');
  assert.equal(result.applied, true);
  assert.equal(result.files[0].old_sha256, before);
  assert.equal(result.files[0].new_sha256, sha('const speed = 3;\n'));
  assert.equal(coordinator.files.get('src/game.js').content, 'const speed = 3;\n');
  assert.equal(coordinator.commits.length, 1);
  assert.equal(events.at(-1).type, 'workspace.edits_completed');
});

test('rejects a stale hash without committing or changing the workspace', async () => {
  const original = 'const speed = 1;\n';
  const coordinator = memoryCoordinator({ 'src/game.js': original });
  const [tool] = createWorkspaceEditTools({ projectCoordinator: coordinator });

  const result = await tool.execute({
    path: 'src/game.js', oldString: 'speed = 1', newString: 'speed = 2',
    expectedSha256: '0'.repeat(64)
  });

  assert.equal(result.status, 'rejected');
  assert.equal(result.applied, false);
  assert.equal(result.errors[0].code, 'HASH_MISMATCH');
  assert.equal(coordinator.commits.length, 0);
  assert.equal(coordinator.files.get('src/game.js').content, original);
});

test('rejects ambiguous matches unless replaceAll is explicitly requested', async () => {
  const original = 'const a = 1;\nconst b = 1;\n';
  const coordinator = memoryCoordinator({ 'src/game.js': original });
  const [tool] = createWorkspaceEditTools({ projectCoordinator: coordinator });

  const rejected = await tool.execute({
    path: 'src/game.js', oldString: '= 1', newString: '= 2',
    expectedSha256: sha(original)
  });
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.errors[0].code, 'REPLACE_MATCH_NOT_UNIQUE');
  assert.equal(coordinator.commits.length, 0);

  const applied = await tool.execute({
    path: 'src/game.js', oldString: '= 1', newString: '= 2',
    expectedSha256: sha(original), replaceAll: true
  });
  assert.equal(applied.status, 'applied');
  assert.equal(coordinator.files.get('src/game.js').content, 'const a = 2;\nconst b = 2;\n');
  assert.equal(coordinator.commits.length, 1);
});
