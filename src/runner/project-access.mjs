import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const OWNER_KEY = 'nyaninja:project-owner:v1';
const PREVIEW_CAPABILITY_KEY = 'nyaninja:project-preview-capability:v1';
const PREVIEW_CAPABILITY_TTL_MS = 15 * 60 * 1000;

export function projectAccessCookieName(projectId) {
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new Error('PROJECT_ID_INVALID');
  return 'nyaninja_project_' + projectId;
}

export function projectAccessCookieHeader(projectId, projectKey) {
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
      typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) throw new Error('PROJECT_ACCESS_CREDENTIAL_INVALID');
  return projectAccessCookieName(projectId) + '=' + projectKey +
    '; Path=/v1/projects/' + projectId + '/; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict';
}

export function projectAccessKeyFromRequest(request, projectId) {
  let name;
  try { name = projectAccessCookieName(projectId); } catch { return null; }

  // First-party clients may send the same owner secret explicitly. This allows
  // an owner to open the Mission Library before a chat response has set a cookie.
  const explicitKey = request?.headers?.get?.('x-nyaninja-project-key') ?? null;
  if (explicitKey !== null && !PROJECT_KEY.test(explicitKey)) return null;

  const cookieHeader = request?.headers?.get?.('cookie');
  if (cookieHeader != null && (typeof cookieHeader !== 'string' || cookieHeader.length > 8192)) return null;
  let cookieKey = null;
  if (typeof cookieHeader === 'string') {
    for (const part of cookieHeader.split(';')) {
      const index = part.indexOf('=');
      if (index < 0 || part.slice(0, index).trim() !== name) continue;
      if (cookieKey !== null) return null;
      const value = part.slice(index + 1).trim();
      if (!PROJECT_KEY.test(value)) return null;
      cookieKey = value;
    }
  }
  if (explicitKey && cookieKey && explicitKey !== cookieKey) return null;
  return explicitKey ?? cookieKey;
}

/** First-use project-key binding, stored atomically in the existing project DO. */
export function createProjectOwnerAccessStore({ storage } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function') {
    throw new Error('PROJECT_OWNER_STORAGE_INVALID');
  }
  return Object.freeze({
    authorize({ projectId, projectKey } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
        return { authorized: false, claimed: false, reason: 'PROJECT_ACCESS_CREDENTIAL_INVALID' };
      }
      const digest = createHash('sha256').update('nyaninja:project-owner:v1:' + projectKey).digest();
      // Preserve the exact namespace used by existing chats, but store only this
      // non-secret stable identifier so an authorized Mission continuation can
      // reconnect to the same execution Durable Object without retaining the key.
      const executionNamespaceId = 'exec-' + createHash('sha256')
        .update(projectId + ':' + projectKey).digest('hex');
      let record = null, claimed = false;
      storage.transactionSync(() => {
        record = storage.kv.get(OWNER_KEY) ?? null;
        if (!record) {
          record = {
            schema: 'nyaninja/project-owner/v1',
            projectId,
            keySha256: digest.toString('hex'),
            executionNamespaceId,
            createdAt: new Date().toISOString()
          };
          storage.kv.put(OWNER_KEY, record);
          claimed = true;
        }
      });
      if (!record || record.schema !== 'nyaninja/project-owner/v1' ||
          record.projectId !== projectId || typeof record.keySha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(record.keySha256)) {
        return { authorized: false, claimed: false, reason: 'PROJECT_ACCESS_DENIED' };
      }
      const expected = Buffer.from(record.keySha256, 'hex');
      const authorized = expected.length === digest.length && timingSafeEqual(expected, digest);
      if (authorized) {
        storage.transactionSync(() => {
          const current = storage.kv.get(OWNER_KEY);
          if (!current || current.projectId !== projectId || current.keySha256 !== digest.toString('hex')) {
            throw new Error('PROJECT_EXECUTION_IDENTITY_BINDING_CONFLICT');
          }
          if (current.executionNamespaceId != null && current.executionNamespaceId !== executionNamespaceId) {
            throw new Error('PROJECT_EXECUTION_IDENTITY_BINDING_CONFLICT');
          }
          if (current.executionNamespaceId == null) {
            storage.kv.put(OWNER_KEY, { ...current, executionNamespaceId });
          }
          record = storage.kv.get(OWNER_KEY);
        });
      }
      return { authorized, claimed: authorized && claimed, reason: authorized ? null : 'PROJECT_ACCESS_DENIED' };
    },
    getExecutionNamespaceId({ projectId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) return null;
      const record = storage.kv.get(OWNER_KEY);
      return record?.schema === 'nyaninja/project-owner/v1' && record.projectId === projectId &&
        typeof record.executionNamespaceId === 'string' && /^exec-[a-f0-9]{64}$/.test(record.executionNamespaceId)
        ? record.executionNamespaceId : null;
    },
    issuePreviewCapability({ projectId, projectKey, now = Date.now(), ttlMs = PREVIEW_CAPABILITY_TTL_MS } = {}) {
      const owner = this.authorize({ projectId, projectKey });
      if (!owner.authorized) throw new Error('PROJECT_ACCESS_DENIED');
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(ttlMs) ||
          ttlMs < 30_000 || ttlMs > PREVIEW_CAPABILITY_TTL_MS) {
        throw new Error('PROJECT_PREVIEW_CAPABILITY_INPUT_INVALID');
      }
      const token = randomBytes(32).toString('base64url');
      const tokenSha256 = createHash('sha256').update('nyaninja:project-preview:v1:' + projectId + ':' + token).digest('hex');
      const expiresAt = now + ttlMs;
      storage.transactionSync(() => {
        const prior = storage.kv.get(PREVIEW_CAPABILITY_KEY);
        let capabilities = [];
        if (prior?.projectId === projectId && prior.schema === 'nyaninja/project-preview-capabilities/v2' &&
            Array.isArray(prior.capabilities)) {
          capabilities = prior.capabilities.filter(item =>
            Number.isSafeInteger(item?.expiresAt) && item.expiresAt > now &&
            typeof item.tokenSha256 === 'string' && /^[a-f0-9]{64}$/.test(item.tokenSha256)
          );
        } else if (prior?.projectId === projectId && prior.schema === 'nyaninja/project-preview-capability/v1' &&
            Number.isSafeInteger(prior.expiresAt) && prior.expiresAt > now &&
            typeof prior.tokenSha256 === 'string' && /^[a-f0-9]{64}$/.test(prior.tokenSha256)) {
          // Migrate the previous single-capability record without invalidating an open preview.
          capabilities = [{ tokenSha256: prior.tokenSha256, expiresAt: prior.expiresAt }];
        }
        capabilities.push({ tokenSha256, expiresAt });
        // Keep enough concurrent short-lived views for the owner without allowing unbounded DO state.
        if (capabilities.length > 32) capabilities = capabilities.slice(-32);
        storage.kv.put(PREVIEW_CAPABILITY_KEY, {
          schema: 'nyaninja/project-preview-capabilities/v2', projectId, capabilities
        });
      });
      return { token, expiresAt };
    },
    authorizePreviewCapability({ projectId, token, now = Date.now() } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
          !Number.isSafeInteger(now) || now < 0) {
        return { authorized: false, reason: 'PROJECT_PREVIEW_CAPABILITY_INVALID' };
      }
      const record = storage.kv.get(PREVIEW_CAPABILITY_KEY);
      if (!record || record.projectId !== projectId) {
        return { authorized: false, reason: 'PROJECT_PREVIEW_CAPABILITY_EXPIRED_OR_UNKNOWN' };
      }
      const capabilities = record.schema === 'nyaninja/project-preview-capabilities/v2' && Array.isArray(record.capabilities)
        ? record.capabilities
        : record.schema === 'nyaninja/project-preview-capability/v1'
          ? [{ tokenSha256: record.tokenSha256, expiresAt: record.expiresAt }]
          : [];
      const digest = createHash('sha256').update('nyaninja:project-preview:v1:' + projectId + ':' + token).digest();
      let authorized = false, expiresAt = null;
      for (const item of capabilities) {
        if (!Number.isSafeInteger(item?.expiresAt) || item.expiresAt <= now ||
            typeof item.tokenSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.tokenSha256)) continue;
        const expected = Buffer.from(item.tokenSha256, 'hex');
        const matches = expected.length === digest.length && timingSafeEqual(expected, digest);
        if (matches) { authorized = true; expiresAt = item.expiresAt; }
      }
      return authorized
        ? { authorized: true, reason: null, expiresAt }
        : { authorized: false, reason: 'PROJECT_PREVIEW_CAPABILITY_DENIED' };
    }
  });
}
