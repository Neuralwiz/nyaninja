import test from 'node:test';
import assert from 'node:assert/strict';
import { readCompleteWorkspaceText, serveProjectPreviewFile } from '../src/runner/project-preview-http.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

test('workspace preview assembles chunks with strictly advancing cursors', async () => {
  const calls = [];
  const project = {
    async readWorkspaceFile({ offset }) {
      calls.push(offset);
      return offset === 0
        ? { content: 'first', nextOffset: 5 }
        : { content: '-second', nextOffset: null };
    }
  };
  assert.equal(await readCompleteWorkspaceText(project, 'index.html'), 'first-second');
  assert.deepEqual(calls, [0, 5]);
});

test('workspace preview refuses a repeating cursor instead of looping forever', async () => {
  let reads = 0;
  const project = {
    async readWorkspaceFile() {
      reads += 1;
      return { content: 'a', nextOffset: 0 };
    }
  };
  await assert.rejects(readCompleteWorkspaceText(project, 'index.html'),
    /PROJECT_PREVIEW_READ_NO_PROGRESS/);
  assert.equal(reads, 1);
});

test('workspace preview rejects missing progress and malformed cursor values', async () => {
  for (const part of [
    { content: '', nextOffset: 1 },
    { content: 'a', nextOffset: -1 },
    { content: 'a', nextOffset: Number.MAX_SAFE_INTEGER + 1 },
    { content: 'a', nextOffset: '1' },
    { content: null, nextOffset: null }
  ]) {
    await assert.rejects(
      readCompleteWorkspaceText({ readWorkspaceFile: async () => part }, 'index.html'),
      /PROJECT_PREVIEW_READ_(NO_PROGRESS|INVALID)/
    );
  }
});

test('workspace preview keeps the byte cap when a page exceeds it', async () => {
  await assert.rejects(
    readCompleteWorkspaceText({
      readWorkspaceFile: async () => ({ content: 'é'.repeat(7), nextOffset: null })
    }, 'index.html', 10),
    /PROJECT_PREVIEW_FILE_TOO_LARGE/
  );
});

test('workspace preview bounds a pathological stream of tiny advancing chunks', async () => {
  let reads = 0;
  const project = {
    async readWorkspaceFile({ offset }) {
      reads += 1;
      return { content: 'x', nextOffset: offset + 1 };
    }
  };
  await assert.rejects(readCompleteWorkspaceText(project, 'index.html'),
    /PROJECT_PREVIEW_READ_LIMIT_EXCEEDED/);
  assert.equal(reads, 128);
});

test('preview file route fails closed when a workspace cursor does not advance', async () => {
  const projectId = 'c'.repeat(32);
  const grantId = 'g'.repeat(43);
  let reads = 0;
  const env = {
    ARTIFACT_PUBLIC_ORIGIN: 'https://artifacts.repair.example',
    STUDIO_PUBLIC_ORIGIN: 'https://repair.example',
    REPAIR_COORDINATOR: {
      getByName() {
        return {
          async authorizeRuntimeGrant({ grantId: requested, kind }) {
            return requested === grantId && kind === 'preview'
              ? { authorized: true, capabilityToken: 'a'.repeat(43) }
              : { authorized: false };
          },
          async authorizeProjectPreviewCapability() { return { authorized: true }; },
          async readWorkspaceFile() {
            reads += 1;
            return { content: 'secret-preview', nextOffset: 0 };
          }
        };
      }
    }
  };
  const grantCookie = '__Host-nyaninja_preview=' + grantId;
  const denied = await serveProjectPreviewFile(
    projectId,
    'index.html',
    new Request('https://artifacts.repair.example/v1/projects/' + projectId + '/preview-file/index.html'),
    env
  );
  assert.equal(denied.status, 401);
  const direct = await serveProjectPreviewFile(
    projectId,
    'index.html',
    new Request('https://artifacts.repair.example/v1/projects/' + projectId + '/preview-file/index.html', {
      headers: { cookie: grantCookie }
    }),
    env
  );
  assert.equal(direct.status, 400);
  assert.equal((await direct.json()).error, 'PROJECT_PREVIEW_READ_NO_PROGRESS');
  const tokenPath = await handleRepairControlRequest(new Request(
    'https://artifacts.repair.example/v1/projects/' + projectId + '/preview-file/' + 'a'.repeat(43) + '/index.html',
    { headers: { cookie: grantCookie } }
  ), env);
  assert.equal(tokenPath.status, 404);
  const routed = await handleRepairControlRequest(new Request(
    'https://artifacts.repair.example/v1/projects/' + projectId + '/preview-file/index.html',
    { headers: { cookie: grantCookie } }
  ), env);
  assert.equal(routed.status, 400);
  const body = await routed.json();
  assert.equal(body.error, 'PROJECT_PREVIEW_READ_NO_PROGRESS');
  assert.equal(JSON.stringify(body).includes('secret-preview'), false);
  assert.equal(reads, 2);
});

test('workspace preview preserves not-found and empty final file behavior', async () => {
  assert.equal(await readCompleteWorkspaceText({
    readWorkspaceFile: async () => null
  }, 'missing.html'), null);
  assert.equal(await readCompleteWorkspaceText({
    readWorkspaceFile: async () => ({ content: '', nextOffset: null })
  }, 'empty.html'), '');
});
