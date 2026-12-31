import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer as createHttpsServer } from 'node:https';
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

function tlsMaterial() {
  const dir = mkdtempSync(path.join(tmpdir(), 'artifact-animation-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

function packAnimatedGlb() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const times = new Float32Array([0, 1]);
  const translations = new Float32Array([0, 0, 0, 2, 0, 0]);
  const bin = Buffer.concat([
    Buffer.from(positions.buffer),
    Buffer.from(times.buffer),
    Buffer.from(translations.buffer)
  ]);
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 8 },
      { buffer: 0, byteOffset: 44, byteLength: 24 }
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', max: [1, 1, 0], min: [0, 0, 0] },
      { bufferView: 1, componentType: 5126, count: 2, type: 'SCALAR', max: [1], min: [0] },
      { bufferView: 2, componentType: 5126, count: 2, type: 'VEC3' }
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0, name: 'hero' }],
    animations: [{
      name: 'slide',
      samplers: [{ input: 1, output: 2, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }]
    }],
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
    }
  };
}

test('Chromium plays a GLB animation on the artifact origin and frames change', { timeout: 90_000 }, async (t) => {
  const chromium = await loadChromium();
  if (!chromium) {
    t.skip('Chromium animation proof requires Playwright');
    return;
  }

  const signingKey = Buffer.alloc(32, 9).toString('base64');
  const projectId = 'd'.repeat(32);
  const projectKey = 'b'.repeat(64);
  const artifactDigest = 'e'.repeat(64);
  const glb = packAnimatedGlb();
  const glbSha = createHash('sha256').update(glb).digest('hex');
  const html = `<!doctype html><html><head><script src="assets/bound-model.js"></script></head>
    <body><canvas id="game" width="64" height="64"></canvas>
    <script>
      const canvas = document.getElementById('game');
      const ctx = canvas.getContext('2d');
      window.scene = { children: [] };
      const draw = () => {
        const state = window.__NYANINJA_BOUND_MODELS__;
        const model = state && state.models && state.models[0];
        const host = window.scene.children[0];
        const x = host && Array.isArray(host.position) ? host.position[0] : 0;
        ctx.fillStyle = '#102030'; ctx.fillRect(0, 0, 64, 64);
        ctx.fillStyle = '#f4c542'; ctx.fillRect(8 + Math.round(x * 8), 16, 16, 16);
        if (model && model.loaded) {
          state.observeScene();
          window.__NYA_READY__ = true;
        }
        requestAnimationFrame(draw);
      };
      draw();
    </script></body></html>`;
  const files = new Map([
    ['dist/index.html', { mediaType: 'text/html; charset=utf-8', bytes: new TextEncoder().encode(html) }],
    ['dist/assets/bound-model.js', { mediaType: 'text/javascript; charset=utf-8', bytes: new TextEncoder().encode(boundModelRuntimeSource({ sha256: glbSha })) }],
    ['dist/assets/bound-models.json', { mediaType: 'application/json; charset=utf-8', bytes: new TextEncoder().encode(JSON.stringify({
      schema: 'nyaninja/bound-models/v1',
      models: [{ assetId: 'hero', path: 'assets/models/hero-1.glb', sha256: glbSha, gameObjectId: 'hero' }]
    })) }],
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
            return file ? { manifest: { files: [...files.keys()].map(item => ({ path: item })) }, file: { path: filePath, mediaType: file.mediaType }, bytes: file.bytes } : null;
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
      url: origin + req.url, method: req.method, headers,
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
  await listen(studioServer);
  await listen(artifactServer);
  const studioOrigin = 'https://127.0.0.1:' + studioServer.address().port;
  const artifactOrigin = 'https://127.0.0.1:' + artifactServer.address().port;
  env.STUDIO_PUBLIC_ORIGIN = studioOrigin;
  env.ARTIFACT_PUBLIC_ORIGIN = artifactOrigin;

  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  try {
    const ownerCookie = projectAccessCookieHeader(projectId, projectKey).split(';')[0];
    const launch = await fetch(studioOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/launch', {
      method: 'POST',
      headers: { cookie: ownerCookie, 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey },
      body: '{}'
    }).catch(() => null);
    // Node fetch rejects the self-signed cert; use Playwright's request context instead.
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const issued = await context.request.post(studioOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/launch', {
      headers: { cookie: ownerCookie, 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey },
      data: {}
    });
    assert.equal(issued.status(), 200);
    const launchBody = await issued.json();
    assert.equal(String(launchBody.action).includes(launchBody.code), false);
    const page = await context.newPage();
    await page.goto(studioOrigin + '/health').catch(() => null);
    await page.setContent(`<iframe name="game" sandbox="allow-scripts allow-same-origin"></iframe>
      <script>
        const form = document.createElement('form');
        form.method = 'POST'; form.action = ${JSON.stringify(launchBody.action)}; form.target = 'game';
        const input = document.createElement('input'); input.name = 'code'; input.value = ${JSON.stringify(launchBody.code)};
        form.append(input); document.body.append(form); form.submit();
      </script>`);
    const frame = await page.waitForEvent('framenavigated', { timeout: 15_000 }).then(() => page.frames().find(item => item !== page.mainFrame()));
    assert.ok(frame);
    await frame.waitForFunction(() => window.__NYA_READY__ === true, null, { timeout: 15_000 });
    const first = await frame.evaluate(() => {
      const host = window.scene.children[0];
      const canvas = document.getElementById('game');
      return {
        href: location.href,
        time: host?.animationPlayer?.time ?? null,
        x: host?.position?.[0] ?? null,
        pixels: canvas.getContext('2d').getImageData(0, 0, 64, 64).data.join(',')
      };
    });
    await frame.waitForTimeout(400);
    const second = await frame.evaluate(() => {
      const host = window.scene.children[0];
      const canvas = document.getElementById('game');
      return {
        time: host?.animationPlayer?.time ?? null,
        x: host?.position?.[0] ?? null,
        pixels: canvas.getContext('2d').getImageData(0, 0, 64, 64).data.join(',')
      };
    });
    assert.equal(first.href.includes('code='), false);
    assert.equal(typeof first.time, 'number');
    assert.equal(second.time > first.time, true);
    assert.equal(second.x !== first.x, true);
    assert.equal(second.pixels !== first.pixels, true);
    await context.close();
    void launch;
  } finally {
    await browser.close();
    studioServer.close();
    artifactServer.close();
  }
});
