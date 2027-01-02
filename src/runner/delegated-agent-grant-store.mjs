import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const GRANT_TOKEN = /^[a-f0-9]{64}$/;
const GRANT_ID = /^[a-f0-9]{32}$/;
const STORE_KEY = 'nyaninja:delegated-agent-grants:v1';
const MAX_GRANTS = 8;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const MAX_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_BUDGET_USD = 0.25;
const MAX_BUDGET_USD = 1;
export const DELEGATED_AGENT_SCOPES = Object.freeze([
  'chat', 'mission.read', 'credits.read', 'github.read', 'workspace.read', 'computer.observe', 'terminal.execute'
]);

/** Chat tools a delegated grant may see. Terminal execution is a separate opt-in scope. */
export function delegatedGrantChatCapabilities(grant) {
  const scopes = new Set(Array.isArray(grant?.scopes) ? grant.scopes : []);
  const capabilities = [];
  if (scopes.has('chat')) capabilities.push('web.search', 'web.read');
  if (scopes.has('github.read')) {
    capabilities.push('github.connection.read', 'github.repositories.read', 'github.snapshot.read');
  }
  if (scopes.has('workspace.read')) capabilities.push('workspace.read', 'workspace.history.read');
  return Object.freeze(capabilities);
}

function digestToken(token) {
  return createHash('sha256').update('nyaninja:delegated-agent-grant:v1:' + token).digest();
}

function publicGrant(record) {
  return Object.freeze({
    grantId: record.grantId,
    projectId: record.projectId,
    scopes: Object.freeze([...record.scopes]),
    budgetUsd: record.budgetUsd,
    spentUsd: record.spentUsd,
    remainingUsd: Number(Math.max(0, record.budgetUsd - record.spentUsd).toFixed(6)),
    expiresAt: record.expiresAt,
    maxDelegationDepth: record.maxDelegationDepth,
    createdAt: record.createdAt,
    revokedAt: record.revokedAt
  });
}

function normalizeScopes(scopes) {
  const requested = Array.isArray(scopes) && scopes.length ? scopes : ['chat', 'mission.read', 'credits.read', 'github.read'];
  const unique = [...new Set(requested)];
  if (unique.some(scope => !DELEGATED_AGENT_SCOPES.includes(scope))) throw new Error('DELEGATED_AGENT_SCOPE_INVALID');
  return unique.sort();
}

/** Short-lived, scoped agent grants stored in the existing project Durable Object. */
export function createDelegatedAgentGrantStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof now !== 'function') {
    throw new Error('DELEGATED_AGENT_GRANT_STORE_INVALID');
  }

  const readAll = () => {
    const record = storage.kv.get(STORE_KEY);
    return record?.schema === 'nyaninja/delegated-agent-grants/v1' && Array.isArray(record.grants)
      ? record.grants : [];
  };
  const writeAll = grants => storage.kv.put(STORE_KEY, {
    schema: 'nyaninja/delegated-agent-grants/v1', grants
  });

  return Object.freeze({
    mint({ projectId, scopes, budgetUsd = DEFAULT_BUDGET_USD, ttlMs = DEFAULT_TTL_MS, maxDelegationDepth = 1, oauthConsentDuration = null } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new Error('PROJECT_ID_INVALID');
      if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > MAX_BUDGET_USD) {
        throw new Error('DELEGATED_AGENT_BUDGET_INVALID');
      }
      // The public grant endpoint forwards only its fixed fields. Only the OAuth
      // consent handler supplies a longer duration, limited to its own scopes.
      const extended = (oauthConsentDuration === '24h' && ttlMs === 86400000) ||
        (oauthConsentDuration === '30d' && ttlMs === 2592000000);
      if (extended && (!Array.isArray(scopes) || !scopes.includes('workspace.read') ||
          scopes.some(scope => !['workspace.read', 'mission.read', 'terminal.execute', 'computer.observe'].includes(scope)))) {
        throw new Error('DELEGATED_AGENT_SCOPE_INVALID');
      }
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || (ttlMs > MAX_TTL_MS && !extended)) {
        throw new Error('DELEGATED_AGENT_TTL_INVALID');
      }
      if (maxDelegationDepth !== 1) throw new Error('DELEGATION_DEPTH_EXCEEDED');
      const token = randomBytes(32).toString('hex');
      const grantId = randomBytes(16).toString('hex');
      const createdAt = now();
      const record = {
        schema: 'nyaninja/delegated-agent-grant/v1',
        grantId,
        tokenSha256: digestToken(token).toString('hex'),
        projectId,
        scopes: normalizeScopes(scopes),
        budgetUsd: Number(budgetUsd.toFixed(6)),
        spentUsd: 0,
        expiresAt: createdAt + ttlMs,
        maxDelegationDepth: 1,
        createdAt: new Date(createdAt).toISOString(),
        revokedAt: null
      };
      storage.transactionSync(() => {
        const grants = readAll().filter(item => item.revokedAt == null && item.expiresAt > createdAt);
        if (grants.length >= MAX_GRANTS) throw new Error('DELEGATED_AGENT_GRANT_LIMIT');
        writeAll([...grants, record]);
      });
      return Object.freeze({ ...publicGrant(record), token });
    },

    authorize({ projectId, grantToken, scope = null, depth = 1 } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof grantToken !== 'string' || !GRANT_TOKEN.test(grantToken)) {
        return { authorized: false, reason: 'DELEGATED_AGENT_GRANT_INVALID' };
      }
      if (depth !== 1) return { authorized: false, reason: 'DELEGATION_DEPTH_EXCEEDED' };
      const expected = digestToken(grantToken);
      const current = now();
      const match = readAll().find(item => {
        if (item.projectId !== projectId || typeof item.tokenSha256 !== 'string') return false;
        const actual = Buffer.from(item.tokenSha256, 'hex');
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      });
      if (!match) return { authorized: false, reason: 'DELEGATED_AGENT_GRANT_DENIED' };
      if (match.revokedAt != null) return { authorized: false, reason: 'DELEGATED_AGENT_GRANT_REVOKED' };
      if (match.expiresAt <= current) return { authorized: false, reason: 'DELEGATED_AGENT_GRANT_EXPIRED' };
      if (scope && !match.scopes.includes(scope)) return { authorized: false, reason: 'DELEGATED_AGENT_SCOPE_DENIED' };
      if (!['terminal.execute', 'computer.observe', 'workspace.read', 'mission.read', 'credits.read'].includes(scope) && match.spentUsd >= match.budgetUsd) return { authorized: false, reason: 'DELEGATED_AGENT_BUDGET_EXCEEDED' };
      return { authorized: true, grant: publicGrant(match) };
    },

    recordSpend({ projectId, grantId, costUsd } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof grantId !== 'string' || !GRANT_ID.test(grantId) ||
          !Number.isFinite(costUsd) || costUsd < 0) {
        throw new Error('DELEGATED_AGENT_SPEND_INVALID');
      }
      let updated = null;
      storage.transactionSync(() => {
        const grants = readAll();
        const index = grants.findIndex(item => item.projectId === projectId && item.grantId === grantId);
        if (index < 0) throw new Error('DELEGATED_AGENT_GRANT_DENIED');
        const next = {
          ...grants[index],
          spentUsd: Number((grants[index].spentUsd + costUsd).toFixed(6))
        };
        grants[index] = next;
        writeAll(grants);
        updated = publicGrant(next);
      });
      return updated;
    },

    revoke({ projectId, grantId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof grantId !== 'string' || !GRANT_ID.test(grantId)) {
        throw new Error('DELEGATED_AGENT_GRANT_INVALID');
      }
      let revoked = false;
      storage.transactionSync(() => {
        const grants = readAll();
        const index = grants.findIndex(item => item.projectId === projectId && item.grantId === grantId);
        if (index < 0) return;
        if (grants[index].revokedAt == null) {
          grants[index] = { ...grants[index], revokedAt: new Date(now()).toISOString() };
          writeAll(grants);
        }
        revoked = true;
      });
      return { revoked };
    },

    list({ projectId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new Error('PROJECT_ID_INVALID');
      return readAll().filter(item => item.projectId === projectId).map(publicGrant);
    }
  });
}

export function delegatedAgentGrantFromRequest(request) {
  const token = request?.headers?.get?.('x-nyaninja-agent-grant') ?? null;
  return typeof token === 'string' && GRANT_TOKEN.test(token) ? token : null;
}

/**
 * Second ceiling on the existing Mission model budget. Denials expose remaining
 * micro-USD so the model adapter can shrink output before any paid request.
 * Grants cannot raise the owner Mission budget.
 */
export function wrapDelegatedGrantCostBudget(innerBudget, remainingUsd) {
  if (typeof innerBudget?.reserve !== 'function' || typeof innerBudget?.settle !== 'function') {
    throw new Error('DELEGATED_AGENT_BUDGET_ADAPTER_INVALID');
  }
  const grantCeilingMicroUsd = Number.isFinite(remainingUsd)
    ? Math.max(0, Math.round(Number(remainingUsd) * 1_000_000))
    : 0;
  let grantReservedMicroUsd = 0;
  const grantReservations = new Map();
  const remainingMicroUsd = () => Math.max(0, grantCeilingMicroUsd - grantReservedMicroUsd);
  return Object.freeze({
    reserve: async input => {
      const amountMicroUsd = input?.amountMicroUsd;
      if (!Number.isSafeInteger(amountMicroUsd) || amountMicroUsd < 1 ||
          amountMicroUsd > remainingMicroUsd()) {
        return {
          reserved: false,
          duplicate: false,
          reason: 'DELEGATED_AGENT_BUDGET_EXCEEDED',
          budget: { remainingMicroUsd: remainingMicroUsd() }
        };
      }
      grantReservedMicroUsd += amountMicroUsd;
      grantReservations.set(input.reservationId, amountMicroUsd);
      try {
        const result = await innerBudget.reserve(input);
        if (result?.reserved !== true) {
          grantReservedMicroUsd = Math.max(0, grantReservedMicroUsd - amountMicroUsd);
          grantReservations.delete(input.reservationId);
          const innerRemaining = result?.budget?.remainingMicroUsd;
          const remaining = Number.isSafeInteger(innerRemaining)
            ? Math.min(remainingMicroUsd(), innerRemaining)
            : remainingMicroUsd();
          return { ...result, budget: { ...(result?.budget ?? {}), remainingMicroUsd: remaining } };
        }
        return result;
      } catch (error) {
        grantReservedMicroUsd = Math.max(0, grantReservedMicroUsd - amountMicroUsd);
        grantReservations.delete(input.reservationId);
        throw error;
      }
    },
    settle: async input => {
      const result = await innerBudget.settle(input);
      const reserved = grantReservations.get(input?.reservationId);
      if (Number.isSafeInteger(reserved)) {
        const actual = Number.isSafeInteger(input?.actualMicroUsd) ? input.actualMicroUsd : reserved;
        grantReservedMicroUsd = Math.max(0, grantReservedMicroUsd - reserved + actual);
        grantReservations.delete(input.reservationId);
      }
      return result;
    }
  });
}
