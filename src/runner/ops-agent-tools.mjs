import { redactWithSecrets, scrubSecretPayload, scrubSecretValues } from '../core/secret-redaction.mjs';
import { SECRET_NAME_PATTERN, normalizeAllowedHosts } from './project-secret-vault.mjs';
import { projectAllowsResource, readProjectAccessPolicy } from './project-access-policy.mjs';

export const OPS_SECRET_READ_CAPABILITIES = Object.freeze(['ops.secrets.read']);
export const OPS_HTTP_CAPABILITIES = Object.freeze(['ops.http.read']);
export const OPS_CLOUDFLARE_READ_CAPABILITIES = Object.freeze(['ops.cloudflare.read']);
export const OPS_CLOUDFLARE_WRITE_CAPABILITIES = Object.freeze(['ops.cloudflare.write']);

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const SAFE_HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const CF_ID = /^[A-Za-z0-9_-]{8,128}$/;
const CF_SCRIPT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const MAX_HTTP_BODY_EXCERPT = 4000;
const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const METADATA_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal'
]);
const CLOUDFLARE_WRITE_ACTIONS = new Set(['create_service_token', 'attach_service_auth_policy']);

function isPrivateIpv4Octets(a, b, c, d) {
  if ([a, b, c, d].some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved/broadcast
  return false;
}

function parseNumericIpv4(host) {
  // Catch dotted decimal, octal, hex, and single-integer IPv4 representations.
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
    const num = host.toLowerCase().startsWith('0x')
      ? Number.parseInt(host.slice(2), 16)
      : host.startsWith('0') && host.length > 1
        ? Number.parseInt(host, 8)
        : Number.parseInt(host, 10);
    if (!Number.isFinite(num) || num < 0 || num > 0xffffffff) return [0, 0, 0, 0];
    return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255];
  }
  const parts = host.split('.');
  if (parts.length >= 2 && parts.length <= 4 && parts.every(p => /^(?:0x[0-9a-f]+|0[0-7]*|\d+)$/i.test(p))) {
    const vals = parts.map(p => p.toLowerCase().startsWith('0x')
      ? Number.parseInt(p.slice(2), 16)
      : p.startsWith('0') && p.length > 1
        ? Number.parseInt(p, 8)
        : Number.parseInt(p, 10));
    if (vals.some(v => !Number.isFinite(v) || v < 0)) return [0, 0, 0, 0];
    if (vals.length === 4) return vals;
    if (vals.length === 3) return [vals[0], vals[1], (vals[2] >>> 8) & 255, vals[2] & 255];
    if (vals.length === 2) return [vals[0], (vals[1] >>> 16) & 255, (vals[1] >>> 8) & 255, vals[1] & 255];
  }
  return null;
}

export function isPrivateOrLocalHostname(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (METADATA_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.arpa')) {
    return true;
  }
  // IPv6 checks (including IPv4-mapped ::ffff:a.b.c.d and ::ffff:7f00:1)
  if (host.includes(':')) {
    const normalized = host.split('%')[0]; // strip zone id
    if (normalized === '::' || normalized === '::1' || normalized === '0:0:0:0:0:0:0:1' || normalized === '0:0:0:0:0:0:0:0') {
      return true;
    }
    if (/^(?:fe[89ab]|fc|fd|ff)[0-9a-f]{0,2}:/i.test(normalized)) return true;
    if (normalized.startsWith('64:ff9b:') || normalized.startsWith('100::') || normalized.startsWith('2001:db8:')) {
      return true;
    }
    // IPv4-mapped IPv6 dotted form: ::ffff:127.0.0.1
    const mappedDot = normalized.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
    if (mappedDot) {
      const octets = parseNumericIpv4(mappedDot[1]);
      return !octets || isPrivateIpv4Octets(...octets);
    }
    // IPv4-mapped IPv6 hex form (as normalized by WHATWG URL): ::ffff:7f00:1
    const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      return isPrivateIpv4Octets((hi >>> 8) & 255, hi & 255, (lo >>> 8) & 255, lo & 255);
    }
    // Any other ::ffff: prefix or ::a.b.c.d IPv4-compatible form: fail closed
    if (normalized.startsWith('::ffff:') || /^::\d+\./.test(normalized)) return true;
    return false;
  }
  const ipv4Octets = parseNumericIpv4(host);
  if (ipv4Octets) return isPrivateIpv4Octets(...ipv4Octets);
  return false;
}

export function assertPublicHttpsUrl(rawUrl) {
  const raw = String(rawUrl ?? '').trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('OPS_HTTP_URL_INVALID');
  }
  if (parsed.protocol !== 'https:') throw new Error('OPS_HTTP_HTTPS_REQUIRED');
  if (parsed.username || parsed.password) throw new Error('OPS_HTTP_URL_CREDENTIALS_FORBIDDEN');
  if (parsed.port && parsed.port !== '443') throw new Error('OPS_HTTP_PORT_FORBIDDEN');
  if (isPrivateOrLocalHostname(parsed.hostname)) throw new Error('OPS_HTTP_PRIVATE_HOST_FORBIDDEN');
  // Also inspect raw authority host before URL normalization to catch obfuscated numeric/octal/hex hosts.
  const rawAuthority = raw.slice('https://'.length).split(/[/?#]/, 1)[0];
  const rawHost = rawAuthority.replace(/@.*$/, '').replace(/:\d+$/, '');
  if (rawHost && isPrivateOrLocalHostname(rawHost)) throw new Error('OPS_HTTP_PRIVATE_HOST_FORBIDDEN');
  return parsed;
}

async function assertResolvedHostPublic(hostname, resolveHost) {
  if (typeof resolveHost !== 'function') return;
  const addresses = await resolveHost(hostname);
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error('OPS_HTTP_DNS_RESOLUTION_FAILED');
  }
  for (const addr of addresses) {
    const ip = typeof addr === 'string' ? addr : addr?.address;
    if (!ip || isPrivateOrLocalHostname(ip)) {
      throw new Error('OPS_HTTP_DNS_REBINDING_FORBIDDEN');
    }
  }
}

async function ensureSecretVaultAvailable(coordinator) {
  if (!coordinator || typeof coordinator.projectSecretVaultAvailable !== 'function') {
    throw new Error('PROJECT_SECRET_VAULT_UNAVAILABLE');
  }
  if (!(await coordinator.projectSecretVaultAvailable())) {
    throw new Error('PROJECT_SECRET_VAULT_KEY_UNAVAILABLE');
  }
}

async function loadRequiredSecretRecord(coordinator, projectId, secretName) {
  if (typeof secretName !== 'string' || !SECRET_NAME_PATTERN.test(secretName)) {
    throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
  }
  const loaded = await coordinator.getProjectSecret({ projectId, name: secretName });
  if (!loaded || typeof loaded.value !== 'string' || !loaded.value) {
    throw new Error('PROJECT_SECRET_NOT_FOUND:' + secretName);
  }
  return loaded;
}

async function loadRequiredSecret(coordinator, projectId, secretName) {
  const loaded = await loadRequiredSecretRecord(coordinator, projectId, secretName);
  return loaded.value;
}

function parseIsoTimestampMs(value) {
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function cloudflareApiJson({ fetchImpl, token, path, method = 'GET', body = null, secretValues = [] }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_HTTP_TIMEOUT_MS);
  try {
    const response = await fetchImpl(CF_API_BASE + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        ...(body !== null ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok || data?.success === false) {
      const errorDetail = Array.isArray(data?.errors) && data.errors.length
        ? data.errors.map(e => (e?.code ? '[' + e.code + '] ' : '') + (e?.message || 'error')).join('; ')
        : text.slice(0, 400) || ('HTTP ' + response.status);
      throw new Error('CLOUDFLARE_API_ERROR:' + response.status + ':' + scrubSecretValues(errorDetail, secretValues, '[REDACTED]'));
    }
    return data?.result ?? null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * First-class, vault-backed operational tools for NyaNinja.
 * Secret values are resolved strictly below the model, host-pinned for ops_http,
 * guarded against SSRF/DNS-rebinding and self-privilege escalation, and scrubbed
 * deterministically from all outputs and errors.
 */
export function createOpsAgentTools({
  coordinator,
  projectId,
  fetchImpl = globalThis.fetch,
  resolveHost = null,
  allowCloudflareWrite = true,
  ownerDirectAccess = false,
  env = null,
  projectAccessPolicy = null
} = {}) {
  const cfCapabilities = allowCloudflareWrite
    ? [...OPS_CLOUDFLARE_READ_CAPABILITIES, ...OPS_CLOUDFLARE_WRITE_CAPABILITIES]
    : [...OPS_CLOUDFLARE_READ_CAPABILITIES];

  return [
    {
      name: 'secrets_list',
      description: 'List encrypted secret names and metadata stored in this project vault (createdAt, updatedAt, expiresAt, source, description, allowTerminalExec, allowedHosts). Secret values are never returned to the model.',
      risk: 'read',
      version: '1.1.0',
      capabilities: [...OPS_SECRET_READ_CAPABILITIES],
      effects: ['secrets.read'],
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      execute: async () => {
        if (!coordinator || typeof coordinator.listProjectSecrets !== 'function') {
          return { status: 'unavailable', available: false, count: 0, secrets: [] };
        }
        const available = typeof coordinator.projectSecretVaultAvailable === 'function'
          ? await coordinator.projectSecretVaultAvailable()
          : false;
        if (!available) {
          return { status: 'unavailable', available: false, count: 0, secrets: [] };
        }
        const secrets = await coordinator.listProjectSecrets({ projectId });
        return {
          status: 'ok',
          available: true,
          count: secrets.length,
          secrets,
          observation: {
            kind: 'ops.secrets',
            count: secrets.length,
            readyNames: secrets.map(s => s.name),
            terminalEnabledCount: secrets.filter(s => s.allowTerminalExec === true).length,
            hostBoundCount: secrets.filter(s => Array.isArray(s.allowedHosts) && s.allowedHosts.length > 0).length
          }
        };
      }
    },

    {
      name: 'ops_http',
      description: 'Make a vault-authenticated HTTPS verification request (e.g. GET /health, check 302 OTP redirect without token vs 200 with service token, or call an external HTTPS API) without exposing secret values to the model. Secret headers require host-pinned allowedHosts on the secret and forbid redirect following. Public HTTPS targets only.',
      risk: 'read',
      version: '1.1.0',
      capabilities: [...OPS_HTTP_CAPABILITIES],
      effects: ['network.read'],
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 10, maxLength: 2048 },
          method: { type: 'string', enum: ['GET', 'HEAD', 'POST'] },
          headers: {
            type: 'object',
            additionalProperties: { type: 'string', maxLength: 1024 }
          },
          secretHeaders: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              properties: {
                header: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9-]{0,63}$', maxLength: 64 },
                secretName: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
                prefix: { type: 'string', maxLength: 64 }
              },
              required: ['header', 'secretName'],
              additionalProperties: false
            }
          },
          body: { type: 'string', maxLength: 16384 },
          followRedirects: { type: 'boolean' },
          expectedStatus: { type: 'integer', minimum: 100, maximum: 599 },
          timeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 }
        },
        required: ['url'],
        additionalProperties: false
      },
      execute: async (input = {}) => {
        const parsedUrl = assertPublicHttpsUrl(input.url);
        const targetHost = parsedUrl.hostname.toLowerCase();
        await assertResolvedHostPublic(targetHost, resolveHost);

        const method = input.method ?? 'GET';
        const headers = {};
        if (input.headers && typeof input.headers === 'object') {
          for (const [k, v] of Object.entries(input.headers)) {
            if (!SAFE_HEADER_NAME.test(k)) throw new Error('OPS_HTTP_HEADER_INVALID:' + k);
            headers[k] = String(v);
          }
        }
        const secretValues = [];
        const usedSecrets = [];
        if (Array.isArray(input.secretHeaders) && input.secretHeaders.length > 0) {
          if (input.followRedirects === true) {
            throw new Error('OPS_HTTP_REDIRECT_WITH_SECRETS_FORBIDDEN');
          }
          await ensureSecretVaultAvailable(coordinator);
          for (const binding of input.secretHeaders) {
            if (!SAFE_HEADER_NAME.test(binding.header)) throw new Error('OPS_HTTP_HEADER_INVALID:' + binding.header);
            const loaded = await loadRequiredSecretRecord(coordinator, projectId, binding.secretName);
            const allowedHosts = Array.isArray(loaded.metadata?.allowedHosts) ? loaded.metadata.allowedHosts : [];
            if (!allowedHosts.includes(targetHost)) {
              throw new Error('OPS_HTTP_SECRET_HOST_FORBIDDEN:' + binding.secretName);
            }
            secretValues.push(loaded.value);
            usedSecrets.push(binding.secretName);
            headers[binding.header] = (binding.prefix ?? '') + loaded.value;
          }
        }

        const controller = new AbortController();
        const timeoutMs = Number.isInteger(input.timeoutMs) ? input.timeoutMs : DEFAULT_HTTP_TIMEOUT_MS;
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(parsedUrl.toString(), {
            method,
            headers,
            ...(method === 'POST' && typeof input.body === 'string' ? { body: input.body } : {}),
            redirect: input.followRedirects === true ? 'follow' : 'manual',
            signal: controller.signal
          });
          const rawBody = method === 'HEAD' ? '' : await response.text();
          const scrubbedBody = redactWithSecrets(rawBody.slice(0, MAX_HTTP_BODY_EXCERPT), secretValues);
          const location = response.headers.get('location');
          const safeLocation = location ? redactWithSecrets(location, secretValues) : null;
          let locationHost = null;
          if (safeLocation) {
            try { locationHost = new URL(safeLocation, parsedUrl).hostname.toLowerCase(); } catch {}
          }
          const expectedStatus = Number.isInteger(input.expectedStatus) ? input.expectedStatus : null;
          const matchedExpected = expectedStatus === null ? null : response.status === expectedStatus;
          return scrubSecretPayload({
            ok: response.ok,
            url: parsedUrl.toString(),
            method,
            status: response.status,
            expectedStatus,
            matchedExpected,
            redirected: response.status >= 300 && response.status < 400,
            location: safeLocation,
            contentType: response.headers.get('content-type') ?? null,
            bodyExcerpt: scrubbedBody,
            bodyTruncated: rawBody.length > MAX_HTTP_BODY_EXCERPT,
            usedSecrets,
            observation: {
              kind: 'ops.http',
              host: targetHost,
              path: parsedUrl.pathname || '/',
              method,
              status: response.status,
              expectedStatus,
              matchedExpected,
              redirected: response.status >= 300 && response.status < 400,
              locationHost,
              usedSecretsCount: usedSecrets.length
            }
          }, secretValues);
        } catch (error) {
          throw new Error(scrubSecretValues(String(error?.message ?? 'OPS_HTTP_FAILED'), secretValues, '[REDACTED]'));
        } finally {
          clearTimeout(timer);
        }
      }
    },

    {
      name: 'cloudflare_ops',
      description: 'Manage and verify Cloudflare Zero Trust Access (service tokens, strictly additive Service Auth policies that preserve existing OTP/human policies) and Workers deployments using CF_API_TOKEN and CF_ACCOUNT_ID from the encrypted project vault. Newly created service token secrets are written straight to the vault with allowTerminalExec: false and never returned to the model.',
      risk: allowCloudflareWrite ? 'write' : 'read',
      version: '1.1.0',
      capabilities: cfCapabilities,
      effects: allowCloudflareWrite ? ['network.read', 'network.write', 'secrets.write'] : ['network.read'],
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'list_service_tokens',
              'create_service_token',
              'list_access_apps',
              'list_access_policies',
              'attach_service_auth_policy',
              'list_workers',
              'get_worker_deployments'
            ]
          },
          accountId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$', maxLength: 128 },
          apiTokenSecretName: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
          accountIdSecretName: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
          name: { type: 'string', minLength: 1, maxLength: 120 },
          duration: { type: 'string', pattern: '^[0-9]{1,5}h$', maxLength: 16 },
          storeClientIdAs: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
          storeClientSecretAs: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
          allowedHosts: {
            type: 'array',
            maxItems: 16,
            items: { type: 'string', minLength: 3, maxLength: 253 }
          },
          appId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$', maxLength: 128 },
          policyName: { type: 'string', minLength: 1, maxLength: 120 },
          serviceTokenId: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,128}$', maxLength: 128 },
          precedence: { type: 'integer', minimum: 1, maximum: 10000 },
          scriptName: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$', maxLength: 63 }
        },
        required: ['action'],
        additionalProperties: false
      },
      execute: async (input = {}) => {
        if (!allowCloudflareWrite && CLOUDFLARE_WRITE_ACTIONS.has(input.action)) {
          throw new Error('CLOUDFLARE_OPS_WRITE_FORBIDDEN');
        }
        const livePolicy = await readProjectAccessPolicy(coordinator, projectId);
        if (!projectAllowsResource(livePolicy, 'cloudflare') ||
            (projectAccessPolicy && projectAccessPolicy.cloudflare === false)) {
          throw new Error('PROJECT_ACCESS_POLICY_DENIED');
        }
        const tokenSecretName = input.apiTokenSecretName ?? 'CF_API_TOKEN';
        const accountSecretName = input.accountIdSecretName ?? 'CF_ACCOUNT_ID';
        let token = null;
        let accountId = input.accountId ?? null;
        try {
          await ensureSecretVaultAvailable(coordinator);
          token = await loadRequiredSecret(coordinator, projectId, tokenSecretName);
          if (!accountId) accountId = await loadRequiredSecret(coordinator, projectId, accountSecretName);
        } catch (error) {
          const missing = String(error?.message ?? '').startsWith('PROJECT_SECRET_NOT_FOUND') ||
            String(error?.message ?? '') === 'PROJECT_SECRET_VAULT_KEY_UNAVAILABLE' ||
            String(error?.message ?? '') === 'PROJECT_SECRET_VAULT_UNAVAILABLE';
          if (!missing) throw error;
        }
        if ((!token || !accountId) && ownerDirectAccess === true) {
          const envToken = typeof env?.CF_API_TOKEN === 'string' && env.CF_API_TOKEN
            ? env.CF_API_TOKEN
            : (typeof env?.CLOUDFLARE_API_TOKEN === 'string' ? env.CLOUDFLARE_API_TOKEN : null);
          const envAccount = typeof env?.CF_ACCOUNT_ID === 'string' && env.CF_ACCOUNT_ID
            ? env.CF_ACCOUNT_ID
            : (typeof env?.CLOUDFLARE_ACCOUNT_ID === 'string' ? env.CLOUDFLARE_ACCOUNT_ID : null);
          token = token || envToken;
          accountId = accountId || envAccount;
        }
        if (!token) throw new Error('PROJECT_SECRET_NOT_FOUND:' + tokenSecretName);
        if (!accountId) throw new Error('PROJECT_SECRET_NOT_FOUND:' + accountSecretName);
        const secretValues = [token];
        if (!CF_ID.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID_INVALID');

        switch (input.action) {
          case 'list_service_tokens': {
            const tokens = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/service_tokens'
            });
            const list = Array.isArray(tokens) ? tokens : [];
            return {
              ok: true,
              action: input.action,
              count: list.length,
              serviceTokens: list.map(t => ({
                id: t.id ?? null,
                name: t.name ?? null,
                duration: t.duration ?? null,
                expiresAt: t.expires_at ?? null,
                createdAt: t.created_at ?? null
              })),
              observation: { kind: 'ops.cloudflare', action: input.action, ok: true, count: list.length }
            };
          }

          case 'create_service_token': {
            const tokenName = String(input.name ?? '').trim();
            if (!tokenName) throw new Error('CLOUDFLARE_SERVICE_TOKEN_NAME_REQUIRED');
            const duration = input.duration ?? '8760h';
            const storeClientIdAs = input.storeClientIdAs ?? 'CF_ACCESS_CLIENT_ID';
            const storeClientSecretAs = input.storeClientSecretAs ?? 'CF_ACCESS_CLIENT_SECRET';
            const allowedHosts = normalizeAllowedHosts(input.allowedHosts ?? []);
            const created = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              method: 'POST',
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/service_tokens',
              body: { name: tokenName, duration }
            });
            if (!created?.client_id || !created?.client_secret) {
              throw new Error('CLOUDFLARE_SERVICE_TOKEN_INCOMPLETE');
            }
            secretValues.push(created.client_id, created.client_secret);
            const expiresAtMs = parseIsoTimestampMs(created.expires_at);
            const storedId = await coordinator.putProjectSecret({
              projectId,
              name: storeClientIdAs,
              value: created.client_id,
              description: 'Cloudflare Access Service Token Client ID (' + tokenName + ')',
              source: 'cloudflare_ops',
              expiresAt: expiresAtMs,
              allowTerminalExec: false,
              allowedHosts
            });
            const storedSecret = await coordinator.putProjectSecret({
              projectId,
              name: storeClientSecretAs,
              value: created.client_secret,
              description: 'Cloudflare Access Service Token Client Secret (' + tokenName + ')',
              source: 'cloudflare_ops',
              expiresAt: expiresAtMs,
              allowTerminalExec: false,
              allowedHosts
            });
            return scrubSecretPayload({
              ok: true,
              action: input.action,
              id: created.id ?? null,
              name: created.name ?? tokenName,
              duration: created.duration ?? duration,
              expiresAt: created.expires_at ?? null,
              storedSecrets: {
                clientId: storedId,
                clientSecret: storedSecret
              },
              allowedHosts,
              note: 'Client ID and Client Secret were stored directly into the encrypted project vault (allowTerminalExec: false) and withheld from model output.',
              observation: { kind: 'ops.cloudflare', action: input.action, ok: true, count: 1 }
            }, secretValues);
          }

          case 'list_access_apps': {
            const apps = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps'
            });
            const list = Array.isArray(apps) ? apps : [];
            return {
              ok: true,
              action: input.action,
              count: list.length,
              apps: list.map(app => ({
                id: app.id ?? null,
                name: app.name ?? null,
                domain: app.domain ?? null,
                type: app.type ?? null,
                aud: app.aud ?? null
              })),
              observation: { kind: 'ops.cloudflare', action: input.action, ok: true, count: list.length }
            };
          }

          case 'list_access_policies': {
            if (!input.appId || !CF_ID.test(input.appId)) throw new Error('CLOUDFLARE_ACCESS_APP_ID_REQUIRED');
            const policies = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps/' + encodeURIComponent(input.appId) + '/policies'
            });
            const list = Array.isArray(policies) ? policies : [];
            return {
              ok: true,
              action: input.action,
              appId: input.appId,
              count: list.length,
              policies: list.map(policy => ({
                id: policy.id ?? null,
                name: policy.name ?? null,
                decision: policy.decision ?? null,
                precedence: policy.precedence ?? null,
                includeCount: Array.isArray(policy.include) ? policy.include.length : 0
              })),
              observation: { kind: 'ops.cloudflare', action: input.action, ok: true, appId: input.appId, count: list.length }
            };
          }

          case 'attach_service_auth_policy': {
            if (!input.appId || !CF_ID.test(input.appId)) throw new Error('CLOUDFLARE_ACCESS_APP_ID_REQUIRED');
            if (!input.serviceTokenId || !CF_ID.test(input.serviceTokenId)) {
              throw new Error('CLOUDFLARE_SERVICE_TOKEN_ID_REQUIRED');
            }
            const policyName = String(input.policyName ?? '').trim() || ('Service Auth - ' + input.serviceTokenId.slice(0, 12));
            const existingList = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps/' + encodeURIComponent(input.appId) + '/policies'
            });
            const existingPolicies = Array.isArray(existingList) ? existingList : [];

            const alreadyAttached = existingPolicies.find(policy =>
              policy?.decision === 'non_identity' &&
              Array.isArray(policy.include) &&
              policy.include.some(rule => rule?.service_token?.token_id === input.serviceTokenId)
            );
            if (alreadyAttached) {
              return {
                ok: true,
                action: input.action,
                appId: input.appId,
                alreadyAttached: true,
                policy: {
                  id: alreadyAttached.id ?? null,
                  name: alreadyAttached.name ?? null,
                  decision: alreadyAttached.decision,
                  precedence: alreadyAttached.precedence ?? null,
                  serviceTokenId: input.serviceTokenId
                },
                preservedExistingPolicies: existingPolicies.length,
                observation: {
                  kind: 'ops.cloudflare',
                  action: input.action,
                  ok: true,
                  appId: input.appId,
                  policyId: alreadyAttached.id ?? null,
                  preservedExistingPolicies: existingPolicies.length
                }
              };
            }

            const existingPrecedences = new Set(
              existingPolicies.map(p => p?.precedence).filter(n => Number.isSafeInteger(n) && n > 0)
            );
            let precedence = input.precedence;
            if (precedence !== undefined) {
              if (existingPrecedences.has(precedence)) {
                throw new Error('CLOUDFLARE_ACCESS_PRECEDENCE_CONFLICT');
              }
            } else {
              const maxPrecedence = existingPrecedences.size > 0 ? Math.max(...existingPrecedences) : 0;
              precedence = maxPrecedence + 1;
            }

            // Strictly POST a new additive non_identity policy; never PUT or DELETE existing policies.
            const created = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              method: 'POST',
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps/' + encodeURIComponent(input.appId) + '/policies',
              body: {
                name: policyName,
                decision: 'non_identity',
                precedence,
                include: [{ service_token: { token_id: input.serviceTokenId } }]
              }
            });
            return {
              ok: true,
              action: input.action,
              appId: input.appId,
              alreadyAttached: false,
              policy: {
                id: created?.id ?? null,
                name: created?.name ?? policyName,
                decision: created?.decision ?? 'non_identity',
                precedence: created?.precedence ?? precedence,
                serviceTokenId: input.serviceTokenId
              },
              preservedExistingPolicies: existingPolicies.length,
              observation: {
                kind: 'ops.cloudflare',
                action: input.action,
                ok: true,
                appId: input.appId,
                policyId: created?.id ?? null,
                preservedExistingPolicies: existingPolicies.length
              }
            };
          }

          case 'list_workers': {
            const workers = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/workers/scripts'
            });
            const list = Array.isArray(workers) ? workers : [];
            return {
              ok: true,
              action: input.action,
              count: list.length,
              workers: list.map(w => ({
                id: w.id ?? null,
                modifiedOn: w.modified_on ?? null,
                createdOn: w.created_on ?? null
              })),
              observation: { kind: 'ops.cloudflare', action: input.action, ok: true, count: list.length }
            };
          }

          case 'get_worker_deployments': {
            const scriptName = String(input.scriptName ?? '').trim();
            if (!scriptName || !CF_SCRIPT_NAME.test(scriptName)) {
              throw new Error('CLOUDFLARE_WORKER_SCRIPT_NAME_REQUIRED');
            }
            const deployments = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/workers/scripts/' + encodeURIComponent(scriptName) + '/deployments'
            });
            const list = Array.isArray(deployments?.deployments)
              ? deployments.deployments
              : Array.isArray(deployments)
                ? deployments
                : [];
            const mapped = list.slice(0, 10).map(d => ({
              id: d.id ?? null,
              source: d.source ?? null,
              createdOn: d.created_on ?? null,
              versions: Array.isArray(d.versions)
                ? d.versions.map(v => ({ versionId: v.version_id ?? null, percentage: v.percentage ?? null }))
                : []
            }));
            return {
              ok: true,
              action: input.action,
              scriptName,
              count: list.length,
              deployments: mapped,
              observation: {
                kind: 'ops.cloudflare',
                action: input.action,
                ok: true,
                scriptName,
                count: list.length,
                activeVersionTag: mapped[0]?.versions?.[0]?.versionId ?? null
              }
            };
          }

          default:
            throw new Error('CLOUDFLARE_OPS_ACTION_INVALID');
        }
      }
    }
  ];
}
