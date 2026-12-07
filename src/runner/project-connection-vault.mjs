import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const SCHEMA = 'nyaninja/project-connection/v1';
const PREFIX = 'nyaninja:connections:v1:';
const PROVIDER = /^[a-z][a-z0-9-]{1,47}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const MAX_TOKEN = 16_384;
const MAX_SCOPES = 80;
const encoder = new TextEncoder();

function projectIdValid(value) { return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value); }
function keyFrom(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}
function identity({ projectId, provider, accountId }) {
  if (!projectIdValid(projectId) || !PROVIDER.test(provider ?? '') || !ACCOUNT.test(accountId ?? '')) {
    throw new Error('PROJECT_CONNECTION_IDENTITY_INVALID');
  }
  return { projectId, provider, accountId, key: PREFIX + projectId + ':' + provider + ':' + encodeURIComponent(accountId) };
}
function aad({ projectId, provider, accountId }) {
  return encoder.encode([SCHEMA, projectId, provider, accountId].join('|'));
}
function cleanScopes(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SCOPES ||
      value.some(scope => typeof scope !== 'string' || !scope.trim() || scope.length > 200)) {
    throw new Error('PROJECT_CONNECTION_SCOPES_INVALID');
  }
  return [...new Set(value.map(scope => scope.trim()))].sort();
}

/**
 * Project-scoped encrypted credential storage on the existing project Durable Object.
 * The encryption key is a Worker secret; plaintext credentials are never persisted.
 * This is deliberately not an account-principal implementation or an OAuth callback.
 */
export function createProjectConnectionVault({ storage, encryptionKey, now = () => Date.now(), random = randomBytes } = {}) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.put !== 'function' ||
      typeof storage.delete !== 'function' || typeof storage.list !== 'function') {
    throw new Error('PROJECT_CONNECTION_STORAGE_INVALID');
  }
  const key = keyFrom(encryptionKey);
  const requireKey = () => {
    if (!key) throw new Error('PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE');
    return key;
  };

  return Object.freeze({
    available: Boolean(key),

    async put({ projectId, provider, accountId, credentials, scopes, subject = null } = {}) {
      const id = identity({ projectId, provider, accountId });
      const secret = requireKey();
      if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials) ||
          typeof credentials.accessToken !== 'string' || !credentials.accessToken ||
          credentials.accessToken.length > MAX_TOKEN ||
          (credentials.refreshToken !== undefined &&
            (typeof credentials.refreshToken !== 'string' || credentials.refreshToken.length > MAX_TOKEN)) ||
          (credentials.tokenType !== undefined &&
            (typeof credentials.tokenType !== 'string' || credentials.tokenType.length > 40)) ||
          (credentials.expiresAt !== undefined &&
            (!Number.isSafeInteger(credentials.expiresAt) || credentials.expiresAt < 0))) {
        throw new Error('PROJECT_CONNECTION_CREDENTIALS_INVALID');
      }
      if (subject !== null && (typeof subject !== 'string' || subject.length > 240)) {
        throw new Error('PROJECT_CONNECTION_SUBJECT_INVALID');
      }
      const payload = {
        accessToken: credentials.accessToken,
        ...(credentials.refreshToken ? { refreshToken: credentials.refreshToken } : {}),
        ...(credentials.tokenType ? { tokenType: credentials.tokenType } : {}),
        ...(credentials.expiresAt !== undefined ? { expiresAt: credentials.expiresAt } : {})
      };
      const iv = random(12);
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(aad(id));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
      const updatedAt = now();
      const record = {
        schema: SCHEMA, projectId, provider, accountId,
        subject, scopes: cleanScopes(scopes),
        createdAt: updatedAt, updatedAt,
        expiresAt: credentials.expiresAt ?? null,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64')
      };
      const previous = await storage.get(id.key);
      if (previous?.schema === SCHEMA && Number.isSafeInteger(previous.createdAt)) record.createdAt = previous.createdAt;
      await storage.put(id.key, record);
      return { connected: true, provider, accountId, subject, scopes: record.scopes, expiresAt: record.expiresAt, updatedAt };
    },

    async get({ projectId, provider, accountId } = {}) {
      const id = identity({ projectId, provider, accountId });
      const record = await storage.get(id.key);
      if (!record) return null;
      if (record.schema !== SCHEMA || record.projectId !== projectId ||
          record.provider !== provider || record.accountId !== accountId) {
        throw new Error('PROJECT_CONNECTION_RECORD_INVALID');
      }
      const secret = requireKey();
      try {
        const decipher = createDecipheriv('aes-256-gcm', secret, Buffer.from(record.iv, 'base64'));
        decipher.setAAD(aad(id));
        decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()
        ]).toString('utf8');
        const credentials = JSON.parse(plaintext);
        if (!credentials || typeof credentials.accessToken !== 'string') throw new Error('invalid payload');
        return { credentials, metadata: {
          provider, accountId, subject: record.subject ?? null,
          scopes: cleanScopes(record.scopes), expiresAt: record.expiresAt ?? null,
          updatedAt: record.updatedAt
        } };
      } catch {
        throw new Error('PROJECT_CONNECTION_DECRYPTION_FAILED');
      }
    },

    async list({ projectId } = {}) {
      if (!projectIdValid(projectId)) throw new Error('PROJECT_CONNECTION_IDENTITY_INVALID');
      const rows = await storage.list({ prefix: PREFIX + projectId + ':' });
      return [...rows.values()]
        .filter(record => record?.schema === SCHEMA && record.projectId === projectId)
        .map(record => ({
          provider: record.provider, accountId: record.accountId,
          subject: record.subject ?? null, scopes: cleanScopes(record.scopes),
          expiresAt: record.expiresAt ?? null, updatedAt: record.updatedAt
        }))
        .sort((a, b) => a.provider.localeCompare(b.provider) || a.accountId.localeCompare(b.accountId));
    },

    async revoke({ projectId, provider, accountId } = {}) {
      const id = identity({ projectId, provider, accountId });
      const existing = await storage.get(id.key);
      if (!existing) return { revoked: false };
      await storage.delete(id.key);
      return { revoked: true, provider, accountId };
    }
  });
}
