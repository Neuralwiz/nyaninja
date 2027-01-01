import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const OWNER_KEY = 'nyaninja:project-owner:v1';
const PREVIEW_CAPABILITY_KEY = 'nyaninja:project-preview-capability:v1';
const RUNTIME_GRANT_KEY = 'nyaninja:runtime-grant:v1';
const MISSION_HANDOFF_KEY = 'nyaninja:mission-continuation-handoff:v1';
const HANDOFF_TTL_MS = 60_000;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,160}$/;
const CLAIM_ID = /^[A-Za-z0-9_-]{16,160}$/;
const HASH = /^[a-f0-9]{64}$/;
const PREVIEW_CAPABILITY_TTL_MS = 15 * 60 * 1000;
const RUNTIME_LAUNCH_TTL_MS = 30_000;
const RUNTIME_GRANT_TTL_MS = 15 * 60 * 1000;
const RUNTIME_GRANT_ID = /^[A-Za-z0-9_-]{43}$/;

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
    matches({ projectId, projectKey } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
        return { authorized: false, reason: 'PROJECT_ACCESS_CREDENTIAL_INVALID' };
      }
      const digest = createHash('sha256').update('nyaninja:project-owner:v1:' + projectKey).digest();
      const record = storage.kv.get(OWNER_KEY) ?? null;
      if (!record || record.schema !== 'nyaninja/project-owner/v1' || record.projectId !== projectId ||
          typeof record.keySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.keySha256)) {
        return { authorized: false, reason: 'PROJECT_ACCESS_DENIED' };
      }
      const expected = Buffer.from(record.keySha256, 'hex');
      const authorized = expected.length === digest.length && timingSafeEqual(expected, digest);
      return { authorized, reason: authorized ? null : 'PROJECT_ACCESS_DENIED' };
    },
    getExecutionNamespaceId({ projectId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) return null;
      const record = storage.kv.get(OWNER_KEY);
      return record?.schema === 'nyaninja/project-owner/v1' && record.projectId === projectId &&
        typeof record.executionNamespaceId === 'string' && /^exec-[a-f0-9]{64}$/.test(record.executionNamespaceId)
        ? record.executionNamespaceId : null;
    },
    getWorkspaceId({ projectId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) return null;
      const record = storage.kv.get(OWNER_KEY);
      return record?.schema === 'nyaninja/project-owner/v1' && record.projectId === projectId &&
        typeof record.workspaceId === 'string' && /^[a-f0-9]{32}$/.test(record.workspaceId)
        ? record.workspaceId : null;
    },
    getWorkspaceBinding({ projectId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) {
        return { workspaceId: null, previousWorkspaceId: null };
      }
      const record = storage.kv.get(OWNER_KEY);
      if (record?.schema !== 'nyaninja/project-owner/v1' || record.projectId !== projectId) {
        return { workspaceId: null, previousWorkspaceId: null };
      }
      return {
        workspaceId: typeof record.workspaceId === 'string' && /^[a-f0-9]{32}$/.test(record.workspaceId)
          ? record.workspaceId : null,
        previousWorkspaceId: typeof record.previousWorkspaceId === 'string' && /^[a-f0-9]{32}$/.test(record.previousWorkspaceId)
          ? record.previousWorkspaceId : null
      };
    },
    bindWorkspace({ projectId, projectKey, workspaceId } = {}) {
      if (typeof workspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(workspaceId)) {
        return { bound: false, reason: 'PROJECT_WORKSPACE_ID_INVALID' };
      }
      const access = this.authorize({ projectId, projectKey });
      if (!access.authorized) return { bound: false, reason: access.reason || 'PROJECT_ACCESS_DENIED' };
      let bound = false, conflict = false, current = null;
      storage.transactionSync(() => {
        const record = storage.kv.get(OWNER_KEY);
        if (!record || record.schema !== 'nyaninja/project-owner/v1' || record.projectId !== projectId) {
          throw new Error('PROJECT_ACCESS_DENIED');
        }
        current = typeof record.workspaceId === 'string' ? record.workspaceId : null;
        if (current && current !== workspaceId) {
          conflict = true;
          return;
        }
        if (current !== workspaceId) {
          storage.kv.put(OWNER_KEY, { ...record, workspaceId });
        }
        bound = true;
      });
      if (conflict) return { bound: false, reason: 'PROJECT_WORKSPACE_CONFLICT', workspaceId: current };
      return { bound, workspaceId, claimed: access.claimed };
    },
    rebindWorkspace({ projectId, fromWorkspaceId, toWorkspaceId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof fromWorkspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(fromWorkspaceId) ||
          typeof toWorkspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(toWorkspaceId)) {
        return { bound: false, reason: 'PROJECT_WORKSPACE_ID_INVALID' };
      }
      let bound = false, conflict = false;
      storage.transactionSync(() => {
        const record = storage.kv.get(OWNER_KEY);
        if (!record || record.schema !== 'nyaninja/project-owner/v1' || record.projectId !== projectId) return;
        if (record.workspaceId === toWorkspaceId) { bound = true; return; }
        if (record.workspaceId && record.workspaceId !== fromWorkspaceId) { conflict = true; return; }
        storage.kv.put(OWNER_KEY, {
          ...record,
          workspaceId: toWorkspaceId,
          previousWorkspaceId: fromWorkspaceId
        });
        bound = true;
      });
      if (conflict) return { bound: false, reason: 'PROJECT_WORKSPACE_CONFLICT' };
      return { bound, workspaceId: toWorkspaceId };
    },
    settleWorkspaceBinding({ projectId, workspaceId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof workspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(workspaceId)) {
        return { settled: false, reason: 'PROJECT_WORKSPACE_ID_INVALID' };
      }
      let settled = false;
      storage.transactionSync(() => {
        const record = storage.kv.get(OWNER_KEY);
        if (!record || record.schema !== 'nyaninja/project-owner/v1' || record.projectId !== projectId) return;
        if (record.workspaceId !== workspaceId) return;
        if (record.previousWorkspaceId) {
          const next = { ...record };
          delete next.previousWorkspaceId;
          storage.kv.put(OWNER_KEY, next);
        }
        settled = true;
      });
      return { settled, workspaceId };
    },
    issueMissionContinuationHandoff(input = {}) {
      const { projectId, missionId, authorizationId, planDigest, claimId, runId,
        attemptId, generation, authorizationExpiresAt, claimDeadlineAt, now = Date.now() } = input;
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          !MISSION_ID.test(missionId || '') || !CLAIM_ID.test(authorizationId || '') ||
          !HASH.test(planDigest || '') || !CLAIM_ID.test(claimId || '') ||
          !RUN_ID.test(runId || '') || !RUN_ID.test(attemptId || '') ||
          !Number.isSafeInteger(generation) || generation < 1 ||
          !Number.isSafeInteger(authorizationExpiresAt) || !Number.isSafeInteger(claimDeadlineAt) ||
          !Number.isSafeInteger(now) || now < 0) throw new Error('MISSION_HANDOFF_INPUT_INVALID');
      const executionNamespaceId = this.getExecutionNamespaceId({ projectId });
      if (!executionNamespaceId) throw new Error('MISSION_HANDOFF_EXECUTION_IDENTITY_UNAVAILABLE');
      const expiresAt = Math.min(now + HANDOFF_TTL_MS, authorizationExpiresAt, claimDeadlineAt);
      if (expiresAt <= now) throw new Error('MISSION_HANDOFF_ALREADY_EXPIRED');
      const token = randomBytes(32).toString('base64url');
      const tokenSha256 = createHash('sha256')
        .update('nyaninja:mission-continuation-handoff:v1:' + projectId + ':' + token).digest('hex');
      const binding = {
        projectId, missionId, authorizationId, planDigest, claimId, runId,
        attemptId, generation, executionNamespaceId, tokenSha256, expiresAt, issuedAt: now
      };
      storage.transactionSync(() => {
        const prior = storage.kv.get(MISSION_HANDOFF_KEY);
        let handoffs = prior?.schema === 'nyaninja/mission-continuation-handoffs/v1' &&
          prior.projectId === projectId && Array.isArray(prior.handoffs)
          ? prior.handoffs.filter(item => Number.isSafeInteger(item?.expiresAt) && item.expiresAt > now)
          : [];
        handoffs = handoffs.filter(item => item.claimId !== claimId);
        handoffs.push(binding);
        if (handoffs.length > 32) handoffs = handoffs.slice(-32);
        storage.kv.put(MISSION_HANDOFF_KEY, {
          schema: 'nyaninja/mission-continuation-handoffs/v1', projectId, handoffs
        });
      });
      return { token, expiresAt, executionNamespaceId };
    },
    consumeMissionContinuationHandoff(input = {}) {
      const { projectId, missionId, token, authorizationId, planDigest, claimId,
        runId, attemptId, generation, now = Date.now() } = input;
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          !MISSION_ID.test(missionId || '') || typeof token !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(token) || !CLAIM_ID.test(authorizationId || '') ||
          !HASH.test(planDigest || '') || !CLAIM_ID.test(claimId || '') ||
          !RUN_ID.test(runId || '') || !RUN_ID.test(attemptId || '') ||
          !Number.isSafeInteger(generation) || generation < 1 ||
          !Number.isSafeInteger(now) || now < 0) {
        return { authorized: false, reason: 'MISSION_HANDOFF_INVALID' };
      }
      const tokenSha256 = createHash('sha256')
        .update('nyaninja:mission-continuation-handoff:v1:' + projectId + ':' + token).digest('hex');
      let consumed = null;
      storage.transactionSync(() => {
        const prior = storage.kv.get(MISSION_HANDOFF_KEY);
        if (prior?.schema !== 'nyaninja/mission-continuation-handoffs/v1' ||
            prior.projectId !== projectId || !Array.isArray(prior.handoffs)) return;
        const remaining = [];
        for (const item of prior.handoffs) {
          if (item?.tokenSha256 === tokenSha256) {
            if (item.expiresAt > now && item.projectId === projectId &&
                item.missionId === missionId && item.authorizationId === authorizationId &&
                item.planDigest === planDigest && item.claimId === claimId &&
                item.runId === runId && item.attemptId === attemptId &&
                item.generation === generation) consumed = item;
            // A presented token is removed even when its bindings are wrong: no probing/retry.
            continue;
          }
          if (Number.isSafeInteger(item?.expiresAt) && item.expiresAt > now) remaining.push(item);
        }
        storage.kv.put(MISSION_HANDOFF_KEY, {
          schema: 'nyaninja/mission-continuation-handoffs/v1', projectId, handoffs: remaining
        });
      });
      if (!consumed) return { authorized: false, reason: 'MISSION_HANDOFF_EXPIRED_REPLAYED_OR_MISMATCHED' };
      const currentNamespaceId = this.getExecutionNamespaceId({ projectId });
      if (!currentNamespaceId || currentNamespaceId !== consumed.executionNamespaceId) {
        return { authorized: false, reason: 'MISSION_HANDOFF_EXECUTION_IDENTITY_CHANGED' };
      }
      const { tokenSha256: _tokenSha256, ...handoff } = consumed;
      return { authorized: true, handoff };
    },
    revokeMissionContinuationHandoff({ projectId, claimId } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) || !CLAIM_ID.test(claimId || '')) {
        throw new Error('MISSION_HANDOFF_REVOCATION_INPUT_INVALID');
      }
      let revoked = false;
      storage.transactionSync(() => {
        const prior = storage.kv.get(MISSION_HANDOFF_KEY);
        if (prior?.schema !== 'nyaninja/mission-continuation-handoffs/v1' || prior.projectId !== projectId ||
            !Array.isArray(prior.handoffs)) return;
        const handoffs = prior.handoffs.filter(item => {
          if (item.claimId === claimId) { revoked = true; return false; }
          return true;
        });
        storage.kv.put(MISSION_HANDOFF_KEY, { ...prior, handoffs });
      });
      return { revoked };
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
    },
    issueRuntimeLaunch({
      projectId, kind, artifactDigest = null, executionNamespaceId = null,
      capabilityToken, path, now = Date.now(), ttlMs = RUNTIME_LAUNCH_TTL_MS
    } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          (kind !== 'artifact' && kind !== 'preview') ||
          typeof capabilityToken !== 'string' || capabilityToken.length < 20 || capabilityToken.length > 1200 ||
          typeof path !== 'string' || !path || path.length > 240 ||
          path.split('/').some(part => !part || part === '.' || part === '..') ||
          !Number.isSafeInteger(now) || now < 0 ||
          !Number.isSafeInteger(ttlMs) || ttlMs < 5_000 || ttlMs > RUNTIME_LAUNCH_TTL_MS) {
        throw new Error('RUNTIME_LAUNCH_INPUT_INVALID');
      }
      if (kind === 'artifact' &&
          (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '') || !/^exec-[a-f0-9]{64}$/.test(executionNamespaceId ?? ''))) {
        throw new Error('RUNTIME_LAUNCH_INPUT_INVALID');
      }
      const code = randomBytes(32).toString('base64url');
      const grantId = randomBytes(32).toString('base64url');
      const codeSha256 = createHash('sha256').update('nyaninja:runtime-launch:v1:' + projectId + ':' + code).digest('hex');
      const grantSha256 = createHash('sha256').update('nyaninja:runtime-grant:v1:' + projectId + ':' + grantId).digest('hex');
      const expiresAt = now + ttlMs;
      const grantExpiresAt = now + RUNTIME_GRANT_TTL_MS;
      storage.transactionSync(() => {
        const prior = storage.kv.get(RUNTIME_GRANT_KEY);
        const launches = prior?.schema === 'nyaninja/runtime-grants/v1' && prior.projectId === projectId && Array.isArray(prior.launches)
          ? prior.launches.filter(item => Number.isSafeInteger(item?.expiresAt) && item.expiresAt > now && item.consumed !== true)
          : [];
        const grants = prior?.schema === 'nyaninja/runtime-grants/v1' && prior.projectId === projectId && Array.isArray(prior.grants)
          ? prior.grants.filter(item => Number.isSafeInteger(item?.expiresAt) && item.expiresAt > now)
          : [];
        launches.push({
          codeSha256, grantId, grantSha256, kind, artifactDigest, executionNamespaceId,
          capabilityToken, path, expiresAt, consumed: false
        });
        grants.push({
          grantSha256, kind, artifactDigest, executionNamespaceId, capabilityToken, expiresAt: grantExpiresAt
        });
        storage.kv.put(RUNTIME_GRANT_KEY, {
          schema: 'nyaninja/runtime-grants/v1',
          projectId,
          launches: launches.slice(-32),
          grants: grants.slice(-32)
        });
      });
      return { code, grantId, expiresAt, grantExpiresAt, path };
    },
    consumeRuntimeLaunch({ projectId, code, now = Date.now() } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof code !== 'string' || !RUNTIME_GRANT_ID.test(code) ||
          !Number.isSafeInteger(now) || now < 0) {
        return { authorized: false, reason: 'RUNTIME_LAUNCH_INVALID' };
      }
      const codeSha256 = createHash('sha256').update('nyaninja:runtime-launch:v1:' + projectId + ':' + code).digest('hex');
      let consumed = null;
      storage.transactionSync(() => {
        const prior = storage.kv.get(RUNTIME_GRANT_KEY);
        if (prior?.schema !== 'nyaninja/runtime-grants/v1' || prior.projectId !== projectId || !Array.isArray(prior.launches)) return;
        const launches = prior.launches.map(item => {
          if (consumed || item?.consumed === true || item?.codeSha256 !== codeSha256 ||
              !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= now) return item;
          consumed = item;
          return { ...item, consumed: true, capabilityToken: null };
        });
        storage.kv.put(RUNTIME_GRANT_KEY, { ...prior, launches });
      });
      if (!consumed) return { authorized: false, reason: 'RUNTIME_LAUNCH_DENIED' };
      return {
        authorized: true,
        grantId: consumed.grantId,
        kind: consumed.kind,
        artifactDigest: consumed.artifactDigest,
        path: consumed.path,
        expiresAt: consumed.expiresAt
      };
    },
    authorizeRuntimeGrant({ projectId, grantId, kind, artifactDigest = null, now = Date.now() } = {}) {
      if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId) ||
          typeof grantId !== 'string' || !RUNTIME_GRANT_ID.test(grantId) ||
          (kind !== 'artifact' && kind !== 'preview') ||
          !Number.isSafeInteger(now) || now < 0) {
        return { authorized: false, reason: 'RUNTIME_GRANT_INVALID' };
      }
      const record = storage.kv.get(RUNTIME_GRANT_KEY);
      if (record?.schema !== 'nyaninja/runtime-grants/v1' || record.projectId !== projectId || !Array.isArray(record.grants)) {
        return { authorized: false, reason: 'RUNTIME_GRANT_DENIED' };
      }
      const digest = createHash('sha256').update('nyaninja:runtime-grant:v1:' + projectId + ':' + grantId).digest();
      for (const item of record.grants) {
        if (item?.kind !== kind || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= now ||
            typeof item.grantSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.grantSha256) ||
            typeof item.capabilityToken !== 'string') continue;
        if (kind === 'artifact' && item.artifactDigest !== artifactDigest) continue;
        const expected = Buffer.from(item.grantSha256, 'hex');
        if (expected.length !== digest.length || !timingSafeEqual(expected, digest)) continue;
        return {
          authorized: true,
          capabilityToken: item.capabilityToken,
          executionNamespaceId: item.executionNamespaceId ?? null,
          artifactDigest: item.artifactDigest ?? null,
          expiresAt: item.expiresAt
        };
      }
      return { authorized: false, reason: 'RUNTIME_GRANT_DENIED' };
    }
  });
}
