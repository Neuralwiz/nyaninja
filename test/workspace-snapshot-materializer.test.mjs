import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { materializeWorkspaceSnapshot } from '../src/runner/workspace-snapshot.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const snapshotPrefix = 'nyaninja:project-execution-snapshot:v1:';
function makeSnapshot(entries, revision = 7) {
  const files = entries.map(([path, content], index) => {
    const bytes = Buffer.from(content, 'utf8');
    return { path, content, sha256: sha256(bytes), size: bytes.byteLength, version: index + 1 };
  }).sort((a, b) => a.path.localeCompare(b.path));
  const manifest = {
    schema: 'nyaninja/project-execution-snapshot/v1',
    revision,
    files: files.map(({ path, sha256: digest, size, version }) => ({ path, sha256: digest, size, version }))
  };
  const manifestSha256 = sha256(JSON.stringify(manifest));
  return {
    ...manifest,
    snapshotId: sha256(snapshotPrefix + manifestSha256).slice(0, 32),
    manifestSha256,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    files
  };
}
async function temporaryParent() {
  return mkdtemp(join(tmpdir(), 'nyaninja-materializer-test-'));
}

test('materializer verifies and reconstructs the exact immutable project snapshot', async () => {
  const parent = await temporaryParent();
  let workspace;
  try {
    const snapshot = makeSnapshot([
      ['index.html', '<main>snapshot v1</main>'],
      ['src/game/main.js', 'export const level = 1;']
    ]);
    workspace = await materializeWorkspaceSnapshot(snapshot, { parentDirectory: parent });
    assert.equal(workspace.snapshotId, snapshot.snapshotId);
    assert.equal(workspace.revision, 7);
    assert.equal(workspace.manifestSha256, snapshot.manifestSha256);
    assert.equal(workspace.fileCount, 2);
    assert.equal(workspace.totalBytes, snapshot.totalBytes);
    assert.equal(await readFile(join(workspace.workspacePath, 'index.html'), 'utf8'), '<main>snapshot v1</main>');
    assert.equal(await readFile(join(workspace.workspacePath, 'src/game/main.js'), 'utf8'), 'export const level = 1;');
    assert.deepEqual(await readdir(workspace.workspacePath), ['index.html', 'src']);
  } finally {
    await workspace?.cleanup();
    assert.deepEqual(await readdir(parent), []);
    await rm(parent, { recursive: true, force: true });
  }
});

test('materializer rejects altered file bytes before creating a workspace', async () => {
  const parent = await temporaryParent();
  try {
    const snapshot = makeSnapshot([['index.html', '<main>original</main>']]);
    snapshot.files[0].content = '<main>tampered</main>';
    await assert.rejects(
      () => materializeWorkspaceSnapshot(snapshot, { parentDirectory: parent }),
      /RUNNER_SNAPSHOT_FILE_DIGEST_MISMATCH/
    );
    assert.deepEqual(await readdir(parent), []);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('materializer rejects traversal, sensitive paths and portable path collisions', async () => {
  const parent = await temporaryParent();
  try {
    for (const path of ['../escape.txt', '.env', 'Assets/Hero.png']) {
      const snapshot = makeSnapshot([[path, 'x'], ...(path === 'Assets/Hero.png' ? [['assets/hero.png', 'y']] : [])]);
      await assert.rejects(() => materializeWorkspaceSnapshot(snapshot, { parentDirectory: parent }));
      assert.deepEqual(await readdir(parent), []);
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('materializer rejects file-versus-directory path conflicts', async () => {
  const parent = await temporaryParent();
  try {
    for (const entries of [
      [['a', 'file'], ['a/child.js', 'child']],
      [['A/child.js', 'child'], ['a', 'file']]
    ]) {
      const snapshot = makeSnapshot(entries);
      await assert.rejects(
        () => materializeWorkspaceSnapshot(snapshot, { parentDirectory: parent }),
        /RUNNER_SNAPSHOT_FILE_DIRECTORY_CONFLICT/
      );
      assert.deepEqual(await readdir(parent), []);
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('materializer rejects a parent directory that is a symbolic link', async () => {
  const parent = await temporaryParent();
  const link = join(parent, 'link');
  try {
    const { symlink } = await import('node:fs/promises');
    await symlink(parent, link, 'dir');
    const snapshot = makeSnapshot([['index.html', 'ok']]);
    await assert.rejects(
      () => materializeWorkspaceSnapshot(snapshot, { parentDirectory: link }),
      /RUNNER_SNAPSHOT_PARENT_INVALID/
    );
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
