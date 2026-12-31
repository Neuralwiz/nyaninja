import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer as createHttpsServer, request as tlsRequest } from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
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
  const dir = mkdtempSync(path.join(tmpdir(), 'godot-artifact-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

function mediaType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.wasm')) return 'application/wasm';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function exportGodot() {
  if (process.env.NYANINJA_GODOT_EXPORT_DIR && existsSync(path.join(process.env.NYANINJA_GODOT_EXPORT_DIR, 'index.html'))) {
    return process.env.NYANINJA_GODOT_EXPORT_DIR;
  }
  try { execFileSync('godot', ['--version'], { stdio: 'ignore' }); }
  catch { return null; }
  const root = mkdtempSync(path.join(tmpdir(), 'godot-web-'));
  execFileSync('bash', ['-lc', `
    set -euo pipefail
    cat > '${root}/project.godot' << 'EOF'
config_version=5
[application]
config/name="NyaNinja Godot Proof"
run/main_scene="res://main.tscn"
[display]
window/size/viewport_width=320
window/size/viewport_height=180
[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
EOF
    cat > '${root}/main.tscn' << 'EOF'
[gd_scene load_steps=2 format=3]
[ext_resource type="Script" path="res://main.gd" id="1"]
[node name="Main" type="Node2D"]
script = ExtResource("1")
EOF
    cat > '${root}/main.gd' << 'EOF'
extends Node2D
var moved := false
func _unhandled_input(event):
	if event is InputEventKey and event.pressed and event.keycode == KEY_RIGHT:
		moved = true
		queue_redraw()
func _draw():
	draw_rect(Rect2(0, 0, 320, 180), Color(0.08, 0.12, 0.22))
	draw_rect(Rect2(160 if moved else 40, 40, 80, 80), Color(0.95, 0.72, 0.18))
func _process(_delta):
	queue_redraw()
EOF
    cat > '${root}/export_presets.cfg' << 'EOF'
[preset.0]
name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
export_path="dist/index.html"
[preset.0.options]
variant/thread_support=false
EOF
    mkdir -p '${root}/dist'
    godot --headless --path '${root}' --export-release Web '${root}/dist/index.html'
  `], { stdio: 'pipe' });
  return path.join(root, 'dist');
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

test('Chromium loads a Godot web export on the artifact origin and blocks egress', { timeout: 180_000 }, async (t) => {
  const requireGodot = process.env.NYANINJA_REQUIRE_GODOT === '1' || process.env.CI === 'true';
  const chromium = await loadChromium();
  if (!chromium) {
    if (requireGodot || process.env.NYANINJA_REQUIRE_CHROMIUM === '1') {
      throw new Error('FAIL: Godot artifact proof requires Playwright Chromium');
    }
    t.skip('Godot artifact proof requires Playwright');
    return;
  }
  const exportDir = exportGodot();
  if (!exportDir) {
    if (requireGodot) throw new Error('FAIL: Godot export requires a local Godot binary and matching web templates');
    t.skip('Godot export requires a local Godot binary and templates');
    return;
  }

  const signingKey = Buffer.alloc(32, 9).toString('base64');
  const projectId = 'd'.repeat(32);
  const projectKey = 'b'.repeat(64);
  const artifactDigest = 'a'.repeat(64);
  const files = new Map();
  for (const name of readdirSync(exportDir)) {
    const full = path.join(exportDir, name);
    if (!statSync(full).isFile()) continue;
    files.set('dist/' + name, { mediaType: mediaType(name), bytes: readFileSync(full) });
  }
  const manifest = { files: [...files.keys()].map(item => ({ path: item })) };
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
            return file ? { manifest, file: { path: filePath, mediaType: file.mediaType }, bytes: file.bytes } : null;
          }
        };
      }
    }
  };

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const hits = [];
  const tls = tlsMaterial();
  const receiver = createHttpsServer(tls, (req, res) => {
    hits.push({ method: req.method, url: req.url });
    res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
    res.end(png);
  });
  await listen(receiver);
  const receiverPort = receiver.address().port;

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
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const issued = await context.request.post(studioOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/launch', {
      headers: { cookie: ownerCookie, 'content-type': 'application/json', 'x-nyaninja-project-key': projectKey },
      data: { path: 'dist/index.html' }
    });
    assert.equal(issued.status(), 200);
    const launchBody = await issued.json();
    const page = await context.newPage();
    const cspHeaders = [];
    page.on('response', response => {
      if (response.url().includes('/artifacts/') && response.url().endsWith('/dist/index.html')) {
        cspHeaders.push(response.headers()['content-security-policy'] || '');
      }
    });
    await page.goto(studioOrigin + '/health').catch(() => null);
    await page.setContent(`<iframe name="game" sandbox="allow-scripts allow-same-origin"></iframe>
      <script>
        const form = document.createElement('form');
        form.method = 'POST'; form.action = ${JSON.stringify(launchBody.action)}; form.target = 'game';
        const input = document.createElement('input'); input.name = 'code'; input.value = ${JSON.stringify(launchBody.code)};
        form.append(input); document.body.append(form); form.submit();
      </script>`);
    const frameHandle = await page.waitForSelector('iframe[name=game]');
    const frame = await frameHandle.contentFrame();
    assert.ok(frame);
    await frame.waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
    }, null, { timeout: 60_000 });
    await frame.waitForTimeout(1500);
    const frameStats = async () => {
      const shot = await frame.locator('canvas').screenshot();
      return frame.evaluate(async (b64) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + b64;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = new Set();
        let opaque = 0;
        for (let i = 0; i < data.length; i += 16) {
          if (data[i + 3] > 0) opaque += 1;
          colors.add(data[i] + ',' + data[i + 1] + ',' + data[i + 2] + ',' + data[i + 3]);
        }
        return { colors: colors.size, opaque, bytes: b64.length, digest: b64 };
      }, shot.toString('base64')).then(stats => ({ ...stats, digest: createHash('sha256').update(shot).digest('hex') }));
    };
    const before = await frameStats();
    const observed = await frame.evaluate(() => ({
      href: location.href,
      cookie: document.cookie,
      canvas: (() => {
        const canvas = document.querySelector('canvas');
        return canvas ? { width: canvas.width, height: canvas.height } : null;
      })(),
      wasm: performance.getEntriesByType('resource').some(entry => entry.name.includes('.wasm')),
      notice: document.getElementById('status-notice')?.textContent || ''
    }));
    const grantCookies = await context.cookies(artifactOrigin);
    assert.equal(observed.href.startsWith(artifactOrigin + '/'), true, observed.href);
    assert.equal(observed.href.includes('code='), false);
    assert.equal(observed.cookie.includes('__Host-nyaninja_artifact'), false);
    assert.equal(grantCookies.some(cookie => cookie.name === '__Host-nyaninja_artifact' && cookie.httpOnly && cookie.secure), true);
    assert.equal(observed.notice.includes('missing'), false, observed.notice);
    assert.equal(observed.wasm, true);
    assert.equal(observed.canvas && observed.canvas.width > 0 && observed.canvas.height > 0, true);
    assert.equal(before.colors > 1, true, JSON.stringify(before));
    assert.equal(before.opaque > 0, true, JSON.stringify(before));
    assert.equal(cspHeaders.some(csp => csp.includes("'wasm-unsafe-eval'") && csp.includes('worker-src') && !csp.includes("'unsafe-eval'")), true, JSON.stringify(cspHeaders));
    await frame.locator('canvas').click();
    await frame.press('canvas', 'ArrowRight');
    await frame.waitForTimeout(400);
    const after = await frameStats();
    assert.equal(after.digest !== before.digest, true, JSON.stringify({ before, after }));

    const external = 'https://127.0.0.1:' + receiverPort;
    await frame.evaluate(async (external) => {
      await new Promise(resolve => {
        const img = new Image();
        img.onload = img.onerror = () => resolve();
        img.src = external + '/pixel.png';
      });
      try { await fetch(external + '/fetch'); } catch {}
    }, external);
    await frame.waitForTimeout(500);
    assert.equal(hits.length, 0, JSON.stringify(hits));

    const clean = artifactOrigin + '/v1/projects/' + projectId + '/artifacts/' + artifactDigest + '/dist/index.html';
    const status = await new Promise((resolve, reject) => {
      const target = new URL(clean);
      const request = tlsRequest({ hostname: target.hostname, port: target.port, path: target.pathname, rejectUnauthorized: false }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(status, 401);
    await context.close();
  } finally {
    await browser.close();
    studioServer.close();
    artifactServer.close();
    receiver.close();
  }
});
