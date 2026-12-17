import { createHash } from "node:crypto";

const TARGET_ID = /^[a-f0-9]{16,64}$/i;
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

function validFence(fence) {
  return fence && typeof fence.projectId === "string" && /^[a-f0-9]{32}$/.test(fence.projectId) &&
    typeof fence.missionId === "string" && fence.missionId.length > 0 && fence.missionId.length <= 160 &&
    typeof fence.runId === "string" && fence.runId.length > 0 && fence.runId.length <= 160 &&
    typeof fence.attemptId === "string" && fence.attemptId.length > 0 && fence.attemptId.length <= 160 &&
    Number.isSafeInteger(fence.generation) && fence.generation >= 1;
}

function normalizeScope(scope) {
  if (!scope || typeof scope !== "object" || typeof scope.rootTargetId !== "string" ||
      !TARGET_ID.test(scope.rootTargetId) || !Array.isArray(scope.allowedTargetIds) ||
      scope.allowedTargetIds.length < 1 || scope.allowedTargetIds.length > 64 ||
      scope.allowedTargetIds.some(id => typeof id !== "string" || !TARGET_ID.test(id))) {
    throw new Error("BROWSER_TAB_SCOPE_INVALID");
  }
  const allowedTargetIds = [...new Set(scope.allowedTargetIds)];
  if (allowedTargetIds.length > 64 || !allowedTargetIds.includes(scope.rootTargetId)) {
    throw new Error("BROWSER_TAB_SCOPE_ROOT_REQUIRED");
  }
  const activeTargetId = scope.activeTargetId == null ? scope.rootTargetId : scope.activeTargetId;
  if (typeof activeTargetId !== "string" || !TARGET_ID.test(activeTargetId) || !allowedTargetIds.includes(activeTargetId)) {
    throw new Error("BROWSER_TAB_SCOPE_ACTIVE_TARGET_INVALID");
  }
  return { rootTargetId: scope.rootTargetId, allowedTargetIds, activeTargetId };
}

/**
 * Mission-bound metadata for Browser Run tab ownership. It stores target IDs only:
 * never URLs, titles, page content, cookies, credentials or Live View links.
 */
export function createBrowserTabScopeStore({ storage, assertMissionRunFence, now = () => Date.now(), ttlMs = DEFAULT_TTL_MS } = {}) {
  if (typeof storage?.get !== "function" || typeof storage?.put !== "function" ||
      typeof storage?.delete !== "function" || typeof assertMissionRunFence !== "function" ||
      typeof now !== "function" || !Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 24 * 60 * 60 * 1000) {
    throw new Error("BROWSER_TAB_SCOPE_STORE_INVALID");
  }
  let queue = Promise.resolve();
  const serialize = operation => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const keyFor = (projectId, missionId) => "nyaninja:browser-tab-scope:v1:" +
    createHash("sha256").update(projectId + ":" + missionId).digest("hex");

  return {
    get({ missionFence } = {}) {
      return serialize(async () => {
        if (!validFence(missionFence)) throw new Error("MISSION_RUN_FENCE_REQUIRED");
        await assertMissionRunFence(missionFence);
        const key = keyFor(missionFence.projectId, missionFence.missionId);
        const record = await storage.get(key);
        if (!record) return null;
        if (record.version !== 1 || record.projectId !== missionFence.projectId ||
            record.missionId !== missionFence.missionId || !Number.isSafeInteger(record.expiresAt) ||
            record.expiresAt <= now() || !Number.isSafeInteger(record.generation) ||
            record.generation < 1 || typeof record.runId !== "string" ||
            typeof record.attemptId !== "string") {
          await storage.delete(key);
          return null;
        }
        // A newer lease generation may resume the same Mission. A record from a future
        // generation or a different owner within the same generation must never be reused.
        if (record.generation > missionFence.generation) {
          throw new Error("BROWSER_TAB_SCOPE_STALE_FENCE");
        }
        if (record.generation === missionFence.generation &&
            (record.runId !== missionFence.runId || record.attemptId !== missionFence.attemptId)) {
          throw new Error("BROWSER_TAB_SCOPE_FENCE_CONFLICT");
        }
        try { return normalizeScope(record.scope); }
        catch { await storage.delete(key); return null; }
      });
    },
    set({ scope, missionFence } = {}) {
      return serialize(async () => {
        if (!validFence(missionFence)) throw new Error("MISSION_RUN_FENCE_REQUIRED");
        const normalized = normalizeScope(scope);
        await assertMissionRunFence(missionFence);
        const key = keyFor(missionFence.projectId, missionFence.missionId);
        const prior = await storage.get(key);
        const priorIsLive = prior?.version === 1 && prior.projectId === missionFence.projectId &&
          prior.missionId === missionFence.missionId && Number.isSafeInteger(prior.expiresAt) &&
          prior.expiresAt > now();
        if (prior && !priorIsLive) await storage.delete(key);
        if (priorIsLive) {
          if (Number.isSafeInteger(prior.generation) && prior.generation > missionFence.generation) {
            throw new Error("BROWSER_TAB_SCOPE_STALE_FENCE");
          }
          if (prior.generation === missionFence.generation &&
              (prior.runId !== missionFence.runId || prior.attemptId !== missionFence.attemptId)) {
            throw new Error("BROWSER_TAB_SCOPE_FENCE_CONFLICT");
          }
        }
        await assertMissionRunFence(missionFence);
        const timestamp = now();
        await storage.put(key, {
          version: 1, projectId: missionFence.projectId, missionId: missionFence.missionId,
          runId: missionFence.runId, attemptId: missionFence.attemptId, generation: missionFence.generation,
          scope: normalized, updatedAt: timestamp, expiresAt: timestamp + ttlMs
        });
        return normalized;
      });
    },
    clear({ missionFence } = {}) {
      return serialize(async () => {
        if (!validFence(missionFence)) throw new Error("MISSION_RUN_FENCE_REQUIRED");
        await assertMissionRunFence(missionFence);
        await storage.delete(keyFor(missionFence.projectId, missionFence.missionId));
        return { cleared: true };
      });
    }
  };
}
