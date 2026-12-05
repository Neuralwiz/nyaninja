import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GAME_ASSET_MANIFEST_PATH, GAME_ASSET_MANIFEST_SCHEMA, validateGameAssetManifest } from '../src/core/game-asset-pipeline.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><defs><linearGradient id="steel"><stop offset="0" stop-color="#ddd"/><stop offset="1" stop-color="#333"/></linearGradient></defs><path d="M32 3 L48 24 L42 58 L22 58 L16 24 Z" fill="url(#steel)"/></svg>';

function fixture({ source = svg, manifestOverrides = {}, includeAsset = true } = {}) {
  const manifest = {
    schema: GAME_ASSET_MANIFEST_SCHEMA,
    style: { id: 'ashen-keep', description: 'Muted iron, ash and ember; strong readable silhouettes.', palette: ['#171717','#777777','#c9c9c9','#a94b2a'] },
    assets: [{
      id: 'iron-warden',
      kind: 'character',
      role: 'Armored player hero portrait and in-world sprite',
      path: 'public/assets/iron-warden.svg',
      format: 'svg',
      sha256: hash(source),
      width: 64,
      height: 64,
      ...manifestOverrides.asset
    }],
    ...Object.fromEntries(Object.entries(manifestOverrides).filter(([key]) => key !== 'asset'))
  };
  const manifestText = JSON.stringify(manifest);
  const files = [{ path: GAME_ASSET_MANIFEST_PATH, sha256: hash(manifestText), size: Buffer.byteLength(manifestText) }];
  if (includeAsset) files.push({ path: 'public/assets/iron-warden.svg', sha256: hash(source), size: Buffer.byteLength(source) });
  const contents = new Map([[GAME_ASSET_MANIFEST_PATH, manifestText], ['public/assets/iron-warden.svg', source]]);
  const readFile = async ({ path, offset = 0, maxChars = 24_000 }) => {
    const content = contents.get(path);
    if (content === undefined) return null;
    return {
      path, content: content.slice(offset, offset + maxChars),
      sha256: hash(content), size: Buffer.byteLength(content),
      nextOffset: offset + maxChars < content.length ? offset + maxChars : null
    };
  };
  return { files, readFile };
}

test('validates a hash-bound standalone SVG asset and project art direction', async () => {
  const input = fixture();
  const result = await validateGameAssetManifest(input);
  assert.equal(result.status, 'passed');
  assert.equal(result.verification, 'source_integrity_only');
  assert.equal(result.styleId, 'ashen-keep');
  assert.equal(result.assetCount, 1);
  assert.equal(result.assets[0].dimensions.width, 64);
});

test('missing manifest is not_run, never a false green', async () => {
  const result = await validateGameAssetManifest({ files: [], readFile: async () => null });
  assert.equal(result.status, 'not_run');
  assert.equal(result.verification, 'not_run');
});

test('rejects a stale asset digest even when the file exists', async () => {
  const input = fixture({ manifestOverrides: { asset: { sha256: '0'.repeat(64) } } });
  const result = await validateGameAssetManifest(input);
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'GAME_ASSET_HASH_MISMATCH');
});

test('rejects unsafe SVG script and external content', async () => {
  for (const source of [
    svg.replace('</svg>', '<script>alert(1)</script></svg>'),
    svg.replace('</svg>', '<image href="https://example.com/a.png"/></svg>'),
    svg.replace('</svg>', '<rect onclick="alert(1)" width="2" height="2"/></svg>')
  ]) {
    const result = await validateGameAssetManifest(fixture({ source }));
    assert.equal(result.status, 'failed');
  }
});

test('rejects an asset missing from the workspace inventory', async () => {
  const result = await validateGameAssetManifest(fixture({ includeAsset: false }));
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'GAME_ASSET_FILE_NOT_IN_WORKSPACE');
});

test('rejects inconsistent dimensions and invalid sprite frame layouts', async () => {
  const dimension = await validateGameAssetManifest(fixture({ manifestOverrides: { asset: { width: 32 } } }));
  assert.equal(dimension.errors[0].code, 'GAME_ASSET_DIMENSION_MISMATCH');

  const frames = await validateGameAssetManifest(fixture({ manifestOverrides: { asset: {
    width: 64, height: 64, frames: 4, frameLayout: { columns: 3, rows: 1 }
  } } }));
  assert.equal(frames.status, 'failed');
  assert.equal(frames.errors[0].code, 'GAME_ASSET_FRAME_LAYOUT_INVALID');
});

test('rejects duplicate IDs, duplicate paths and style drift', async () => {
  const base = fixture();
  const text = JSON.parse((await base.readFile({ path: GAME_ASSET_MANIFEST_PATH })).content);
  text.assets.push({ ...text.assets[0], id: text.assets[0].id + '-copy' });
  let manifestText = JSON.stringify(text);
  let files = [{ path: GAME_ASSET_MANIFEST_PATH, sha256: hash(manifestText), size: Buffer.byteLength(manifestText) },
    { path: 'public/assets/iron-warden.svg', sha256: hash(svg), size: Buffer.byteLength(svg) }];
  const readFile = async ({ path, offset = 0, maxChars = 24_000 }) => {
    const content = new Map([[GAME_ASSET_MANIFEST_PATH, manifestText], ['public/assets/iron-warden.svg', svg]]).get(path);
    if (content === undefined) return null;
    return { content: content.slice(offset, offset + maxChars), sha256: hash(content), size: Buffer.byteLength(content), nextOffset: offset + maxChars < content.length ? offset + maxChars : null };
  };
  let result = await validateGameAssetManifest({ files, readFile });
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'GAME_ASSET_ENTRY_INVALID');

  text.assets[1].id = 'warden-copy';
  text.assets[1].path = 'public/assets/warden-copy.svg';
  text.assets[1].styleId = 'different-style';
  manifestText = JSON.stringify(text);
  files = [{ path: GAME_ASSET_MANIFEST_PATH, sha256: hash(manifestText), size: Buffer.byteLength(manifestText) },
    { path: 'public/assets/iron-warden.svg', sha256: hash(svg), size: Buffer.byteLength(svg) },
    { path: 'public/assets/warden-copy.svg', sha256: hash(svg), size: Buffer.byteLength(svg) }];
  result = await validateGameAssetManifest({ files, readFile });
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'GAME_ASSET_STYLE_MISMATCH');
});

test('rejects a truncated workspace read instead of validating partial bytes', async () => {
  const input = fixture();
  input.readFile = async ({ path, offset = 0 }) => {
    const full = await fixture().readFile({ path });
    return { ...full, content: full.content.slice(offset, offset + 12), nextOffset: offset + 12, sha256: full.sha256 };
  };
  const result = await validateGameAssetManifest(input);
  assert.equal(result.status, 'failed');
  assert.equal(result.errors[0].code, 'GAME_ASSET_FILE_READ_LIMIT');
});
