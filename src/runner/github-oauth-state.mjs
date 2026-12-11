const PROJECT_ID = /^[a-f0-9]{32}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const PREFIX = 'nyaninja:github-oauth-state:v1:';
const TTL_MAX_MS = 10 * 60 * 1000;

export function createGitHubOAuthStateStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.delete !== 'function' || typeof now !== 'function') {
    throw new Error('GITHUB_OAUTH_STATE_STORAGE_INVALID');
  }
  return Object.freeze({
    create({ projectId, nonce, expiresAt } = {}) {
      const current = now();
      if (!PROJECT_ID.test(projectId ?? '') || !NONCE.test(nonce ?? '') ||
          !Number.isSafeInteger(expiresAt) || expiresAt <= current ||
          expiresAt > current + TTL_MAX_MS) throw new Error('GITHUB_OAUTH_STATE_INPUT_INVALID');
      const key = PREFIX + projectId + ':' + nonce;
      storage.transactionSync(() => storage.kv.put(key, {
        schema: 'nyaninja/github-oauth-state/v1', projectId, nonce, expiresAt
      }));
      return { created: true, expiresAt };
    },
    consume({ projectId, nonce } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !NONCE.test(nonce ?? '')) {
        return { valid: false, reason: 'GITHUB_OAUTH_STATE_INVALID' };
      }
      const key = PREFIX + projectId + ':' + nonce;
      let record = null;
      storage.transactionSync(() => {
        record = storage.kv.get(key) ?? null;
        if (record) storage.kv.delete(key);
      });
      if (!record || record.schema !== 'nyaninja/github-oauth-state/v1' ||
          record.projectId !== projectId || record.nonce !== nonce ||
          !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now()) {
        return { valid: false, reason: 'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN' };
      }
      return { valid: true, projectId, expiresAt: record.expiresAt };
    }
  });
}
