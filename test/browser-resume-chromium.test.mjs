import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { handleRepairControlRequest, buildArtifactPreviewUrl } from '../src/runner/worker-api.mjs';
import { createBrowserResumeUrlStore, normalizeBrowserResumeUrl } from '../src/runner/browser-resume-url-store.mjs';

async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch (error) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1') throw error;
    return null;
  }
}

test('Chromium resume of a signed artifact URL is refused by the durable store', { timeout: 60_000 }, async (t) => {
  const chromium = await loadChromium();
  if (!chromium) {
    t.skip('Chromium resume proof requires Playwright');
    return;
  }
  const signingKey = Buffer.alloc(32, 9).toString('base64');
  const projectId = 'd'.repeat(32);
  const executionNamespaceId = 'exec-' + 'e'.repeat(64);
  const artifactDigest = 'f'.repeat(64);
  const expiresAt = Date.now() + 10 * 60_000;
  const encoded = Buffer.from(JSON.stringify({ v: 1, projectId, executionNamespaceId, artifactDigest, expiresAt })).toString('base64url');
  const signature = createHmac('sha256', Buffer.from(signingKey, 'base64')).update(encoded).digest('base64url');
  const token = encoded + '.' + signature;
  const env = {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    NYANINJA_EXECUTION: {
      getByName() {
        return {
          async getBuildArtifactFile({ path, token: presented }) {
            if (presented !== token) throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            if (path !== 'dist/index.html') return null;
            return {
              file: { path, mediaType: 'text/html; charset=utf-8' },
              bytes: new TextEncoder().encode('<!doctype html><html><body>resume game</body></html>')
            };
          }
        };
      }
    }
  };
  const app = createServer(async (req, res) => {
    const response = await handleRepairControlRequest(new Request('http://127.0.0.1:' + app.address().port + req.url), env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  const preview = buildArtifactPreviewUrl('http://127.0.0.1:' + app.address().port + '/api/chat', {
    projectId,
    manifest: { artifactDigest, files: [{ path: 'dist/index.html' }] },
    capability: { token, expiresAt }
  });
  const browser = await chromium.launch({
    ...(existsSync('/usr/local/bin/google-chrome') ? { executablePath: '/usr/local/bin/google-chrome' } : {})
  });
  try {
    const page = await browser.newPage();
    await page.goto(preview.url, { waitUntil: 'load' });
    const observed = page.url();
    assert.match(observed, /\/artifacts\/[a-f0-9]{64}\/[^/]+\/dist\/index\.html$/);
    assert.equal(normalizeBrowserResumeUrl(observed), null);
    const rows = new Map();
    const store = createBrowserResumeUrlStore({
      storage: {
        get: async key => rows.get(key) ?? null,
        put: async (key, value) => rows.set(key, structuredClone(value)),
        delete: async key => rows.delete(key)
      },
      assertMissionRunFence: async () => {},
      now: () => 10_000,
      ttlMs: 60_000
    });
    const missionFence = {
      projectId, missionId: 'mission-browser-resume', runId: 'run-1', attemptId: 'attempt-1', generation: 1
    };
    await assert.rejects(() => store.set({ url: observed, missionFence }), /BROWSER_RESUME_URL_INVALID/);
    assert.equal(rows.size, 0);
    assert.equal(normalizeBrowserResumeUrl('https://example.com/docs'), 'https://example.com/docs');
  } finally {
    await browser.close();
    app.close();
  }
});
