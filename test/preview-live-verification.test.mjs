import test from 'node:test';
import assert from 'node:assert/strict';
import { findReachablePreview, verifyLivePreviewRuntime } from '../src/runner/preview-live-verification.mjs';

test('live preview verification stays not_run until a job port is reachable', async () => {
  const missing = await findReachablePreview({
    manageJob: async () => ({ jobs: [] })
  });
  assert.equal(missing.reachable, false);
  assert.equal(missing.reason, 'PREVIEW_JOB_NOT_RUNNING');

  const unreachable = await verifyLivePreviewRuntime({
    executionAgent: {
      manageJob: async input => input.op === 'list'
        ? { jobs: [{ id: 'jabc12345', state: 'running', port: 5173 }] }
        : { preview: { reachable: false } }
    },
    executeBrowser: async () => { throw new Error('should not browse'); }
  });
  assert.equal(unreachable.status, 'not_run');
  assert.equal(unreachable.reason, 'PREVIEW_NOT_REACHABLE');
});

test('reachable preview.internal writes a diagnostics artifact and reports runtime errors', async () => {
  const writes = [];
  const result = await verifyLivePreviewRuntime({
    executionAgent: {
      manageJob: async input => input.op === 'list'
        ? { jobs: [{ id: 'jabc12345', state: 'running', port: 5173 }] }
        : { preview: { reachable: true, port: 5173 } }
    },
    files: {
      read: async () => { throw new Error('missing'); },
      write: async input => { writes.push(input); return { path: input.path, size: 32, sha256: 'b'.repeat(64) }; }
    },
    executeBrowser: async code => {
      if (String(code).includes('preview.internal')) {
        return { status: 'completed', result: { nyaninja: { kind: 'act', url: 'http://preview.internal/' } } };
      }
      return {
        status: 'completed',
        result: { nyaninja: { kind: 'devtools', url: 'http://preview.internal/', consoleErrors: [{ text: 'boom' }], pageErrors: [], failedRequests: [] } }
      };
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'PREVIEW_RUNTIME_ERRORS');
  assert.equal(result.artifact.path, '/workspace/.artifacts/browser-diagnostics.json');
  assert.equal(writes.length, 1);
  assert.match(result.modelText, /boom/);
});
