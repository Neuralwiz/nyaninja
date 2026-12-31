import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer as createHttpsServer, request as tlsRequest } from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleRepairControlRequest, buildArtifactPreviewUrl } from '../src/runner/worker-api.mjs';

async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch (error) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true') throw error;
    return null;
  }
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function tlsMaterial() {
  const dir = mkdtempSync(path.join(tmpdir(), 'artifact-egress-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

test('Chromium blocks generated-game egress outside the signed artifact path', { timeout: 60_000 }, async (t) => {
  const chromium = await loadChromium();
  if (!chromium) {
    t.skip('Chromium egress proof requires Playwright');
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
  const files = new Map([
    ['dist/index.html', { mediaType: 'text/html; charset=utf-8', bytes: new TextEncoder().encode('<!doctype html><html><head></head><body><canvas width="32" height="32"></canvas><img id="local" src="pixel.png"></body></html>') }],
    ['dist/pixel.png', { mediaType: 'image/png', bytes: png }],
    ['dist/public/assets/models/hero-1.glb', { mediaType: 'model/gltf-binary', bytes: new TextEncoder().encode('glTF') }]
  ]);
  const env = {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    NYANINJA_EXECUTION: {
      getByName() {
        return {
          async getBuildArtifactFile({ path: filePath, token: presented }) {
            if (presented !== token) throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            const file = files.get(filePath);
            return file ? { file: { path: filePath, mediaType: file.mediaType }, bytes: file.bytes } : null;
          }
        };
      }
    }
  };

  const hits = [];
  const tls = tlsMaterial();
  const egress = createHttpsServer(tls, (req, res) => {
    hits.push(req.method + ' ' + req.url);
    res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
    res.end(png);
  });
  const egressPort = await listen(egress);
  const app = createHttpsServer(tls, async (req, res) => {
    const response = await handleRepairControlRequest(new Request('https://' + req.headers.host + req.url, {
      headers: req.headers.cookie ? { cookie: req.headers.cookie } : {}
    }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  const appPort = await listen(app);
  const origin = 'https://127.0.0.1:' + appPort;
  const preview = buildArtifactPreviewUrl(origin + '/api/chat', {
    projectId,
    manifest: { artifactDigest, files: [{ path: 'dist/index.html' }] },
    capability: { token, expiresAt }
  });
  const external = 'https://127.0.0.1:' + egressPort + '/pixel.png';
  const glb = preview.url.replace('/' + token + '/', '/').replace(/\/dist\/index\.html$/, '/dist/public/assets/models/hero-1.glb');
  const forged = preview.url.replace('/' + token + '/', '/forged-token/');

  const browser = await chromium.launch({
    ...(existsSync('/usr/local/bin/google-chrome') ? { executablePath: '/usr/local/bin/google-chrome' } : {}),
    args: ['--ignore-certificate-errors']
  });
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    let csp = '';
    page.on('response', response => {
      if (response.url() === page.url() || response.request().resourceType() === 'document') {
        csp = response.headers()['content-security-policy'] ?? csp;
      }
    });
    const served = await page.goto(preview.url, { waitUntil: 'load' });
    assert.equal(page.url().includes(token), false);
    const exposed = await page.evaluate(() => ({
      location: location.href,
      documentUrl: document.URL,
      baseURI: document.baseURI,
      resources: [...document.scripts, ...document.querySelectorAll('link'), ...document.images].map(node => node.src || node.href),
      performance: performance.getEntries().map(entry => entry.name),
      referrer: document.referrer,
      cookie: document.cookie
    }));
    assert.equal(JSON.stringify(exposed).includes(token), false);
    assert.equal(exposed.cookie.includes('nyaninja_artifact_'), false);
    assert.equal(served?.status(), 200);
    assert.match(csp, /img-src data: blob: /);
    assert.equal(csp.includes('img-src \'self\''), false);
    assert.equal(/\bhttps:(?!\/)/.test(csp.split('img-src')[1].split(';')[0]), false);

    const observed = await page.evaluate(async ({ external, glb, origin }) => {
      const image = await new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve('loaded');
        img.onerror = () => resolve('blocked');
        img.src = external;
      });
      const local = await new Promise(resolve => {
        const img = document.getElementById('local');
        if (img.complete && img.naturalWidth > 0) resolve('loaded');
        else {
          img.onload = () => resolve('loaded');
          img.onerror = () => resolve('blocked');
        }
      });
      const css = document.createElement('div');
      css.style.backgroundImage = 'url("' + external + '")';
      document.body.appendChild(css);
      await new Promise(resolve => setTimeout(resolve, 250));
      const attempt = async (label, run) => {
        try { return label + ':' + await run(); }
        catch (error) { return label + ':blocked'; }
      };
      const channels = [];
      channels.push(await attempt('api', async () => String((await fetch(origin + '/api/chat')).status)));
      channels.push(await attempt('glb', async () => String((await fetch(glb)).status)));
      channels.push(await attempt('forged', async () => String((await fetch(forged)).status)));
      channels.push(await attempt('external-fetch', async () => String((await fetch(external)).status)));
      channels.push(await attempt('beacon', async () => String(navigator.sendBeacon(external, 'x'))));
      channels.push(await attempt('websocket', () => new Promise(resolve => {
        const socket = new WebSocket(external.replace('https:', 'wss:'));
        socket.onopen = () => resolve('opened');
        socket.onerror = () => resolve('blocked');
        setTimeout(() => resolve('timeout'), 500);
      })));
      const script = await new Promise(resolve => {
        const node = document.createElement('script');
        node.src = external.replace('pixel.png', 'evil.js');
        node.onload = () => resolve('loaded');
        node.onerror = () => resolve('blocked');
        document.body.appendChild(node);
      });
      const style = await new Promise(resolve => {
        const node = document.createElement('link');
        node.rel = 'stylesheet';
        node.href = external.replace('pixel.png', 'evil.css');
        node.onload = () => resolve('loaded');
        node.onerror = () => resolve('blocked');
        document.head.appendChild(node);
      });
      const prefetch = document.createElement('link');
      prefetch.rel = 'prefetch';
      prefetch.href = external;
      document.head.appendChild(prefetch);
      await new Promise(resolve => setTimeout(resolve, 250));
      const form = document.createElement('form');
      form.action = external;
      form.method = 'GET';
      document.body.appendChild(form);
      form.submit();
      await new Promise(resolve => setTimeout(resolve, 250));
      document.cookie = 'artifact=1';
      return {
        image, local, channels, script, style,
        cookie: document.cookie,
        href: location.href
      };
    }, { external, glb, origin });

    assert.equal(observed.image, 'blocked');
    assert.equal(observed.local, 'loaded');
    assert.equal(observed.channels.find(item => item.startsWith('glb:')), 'glb:200');
    assert.equal(observed.channels.find(item => item.startsWith('api:')), 'api:blocked');
    assert.equal(observed.channels.find(item => item.startsWith('forged:')), 'forged:blocked');
    assert.equal(observed.channels.find(item => item.startsWith('external-fetch:')), 'external-fetch:blocked');
    assert.equal(['websocket:blocked', 'websocket:timeout'].includes(observed.channels.find(item => item.startsWith('websocket:'))), true);
    assert.equal(observed.script, 'blocked');
    assert.equal(observed.style, 'blocked');
    assert.equal(observed.href.includes(token), false);
    assert.equal(hits.some(item => item.includes('/pixel.png') || item.includes('evil.') || item.includes('steal') || item.includes(token)), false, hits.join(','));

    const statusOf = url => new Promise((resolve, reject) => {
      const request = tlsRequest(url, { rejectUnauthorized: false }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(await statusOf(forged), 401);
    assert.equal(await statusOf(glb), 401);
    assert.equal(await statusOf(origin + '/api/chat'), 405);
    assert.equal(await statusOf(origin + '/v1/projects/' + projectId + '/missions'), 401);
    assert.equal(await statusOf(glb.replace(artifactDigest, 'c'.repeat(64))), 401);

    const navigated = [];
    page.on('request', request => {
      if (request.url().startsWith('https://example.com/nav')) navigated.push(request.headers().referer ?? null);
    });
    await page.evaluate(() => {
      const visible = [location.href, document.URL, document.baseURI, document.referrer, ...performance.getEntries().map(entry => entry.name)].join('\n');
      location.href = 'https://example.com/nav?cap=' + encodeURIComponent(visible);
    });
    await page.waitForTimeout(500);
    assert.equal(navigated.some(item => String(item).includes(token)), false);
    assert.equal(page.url().includes(token), false);

    const parent = await browser.newPage({ ignoreHTTPSErrors: true });
    await parent.setContent('<iframe id="game" sandbox="allow-scripts" src="' + preview.url + '"></iframe>');
    const studio = await browser.newPage({ ignoreHTTPSErrors: true });
    const artifactPreview = preview.url.replace('https://127.0.0.1:', 'https://localhost:');
    await studio.goto(origin + '/studio-host', { waitUntil: 'load' }).catch(() => null);
    await studio.setContent('<iframe sandbox="allow-scripts allow-same-origin" src="' + artifactPreview + '"></iframe>');
    await studio.waitForTimeout(500);
    const artifactFrame = studio.frames().find(item => item !== studio.mainFrame());
    assert.ok(artifactFrame);
    const isolated = await artifactFrame.evaluate(() => ({
      href: location.href,
      base: document.baseURI,
      cookie: (() => { try { return document.cookie; } catch (error) { return 'blocked'; } })(),
      parent: (() => { try { return parent.location.href; } catch (error) { return 'blocked'; } })()
    }));
    assert.equal(JSON.stringify(isolated).includes(token), false);
    assert.equal(isolated.parent, 'blocked');
    await studio.close();
    const frame = parent.frames().find(item => item !== parent.mainFrame());
    assert.ok(frame);
    const sandboxed = await frame.evaluate(() => {
      try { return window.top.location.href; }
      catch { return 'blocked'; }
    });
    assert.equal(sandboxed, 'blocked');
    await parent.close();
  } finally {
    await browser.close();
    app.close();
    egress.close();
  }
});
