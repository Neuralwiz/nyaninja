import test from "node:test";
import assert from "node:assert/strict";
import { browserResumeUrlFromPayload, createBrowserResumeUrlStore, normalizeBrowserResumeUrl } from "../src/runner/browser-resume-url-store.mjs";

const projectId = "a".repeat(32);
const missionId = "mission-browser-resume";
const fence = (generation = 1, runId = "run-1", attemptId = "attempt-1") =>
  ({ projectId, missionId, runId, attemptId, generation });

function harness() {
  const rows = new Map();
  let current = fence();
  const storage = {
    get: async key => rows.get(key) ?? null,
    put: async (key, value) => rows.set(key, structuredClone(value)),
    delete: async key => rows.delete(key)
  };
  const store = createBrowserResumeUrlStore({
    storage, assertMissionRunFence: async supplied => {
      if (JSON.stringify(supplied) !== JSON.stringify(current)) throw new Error("MISSION_RUN_FENCE_LOST");
    }, now: () => 10_000, ttlMs: 60_000
  });
  return { store, rows, setCurrent: value => { current = value; } };
}

test("resume URLs keep the verified page and drop credentials or secret query keys", () => {
  assert.equal(normalizeBrowserResumeUrl("https://example.com/app?q=1#top"), "https://example.com/app?q=1");
  assert.equal(normalizeBrowserResumeUrl("https://user:pass@example.com/app"), null);
  assert.equal(normalizeBrowserResumeUrl("javascript:alert(1)"), null);
  assert.equal(normalizeBrowserResumeUrl("https://example.com/app?token=abc&q=1"), "https://example.com/app?q=1");
  assert.equal(normalizeBrowserResumeUrl("about:blank"), null);
});

test("resume URL extraction keeps the post-action page from browser_act payloads", () => {
  assert.equal(browserResumeUrlFromPayload({ snapshot: { url: "https://apple.com/" } }), "https://apple.com/");
  assert.equal(browserResumeUrlFromPayload({ url: "https://apple.com/iphone/" }), "https://apple.com/iphone/");
  assert.equal(browserResumeUrlFromPayload({ kind: "act", after: { url: "https://apple.com/mac/" } }), "https://apple.com/mac/");
  assert.equal(browserResumeUrlFromPayload({ kind: "act", before: { url: "https://apple.com/" } }), null);
  assert.equal(browserResumeUrlFromPayload({ after: { url: "about:blank" } }), null);
});

test("browser resume URLs stay isolated by Mission and never mix projects", async () => {
  const { store, rows } = harness();
  await store.set({ url: "https://apple.com/", missionFence: fence() });
  const reconstructed = createBrowserResumeUrlStore({
    storage: {
      get: async key => rows.get(key) ?? null,
      put: async (key, value) => rows.set(key, structuredClone(value)),
      delete: async key => rows.delete(key)
    },
    assertMissionRunFence: async () => {}, now: () => 10_001, ttlMs: 60_000
  });
  assert.equal(await reconstructed.get({ missionFence: fence() }), "https://apple.com/");
  assert.equal(await reconstructed.get({ missionFence: { ...fence(), missionId: "another-mission" } }), null);
  assert.equal([...rows.keys()].some(key => key.includes("browser-tab-scope")), false);
});
