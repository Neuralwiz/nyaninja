import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';
const sha = value => createHash('sha256').update(value).digest('hex');
function makeStorage() {
  const rows = new Map();
  return { transactionSync(fn) { return fn(); }, kv: {
    get(key) { return rows.get(key); }, put(key, value) { rows.set(key, structuredClone(value)); },
    list({ prefix }) { return new Map([...rows].filter(([key]) => key.startsWith(prefix))); }
  } };
}
test('execution snapshots pin immutable blob versions across later workspace edits', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: makeStorage() });
  const first = await store.writeFile({ path: 'index.html', content: '<main>v1</main>', mode: 'create', expectedSha256: null });
  const snapshot = await store.createExecutionSnapshot();
  assert.equal(snapshot.revision, first.revision);
  assert.equal(snapshot.fileCount, 1);
  assert.equal(snapshot.manifestSha256, sha(JSON.stringify({ schema: 'nyaninja/project-execution-snapshot/v1', revision: first.revision, files: [{ path: 'index.html', sha256: first.sha256, size: first.size, version: 1 }] })));
  await store.writeFile({ path: 'index.html', content: '<main>v2</main>', mode: 'replace', expectedSha256: first.sha256 });
  const read = await store.readExecutionSnapshot({ snapshotId: snapshot.snapshotId });
  assert.equal(read.revision, first.revision);
  assert.equal(read.files[0].content, '<main>v1</main>');
  assert.equal(read.files[0].sha256, first.sha256);
});
test('execution snapshot read rejects unknown and malformed identities', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: makeStorage() });
  assert.equal(await store.readExecutionSnapshot({ snapshotId: 'a'.repeat(32) }), null);
  await assert.rejects(() => store.readExecutionSnapshot({ snapshotId: '../bad' }), /SNAPSHOT_ID_INVALID/);
});
