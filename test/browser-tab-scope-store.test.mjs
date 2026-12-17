import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserTabScopeStore } from "../src/runner/browser-tab-scope-store.mjs";

const projectId = "a".repeat(32);
const missionId = "mission-browser-scope";
const root = "b".repeat(32);
const popup = "c".repeat(32);
const scope = { rootTargetId: root, allowedTargetIds: [root, popup], activeTargetId: root };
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
  const store = createBrowserTabScopeStore({
    storage, assertMissionRunFence: async supplied => {
      if (JSON.stringify(supplied) !== JSON.stringify(current)) throw new Error("MISSION_RUN_FENCE_LOST");
    }, now: () => 10_000, ttlMs: 60_000
  });
  return { store, rows, setCurrent: value => { current = value; } };
}

test("browser tab scope survives tool-bundle reconstruction but remains isolated by Mission", async () => {
  const { store, rows } = harness();
  await store.set({ scope, missionFence: fence() });
  const reconstructed = createBrowserTabScopeStore({
    storage: {
      get: async key => rows.get(key) ?? null,
      put: async (key, value) => rows.set(key, structuredClone(value)),
      delete: async key => rows.delete(key)
    },
    assertMissionRunFence: async () => {}, now: () => 10_001, ttlMs: 60_000
  });
  assert.deepEqual(await reconstructed.get({ missionFence: fence() }), scope);
  assert.equal(await reconstructed.get({ missionFence: { ...fence(), missionId: "another-mission" } }), null);
  assert.equal(await reconstructed.get({ missionFence: { ...fence(), projectId: "d".repeat(32) } }), null,
    "the same Mission ID in another project must not share a storage key");
});

test("browser tab scope can be resumed by a newer lease generation of the same Mission", async () => {
  const h = harness();
  await h.store.set({ scope, missionFence: fence() });
  const resumed = fence(2, "run-2", "attempt-2");
  h.setCurrent(resumed);
  assert.deepEqual(await h.store.get({ missionFence: resumed }), scope);
  await h.store.set({ scope: { rootTargetId: popup, allowedTargetIds: [popup], activeTargetId: popup }, missionFence: resumed });
  assert.deepEqual(await h.store.get({ missionFence: resumed }), { rootTargetId: popup, allowedTargetIds: [popup], activeTargetId: popup });
});

test("a same-generation conflicting owner cannot read another run's tab scope", async () => {
  const rows = new Map();
  const storage = {
    get: async key => rows.get(key) ?? null,
    put: async (key, value) => rows.set(key, structuredClone(value)),
    delete: async key => rows.delete(key)
  };
  const store = createBrowserTabScopeStore({ storage, assertMissionRunFence: async () => {}, now: () => 10_000, ttlMs: 60_000 });
  await store.set({ scope, missionFence: fence() });
  await assert.rejects(
    () => store.get({ missionFence: fence(1, "other-run", "other-attempt") }),
    /BROWSER_TAB_SCOPE_FENCE_CONFLICT/
  );
  await assert.rejects(
    () => store.get({ missionFence: fence(0, "old-run", "old-attempt") }),
    /MISSION_RUN_FENCE_REQUIRED/
  );
});

test("older or conflicting fences cannot overwrite a newer tab scope", async () => {
  const h = harness();
  await h.store.set({ scope, missionFence: fence() });
  const newer = fence(2, "run-2", "attempt-2");
  h.setCurrent(newer);
  await h.store.set({ scope, missionFence: newer });
  await assert.rejects(() => h.store.set({ scope: { rootTargetId: popup, allowedTargetIds: [popup] }, missionFence: fence() }), /MISSION_RUN_FENCE_LOST/);
});

test("tab scope rejects missing roots, malformed target IDs and oversized manifests", async () => {
  const h = harness();
  await assert.rejects(() => h.store.set({ scope: { rootTargetId: root, allowedTargetIds: [popup] }, missionFence: fence() }), /BROWSER_TAB_SCOPE_ROOT_REQUIRED/);
  await assert.rejects(() => h.store.set({ scope: { rootTargetId: root, allowedTargetIds: [root, "not-a-target"] }, missionFence: fence() }), /BROWSER_TAB_SCOPE_INVALID/);
  await assert.rejects(() => h.store.set({ scope: { rootTargetId: root, allowedTargetIds: Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(32, "0")) }, missionFence: fence() }), /BROWSER_TAB_SCOPE_INVALID/);
});

test("expired tab scope is discarded instead of restoring stale browser targets", async () => {
  const rows = new Map();
  let now = 10_000;
  const store = createBrowserTabScopeStore({
    storage: { get: async key => rows.get(key) ?? null, put: async (key, value) => rows.set(key, value), delete: async key => rows.delete(key) },
    assertMissionRunFence: async () => {}, now: () => now, ttlMs: 60_000
  });
  await store.set({ scope, missionFence: fence() });
  now = 70_001;
  assert.equal(await store.get({ missionFence: fence() }), null);
  assert.equal(rows.size, 0);
});

test("expired future-generation metadata cannot block a fresh Mission lease", async () => {
  const rows = new Map();
  let now = 10_000;
  const store = createBrowserTabScopeStore({
    storage: { get: async key => rows.get(key) ?? null, put: async (key, value) => rows.set(key, value), delete: async key => rows.delete(key) },
    assertMissionRunFence: async () => {}, now: () => now, ttlMs: 60_000
  });
  await store.set({ scope, missionFence: fence(3, "future-run", "future-attempt") });
  now = 70_001;
  const freshScope = { rootTargetId: popup, allowedTargetIds: [popup], activeTargetId: popup };
  await store.set({ scope: freshScope, missionFence: fence(1, "fresh-run", "fresh-attempt") });
  assert.deepEqual(await store.get({ missionFence: fence(1, "fresh-run", "fresh-attempt") }), freshScope);
});

test("clearing tab scope is Mission-fenced", async () => {
  const h = harness();
  await h.store.set({ scope, missionFence: fence() });
  await h.store.clear({ missionFence: fence() });
  assert.equal(await h.store.get({ missionFence: fence() }), null);
});
