import test from 'node:test';
import assert from 'node:assert/strict';
import { composeBrowserDiagnostics, persistBrowserDiagnostics } from '../src/adapters/browser/browser-diagnostics.mjs';

test('diagnostics diffs report new and resolved failures without cookies or tokens', async () => {
  const first = composeBrowserDiagnostics({
    url: 'http://preview.internal/?token=secret',
    consoleErrors: [{ text: 'boom' }],
    pageErrors: [],
    failedRequests: [{ url: 'http://preview.internal/api?session=abc', status: 500 }]
  });
  assert.equal(first.summary.consoleErrors, 1);
  assert.equal(first.summary.newConsoleErrors, 1);
  assert.doesNotMatch(JSON.stringify(first), /secret|session=abc|cookie/i);

  const second = composeBrowserDiagnostics({
    url: 'http://preview.internal/',
    consoleErrors: [],
    pageErrors: [{ text: 'TypeError' }],
    failedRequests: []
  }, first);
  assert.equal(second.summary.resolvedConsoleErrors, 1);
  assert.equal(second.summary.newPageErrors, 1);
  assert.equal(second.summary.resolvedFailedRequests, 1);

  const writes = [];
  const files = {
    read: async () => ({ contentBase64: Buffer.from(JSON.stringify(first)).toString('base64') }),
    write: async input => { writes.push(input); return { path: input.path, size: 10, sha256: 'a'.repeat(64) }; }
  };
  const persisted = await persistBrowserDiagnostics({
    files,
    output: { url: 'http://preview.internal/', consoleErrors: [], pageErrors: [], failedRequests: [] }
  });
  assert.equal(persisted.saved.path, '/workspace/.artifacts/browser-diagnostics.json');
  assert.equal(persisted.report.summary.resolvedConsoleErrors, 1);
  assert.equal(writes.length, 1);
});
