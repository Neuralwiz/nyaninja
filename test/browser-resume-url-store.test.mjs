import test from "node:test";
import assert from "node:assert/strict";
import { browserResumeUrlFromPayload, createBrowserResumeUrlStore, createBrowserTakeoverStore, normalizeBrowserResumeUrl } from "../src/runner/browser-resume-url-store.mjs";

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

test("signed artifact and preview-file capabilities never enter durable browser resume URLs", async () => {
  const digest = "d".repeat(64);
  const token = "eyJwcm9qZWN0Ijoic2VjcmV0In0.signature";
  const signedArtifact = "https://studio.example/v1/projects/" + projectId +
    "/artifacts/" + digest + "/" + token + "/dist/index.html";
  const previewFile = "https://studio.example/v1/projects/" + projectId +
    "/preview-file/" + "a".repeat(43) + "/index.html";
  assert.equal(normalizeBrowserResumeUrl(signedArtifact), null);
  assert.equal(normalizeBrowserResumeUrl(previewFile), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace(/\/dist\/index\.html$/, "")), null);
  assert.equal(normalizeBrowserResumeUrl(previewFile.replace(/\/index\.html$/, "")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "/%61rtifacts/")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "/%2561rtifacts/")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "/%252561rtifacts/")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "/%2561RTIFACTS/")), null);
  assert.equal(normalizeBrowserResumeUrl(previewFile.replace("/preview-file/", "/%2570review-file/")), null);
  assert.equal(normalizeBrowserResumeUrl(previewFile.replace("/preview-file/", "/%252570review-file/")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/v1/", "/v1//")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "//artifacts/")), null);
  assert.equal(normalizeBrowserResumeUrl(previewFile.replace("/preview-file/", "//preview-file/")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/dist/index.html", "/dist/./index.html")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/dist/index.html", "/dist/../dist/index.html")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replace("/artifacts/", "/artifacts%2F")), null);
  assert.equal(normalizeBrowserResumeUrl(signedArtifact.replaceAll("/", "\\")), null);
  assert.equal(browserResumeUrlFromPayload({ snapshot: { url: signedArtifact } }), null);
  assert.equal(browserResumeUrlFromPayload({
    snapshot: { url: signedArtifact.replace("/artifacts/", "/%2561rtifacts/") }
  }), null);

  const { store, rows } = harness();
  await assert.rejects(() => store.set({ url: signedArtifact, missionFence: fence() }),
    /BROWSER_RESUME_URL_INVALID/);
  assert.equal(rows.size, 0);
  assert.equal(normalizeBrowserResumeUrl("https://example.com/my-project/docs"), "https://example.com/my-project/docs");

  const planted = harness();
  await planted.store.set({ url: "https://example.com/app", missionFence: fence() });
  const storedKey = [...planted.rows.keys()][0];
  planted.rows.set(storedKey, { ...planted.rows.get(storedKey), url: signedArtifact });
  assert.equal(await planted.store.get({ missionFence: fence() }), null);
  assert.equal(planted.rows.size, 0);

  const encoded = harness();
  await encoded.store.set({ url: "https://example.com/app", missionFence: fence() });
  const encodedKey = [...encoded.rows.keys()][0];
  encoded.rows.set(encodedKey, {
    ...encoded.rows.get(encodedKey),
    url: signedArtifact.replace("/artifacts/", "/%2561rtifacts/")
  });
  assert.equal(await encoded.store.get({ missionFence: fence() }), null);
  assert.equal(encoded.rows.size, 0);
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

test("human takeover checkpoints stay mission-fenced and never store live-view secrets", async () => {
  const rows = new Map();
  let current = fence();
  const store = createBrowserTakeoverStore({
    storage: {
      get: async key => rows.get(key) ?? null,
      put: async (key, value) => rows.set(key, structuredClone(value)),
      delete: async key => rows.delete(key)
    },
    assertMissionRunFence: async supplied => {
      if (JSON.stringify(supplied) !== JSON.stringify(current)) throw new Error("MISSION_RUN_FENCE_LOST");
    },
    now: () => 10_000, ttlMs: 60_000
  });
  const saved = await store.set({
    missionFence: fence(),
    takeover: {
      handoffId: "handoff_" + "a".repeat(32),
      status: "waiting",
      domain: "example.com",
      url: "https://example.com/login?token=secret",
      resumePoint: "after-login"
    }
  });
  assert.equal(saved.url, "https://example.com/login");
  assert.equal(saved.schema, "nyaninja/browser-takeover-checkpoint/v1");
  assert.equal((await store.get({ missionFence: fence() })).handoffId, saved.handoffId);
  current = fence(2, "run-2", "attempt-2");
  assert.equal((await store.get({ missionFence: current })).status, "waiting");
  await assert.rejects(() => store.set({
    missionFence: fence(),
    takeover: { handoffId: "handoff_" + "b".repeat(32), status: "waiting", domain: "example.com" }
  }), /MISSION_RUN_FENCE_LOST|BROWSER_TAKEOVER_STALE_FENCE/);
  await assert.rejects(() => store.get({ missionFence: fence() }), /MISSION_RUN_FENCE_LOST/);
});
