import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/core/application-bridge-tools.mjs', import.meta.url), 'utf8');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const BLEND_PATH = 'assets/application/scene.blend';
const manifestPath = 'assets/application/persist/blend-manifest.json';
function extract(name) {
  const start = source.indexOf('async function ' + name + '(');
  assert.ok(start >= 0);
  const end = source.indexOf('\n}', start);
  assert.ok(end > start);
  return source.slice(start, end + 2);
}
const { readWorkspaceText, workspaceHasBlend } = runInNewContext(
  extract('readWorkspaceText') + '\n' + extract('workspaceHasBlend') +
  '\n;({readWorkspaceText, workspaceHasBlend})', { sha256, BLEND_PATH }
);

test('workspace evidence rejects truncated, changed and non-progressing reads', async () => {
  const identity = sha256('abcdef');
  for (const second of [null, {content:'def',sha256:sha256('other')},
    {content:'def',sha256:identity,nextOffset:3}]) {
    const coordinator = {readWorkspaceFile: async ({offset}) => offset === 0
      ? {content:'abc',sha256:identity,nextOffset:3} : second};
    assert.equal(await readWorkspaceText(coordinator, 'file'), null);
  }
  assert.equal(await readWorkspaceText({readWorkspaceFile: async ({offset}) => offset === 0
    ? {content:'abc',sha256:identity,nextOffset:3}
    : {content:'def',sha256:identity}}, 'file'), 'abcdef');
});

test('published scene evidence requires exact generation and all chunk identities', async () => {
  const chunk = {path:'assets/application/persist/chunk-000.txt',sha256:sha256('payload')};
  const manifest = {schema:'nyaninja/application-blend-persist/v1',blendPath:BLEND_PATH,
    blendSha256:sha256('scene'),chunks:[chunk]};
  const raw = JSON.stringify(manifest);
  const expected = {sha256:manifest.blendSha256,persist:{manifestSha256:sha256(raw),chunkCount:1}};
  let files = [{path:manifestPath,sha256:sha256(raw)},chunk];
  const coordinator = {listWorkspaceFiles:async()=>files,
    readWorkspaceFile:async()=>({content:raw,sha256:sha256(raw)})};
  assert.equal(await workspaceHasBlend(coordinator,expected),true);
  assert.equal(await workspaceHasBlend(coordinator,{...expected,sha256:sha256('stale')}),false);
  assert.equal(await workspaceHasBlend(coordinator,{...expected,persist:{...expected.persist,chunkCount:2}}),false);
  files = [{path:manifestPath,sha256:sha256(raw)},{path:BLEND_PATH}];
  assert.equal(await workspaceHasBlend(coordinator,expected),false);
  files = [{path:BLEND_PATH}];
  assert.equal(await workspaceHasBlend(coordinator,expected),false);
});
