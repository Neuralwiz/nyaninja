import { createHash, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const OWNER_KEY = 'nyaninja:project-owner:v1';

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
      let record = null, claimed = false;
      storage.transactionSync(() => {
        record = storage.kv.get(OWNER_KEY) ?? null;
        if (!record) {
          record = {
            schema: 'nyaninja/project-owner/v1',
            projectId,
            keySha256: digest.toString('hex'),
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
      return { authorized, claimed: authorized && claimed, reason: authorized ? null : 'PROJECT_ACCESS_DENIED' };
    }
  });
}
