import { createHash } from "node:crypto";

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const SECRET_QUERY = /token|secret|password|passwd|auth|session|key/i;

function validFence(fence) {
  return fence && typeof fence.projectId === "string" && /^[a-f0-9]{32}$/.test(fence.projectId) &&
    typeof fence.missionId === "string" && fence.missionId.length > 0 && fence.missionId.length <= 160 &&
    typeof fence.runId === "string" && fence.runId.length > 0 && fence.runId.length <= 160 &&
    typeof fence.attemptId === "string" && fence.attemptId.length > 0 && fence.attemptId.length <= 160 &&
    Number.isSafeInteger(fence.generation) && fence.generation >= 1;
}

/** Pick the last verified page URL from a Browser Run payload. Act results keep the address on `after`. */
export function browserResumeUrlFromPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  for (const value of [payload.snapshot?.url, payload.url, payload.after?.url]) {
    const url = normalizeBrowserResumeUrl(value);
    if (url) return url;
  }
  return null;
}

/** Keep a verified http(s) page address for Mission recovery. Credentials and secret query keys never persist. */
export function normalizeBrowserResumeUrl(value) {
  try {
    const url = new URL(String(value ?? ""));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (SECRET_QUERY.test(key)) url.searchParams.delete(key);
    }
    const href = url.href;
    return href.length > 0 && href.length <= 2000 ? href : null;
  } catch {
    return null;
  }
}

/**
 * Mission-bound last verified browser URL. Separate from tab-scope storage, which
 * must never hold URLs, titles, page content, cookies or credentials.
 */
export function createBrowserResumeUrlStore({ storage, assertMissionRunFence, now = () => Date.now(), ttlMs = DEFAULT_TTL_MS } = {}) {
  if (typeof storage?.get !== "function" || typeof storage?.put !== "function" ||
      typeof storage?.delete !== "function" || typeof assertMissionRunFence !== "function" ||
      typeof now !== "function" || !Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 24 * 60 * 60 * 1000) {
    throw new Error("BROWSER_RESUME_URL_STORE_INVALID");
  }
  let queue = Promise.resolve();
  const serialize = operation => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const keyFor = (projectId, missionId) => "nyaninja:browser-resume-url:v1:" +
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
        if (record.generation > missionFence.generation) {
          throw new Error("BROWSER_RESUME_URL_STALE_FENCE");
        }
        if (record.generation === missionFence.generation &&
            (record.runId !== missionFence.runId || record.attemptId !== missionFence.attemptId)) {
          throw new Error("BROWSER_RESUME_URL_FENCE_CONFLICT");
        }
        const url = normalizeBrowserResumeUrl(record.url);
        if (!url) { await storage.delete(key); return null; }
        return url;
      });
    },
    set({ url, missionFence } = {}) {
      return serialize(async () => {
        if (!validFence(missionFence)) throw new Error("MISSION_RUN_FENCE_REQUIRED");
        const normalized = normalizeBrowserResumeUrl(url);
        if (!normalized) throw new Error("BROWSER_RESUME_URL_INVALID");
        await assertMissionRunFence(missionFence);
        const key = keyFor(missionFence.projectId, missionFence.missionId);
        const prior = await storage.get(key);
        const priorIsLive = prior?.version === 1 && prior.projectId === missionFence.projectId &&
          prior.missionId === missionFence.missionId && Number.isSafeInteger(prior.expiresAt) &&
          prior.expiresAt > now();
        if (prior && !priorIsLive) await storage.delete(key);
        if (priorIsLive) {
          if (Number.isSafeInteger(prior.generation) && prior.generation > missionFence.generation) {
            throw new Error("BROWSER_RESUME_URL_STALE_FENCE");
          }
          if (prior.generation === missionFence.generation &&
              (prior.runId !== missionFence.runId || prior.attemptId !== missionFence.attemptId)) {
            throw new Error("BROWSER_RESUME_URL_FENCE_CONFLICT");
          }
        }
        await assertMissionRunFence(missionFence);
        const timestamp = now();
        await storage.put(key, {
          version: 1, projectId: missionFence.projectId, missionId: missionFence.missionId,
          runId: missionFence.runId, attemptId: missionFence.attemptId, generation: missionFence.generation,
          url: normalized, updatedAt: timestamp, expiresAt: timestamp + ttlMs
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
