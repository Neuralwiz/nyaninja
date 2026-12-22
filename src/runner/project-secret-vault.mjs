import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const SCHEMA = 'nyaninja/project-secret/v1';
const PREFIX = 'nyaninja:secrets:v1:';
export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,95}$/;
const MAX_SECRET_BYTES = 16_384;
const MAX_DESCRIPTION_CHARS = 240;
const MAX_SOURCE_CHARS = 64;
const MAX_SECRETS_PER_BATCH = 16;
const MAX_ALLOWED_HOSTS = 16;
const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const RESERVED_NON_TERMINAL_PATTERN = /(?:^CF_API_TOKEN$|^CF_ACCESS_CLIENT_SECRET$|^XAI_API_KEY$|^OPENAI_API_KEY$|^ANTHROPIC_API_KEY$|^GITHUB_TOKEN$|^CLOUDFLARE_API_TOKEN$)/;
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

export function normalizeAllowedHosts(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_ALLOWED_HOSTS) {
    throw new Error('PROJECT_SECRET_ALLOWED_HOSTS_INVALID');
  }
  const normalized = [];
  const seen = new Set();
  for (const raw of input) {
    if (typeof raw !== 'string') throw new Error('PROJECT_SECRET_ALLOWED_HOSTS_INVALID');
    const host = raw.trim().toLowerCase().replace(/\.$/, '');
    if (!host || host.includes('*') || host.includes('/') || host.includes(':') || host.includes('@') ||
        host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') ||
        !HOSTNAME_PATTERN.test(host)) {
      throw new Error('PROJECT_SECRET_ALLOWED_HOSTS_INVALID');
    }
    if (!seen.has(host)) {
      seen.add(host);
      normalized.push(host);
    }
  }
  return normalized.sort();
}

function normalizeAllowTerminalExec({ name, source, allowTerminalExec }) {
  if (allowTerminalExec !== undefined && typeof allowTerminalExec !== 'boolean') {
    throw new Error('PROJECT_SECRET_TERMINAL_POLICY_INVALID');
  }
  // Default fail-closed: secrets cannot be injected into arbitrary shell commands.
  const requested = allowTerminalExec === true;
  if (!requested) return false;
  // Non-owner sources and high-privilege provider/access secrets can never enable terminal_exec injection.
  if (source !== 'owner' || RESERVED_NON_TERMINAL_PATTERN.test(name)) {
    throw new Error('PROJECT_SECRET_TERMINAL_POLICY_FORBIDDEN:' + name);
  }
  return true;
}

function metadataFromRecord(record) {
  return {
    name: record.name,
    description: record.description ?? null,
    source: record.source ?? 'owner',
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    expiresAt: record.expiresAt ?? null,
    allowTerminalExec: record.allowTerminalExec === true,
    allowedHosts: Array.isArray(record.allowedHosts) ? [...record.allowedHosts] : [],
    keyId: typeof record.keyId === 'string' && record.keyId ? record.keyId : 'primary'
  };
}

function decryptWithKey(record, id, secretKey) {
  const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(record.iv, 'base64'));
  decipher.setAAD(aad(id));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(record.ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
  const parsed = JSON.parse(plaintext);
  if (!parsed || typeof parsed.value !== 'string' || !parsed.value) throw new Error('invalid payload');
  // Verify policy integrity when present in ciphertext (prevents storage-level policy widening).
  if (parsed.allowTerminalExec !== undefined && parsed.allowTerminalExec !== (record.allowTerminalExec === true)) {
    throw new Error('policy mismatch');
  }
  if (Array.isArray(parsed.allowedHosts)) {
    const recordHosts = Array.isArray(record.allowedHosts) ? record.allowedHosts : [];
    if (parsed.allowedHosts.length !== recordHosts.length ||
        parsed.allowedHosts.some((h, idx) => h !== recordHosts[idx])) {
      throw new Error('host policy mismatch');
    }
  }
  return parsed.value;
}

/**
 * Project-scoped encrypted environment secret vault on the Project Coordinator Durable Object.
 * Uses AES-256-GCM with CONNECTION_VAULT_ENCRYPTION_KEY (and optional rotation fallback key)
 * and AAD bound to (schema, projectId, name). Plaintext values are never persisted and never
 * returned by list() or put(). Secrets default to allowTerminalExec: false and host-pinned
 * allowedHosts: [] so the execution environment restricts exfiltration below output redaction.
 */
export function createProjectSecretVault({
  storage,
  encryptionKey,
  previousEncryptionKey = null,
  keyId = 'primary',
  now = () => Date.now(),
  random = randomBytes
} = {}) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.put !== 'function' ||
      typeof storage.delete !== 'function' || typeof storage.list !== 'function') {
    throw new Error('PROJECT_SECRET_STORAGE_INVALID');
  }
  const primaryKey = keyFrom(encryptionKey);
  const fallbackKey = keyFrom(previousEncryptionKey);
  const activeKeyId = typeof keyId === 'string' && keyId.trim() ? keyId.trim().slice(0, 64) : 'primary';
  const requireKey = () => {
    if (!primaryKey) throw new Error('PROJECT_SECRET_VAULT_KEY_UNAVAILABLE');
    return primaryKey;
  };

  function encryptRecord({ id, value, description, source, createdAt, updatedAt, expiresAt, allowTerminalExec, allowedHosts }) {
    const secretKey = requireKey();
    const iv = random(12);
    const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
    cipher.setAAD(aad(id));
    const payload = JSON.stringify({ value, allowTerminalExec, allowedHosts });
    const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    return {
      schema: SCHEMA,
      projectId: id.projectId,
      name: id.name,
      description,
      source,
      createdAt,
      updatedAt,
      expiresAt,
      allowTerminalExec,
      allowedHosts,
      keyId: activeKeyId,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    };
  }

  return Object.freeze({
    available: Boolean(primaryKey),
    keyId: activeKeyId,

    async put({
      projectId,
      name,
      value,
      description = null,
      source = 'owner',
      expiresAt = null,
      allowTerminalExec = false,
      allowedHosts = []
    } = {}) {
      const id = secretIdentity({ projectId, name });
      requireKey();
      if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES) {
        throw new Error('PROJECT_SECRET_VALUE_INVALID');
      }
      if (description !== null && (typeof description !== 'string' || description.length > MAX_DESCRIPTION_CHARS)) {
        throw new Error('PROJECT_SECRET_DESCRIPTION_INVALID');
      }
      if (typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE_CHARS) {
        throw new Error('PROJECT_SECRET_SOURCE_INVALID');
      }
      const cleanSource = source.trim();
      if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt < 0)) {
        throw new Error('PROJECT_SECRET_EXPIRES_AT_INVALID');
      }
      const normalizedHosts = normalizeAllowedHosts(allowedHosts);
      const normalizedTerminal = normalizeAllowTerminalExec({ name, source: cleanSource, allowTerminalExec });

      const previous = await storage.get(id.key);
      // Non-owner tools can never overwrite an owner-managed secret or widen its policy.
      if (cleanSource !== 'owner' && previous?.schema === SCHEMA && previous.source === 'owner') {
        throw new Error('PROJECT_SECRET_OWNER_PROTECTED:' + name);
      }

      const updatedAt = now();
      const createdAt = previous?.schema === SCHEMA && Number.isSafeInteger(previous.createdAt)
        ? previous.createdAt
        : updatedAt;
      const record = encryptRecord({
        id,
        value,
        description: description ? description.trim() : null,
        source: cleanSource,
        createdAt,
        updatedAt,
        expiresAt,
        allowTerminalExec: normalizedTerminal,
        allowedHosts: normalizedHosts
      });
      await storage.put(id.key, record);
      return {
        stored: true,
        ...metadataFromRecord(record)
      };
    },

    async get({ projectId, name } = {}) {
      const id = secretIdentity({ projectId, name });
      const record = await storage.get(id.key);
      if (!record) return null;
      if (record.schema !== SCHEMA || record.projectId !== projectId || record.name !== name ||
          typeof record.iv !== 'string' || typeof record.tag !== 'string' || typeof record.ciphertext !== 'string') {
        throw new Error('PROJECT_SECRET_RECORD_INVALID');
      }
      const secretKey = requireKey();
      let value = null;
      let usedFallbackKey = false;
      try {
        value = decryptWithKey(record, id, secretKey);
      } catch {
        if (fallbackKey) {
          try {
            value = decryptWithKey(record, id, fallbackKey);
            usedFallbackKey = true;
          } catch {
            throw new Error('PROJECT_SECRET_DECRYPTION_FAILED');
          }
        } else {
          throw new Error('PROJECT_SECRET_DECRYPTION_FAILED');
        }
      }
      return {
        value,
        usedFallbackKey,
        metadata: metadataFromRecord(record)
      };
    },

    async getMany({ projectId, names, purpose = null } = {}) {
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
        if (purpose === 'terminal_exec' && loaded.metadata.allowTerminalExec !== true) {
          throw new Error('PROJECT_SECRET_TERMINAL_EXEC_FORBIDDEN:' + name);
        }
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
        .filter(record => record && typeof record === 'object' && record.schema === SCHEMA &&
          record.projectId === projectId && typeof record.name === 'string' && SECRET_NAME_PATTERN.test(record.name))
        .map(record => metadataFromRecord(record))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    async rotateProjectSecrets({ projectId } = {}) {
      if (!projectIdValid(projectId)) throw new Error('PROJECT_SECRET_IDENTITY_INVALID');
      requireKey();
      const rows = await storage.list({ prefix: PREFIX + projectId + ':' });
      let rotated = 0;
      let skipped = 0;
      const corrupted = [];
      for (const [storageKey, record] of rows.entries()) {
        if (!record || typeof record !== 'object' || record.schema !== SCHEMA || record.projectId !== projectId ||
            typeof record.name !== 'string' || !SECRET_NAME_PATTERN.test(record.name)) {
          corrupted.push(String(record?.name ?? storageKey.slice((PREFIX + projectId + ':').length)));
          continue;
        }
        try {
          const loaded = await this.get({ projectId, name: record.name });
          if (!loaded) continue;
          if (!loaded.usedFallbackKey && record.keyId === activeKeyId) {
            skipped += 1;
            continue;
          }
          const id = secretIdentity({ projectId, name: record.name });
          const updatedRecord = encryptRecord({
            id,
            value: loaded.value,
            description: loaded.metadata.description,
            source: loaded.metadata.source,
            createdAt: loaded.metadata.createdAt,
            updatedAt: now(),
            expiresAt: loaded.metadata.expiresAt,
            allowTerminalExec: loaded.metadata.allowTerminalExec,
            allowedHosts: loaded.metadata.allowedHosts
          });
          await storage.put(id.key, updatedRecord);
          rotated += 1;
        } catch {
          corrupted.push(record.name);
        }
      }
      return { ok: true, keyId: activeKeyId, rotated, skipped, corrupted };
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
