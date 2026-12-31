import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  nonCanonicalArtifactPath,
  rawRequestPath,
  rejectNonCanonicalArtifactRequest
} from '../src/runner/artifact-access.mjs';

const digest = 'f'.repeat(64);
const projectId = 'd'.repeat(32);
const prefix = '/v1/projects/' + projectId + '/artifacts/' + digest;

test('raw artifact paths reject encoded dots, separators, backslashes and repeated slashes', () => {
  const rejected = [
    prefix + '/dist/../index.html',
    prefix + '/dist/%2e%2e/index.html',
    prefix + '/dist/%2E%2E/index.html',
    prefix + '/dist/.%2e/index.html',
    prefix + '/dist/%2e./index.html',
    prefix + '/dist/%2e/index.html',
    prefix + '/dist%2findex.html',
    prefix + '/dist%2Findex.html',
    prefix + '/dist%5cindex.html',
    prefix + '/dist%5Cindex.html',
    prefix + '/dist\\index.html',
    '/v1//projects/' + projectId + '/artifacts/' + digest + '/dist/index.html',
    '/v1/projects/' + projectId + '/preview-file/%2e%2e/index.html'
  ];
  for (const path of rejected) {
    assert.equal(nonCanonicalArtifactPath(path), true, path);
    assert.equal(rejectNonCanonicalArtifactRequest({
      url: 'https://artifacts.repair.example' + path
    }), true, path);
  }
  assert.equal(nonCanonicalArtifactPath(prefix + '/dist/index.html'), false);
  assert.equal(rejectNonCanonicalArtifactRequest({
    url: 'https://artifacts.repair.example' + prefix + '/dist/index.html'
  }), false);
  assert.equal(rejectNonCanonicalArtifactRequest({
    url: 'https://artifacts.repair.example' + prefix + '/dist/%252e%252e/index.html'
  }), true);
});

test('raw request path extraction keeps encoded segments before URL parsing', () => {
  assert.equal(
    rawRequestPath('https://artifacts.repair.example' + prefix + '/dist/%2e%2e/index.html?x=1#y'),
    prefix + '/dist/%2e%2e/index.html'
  );
  assert.equal(new URL('https://artifacts.repair.example' + prefix + '/dist/%2e%2e/index.html').pathname,
    prefix + '/index.html');
});

test('worker entry rejects non-canonical artifact paths before URL parsing', async () => {
  const source = await readFile(new URL('../src/runner/worker.mjs', import.meta.url), 'utf8');
  const rejectAt = source.indexOf('rejectNonCanonicalArtifactRequest(request)');
  const parseAt = source.indexOf('new URL(request.url)');
  assert.equal(rejectAt >= 0, true);
  assert.equal(parseAt > rejectAt, true);
});
