import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const SCHEMA = 'nyaninja/project-secret/v1';
const PREFIX = 'nyaninja:secrets:v1:';
export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,95}$/;
const MAX_SECRET_BYTES = 16_384;
const MAX_DESCRIPTION_CHARS = 240;
const MAX_SOURCE_CHARS = 64;
const MAX_SECRETS_PER_BATCH = 16;
const encoder = new TextEncoder();

function projectIdValid(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}
function keyFrom(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}
function secretIdentity({ projectId, name }) {
  if (!projectIdValid(projectId) || typeof name !== 'string' || !SECRET_NAME_PATTERN.test(name)) {
    throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
  }
  return { projectId, name, key: PREFIX + projectId + ':' + name };
}
function aad({ projectId, name }) {
  return encoder.encode([SCHEMA, projectId, name].join('|'));
}

/**
 * Project-scoped encrypted environment secret vault on the Project Coordinator Durable Object.
 * Uses AES-256-GCM with CONNECTION_VAULT_ENCRYPTION_KEY and AAD bound to (schema, projectId, name).
 * Plaintext values are never persisted and never returned by list() or put().
 */
export function createProjectSecretVault({ storage, encryptionKey, now = () => Date.now(), random = randomBytes } = {}) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.put !== 'function' ||
      typeof storage.delete !== 'function' || typeof storage.list !== 'function') {
    throw new Error('PROJECT_SECRET_STORAGE_INVALID');
  }
  const key = keyFrom(encryptionKey);
  const requireKey = () => {
    if (!key) throw new Error('PROJECT_SECRET_VAULT_KEY_UNAVAILABLE');
    return key;
  };

  return Object.freeze({
    available: Boolean(key),

    async put({ projectId, name, value, description = null, source = 'owner', expiresAt = null } = {}) {
      const id = secretIdentity({ projectId, name });
      const secretKey = requireKey();
      if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES) {
        throw new Error('PROJECT_SECRET_VALUE_INVALID');
      }
      if (description !== null && (typeof description !== 'string' || description.length > MAX_DESCRIPTION_CHARS)) {
        throw new Error('PROJECT_SECRET_DESCRIPTION_INVALID');
      }
      if (typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE_CHARS) {
        throw new Error('PROJECT_SECRET_SOURCE_INVALID');
      }
      if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt < 0)) {
        throw new Error('PROJECT_SECRET_EXPIRES_AT_INVALID');
      }
      const iv = random(12);
      const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
      cipher.setAAD(aad(id));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ value }), 'utf8'), cipher.final()]);
      const updatedAt = now();
      const previous = await storage.get(id.key);
      const createdAt = previous?.schema === SCHEMA && Number.isSafeInteger(previous.createdAt)
        ? previous.createdAt
        : updatedAt;
      const record = {
        schema: SCHEMA,
        projectId,
        name,
        description: description ? description.trim() : null,
        source: source.trim(),
        createdAt,
        updatedAt,
        expiresAt,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64')
      };
      await storage.put(id.key, record);
      return {
        stored: true,
        name,
        description: record.description,
        source: record.source,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        expiresAt: record.expiresAt
      };
    },

    async get({ projectId, name } = {}) {
      const id = secretIdentity({ projectId, name });
      const record = await storage.get(id.key);
      if (!record) return null;
      if (record.schema !== SCHEMA || record.projectId !== projectId || record.name !== name) {
        throw new Error('PROJECT_SECRET_RECORD_INVALID');
      }
      const secretKey = requireKey();
      try {
        const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(record.iv, 'base64'));
        decipher.setAAD(aad(id));
        decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(record.ciphertext, 'base64')),
          decipher.final()
        ]).toString('utf8');
        const parsed = JSON.parse(plaintext);
        if (!parsed || typeof parsed.value !== 'string' || !parsed.value) throw new Error('invalid payload');
        return {
          value: parsed.value,
          metadata: {
            name: record.name,
            description: record.description ?? null,
            source: record.source ?? 'owner',
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            expiresAt: record.expiresAt ?? null
          }
        };
      } catch {
        throw new Error('PROJECT_SECRET_DECRYPTION_FAILED');
      }
    },

    async getMany({ projectId, names } = {}) {
      if (!projectIdValid(projectId)) throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
      if (!Array.isArray(names) || names.length > MAX_SECRETS_PER_BATCH) {
        throw new Error('PROJECT_SECRET_NAMES_INVALID');
      }
      const unique = [...new Set(names)];
      const env = {};
      const secretValues = [];
      const metadata = [];
      for (const name of unique) {
        const loaded = await this.get({ projectId, name });
        if (!loaded) throw new Error('PROJECT_SECRET_NOT_FOUND:' + name);
        env[name] = loaded.value;
        secretValues.push(loaded.value);
        metadata.push(loaded.metadata);
      }
      return { env, secretValues, metadata };
    },

    async list({ projectId } = {}) {
      if (!projectIdValid(projectId)) throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
      const rows = await storage.list({ prefix: PREFIX + projectId + ':' });
      return [...rows.values()]
        .filter(record => record?.schema === SCHEMA && record.projectId === projectId)
        .map(record => ({
          name: record.name,
          description: record.description ?? null,
          source: record.source ?? 'owner',
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          expiresAt: record.expiresAt ?? null
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async delete({ projectId, name } = {}) {
      const id = secretIdentity({ projectId, name });
      const existing = await storage.get(id.key);
      if (!existing) return { deleted: false, name };
      await storage.delete(id.key);
      return { deleted: true, name };
    }
  });
}
