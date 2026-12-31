import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer as createHttpsServer, request as tlsRequest } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { boundModelRuntimeSource } from '../src/core/chat-asset-bind.mjs';
import { projectAccessCookieHeader } from '../src/runner/project-access.mjs';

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

function packGlb() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const bin = Buffer.from(positions.buffer);
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', max: [1, 1, 0], min: [0, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0, name: 'hero' }],
    scenes: [{ nodes: [0] }],
    scene: 0
  };
  const jsonBytes = Buffer.from(JSON.stringify(doc));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + bin.byteLength + binPad;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonBytes.length + jsonPad, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const binAt = 20 + jsonBytes.length + jsonPad;
  out.writeUInt32LE(bin.byteLength + binPad, binAt);
  out.writeUInt32LE(0x004e4942, binAt + 4);
  bin.copy(out, binAt + 8);
  return out;
}

function runtimeStore() {
  const launches = new Map();
  const grants = new Map();
  return {
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === 'b'.repeat(64) }; },
    async issueProjectPreviewCapability() { return { token: 'a'.repeat(43), expiresAt: Date.now() + 900_000 }; },
    async authorizeProjectPreviewCapability({ token }) { return { authorized: token === 'a'.repeat(43) }; },
    async issueRuntimeLaunch(input) {
      const code = randomBytes(32).toString('base64url');
      const grantId = randomBytes(32).toString('base64url');
      launches.set(code, { ...input, grantId, consumed: false, expiresAt: Date.now() + 60_000 });
      grants.set(grantId, { ...input, expiresAt: Date.now() + 900_000 });
      return { code, grantId, path: input.path, expiresAt: Date.now() + 60_000 };
    },
    async consumeRuntimeLaunch({ code }) {
      const launch = launches.get(code);
      if (!launch || launch.consumed || launch.expiresAt <= Date.now()) return { authorized: false };
      launch.consumed = true;
      return { authorized: true, grantId: launch.grantId, kind: launch.kind, artifactDigest: launch.artifactDigest ?? null, path: launch.path };
    },
    async authorizeRuntimeGrant({ grantId, kind, artifactDigest = null }) {
      const grant = grants.get(grantId);
      if (!grant || grant.kind !== kind || grant.expiresAt <= Date.now()) return { authorized: false };
      if (kind === 'artifact' && grant.artifactDigest !== artifactDigest) return { authorized: false };
      return { authorized: true, capabilityToken: grant.capabilityToken, executionNamespaceId: grant.executionNamespaceId ?? null, artifactDigest: grant.artifactDigest ?? null };
    },
    async readWorkspaceFile({ path: filePath }) {
      const content = filePath === 'index.html'
        ? '<!doctype html><html><head><script src="/src/game.js"></script></head><body><canvas width="32" height="32"></canvas></body></html>'
        : 'document.body.dataset.preview = "loaded";';
      return { path: filePath, content, nextOffset: null };
    }
  };
}

test('Chromium keeps generated games tokenless and blocks egress to a controlled receiver', { timeout: 90_000 }, async (t) => {
  const chromium = await loadChromium();
  if (!chromium) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true') {
      throw new Error('BLOCKED: Chromium egress proof requires Playwright');
    }
    t.skip('Chromium egress proof requires Playwright');
    return;
  }

  const signingKey = Buffer.alloc(32, 9).toString('base64');
  const projectId = 'd'.repeat(32);
  const projectKey = 'b'.repeat(64);
  const artifactDigest = 'f'.repeat(64);
  const glb = packGlb();
  const glbSha = createHash('sha256').update(glb).digest('hex');
  const manifest = {
    schema: 'nyaninja/bound-models/v1',
    models: [{ assetId: 'hero', path: 'assets/models/hero-1.glb', sha256: glbSha, gameObjectId: 'hero' }]
  };
  const html = `<!doctype html><html><head>
    <script src="assets/bound-model.js"></script>
    </head><body>
    <canvas id="game" width="64" height="64"></canvas>
    <img id="local" src="pixel.png">
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#123456'; ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = '#f4c542'; ctx.fillRect(8, 8, 24, 24);
      window.scene = { children: [] };
      const wait = () => {
        const state = window.__NYANINJA_BOUND_MODELS__;
        if (state && state.models && state.models[0] && state.models[0].loaded) {
          state.observeScene();
          window.__NYA_READY__ = true;
          return;
        }
        setTimeout(wait, 30);
      };
      wait();
    </script>
    </body></html>`;
  const files = new Map([
    ['dist/index.html', { mediaType: 'text/html; charset=utf-8', bytes: new TextEncoder().encode(html) }],
    ['dist/pixel.png', { mediaType: 'image/png', bytes: png }],
    ['dist/assets/bound-model.js', { mediaType: 'text/javascript; charset=utf-8', bytes: new TextEncoder().encode(boundModelRuntimeSource({ sha256: glbSha })) }],
    ['dist/assets/bound-models.json', { mediaType: 'application/json; charset=utf-8', bytes: new TextEncoder().encode(JSON.stringify(manifest)) }],
    ['dist/assets/models/hero-1.glb', { mediaType: 'model/gltf-binary', bytes: glb }]
  ]);
  const store = runtimeStore();
  const env = {
    ARTIFACT_PUBLIC_ORIGIN: null,
    STUDIO_PUBLIC_ORIGIN: null,
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    REPAIR_COORDINATOR: { getByName() { return store; } },
    NYANINJA_EXECUTION: {
      getByName() {
        return {
          async createBuildArtifactPreviewCapability({ projectId: requested, executionNamespaceId, artifactDigest: digest }) {
            const expiresAt = Date.now() + 10 * 60_000;
            const encoded = Buffer.from(JSON.stringify({ v: 1, projectId: requested, executionNamespaceId, artifactDigest: digest, expiresAt })).toString('base64url');
            const signature = createHmac('sha256', Buffer.from(signingKey, 'base64')).update(encoded).digest('base64url');
            return { token: encoded + '.' + signature, expiresAt };
          },
          async getBuildArtifactFile({ path: filePath, token }) {
            const [payload, signature] = String(token ?? '').split('.');
            const expected = createHmac('sha256', Buffer.from(signingKey, 'base64')).update(payload ?? '').digest('base64url');
            if (signature !== expected) throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            const file = files.get(filePath);
            return file ? { file: { path: filePath, mediaType: file.mediaType }, bytes: file.bytes } : null;
          }
        };
      }
    }
  };

  const hits = [];
  const tls = tlsMaterial();
  const receiver = createHttpsServer(tls, (req, res) => {
    hits.push({ method: req.method, url: req.url, cookie: req.headers.cookie ?? '', host: req.headers.host });
    res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
    res.end(png);
  });
  const receiverPort = await listen(receiver);

  const handler = (origin) => async (req, res) => {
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
  const studioPort = await listen(studioServer);
  const artifactPort = await listen(artifactServer);
  const studioOrigin = 'https://127.0.0.1:' + studioPort;
  const artifactOrigin = 'https://127.0.0.1:' + artifactPort;
  env.STUDIO_PUBLIC_ORIGIN = studioOrigin;
  env.ARTIFACT_PUBLIC_ORIGIN = artifactOrigin;

  const statusOf = (url, cookie) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = tlsRequest({
      hostname: target.hostname, port: target.port, path: target.pathname + target.search,
      rejectUnauthorized: false, headers: cookie ? { cookie } : {}
    }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end();
  });
  const rawStatus = (origin, rawPath) => new Promise((resolve, reject) => {
    const target = new URL(origin);
    const request = tlsRequest({
      hostname: target.hostname, port: target.port, path: rawPath, rejectUnauthorized: false
    }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end();
  });

  let browser;
  try {
    browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  } catch (error) {
    if (process.env.NYANINJA_REQUIRE_CHROMIUM === '1' || process.env.CI === 'true') {
      throw new Error('BLOCKED: Chromium egress proof could not launch Playwright Chromium');
    }
    throw error;
  }
  try {
    const ownerCookie = projectAccessCookieHeader(projectId, projectKey).split(';')[0];
    const launchResponse = await new Promise((resolve, reject) => {
      const request = tlsRequest(studioOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/launch', {
        method: 'POST', rejectUnauthorized: false,
        headers: { cookie: ownerCookie, 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey }
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      request.on('error', reject);
      request.end(JSON.stringify({ path: 'dist/index.html' }));
    });
    assert.equal(launchResponse.status, 200);
    assert.equal(String(launchResponse.body.action).includes(launchResponse.body.code), false);
    assert.match(launchResponse.body.action, /^https:\/\/127\.0\.0\.1:\d+\/v1\/projects\/d{32}\/artifact-launch$/);

    const studio = await browser.newPage({ ignoreHTTPSErrors: true });
    await studio.goto(studioOrigin + '/health', { waitUntil: 'load' }).catch(() => null);
    await studio.setContent(`<!doctype html><iframe id="game" name="game" sandbox="allow-scripts allow-same-origin" src="about:blank"></iframe>
      <script>
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = ${JSON.stringify(launchResponse.body.action)};
        form.target = 'game';
        const input = document.createElement('input');
        input.name = 'code';
        input.value = ${JSON.stringify(launchResponse.body.code)};
        form.append(input);
        document.body.append(form);
        form.submit();
      </script>`);
    await studio.waitForTimeout(1500);
    const frame = studio.frames().find(item => item !== studio.mainFrame());
    assert.ok(frame);
    await frame.waitForFunction(() => window.__NYA_READY__ === true, null, { timeout: 10_000 });
    const observed = await frame.evaluate(() => ({
      href: location.href,
      documentUrl: document.URL,
      baseURI: document.baseURI,
      cookie: document.cookie,
      referrer: document.referrer,
      resources: [...document.scripts, ...document.querySelectorAll('link'), ...document.images].map(node => node.src || node.href),
      performance: performance.getEntries().map(entry => entry.name),
      parent: (() => { try { return parent.location.href; } catch { return 'blocked'; } })(),
      model: window.__NYANINJA_BOUND_MODELS__,
      pixels: (() => {
        const canvas = document.getElementById('game');
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = new Set();
        for (let i = 0; i < data.length; i += 16) colors.add(data[i] + ',' + data[i + 1] + ',' + data[i + 2]);
        return colors.size;
      })()
    }));
    const exposed = JSON.stringify(observed);
    assert.equal(observed.href.includes('artifact-launch'), false);
    assert.equal(observed.href.includes('code='), false);
    assert.equal(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/.test(exposed), false);
    assert.equal(observed.cookie.includes('__Host-nyaninja_artifact'), false);
    assert.equal(observed.parent, 'blocked');
    assert.equal(observed.model.models[0].sha256, glbSha);
    assert.equal(observed.model.models[0].loaded, true);
    assert.equal(observed.model.models[0].instantiated, true);
    assert.equal(observed.model.models[0].meshCount > 0, true);
    assert.equal(observed.pixels > 1, true);

    const clean = artifactOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/index.html';
    assert.equal(await statusOf(clean), 401);
    assert.equal(await statusOf(artifactOrigin + '/v1/projects/' + projectId + '/artifact-launch?code=' + launchResponse.body.code), 405);
    assert.equal(await statusOf(clean, '__Host-nyaninja_artifact=forged'), 401);
    assert.equal(await statusOf(studioOrigin + '/api/chat', '__Host-nyaninja_artifact=forged'), 405);
    assert.equal(await statusOf(artifactOrigin + '/api/chat'), 404);
    assert.equal(await statusOf(artifactOrigin + '/v1/projects/' + 'e'.repeat(32) + '/artifacts/' + artifactDigest + '/dist/index.html'), 401);
    assert.equal(await statusOf(artifactOrigin + '/v1/projects/' + projectId + '/artifacts/' + 'c'.repeat(64) + '/dist/index.html'), 401);
    assert.equal(await rawStatus(artifactOrigin, '/v1//projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/index.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/../index.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/%2e%2e/index.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/.%2e/index.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/%2e./index.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist%2findex.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist%5cindex.html'), 404);
    assert.equal(await rawStatus(artifactOrigin, '/v1/projects/' + projectId + '/preview-file/./index.html'), 404);

    const external = 'https://127.0.0.1:' + receiverPort;
    const attacks = await frame.evaluate(async ({ external, studioOrigin }) => {
      const attempt = async (label, run) => {
        try { return label + ':' + await run(); }
        catch { return label + ':blocked'; }
      };
      const image = await new Promise(resolve => {
        const img = new Image();
        img.onload = () => resolve('loaded');
        img.onerror = () => resolve('blocked');
        img.src = external + '/pixel.png';
      });
      const css = document.createElement('div');
      css.style.backgroundImage = 'url("' + external + '/css.png")';
      document.body.appendChild(css);
      const media = document.createElement('audio');
      media.src = external + '/tone.mp3';
      document.body.appendChild(media);
      const prefetch = document.createElement('link');
      prefetch.rel = 'prefetch';
      prefetch.href = external + '/prefetch';
      document.head.appendChild(prefetch);
      const channels = [];
      channels.push(await attempt('fetch', async () => String((await fetch(external + '/fetch')).status)));
      channels.push(await attempt('api', async () => String((await fetch(studioOrigin + '/api/chat', { credentials: 'include' })).status)));
      channels.push(await attempt('beacon', async () => String(navigator.sendBeacon(external + '/beacon', 'x'))));
      channels.push(await attempt('websocket', () => new Promise(resolve => {
        const socket = new WebSocket(external.replace('https:', 'wss:') + '/socket');
        socket.onopen = () => resolve('opened');
        socket.onerror = () => resolve('blocked');
        setTimeout(() => resolve('timeout'), 400);
      })));
      const popup = window.open(external + '/popup');
      const form = document.createElement('form');
      form.action = external + '/form';
      form.method = 'GET';
      document.body.appendChild(form);
      form.submit();
      try { location.href = external + '/nav'; } catch {}
      await new Promise(resolve => setTimeout(resolve, 400));
      return { image, channels, popup: popup === null || popup === undefined };
    }, { external, studioOrigin });

    assert.equal(attacks.image, 'blocked');
    assert.equal(attacks.channels.find(item => item.startsWith('fetch:')), 'fetch:blocked');
    assert.equal(attacks.popup, true);
    assert.equal(hits.length, 0, JSON.stringify(hits));

    const previewLaunch = await new Promise((resolve, reject) => {
      const request = tlsRequest(studioOrigin + '/v1/projects/' + projectId + '/preview-launch', {
        method: 'POST', rejectUnauthorized: false,
        headers: { cookie: ownerCookie, 'x-nyaninja-project-key': projectKey }
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      });
      request.on('error', reject);
      request.end();
    });
    const previewPage = await browser.newPage({ ignoreHTTPSErrors: true });
    await previewPage.goto(studioOrigin + '/health').catch(() => null);
    await previewPage.setContent(`<iframe name="preview" sandbox="allow-scripts allow-same-origin"></iframe>
      <script>
        const form = document.createElement('form');
        form.method = 'POST'; form.action = ${JSON.stringify(previewLaunch.action)}; form.target = 'preview';
        const input = document.createElement('input'); input.name = 'code'; input.value = ${JSON.stringify(previewLaunch.code)};
        form.append(input); document.body.append(form); form.submit();
      </script>`);
    await previewPage.waitForTimeout(1000);
    const previewFrame = previewPage.frames().find(item => item !== previewPage.mainFrame());
    const previewObserved = await previewFrame.evaluate(() => ({
      href: location.href, baseURI: document.baseURI, documentUrl: document.URL,
      loaded: document.body?.dataset?.preview ?? null
    }));
    assert.equal(previewObserved.href.includes(previewLaunch.code), false);
    assert.equal(previewObserved.baseURI.includes('a'.repeat(43)), false);
    assert.equal(await statusOf(artifactOrigin + '/v1/projects/' + projectId + '/preview-file/index.html'), 401);
    await previewPage.close();
    await studio.close();
  } finally {
    await browser.close();
    studioServer.close();
    artifactServer.close();
    receiver.close();
  }
});
