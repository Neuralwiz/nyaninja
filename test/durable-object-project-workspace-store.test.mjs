import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';


const canonicalJson = value => Array.isArray(value) ? '[' + value.map(canonicalJson).join(',') + ']'
  : value && typeof value === 'object'
    ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
    : JSON.stringify(value);
function sourceFile(path, content, mode = '100644') {
  const bytes = new TextEncoder().encode(content);
  return {
    path, content, mode, size: bytes.byteLength,
    sha: createHash('sha1').update('blob ' + bytes.byteLength + String.fromCharCode(0)).update(bytes).digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex')
  };
}

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    list({ prefix = '' } = {}) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('project files persist as content-addressed blobs with monotonic revisions', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const created = await store.writeFile({ path: 'src/main.js', content: 'export const start = true;', mode: 'create', expectedSha256: null });
  assert.equal(created.created, true);
  assert.equal(created.version, 1);
  assert.match(created.sha256, /^[a-f0-9]{64}$/);
  const read = await store.readFile({ path: 'src/main.js' });
  assert.equal(read.content, 'export const start = true;');
  assert.equal(read.sha256, created.sha256);
  const updated = await store.appendFile({ path: 'src/main.js', content: '\nstart();', expectedSha256: created.sha256 });
  assert.equal(updated.version, 2);
  assert.equal((await store.readFile({ path: 'src/main.js' })).content, 'export const start = true;\nstart();');
  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.revision, 2);
  assert.equal(snapshot.fileCount, 1);
  assert.equal(snapshot.files.length, 1);
  assert.deepEqual((await store.listRevisions()).map(row => row.seq), [1, 2]);
});

test('workspace compare-and-swap prevents stale writes and never overwrites code silently', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const first = await store.writeFile({ path: 'index.html', content: '<main>one</main>', mode: 'create', expectedSha256: null });
  await assert.rejects(() => store.writeFile({
    path: 'index.html', content: '<main>stale</main>', mode: 'replace', expectedSha256: '0'.repeat(64)
  }), /PROJECT_WORKSPACE_CONCURRENT_MODIFICATION/);
  assert.equal((await store.readFile({ path: 'index.html' })).sha256, first.sha256);
  await assert.rejects(() => store.writeFile({
    path: 'index.html', content: '<main>duplicate</main>', mode: 'create', expectedSha256: null
  }), /PROJECT_WORKSPACE_FILE_ALREADY_EXISTS/);
});

test('workspace rejects traversal, sensitive and protected writes', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  await assert.rejects(() => store.writeFile({ path: '../escape.js', content: 'x', mode: 'create', expectedSha256: null }), /WRITE_PATH_TRAVERSAL/);
  await assert.rejects(() => store.writeFile({ path: '.env', content: 'secret', mode: 'create', expectedSha256: null }), /PROJECT_WORKSPACE_SENSITIVE_PATH_DENIED/);
  await assert.rejects(() => store.writeFile({ path: 'node_modules/evil/index.js', content: 'unsafe', mode: 'create', expectedSha256: null }), /PROJECT_WORKSPACE_WRITE_DENIED/);
});

test('verified repair edits apply atomically against one workspace revision and are idempotent', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const first = await store.writeFile({ path: 'src/one.js', content: 'const value = 1;', mode: 'create', expectedSha256: null });
  const second = await store.writeFile({ path: 'src/two.js', content: 'const other = 2;', mode: 'create', expectedSha256: null });
  const revision = (await store.getSnapshot()).revision;
  const actionDigest = 'a'.repeat(64), capsuleSha256 = 'b'.repeat(64);
  const edits = [
    { path: 'src/one.js', expectedSha256: first.sha256, find: 'value = 1', replace: 'value = 3' },
    { path: 'src/two.js', expectedSha256: second.sha256, find: 'other = 2', replace: 'other = 4' }
  ];
  const applied = await store.applyRepairEdits({
    expectedRevision: revision, edits, actionDigest, capsuleSha256, candidateId: 'candidate-1'
  });
  assert.equal(applied.status, 'applied');
  assert.equal(applied.files.length, 2);
  assert.equal(applied.revision, revision + 2);
  assert.equal((await store.readFile({ path: 'src/one.js' })).content, 'const value = 3;');
  assert.equal((await store.readFile({ path: 'src/two.js' })).content, 'const other = 4;');
  const replay = await store.applyRepairEdits({
    expectedRevision: revision, edits, actionDigest, capsuleSha256, candidateId: 'candidate-1'
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.revision, applied.revision);
  assert.equal((await store.getRepairApplication({ actionDigest })).status, 'applied');
  assert.equal(await store.getRepairApplication({ actionDigest: 'f'.repeat(64) }), null);
  await assert.rejects(() => store.applyRepairEdits({
    expectedRevision: revision, edits: [{ ...edits[0], expectedSha256: '0'.repeat(64) }],
    actionDigest: 'c'.repeat(64), capsuleSha256, candidateId: 'candidate-2'
  }), /PROJECT_WORKSPACE_CONCURRENT_MODIFICATION/);
});

test('repair edit batches fail atomically when a later edit is invalid', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const first = await store.writeFile({ path: 'src/one.js', content: 'const value = 1;', mode: 'create', expectedSha256: null });
  const second = await store.writeFile({ path: 'src/two.js', content: 'const other = 2;', mode: 'create', expectedSha256: null });
  const revision = (await store.getSnapshot()).revision;
  await assert.rejects(() => store.applyRepairEdits({
    expectedRevision: revision,
    actionDigest: 'd'.repeat(64), capsuleSha256: 'e'.repeat(64), candidateId: 'candidate-3',
    edits: [
      { path: 'src/one.js', expectedSha256: first.sha256, find: 'value = 1', replace: 'value = 9' },
      { path: 'src/two.js', expectedSha256: second.sha256, find: 'missing', replace: 'other = 9' }
    ]
  }), /PROJECT_WORKSPACE_REPAIR_EDIT_NOT_UNIQUE/);
  assert.equal((await store.getSnapshot()).revision, revision);
  assert.equal((await store.readFile({ path: 'src/one.js' })).content, 'const value = 1;');
});

test('deleting a file creates a tombstone but retains its immutable history and blob', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const created = await store.writeFile({ path: 'public/game.js', content: 'game();', mode: 'create', expectedSha256: null });
  const deleted = await store.deleteFile({ path: 'public/game.js', expectedSha256: created.sha256 });
  assert.equal(deleted.deleted, true);
  assert.equal(await store.readFile({ path: 'public/game.js' }), null);
  assert.equal((await store.listFiles()).length, 0);
  assert.equal((await store.listRevisions()).length, 2);
});


test('a deleted or overwritten file can be recovered from immutable prior versions', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const first = await store.writeFile({ path: 'src/game.js', content: 'const version = 1;', mode: 'create', expectedSha256: null });
  const second = await store.writeFile({ path: 'src/game.js', content: 'const version = 2;', mode: 'replace', expectedSha256: first.sha256 });
  const historical = await store.readFileVersion({ path: 'src/game.js', version: 1 });
  assert.equal(historical.content, 'const version = 1;');
  const restored = await store.restoreFile({ path: 'src/game.js', version: 1, expectedSha256: second.sha256 });
  assert.equal(restored.version, 3);
  assert.equal((await store.readFile({ path: 'src/game.js' })).content, 'const version = 1;');
  const deleted = await store.deleteFile({ path: 'src/game.js', expectedSha256: restored.sha256 });
  assert.equal(deleted.deleted, true);
  const restoredAfterDelete = await store.restoreFile({ path: 'src/game.js', version: 2, expectedSha256: null });
  assert.equal(restoredAfterDelete.version, 5);
  assert.equal((await store.readFile({ path: 'src/game.js' })).content, 'const version = 2;');
});


test('user project workspace accepts browser-game source, styles and user-owned tests but protects privileged files', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  for (const path of ['app/page.tsx', 'components/hero.tsx', 'scripts/build.mjs', 'docs/architecture.md', 'config/game.json', 'scenes/forest.json', 'shaders/water.glsl', 'vite.config.ts', 'style.css', 'game.js', 'snake.js', 'tests/app.test.ts', 'src/game.test.js']) {
    const saved = await store.writeFile({ path, content: 'export const ok = true;', mode: 'create', expectedSha256: null });
    assert.equal(saved.path, path);
  }
  for (const path of ['package-lock.json', '.env.local', 'wrangler.jsonc', 'src/.env.local']) {
    await assert.rejects(() => store.writeFile({ path, content: 'blocked', mode: 'create', expectedSha256: null }));
  }
});


test('shared project path policy allows ordinary app code and assets but denies protected test, lock and deployment files', async () => {
  const { isProjectWorkspacePath } = await import('../src/policy/project-workspace-paths.mjs');
  for (const path of ['src/main.ts', 'app/page.tsx', 'components/card.tsx', 'scripts/build.mjs', 'docs/overview.md', 'scenes/forest.json', 'shaders/water.glsl', 'vite.config.ts']) {
    assert.equal(isProjectWorkspacePath(path), true, path);
  }
  for (const path of ['tests/app.test.ts', 'src/game.test.js', 'package-lock.json', '.env.local', 'wrangler.jsonc', '../escape', '.git/config']) {
    assert.equal(isProjectWorkspacePath(path), false, path);
  }
});


test('GitHub materialization becomes an immutable Runner workspace snapshot without mutating live project files', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const files = [
    sourceFile('package.json', '{"name":"snapshot-project"}'),
    sourceFile('src/app.ts', 'export const ready = true;')
  ];
  const inventory = files.map(file => ({
    path: file.path, sha: file.sha, sha256: file.sha256, size: file.size, mode: file.mode
  }));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const source = {
    provider: 'github', snapshotId: '12345678-1234-4234-8234-123456789abc',
    repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40),
    manifestSha256: 'c'.repeat(64),
    contentDigest: createHash('sha256').update(canonicalJson(inventory)).digest('hex'),
    fileCount: files.length, totalBytes
  };
  const created = await store.createExecutionSnapshotFromFiles({ files, source });
  assert.equal(created.fileCount, 2);
  assert.equal(created.totalBytes, totalBytes);
  assert.equal(created.source.commitSha, source.commitSha);
  assert.equal((await store.listFiles()).length, 0, 'source snapshot must not mutate the writable workspace');
  const snapshot = await store.readExecutionSnapshot({ snapshotId: created.snapshotId });
  assert.equal(snapshot.source.repository, source.repository);
  assert.equal(snapshot.source.snapshotId, source.snapshotId);
  assert.equal(snapshot.files[0].sourceSha, files[0].sha);
  assert.equal(snapshot.files[0].sourceMode, '100644');
  assert.equal(snapshot.files.find(file => file.path === 'src/app.ts').content, 'export const ready = true;');
  const repeated = await store.createExecutionSnapshotFromFiles({ files, source });
  assert.equal(repeated.snapshotId, created.snapshotId);
  assert.equal(repeated.manifestSha256, created.manifestSha256);
});

test('GitHub source workspace snapshot rejects altered Git blobs, source digests and case-colliding paths', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const files = [sourceFile('src/app.ts', 'export const ready = true;')];
  const inventory = files.map(file => ({
    path: file.path, sha: file.sha, sha256: file.sha256, size: file.size, mode: file.mode
  }));
  const source = {
    provider: 'github', snapshotId: '12345678-1234-4234-8234-123456789abc',
    repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40),
    manifestSha256: 'c'.repeat(64),
    contentDigest: createHash('sha256').update(canonicalJson(inventory)).digest('hex'),
    fileCount: 1, totalBytes: files[0].size
  };
  await assert.rejects(() => store.createExecutionSnapshotFromFiles({
    files: [{ ...files[0], sha: 'd'.repeat(40) }], source
  }), /PROJECT_WORKSPACE_SOURCE_FILE_DIGEST_MISMATCH/);
  await assert.rejects(() => store.createExecutionSnapshotFromFiles({
    files, source: { ...source, contentDigest: 'e'.repeat(64) }
  }), /PROJECT_WORKSPACE_SOURCE_CONTENT_DIGEST_MISMATCH/);
  const collisions = [sourceFile('src/App.ts', 'a'), sourceFile('src/app.ts', 'b')];
  await assert.rejects(() => store.createExecutionSnapshotFromFiles({
    files: collisions, source: { ...source, fileCount: 2, totalBytes: 2 }
  }), /PROJECT_WORKSPACE_SOURCE_PATH_COLLISION/);
});


test('GitHub source snapshots share and cannot bypass the durable workspace blob storage budget', async () => {
  const storage = fakeStorage();
  storage.kv.put('nyaninja:workspace:meta', {
    revision: 0, fileCount: 0, blobBytes: 16 * 1024 * 1024
  });
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const files = [sourceFile('src/app.ts', 'export const ok = true;')];
  const inventory = files.map(file => ({
    path: file.path, sha: file.sha, sha256: file.sha256, size: file.size, mode: file.mode
  }));
  const source = {
    provider: 'github', snapshotId: '12345678-1234-4234-8234-123456789abc',
    repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), treeSha: 'b'.repeat(40),
    manifestSha256: 'c'.repeat(64),
    contentDigest: createHash('sha256').update(canonicalJson(inventory)).digest('hex'),
    fileCount: 1, totalBytes: files[0].size
  };
  await assert.rejects(() => store.createExecutionSnapshotFromFiles({ files, source }),
    /PROJECT_WORKSPACE_BLOB_STORAGE_LIMIT_EXCEEDED/);
  assert.equal([...storage.kv.list({ prefix: 'nyaninja:workspace:blob:' })].length, 0);
  assert.equal(storage.kv.get('nyaninja:workspace:meta').blobBytes, 16 * 1024 * 1024);
});
