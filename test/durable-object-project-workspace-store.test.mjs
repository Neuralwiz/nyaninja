import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';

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

test('mission generation is checked atomically with workspace writes and stale attempts are fenced', async () => {
  const storage = fakeStorage();
  const missionId = 'mission-fence-test';
  const leaseKey = 'nyaninja:mission-run-lease:' + createHash('sha256').update(missionId).digest('hex');
  const fence = { missionId, runId: 'run-new', attemptId: 'attempt-new', generation: 2 };
  storage.kv.put(leaseKey, {
    missionId, runId: 'run-new', attemptId: 'attempt-new', generation: 2,
    status: 'running', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString()
  });
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const created = await store.writeFile({
    path: 'src/fenced.js', content: 'export const current = true;',
    mode: 'create', expectedSha256: null, missionRunFence: fence
  });
  await assert.rejects(() => store.writeFile({
    path: 'src/fenced.js', content: 'export const stale = true;',
    mode: 'replace', expectedSha256: created.sha256,
    missionRunFence: { ...fence, generation: 1 }
  }), /MISSION_RUN_LEASE_LOST/);
  await assert.rejects(() => store.applyEdits({
    batchId: 'a'.repeat(32),
    edits: [{ path: 'src/fenced.js', op: 'replace', expectedSha256: created.sha256, content: 'export const stale = true;' }],
    missionRunFence: { ...fence, generation: 1 }
  }), /MISSION_RUN_LEASE_LOST/);
  assert.equal((await store.readFile({ path: 'src/fenced.js' })).content, 'export const current = true;');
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

test('overlapping repair edits stay ambiguous and do not change the workspace', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const created = await store.writeFile({ path: 'src/token.js', content: 'const token = "aaa";', mode: 'create', expectedSha256: null });
  const revision = (await store.getSnapshot()).revision;
  await assert.rejects(() => store.applyRepairEdits({
    expectedRevision: revision,
    actionDigest: '1'.repeat(64), capsuleSha256: '2'.repeat(64), candidateId: 'candidate-overlap',
    edits: [{ path: 'src/token.js', expectedSha256: created.sha256, find: 'aa', replace: 'bb' }]
  }), /PROJECT_WORKSPACE_REPAIR_EDIT_NOT_UNIQUE/);
  assert.equal((await store.getSnapshot()).revision, revision);
  assert.equal((await store.readFile({ path: 'src/token.js' })).content, 'const token = "aaa";');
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


test('workspace revision is available synchronously for atomic cross-store compare-and-swap', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  assert.equal(store.getRevision(), 0);
  const created = await store.writeFile({
    path: 'src/asset-consumer.js', content: "import '/assets/hero.png';",
    mode: 'create', expectedSha256: null
  });
  assert.equal(store.getRevision(), created.revision);
  await store.deleteFile({ path: 'src/asset-consumer.js', expectedSha256: created.sha256 });
  assert.equal(store.getRevision(), created.revision + 1);
});


test('workspace reference snapshot reads bounded file contents without persisting an execution snapshot', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const first = await store.writeFile({
    path: 'src/asset-consumer.js', content: ' '.repeat(13000) + "const hero = '/assets/hero.png';",
    mode: 'create', expectedSha256: null
  });
  const snapshot = await store.getReferenceSnapshot();
  assert.equal(snapshot.revision, first.revision);
  assert.equal(snapshot.files.length, 1);
  assert.equal(snapshot.files[0].path, 'src/asset-consumer.js');
  assert.equal(snapshot.files[0].content, ' '.repeat(13000) + "const hero = '/assets/hero.png';");
  assert.equal([...storage.kv.list({ prefix: 'nyaninja:workspace:execution-snapshot:' })].length, 0);
});


test('repository snapshot import is atomic, idempotent and bound to the exact project and commit', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const identity = {
    projectId: 'project-alpha',
    snapshotId: '12345678-1234-4234-8234-123456789abc',
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'b'.repeat(40),
    treeSha: 'c'.repeat(40),
    manifestSha256: 'd'.repeat(64),
    importId: 'e'.repeat(64),
    expectedRevision: 0
  };
  const files = [
    { path: 'src/main.mjs', content: 'export const main = true;' },
    { path: 'README.md', content: '# Imported project' }
  ];
  const first = await store.importRepositorySnapshot({ ...identity, files });
  assert.equal(first.status, 'imported');
  assert.equal(first.files.length, 2);
  assert.equal(first.revision, 2);
  assert.match(first.receiptSha256, /^[a-f0-9]{64}$/);
  assert.equal((await store.readFile({ path: 'src/main.mjs' })).content, files[0].content);
  await assert.rejects(() => store.createExecutionSnapshot(), /PROJECT_WORKSPACE_REPOSITORY_IMPORT_VERIFICATION_PENDING/);

  const replay = await store.importRepositorySnapshot({ ...identity, files });
  assert.equal(replay.replayed, true);
  assert.equal(replay.receiptSha256, first.receiptSha256);
  assert.equal(store.getRevision(), 2);

  const receipt = await store.getRepositoryImportReceipt({ importId: identity.importId });
  assert.equal(receipt.receiptSha256, first.receiptSha256);
  assert.equal(receipt.commitSha, identity.commitSha);
  assert.equal(receipt.files.length, 2);
  const verified = await store.verifyRepositoryImportReceipt({ importId: identity.importId });
  assert.equal(verified.verification.status, 'verified');
  assert.equal(verified.verification.receiptSha256, first.receiptSha256);
  assert.equal((await store.createExecutionSnapshot()).fileCount, 2);
  const verifiedReplay = await store.verifyRepositoryImportReceipt({ importId: identity.importId });
  assert.equal(verifiedReplay.verification.receiptSha256, first.receiptSha256);

  await assert.rejects(() => store.importRepositorySnapshot({
    ...identity, projectId: 'project-beta', files
  }), /PROJECT_WORKSPACE_REPOSITORY_IMPORT_IDEMPOTENCY_CONFLICT/);
});

test('repository snapshot import rejects stale revisions, collisions, unsafe paths and oversized content without partial writes', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const identity = {
    projectId: 'project-alpha', snapshotId: 'a'.repeat(32), repository: 'Neuralwiz/nyaninja',
    commitSha: 'b'.repeat(40), treeSha: 'c'.repeat(40), manifestSha256: 'd'.repeat(64),
    importId: 'e'.repeat(64), expectedRevision: 1
  };
  await assert.rejects(() => store.importRepositorySnapshot({
    ...identity, files: [{ path: 'src/main.mjs', content: 'ok' }]
  }), /PROJECT_WORKSPACE_CONCURRENT_MODIFICATION/);
  assert.equal(store.getRevision(), 0);

  await assert.rejects(() => store.importRepositorySnapshot({
    ...identity, expectedRevision: 0,
    files: [{ path: 'src/App.mjs', content: 'a' }, { path: 'src/app.mjs', content: 'b' }]
  }), /PROJECT_WORKSPACE_REPOSITORY_IMPORT_PATH_COLLISION/);
  assert.equal(store.getRevision(), 0);

  await assert.rejects(() => store.importRepositorySnapshot({
    ...identity, expectedRevision: 0,
    files: [{ path: '../escape.mjs', content: 'blocked' }]
  }));
  assert.equal(store.getRevision(), 0);

  for (const protectedPath of ['.github/workflows/build.yml', 'wrangler.jsonc', 'package-lock.json', '.env.local']) {
    await assert.rejects(() => store.importRepositorySnapshot({
      ...identity, expectedRevision: 0,
      files: [{ path: protectedPath, content: 'blocked' }]
    }));
    assert.equal(store.getRevision(), 0);
  }

  await assert.rejects(() => store.importRepositorySnapshot({
    ...identity, expectedRevision: 0,
    files: Array.from({ length: 17 }, (_, index) => ({
      path: 'src/large-' + index + '.mjs', content: 'x'.repeat(256 * 1024)
    }))
  }), /PROJECT_WORKSPACE_REPOSITORY_IMPORT_SNAPSHOT_TOO_LARGE/);
  assert.equal(store.getRevision(), 0);
  assert.equal((await store.listFiles()).length, 0);
});

test('repository snapshot import cannot overwrite a non-empty project workspace', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  await store.writeFile({
    path: 'src/existing.mjs', content: 'export const existing = true;',
    mode: 'create', expectedSha256: null
  });
  await assert.rejects(() => store.importRepositorySnapshot({
    projectId: 'project-alpha', snapshotId: 'a'.repeat(32), repository: 'Neuralwiz/nyaninja',
    commitSha: 'b'.repeat(40), treeSha: 'c'.repeat(40), manifestSha256: 'd'.repeat(64),
    importId: 'e'.repeat(64), expectedRevision: 1,
    files: [{ path: 'src/main.mjs', content: 'export const main = true;' }]
  }), /PROJECT_WORKSPACE_REPOSITORY_IMPORT_REQUIRES_EMPTY_WORKSPACE/);
  assert.equal(store.getRevision(), 1);
  assert.equal((await store.listFiles()).length, 1);
});
