import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer as createHttpsServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { createBrowserResumeUrlStore, normalizeBrowserResumeUrl } from '../src/runner/browser-resume-url-store.mjs';
import { projectAccessCookieHeader } from '../src/runner/project-access.mjs';

async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch (error) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true') throw error;
    return null;
  }
}

function tlsMaterial() {
  const dir = mkdtempSync(path.join(tmpdir(), 'browser-resume-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

test('Chromium resume refuses signed artifact URLs and keeps clean grant URLs tokenless', { timeout: 60_000 }, async (t) => {
  const chromium = await loadChromium();
  if (!chromium) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true') {
      throw new Error('BLOCKED: Chromium resume proof requires Playwright');
    }
    t.skip('Chromium resume proof requires Playwright');
    return;
  }
  const signingKey = Buffer.alloc(32, 9).toString('base64');
  const projectId = 'd'.repeat(32);
  const projectKey = 'b'.repeat(64);
  const artifactDigest = 'f'.repeat(64);
  const expiresAt = Date.now() + 10 * 60_000;
  let token = null;
  const launches = new Map();
  const grants = new Map();
  const env = {
    ARTIFACT_PUBLIC_ORIGIN: null,
    STUDIO_PUBLIC_ORIGIN: null,
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    REPAIR_COORDINATOR: {
      getByName() {
        return {
          async authorizeProjectAccess({ projectKey: key }) { return { authorized: key === projectKey }; },
          async issueRuntimeLaunch(input) {
            const code = 'c'.repeat(43);
            const grantId = 'g'.repeat(43);
            launches.set(code, { ...input, grantId, consumed: false });
            grants.set(grantId, input);
            return { code, grantId, path: input.path, expiresAt: Date.now() + 30_000 };
          },
          async consumeRuntimeLaunch({ code }) {
            const launch = launches.get(code);
            if (!launch || launch.consumed) return { authorized: false };
            launch.consumed = true;
            return { authorized: true, grantId: launch.grantId, kind: launch.kind, artifactDigest: launch.artifactDigest ?? null, path: launch.path };
          },
          async authorizeRuntimeGrant({ grantId, kind, artifactDigest: digest = null }) {
            const grant = grants.get(grantId);
            if (!grant || grant.kind !== kind) return { authorized: false };
            if (kind === 'artifact' && grant.artifactDigest !== digest) return { authorized: false };
            return { authorized: true, capabilityToken: grant.capabilityToken, executionNamespaceId: grant.executionNamespaceId ?? null, artifactDigest: grant.artifactDigest ?? null };
          }
        };
      }
    },
    NYANINJA_EXECUTION: {
      getByName() {
        return {
          async createBuildArtifactPreviewCapability({ executionNamespaceId }) {
            const encoded = Buffer.from(JSON.stringify({
              v: 1, projectId, executionNamespaceId, artifactDigest, expiresAt
            })).toString('base64url');
            const signature = createHmac('sha256', Buffer.from(signingKey, 'base64')).update(encoded).digest('base64url');
            token = encoded + '.' + signature;
            return { token, expiresAt };
          },
          async getBuildArtifactFile({ path: filePath, token: presented }) {
            if (presented !== token) throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            if (filePath !== 'dist/index.html') return null;
            return {
              file: { path: filePath, mediaType: 'text/html; charset=utf-8' },
              bytes: new TextEncoder().encode('<!doctype html><html><body>resume game</body></html>')
            };
          }
        };
      }
    }
  };
  const tls = tlsMaterial();
  const handler = origin => async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (key === 'host' || value == null) continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
    }
    const response = await handleRepairControlRequest({
      url: origin + req.url,
      method: req.method,
      headers,
      async text() { return body.toString('utf8'); },
      async json() { return JSON.parse(body.toString('utf8') || '{}'); }
    }, env);
    const out = {};
    response.headers.forEach((value, key) => { out[key] = value; });
    res.writeHead(response.status, out);
    res.end(Buffer.from(await response.arrayBuffer()));
  };
  const studioServer = createHttpsServer(tls, (req, res) => handler('https://127.0.0.1:' + studioServer.address().port)(req, res));
  const artifactServer = createHttpsServer(tls, (req, res) => handler('https://127.0.0.1:' + artifactServer.address().port)(req, res));
  const studioOrigin = 'https://127.0.0.1:' + await listen(studioServer);
  const artifactOrigin = 'https://127.0.0.1:' + await listen(artifactServer);
  env.STUDIO_PUBLIC_ORIGIN = studioOrigin;
  env.ARTIFACT_PUBLIC_ORIGIN = artifactOrigin;
  const launched = await handleRepairControlRequest(new Request(
    studioOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/launch',
    {
      method: 'POST',
      headers: {
        cookie: projectAccessCookieHeader(projectId, projectKey).split(';')[0],
        'content-type': 'application/json'
      },
      body: JSON.stringify({ path: 'dist/index.html' })
    }
  ), env);
  assert.equal(launched.status, 200);
  const launch = await launched.json();
  const consumed = await handleRepairControlRequest(new Request(launch.action, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: studioOrigin,
      'sec-fetch-site': 'same-site'
    },
    body: 'code=' + launch.code
  }), env);
  assert.equal(consumed.status, 303);
  const cleanUrl = artifactOrigin + consumed.headers.get('location');
  const grantId = ((consumed.headers.get('set-cookie') ?? '').match(/^__Host-nyaninja_artifact=([^;]+)/) ?? [])[1];
  assert.equal(typeof grantId, 'string');
  assert.equal(typeof token, 'string');
  const signedUrl = artifactOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/' + token + '/dist/index.html';
  assert.equal(normalizeBrowserResumeUrl(signedUrl), null);
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    const signedResponse = await page.goto(signedUrl, { waitUntil: 'load' });
    assert.equal(signedResponse?.status() === 200, false);
    assert.equal((await page.content()).includes('resume game'), false);
    await page.context().addCookies([{
      name: '__Host-nyaninja_artifact',
      value: grantId,
      url: artifactOrigin + '/',
      secure: true,
      httpOnly: true,
      sameSite: 'None'
    }]);
    await page.goto(cleanUrl, { waitUntil: 'load' });
    const observed = page.url();
    assert.equal(observed, cleanUrl);
    assert.equal(observed.includes(token), false);
    assert.equal(observed.includes(launch.code), false);
    assert.equal(observed.includes(grantId), false);
    assert.match(await page.content(), /resume game/);
    const resumed = normalizeBrowserResumeUrl(observed);
    assert.equal(resumed, cleanUrl);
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
    await assert.rejects(() => store.set({ url: signedUrl, missionFence }), /BROWSER_RESUME_URL_INVALID/);
    await store.set({ url: observed, missionFence });
    assert.equal(await store.get({ missionFence }), cleanUrl);
    assert.equal(normalizeBrowserResumeUrl('https://example.com/docs'), 'https://example.com/docs');
  } finally {
    await browser.close();
    studioServer.close();
    artifactServer.close();
  }
});
