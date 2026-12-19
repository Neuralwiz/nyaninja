import test from 'node:test';
import assert from 'node:assert/strict';
import './support/cloudflare-stubs.mjs';

const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const id = n => n.toString(16).padStart(64, '0');

test('unverified candidates cannot evict the last proven game or its shared resources', async () => {
  const rows = new Map();
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  agent.ctx = { storage: {
    get: async key => rows.get(key),
    put: async (key, value) => rows.set(key, value),
    delete: async key => rows.delete(key)
  } };
  const prefix = 'nyaninja:build-artifacts:v1:';
  const shared = id(999);
  rows.set(prefix + 'blob:' + shared, new Uint8Array([5]));
  const save = async (n, verdict) => {
    const artifactDigest = id(n);
    const files = [{ path: 'dist/index.html', sha256: artifactDigest }];
    if (n <= 2) files.push({ path: 'dist/shared.png', sha256: shared });
    rows.set(prefix + 'manifest:' + artifactDigest, { artifactDigest, files, workspaceRevision: n });
    rows.set(prefix + 'blob:' + artifactDigest, new Uint8Array([n]));
    await agent.saveBuildArtifactGame({ artifactDigest, verdict, proven: verdict === 'proven' ? 3 : 1, total: 3 });
  };
  await save(1, 'proven');
  for (let n = 2; n <= 63; n++) await save(n, n % 2 ? 'partial' : 'unplayable');
  const games = await agent.listSavedGames();
  assert.equal(games.length, 60);
  assert.equal(games[0].artifactDigest, id(63));
  assert.equal(games.at(-1).artifactDigest, id(1));
  assert.ok(await agent.getBuildArtifactManifest({ artifactDigest: id(1) }));
  assert.ok(rows.has(prefix + 'blob:' + shared));
  assert.ok(rows.has(prefix + 'blob:' + id(1)));
  assert.equal(rows.has(prefix + 'blob:' + id(2)), false);
  await save(64, 'proven');
  assert.equal((await agent.listSavedGames()).length, 60);
  assert.equal(await agent.getBuildArtifactManifest({ artifactDigest: id(1) }), null);
  assert.equal(rows.has(prefix + 'blob:' + shared), false);
  assert.equal((await agent.deleteSavedGame({ artifactDigest: id(64) })).deleted, true);
});
