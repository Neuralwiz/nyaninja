import { redactWithSecrets, scrubSecretPayload, scrubSecretValues } from '../core/secret-redaction.mjs';
import { SECRET_NAME_PATTERN } from './project-secret-vault.mjs';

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

function isPrivateOrLocalHostname(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === '::1' || host === '::' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function assertPublicHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? ''));
  } catch {
    throw new Error('OPS_HTTP_URL_INVALID');
  }
  if (parsed.protocol !== 'https:') throw new Error('OPS_HTTP_HTTPS_REQUIRED');
  if (parsed.username || parsed.password) throw new Error('OPS_HTTP_URL_CREDENTIALS_FORBIDDEN');
  if (isPrivateOrLocalHostname(parsed.hostname)) throw new Error('OPS_HTTP_PRIVATE_HOST_FORBIDDEN');
  return parsed;
}

async function ensureSecretVaultAvailable(coordinator) {
  if (!coordinator || typeof coordinator.projectSecretVaultAvailable !== 'function') {
    throw new Error('PROJECT_SECRET_VAULT_UNAVAILABLE');
  }
  if (!(await coordinator.projectSecretVaultAvailable())) {
    throw new Error('PROJECT_SECRET_VAULT_KEY_UNAVAILABLE');
  }
}

async function loadRequiredSecret(coordinator, projectId, secretName) {
  if (typeof secretName !== 'string' || !SECRET_NAME_PATTERN.test(secretName)) {
    throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
  }
  const loaded = await coordinator.getProjectSecret({ projectId, name: secretName });
  if (!loaded || typeof loaded.value !== 'string' || !loaded.value) {
    throw new Error('PROJECT_SECRET_NOT_FOUND:' + secretName);
  }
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
        ? data.errors.map(err => (err?.code ? err.code + ': ' : '') + (err?.message ?? 'error')).join('; ')
        : text.slice(0, 300);
      const scrubbed = redactWithSecrets(errorDetail, [...secretValues, token]);
      throw new Error('CLOUDFLARE_API_ERROR:' + response.status + ':' + scrubbed.slice(0, 240));
    }
    return data?.result;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Domain-agnostic secret vault inspection, vault-authenticated HTTP verification,
 * and Cloudflare Zero Trust / Workers ops tools with tool-boundary secret protection
 * and additive-only Access policy enforcement below the model.
 */
export function createOpsAgentTools({ coordinator, projectId, fetchImpl = fetch, now = () => Date.now() } = {}) {
  return [
    {
      name: 'secrets_list',
      description: 'List encrypted secret names and metadata stored in this project vault (createdAt, updatedAt, expiresAt, source, description). Secret values are never returned to the model; pass secret names to ops_http, cloudflare_ops, or terminal_exec.secretNames to use them safely below the model.',
      risk: 'read',
      version: '1.0.0',
      capabilities: [...OPS_SECRET_READ_CAPABILITIES],
      effects: ['ops.secrets.read'],
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      execute: async () => {
        await ensureSecretVaultAvailable(coordinator);
        const secrets = await coordinator.listProjectSecrets({ projectId });
        return {
          status: 'ok',
          count: secrets.length,
          secrets: secrets.map(item => ({
            name: item.name,
            description: item.description ?? null,
            source: item.source ?? 'owner',
            createdAt: item.createdAt ?? null,
            updatedAt: item.updatedAt ?? null,
            expiresAt: item.expiresAt ?? null
          }))
        };
      }
    },
    {
      name: 'ops_http',
      description: 'Perform an HTTPS request to a public endpoint with optional vault-injected secret headers resolved below the model (for example CF-Access-Client-Id, CF-Access-Client-Secret, or Authorization Bearer grants). Ideal for live endpoint verification (unauthenticated 302 vs authenticated 200). All injected secret values are deterministically scrubbed to [REDACTED] before returning.',
      risk: 'read',
      version: '1.0.0',
      capabilities: [...OPS_HTTP_CAPABILITIES],
      effects: ['ops.http.read'],
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 8, maxLength: 2048 },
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
                header: { type: 'string', minLength: 1, maxLength: 64 },
                secretName: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,95}$', maxLength: 96 },
                prefix: { type: 'string', maxLength: 32 }
              },
              required: ['header', 'secretName'],
              additionalProperties: false
            }
          },
          body: { type: 'string', maxLength: 16384 },
          followRedirects: { type: 'boolean' },
          timeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 }
        },
        required: ['url'],
        additionalProperties: false
      },
      execute: async (input = {}) => {
        const parsedUrl = assertPublicHttpsUrl(input.url);
        const method = input.method ?? 'GET';
        if (method === 'HEAD' && input.body !== undefined) {
          throw new Error('OPS_HTTP_HEAD_BODY_FORBIDDEN');
        }
        const headers = {};
        if (input.headers && typeof input.headers === 'object') {
          for (const [k, v] of Object.entries(input.headers)) {
            if (!SAFE_HEADER_NAME.test(k)) throw new Error('OPS_HTTP_HEADER_INVALID');
            headers[k] = String(v);
          }
        }
        const secretValues = [];
        const usedSecrets = [];
        if (Array.isArray(input.secretHeaders) && input.secretHeaders.length > 0) {
          await ensureSecretVaultAvailable(coordinator);
          for (const item of input.secretHeaders) {
            if (!SAFE_HEADER_NAME.test(item.header)) throw new Error('OPS_HTTP_HEADER_INVALID');
            const secretValue = await loadRequiredSecret(coordinator, projectId, item.secretName);
            secretValues.push(secretValue);
            usedSecrets.push(item.secretName);
            headers[item.header] = (typeof item.prefix === 'string' ? item.prefix : '') + secretValue;
          }
        }
        const startedAt = now();
        const controller = new AbortController();
        const timeoutMs = Number.isSafeInteger(input.timeoutMs) ? input.timeoutMs : DEFAULT_HTTP_TIMEOUT_MS;
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(parsedUrl.toString(), {
            method,
            headers,
            ...(input.body !== undefined ? { body: input.body } : {}),
            redirect: input.followRedirects === true ? 'follow' : 'manual',
            signal: controller.signal
          });
          const rawBody = method === 'HEAD' ? '' : await response.text();
          const excerpt = redactWithSecrets(rawBody.slice(0, MAX_HTTP_BODY_EXCERPT), secretValues);
          const location = response.headers.get('location');
          return scrubSecretPayload({
            status: response.status,
            ok: response.ok,
            url: parsedUrl.toString(),
            method,
            redirected: response.status >= 300 && response.status < 400,
            location: location ? redactWithSecrets(location, secretValues) : null,
            contentType: response.headers.get('content-type') ?? null,
            bodyExcerpt: excerpt,
            bodyTruncated: rawBody.length > MAX_HTTP_BODY_EXCERPT,
            durationMs: Math.max(0, now() - startedAt),
            usedSecrets
          }, secretValues);
        } catch (error) {
          const message = redactWithSecrets(error?.message ?? 'OPS_HTTP_REQUEST_FAILED', secretValues);
          throw new Error('OPS_HTTP_REQUEST_FAILED:' + message.slice(0, 200));
        } finally {
          clearTimeout(timer);
        }
      }
    },
    {
      name: 'cloudflare_ops',
      description: 'Safe, vault-backed Cloudflare Zero Trust and Workers operations. Reads CF_API_TOKEN (and optional CF_ACCOUNT_ID) from the encrypted project vault below the model. Actions: list_service_tokens, create_service_token (stores generated client_id and client_secret directly into the project vault without exposing client_secret to the model), list_access_apps, list_access_policies, attach_service_auth_policy (strictly additive non_identity Service Auth policy; refuses to modify or delete existing OTP/identity policies), list_workers, get_worker_deployments.',
      risk: 'write',
      version: '1.0.0',
      capabilities: [...OPS_CLOUDFLARE_READ_CAPABILITIES, ...OPS_CLOUDFLARE_WRITE_CAPABILITIES],
      effects: ['ops.cloudflare'],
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
        await ensureSecretVaultAvailable(coordinator);
        const tokenSecretName = input.apiTokenSecretName ?? 'CF_API_TOKEN';
        const token = await loadRequiredSecret(coordinator, projectId, tokenSecretName);
        const secretValues = [token];
        let accountId = input.accountId ?? null;
        if (!accountId) {
          const accountSecretName = input.accountIdSecretName ?? 'CF_ACCOUNT_ID';
          accountId = await loadRequiredSecret(coordinator, projectId, accountSecretName);
        }
        if (!CF_ID.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID_INVALID');

        switch (input.action) {
          case 'list_service_tokens': {
            const list = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/service_tokens'
            });
            const tokens = (Array.isArray(list) ? list : []).map(item => ({
              id: item.id ?? null,
              name: item.name ?? null,
              clientId: item.client_id ?? null,
              createdAt: item.created_at ?? null,
              expiresAt: item.expires_at ?? null
            }));
            return { ok: true, action: input.action, count: tokens.length, tokens };
          }

          case 'create_service_token': {
            if (typeof input.name !== 'string' || !input.name.trim()) {
              throw new Error('CLOUDFLARE_SERVICE_TOKEN_NAME_REQUIRED');
            }
            const storeClientIdAs = input.storeClientIdAs ?? 'CF_ACCESS_CLIENT_ID';
            const storeClientSecretAs = input.storeClientSecretAs ?? 'CF_ACCESS_CLIENT_SECRET';
            if (!SECRET_NAME_PATTERN.test(storeClientIdAs) || !SECRET_NAME_PATTERN.test(storeClientSecretAs)) {
              throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
            }
            if (storeClientIdAs === storeClientSecretAs) {
              throw new Error('CLOUDFLARE_SECRET_NAMES_MUST_DIFFER');
            }
            const created = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              method: 'POST',
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/service_tokens',
              body: {
                name: input.name.trim(),
                ...(input.duration ? { duration: input.duration } : {})
              }
            });
            const clientId = created?.client_id;
            const clientSecret = created?.client_secret;
            if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret) {
              throw new Error('CLOUDFLARE_SERVICE_TOKEN_RESPONSE_INVALID');
            }
            secretValues.push(clientSecret);
            const expiresAtMs = parseIsoTimestampMs(created.expires_at);
            const storedIdMeta = await coordinator.putProjectSecret({
              projectId,
              name: storeClientIdAs,
              value: clientId,
              description: 'Cloudflare Access Service Token Client ID (' + input.name.trim() + ')',
              source: 'cloudflare_ops',
              expiresAt: expiresAtMs
            });
            const storedSecretMeta = await coordinator.putProjectSecret({
              projectId,
              name: storeClientSecretAs,
              value: clientSecret,
              description: 'Cloudflare Access Service Token Client Secret (' + input.name.trim() + ')',
              source: 'cloudflare_ops',
              expiresAt: expiresAtMs
            });
            // Never return client_secret to the model.
            return scrubSecretPayload({
              ok: true,
              action: input.action,
              id: created.id ?? null,
              name: created.name ?? input.name.trim(),
              expiresAt: created.expires_at ?? null,
              storedSecrets: {
                clientId: { name: storedIdMeta.name, updatedAt: storedIdMeta.updatedAt },
                clientSecret: { name: storedSecretMeta.name, updatedAt: storedSecretMeta.updatedAt }
              }
            }, secretValues);
          }

          case 'list_access_apps': {
            const list = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps'
            });
            const apps = (Array.isArray(list) ? list : []).map(app => ({
              id: app.id ?? null,
              name: app.name ?? null,
              domain: app.domain ?? null,
              type: app.type ?? null
            }));
            return { ok: true, action: input.action, count: apps.length, apps };
          }

          case 'list_access_policies': {
            if (!CF_ID.test(input.appId ?? '')) throw new Error('CLOUDFLARE_APP_ID_REQUIRED');
            const list = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/access/apps/' + encodeURIComponent(input.appId) + '/policies'
            });
            const policies = (Array.isArray(list) ? list : []).map(policy => ({
              id: policy.id ?? null,
              name: policy.name ?? null,
              decision: policy.decision ?? null,
              precedence: policy.precedence ?? null,
              include: Array.isArray(policy.include) ? policy.include : [],
              require: Array.isArray(policy.require) ? policy.require : [],
              exclude: Array.isArray(policy.exclude) ? policy.exclude : []
            }));
            return { ok: true, action: input.action, appId: input.appId, count: policies.length, policies };
          }

          case 'attach_service_auth_policy': {
            if (!CF_ID.test(input.appId ?? '')) throw new Error('CLOUDFLARE_APP_ID_REQUIRED');
            if (!CF_ID.test(input.serviceTokenId ?? '')) throw new Error('CLOUDFLARE_SERVICE_TOKEN_ID_REQUIRED');
            const policyName = typeof input.policyName === 'string' && input.policyName.trim()
              ? input.policyName.trim()
              : 'Service Auth - ' + input.serviceTokenId.slice(0, 12);

            // Inspect existing policies first: enforce additive-only guard below the model.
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
                preservedExistingPolicies: existingPolicies.length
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
              preservedExistingPolicies: existingPolicies.length
            };
          }

          case 'list_workers': {
            const list = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/workers/scripts'
            });
            const scripts = (Array.isArray(list) ? list : []).map(script => ({
              id: script.id ?? null,
              modifiedOn: script.modified_on ?? null,
              createdOn: script.created_on ?? null
            }));
            return { ok: true, action: input.action, count: scripts.length, scripts };
          }

          case 'get_worker_deployments': {
            if (!CF_SCRIPT_NAME.test(input.scriptName ?? '')) throw new Error('CLOUDFLARE_SCRIPT_NAME_REQUIRED');
            const result = await cloudflareApiJson({
              fetchImpl, token, secretValues,
              path: '/accounts/' + encodeURIComponent(accountId) + '/workers/scripts/' + encodeURIComponent(input.scriptName) + '/deployments'
            });
            const rawDeployments = Array.isArray(result?.deployments) ? result.deployments : (Array.isArray(result) ? result : []);
            const deployments = rawDeployments.slice(0, 10).map(dep => ({
              id: dep.id ?? null,
              source: dep.source ?? null,
              strategy: dep.strategy ?? null,
              createdOn: dep.created_on ?? null,
              annotations: dep.annotations ?? null,
              versions: Array.isArray(dep.versions) ? dep.versions.map(v => ({ versionId: v.version_id, percentage: v.percentage })) : []
            }));
            return { ok: true, action: input.action, scriptName: input.scriptName, count: deployments.length, deployments };
          }

          default:
            throw new Error('CLOUDFLARE_OPS_ACTION_UNSUPPORTED');
        }
      }
    }
  ];
}
