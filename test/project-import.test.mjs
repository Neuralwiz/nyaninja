import test from 'node:test';
import assert from 'node:assert/strict';
import { handleProjectImport, importAssetId } from '../src/runner/project-import.mjs';

function fakeProject() {
  const files = new Map(), assets = new Map();
  return {
    files, assets,
    async readWorkspaceFile({ path }) { return files.has(path) ? { path, sha256: files.get(path).sha256 } : null; },
    async writeWorkspaceFile({ path, content, mode, expectedSha256 }) {
      if ((files.get(path)?.sha256 ?? null) !== expectedSha256) throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      if (mode === 'create' && files.has(path)) throw new Error('PROJECT_WORKSPACE_FILE_ALREADY_EXISTS');
      const sha256 = 'h' + content.length + ':' + (files.get(path)?.v ?? 0);
      files.set(path, { content, sha256, v: (files.get(path)?.v ?? 0) + 1 }); return { path, sha256 };
    },
    async getProjectAsset({ assetId }) { return assets.get(assetId) ?? null; },
    async putProjectAsset(input) {
      if ((assets.get(input.assetId)?.sha256 ?? null) !== input.expectedSha256) throw new Error('PROJECT_ASSET_CONCURRENT_MODIFICATION');
      const row = { ...input, sha256: 's' + input.bytes.byteLength + ':' + assets.size }; assets.set(input.assetId, row); return row;
    }
  };
}
const put = (path, init) => new Request('https://n.example/v1/projects/p/import/' + path, { method: 'PUT', ...init });

test('source files land in the workspace and a second import replaces them under CAS', async () => {
  const project = fakeProject();
  const send = text => handleProjectImport(put('file', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'src/main.ts', text }) }), { projectId: 'p', project, kind: 'file' });
  const first = await (await send('console.log(1)')).json();
  assert.equal(first.ok, true); assert.equal(first.replaced, false);
  const second = await (await send('console.log(2)')).json();
  assert.equal(second.replaced, true);
  assert.equal(project.files.get('src/main.ts').content, 'console.log(2)');
});

test('binary assets go to the project asset store with a stable id per path', async () => {
  const project = fakeProject();
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const send = () => handleProjectImport(put('asset?path=public/assets/bg.png', { headers: { 'content-type': 'image/png' }, body: png }), { projectId: 'p', project, kind: 'asset' });
  assert.equal((await (await send()).json()).replaced, false);
  assert.equal((await (await send()).json()).replaced, true, 'importing again replaces, never duplicates');
  const row = project.assets.get(importAssetId('public/assets/bg.png'));
  assert.equal(row.scope, 'product'); assert.equal(row.kind, 'ui'); assert.equal(row.path, 'public/assets/bg.png');
});

test('unsupported types and oversized text are refused with a reason', async () => {
  const project = fakeProject();
  const exe = await handleProjectImport(put('asset?path=public/assets/x.exe', { headers: { 'content-type': 'application/x-msdownload' }, body: new Uint8Array([1]) }), { projectId: 'p', project, kind: 'asset' });
  assert.equal(exe.status, 415);
  const big = await handleProjectImport(put('file', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: 'src/big.ts', text: 'x'.repeat(300 * 1024) }) }), { projectId: 'p', project, kind: 'file' });
  assert.equal(big.status, 413);
  assert.equal(project.files.size, 0);
});
