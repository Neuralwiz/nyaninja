import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectProjectIntelligence } from '../src/core/project-intelligence.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
function fixture(entries) {
  const files = Object.entries(entries).map(([path, content]) => ({
    path, size: Buffer.byteLength(content), sha256: sha(content), version: 1
  }));
  return {
    files,
    readFile: async ({ path }) => {
      const content = entries[path];
      return content === undefined ? null : { content, sha256: sha(content), nextOffset: null };
    }
  };
}

test('project intelligence derives capabilities and exact commands from observed manifests', async () => {
  const f = fixture({
    'package.json': JSON.stringify({
      scripts: { test: 'vitest run', build: 'vite build', lint: 'eslint .' },
      dependencies: { react: '^19.0.0', vite: '^6.0.0' },
      devDependencies: { '@playwright/test': '^1.0.0' }
    }),
    'src/main.tsx': 'export {}',
    '.github/workflows/ci.yml': 'steps:\n  - run: npm ci\n  - run: npm test\n  - run: npm run build\n',
    'README.md': '# Project\n\n```bash\nnpm run test\nnpm run build\n```'
  });
  const result = await inspectProjectIntelligence(f);
  assert.equal(result.status, 'inspected');
  assert.deepEqual(result.manifests.map(item => item.format), ['package-json']);
  assert.deepEqual(result.dependencies.map(item => item.name), ['@playwright/test', 'react', 'vite']);
  assert.ok(result.commands.some(item => item.command === 'vitest run' && item.source === 'package.json'));
  assert.ok(result.commands.some(item => item.command === 'npm ci' && item.confidence === 'observed-in-ci'));
  assert.ok(result.commands.every(item => item.execution === 'requires_sandbox_and_policy_review'));
  assert.match(result.profileDigest, /^[a-f0-9]{64}$/);
});

test('project intelligence records lockfiles and declared runtime requirements as evidence', async () => {
  const f = fixture({
    'package.json': JSON.stringify({
      packageManager: 'npm@11.6.2',
      engines: { node: '>=22.16', npm: '>=11' },
      scripts: { build: 'vite build' }
    }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {} }),
    'src/main.mjs': 'export {}'
  });
  const result = await inspectProjectIntelligence(f);
  assert.deepEqual(result.lockfiles.map(item => item.ecosystem), ['npm']);
  assert.ok(result.lockfiles[0].sha256);
  assert.deepEqual(result.toolchains.map(item => item.value), ['npm@11.6.2', 'node >=22.16', 'npm >=11']);
});

test('project intelligence is deterministic regardless of input file order', async () => {
  const entries = {
    'go.mod': 'module example.test/app\n\ngo 1.24\n',
    'Makefile': 'test:\n\tgo test ./...\nbuild:\n\tgo build ./...\n',
    'cmd/app/main.go': 'package main'
  };
  const f = fixture(entries);
  const a = await inspectProjectIntelligence(f);
  const b = await inspectProjectIntelligence({ ...f, files: [...f.files].reverse() });
  assert.equal(a.profileDigest, b.profileDigest);
  assert.deepEqual(a.commands, b.commands);
  assert.equal(a.manifests[0].format, 'go-module');
});

test('project intelligence does not execute or trust commands and reports unknown structures honestly', async () => {
  const f = fixture({
    'README.md': '# Unknown project\n\n```bash\nrm -rf /\n```',
    'src/main.odd': 'opaque source'
  });
  const result = await inspectProjectIntelligence(f);
  assert.equal(result.status, 'unknown');
  assert.equal(result.manifests.length, 0);
  assert.equal(result.commands.length, 0);
  assert.ok(result.limitations.some(item => item.includes('unknown')));
});

test('project intelligence excludes sensitive and generated metadata and rejects hash mismatch', async () => {
  const f = fixture({
    '.env': 'SECRET=never-read',
    'node_modules/pkg/package.json': '{"scripts":{"test":"evil"}}',
    'package.json': '{"scripts":{"test":"safe"}}'
  });
  const result = await inspectProjectIntelligence(f);
  assert.deepEqual(result.commands.map(item => item.command), ['safe']);
  const broken = {
    files: [{ path: 'package.json', size: 2, sha256: 'a'.repeat(64) }],
    readFile: async () => ({ content: '{}', sha256: 'b'.repeat(64) })
  };
  const incomplete = await inspectProjectIntelligence(broken);
  assert.equal(incomplete.status, 'incomplete');
  assert.ok(incomplete.evidence.some(item => item.kind === 'integrity-mismatch'));
});


test('project intelligence discovers .NET solutions and SDK selection from actual files', async () => {
  const f = fixture({
    'global.json': JSON.stringify({ sdk: { version: '10.0.100', rollForward: 'latestFeature' } }),
    'src/App/App.csproj': '<Project />',
    'MySolution.sln': [
      'Microsoft Visual Studio Solution File, Format Version 12.00',
      'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "App", "src\\App\\App.csproj", "{00000000-0000-0000-0000-000000000001}"',
      'EndProject'
    ].join('\n')
  });
  const result = await inspectProjectIntelligence(f);
  assert.equal(result.status, 'inspected');
  assert.ok(result.manifests.some(item => item.format === 'dotnet-sdk-global'));
  assert.ok(result.manifests.some(item => item.format === 'dotnet-solution'));
  assert.ok(result.evidence.some(item => item.kind === 'toolchain-version' && item.detail.includes('10.0.100')));
  const projectReference = result.evidence.find(item => item.kind === 'project-reference');
  assert.ok(projectReference);
  assert.ok(projectReference.detail.includes('src/App/App.csproj'));
});

test('project intelligence applies deterministic inspection bounds', async () => {
  const f = fixture({ 'package.json': '{"scripts":{"test":"node --test"}}' });
  await assert.rejects(() => inspectProjectIntelligence({ ...f, maxFiles: 5001 }), /PROJECT_INTELLIGENCE_INPUT_INVALID/);
  const partial = await inspectProjectIntelligence({ ...f, maxBytes: 1024 });
  assert.equal(partial.status, 'inspected');
});

test('project intelligence reads large metadata in bounded verified pages', async () => {
  const content = 'x'.repeat(26000) + '\\n';
  const digest = sha(content);
  const calls = [];
  const result = await inspectProjectIntelligence({
    files: [{ path: 'README.md', size: Buffer.byteLength(content), sha256: digest }],
    readFile: async ({ offset, maxChars }) => {
      calls.push({ offset, maxChars });
      const chunk = content.slice(offset, offset + maxChars);
      const nextOffset = offset + chunk.length < content.length ? offset + chunk.length : null;
      return { content: chunk, sha256: digest, nextOffset };
    }
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.inventory.metadataFilesInspected, 1);
  assert.ok(calls.length >= 2);
  assert.ok(calls.every(call => call.maxChars <= 24000));
});
