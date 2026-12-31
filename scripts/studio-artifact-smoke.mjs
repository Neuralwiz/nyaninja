import { createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const SIGNING_KEY = Buffer.alloc(32, 9).toString('base64');

function tlsMaterial() {
  const dir = mkdtempSync(path.join(tmpdir(), 'studio-artifact-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
}

function runtimeStore() {
  const launches = new Map();
  const grants = new Map();
  return {
    async authorizeProjectAccess({ projectKey }) {
      return { authorized: typeof projectKey === 'string' && /^[a-f0-9]{64}$/.test(projectKey) };
    },
    async issueProjectPreviewCapability() {
      return { token: 'a'.repeat(43), expiresAt: Date.now() + 900_000 };
    },
    async authorizeProjectPreviewCapability({ token }) {
      return { authorized: token === 'a'.repeat(43) };
    },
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
      return {
        authorized: true, grantId: launch.grantId, kind: launch.kind,
        artifactDigest: launch.artifactDigest ?? null, path: launch.path
      };
    },
    async authorizeRuntimeGrant({ grantId, kind, artifactDigest = null }) {
      const grant = grants.get(grantId);
      if (!grant || grant.kind !== kind || grant.expiresAt <= Date.now()) return { authorized: false };
      if (kind === 'artifact' && grant.artifactDigest !== artifactDigest) return { authorized: false };
      return {
        authorized: true, capabilityToken: grant.capabilityToken,
        executionNamespaceId: grant.executionNamespaceId ?? null,
        artifactDigest: grant.artifactDigest ?? null
      };
    },
    async readWorkspaceFile({ path: filePath }) {
      if (filePath !== 'index.html') return null;
      return {
        path: filePath,
        content: '<!doctype html><html><body><canvas width="32" height="32"></canvas><script>addEventListener("load",()=>setTimeout(()=>parent.postMessage({type:"nyaninja.preview.runtime_error",kind:"error",message:"boom is not defined"},"*"),1200));</script></body></html>',
        nextOffset: null
      };
    }
  };
}

function artifactFiles() {
  const html = '<!doctype html><html><body style="margin:0;background:#111"><canvas width="640" height="360"></canvas><script>parent.postMessage({type:"nyaninja.preview.ready",artifact:true,hasCanvas:true},"*")</script></body></html>';
  return new Map([
    ['dist/index.html', { mediaType: 'text/html; charset=utf-8', bytes: new TextEncoder().encode(html) }]
  ]);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function requestHeaders(req) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (key === 'host' || value == null) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  return headers;
}

async function writeResponse(res, response) {
  const out = {};
  response.headers.forEach((value, key) => { out[key] = value; });
  res.writeHead(response.status, out);
  res.end(Buffer.from(await response.arrayBuffer()));
}

export async function startStudioArtifactOrigin() {
  const tls = tlsMaterial();
  const store = runtimeStore();
  const files = artifactFiles();
  const env = {
    ARTIFACT_PUBLIC_ORIGIN: null,
    STUDIO_PUBLIC_ORIGIN: null,
    RUNNER_RECEIPT_SIGNING_KEY: SIGNING_KEY,
    REPAIR_COORDINATOR: { getByName() { return store; } },
    NYANINJA_EXECUTION: {
      getByName() {
        return {
          async createBuildArtifactPreviewCapability({ projectId, executionNamespaceId, artifactDigest }) {
            const expiresAt = Date.now() + 10 * 60_000;
            const encoded = Buffer.from(JSON.stringify({
              v: 1, projectId, executionNamespaceId, artifactDigest, expiresAt
            })).toString('base64url');
            const signature = createHmac('sha256', Buffer.from(SIGNING_KEY, 'base64')).update(encoded).digest('base64url');
            return { token: encoded + '.' + signature, expiresAt };
          },
          async getBuildArtifactFile({ path: filePath, token, projectId, executionNamespaceId, artifactDigest }) {
            const [payload, signature] = String(token ?? '').split('.');
            const expected = createHmac('sha256', Buffer.from(SIGNING_KEY, 'base64')).update(payload ?? '').digest('base64url');
            if (signature !== expected) throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
            if (claims.projectId !== projectId || claims.executionNamespaceId !== executionNamespaceId ||
                claims.artifactDigest !== artifactDigest) {
              throw new Error('BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED');
            }
            const file = files.get(filePath);
            return file ? {
              manifest: { files: [{ path: filePath }] },
              file: { path: filePath, mediaType: file.mediaType },
              bytes: file.bytes
            } : null;
          }
        };
      }
    }
  };

  const handler = origin => async (req, res) => {
    const body = await readBody(req);
    const response = await handleRepairControlRequest({
      url: origin + req.url,
      method: req.method,
      headers: requestHeaders(req),
      async text() { return body.toString('utf8'); },
      async json() { return JSON.parse(body.toString('utf8') || '{}'); }
    }, env);
    await writeResponse(res, response);
  };

  const artifactServer = createHttpsServer(tls, (req, res) => {
    handler('https://127.0.0.1:' + artifactServer.address().port)(req, res);
  });
  await new Promise(resolve => artifactServer.listen(0, '127.0.0.1', resolve));
  const origin = 'https://127.0.0.1:' + artifactServer.address().port;
  env.ARTIFACT_PUBLIC_ORIGIN = origin;

  return {
    origin,
    env,
    tls,
    bindStudioOrigin(studioOrigin) {
      env.STUDIO_PUBLIC_ORIGIN = studioOrigin;
    },
    async handleStudioLaunch(req, res, studioOrigin) {
      env.STUDIO_PUBLIC_ORIGIN = studioOrigin;
      await handler(studioOrigin)(req, res);
    },
    close: () => artifactServer.close()
  };
}

export function injectArtifactOrigin(html, origin) {
  return String(html).replace('name="nyaninja-artifact-origin" content=""', 'name="nyaninja-artifact-origin" content="' + origin + '"');
}
