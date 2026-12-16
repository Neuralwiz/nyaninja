import test from "node:test";
import assert from "node:assert/strict";
import { waitForGitHubCheck } from "../scripts/await-github-ci.mjs";

const response = body => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => body
});
const check = (status, conclusion = null) => ({
  id: 17,
  name: "verify",
  status,
  conclusion,
  app: { slug: "github-actions" },
  started_at: "2026-12-11T00:00:00Z"
});

test("CI gate waits for the exact commit check and proceeds only after success", async () => {
  const replies = [
    response({ check_runs: [check("in_progress"), { ...check("completed", "success"), id: 16, name: "other" }] }),
    response({ check_runs: [check("completed", "success"), { ...check("completed", "success"), id: 16, name: "other" }] })
  ];
  const waits = [];
  const result = await waitForGitHubCheck({
    sha: "a".repeat(40),
    fetcher: async () => replies.shift(),
    sleep: async ms => waits.push(ms),
    now: () => 1,
    maxWaitMs: 90_000,
    pollMs: 45_000,
    log: () => {}
  });
  assert.deepEqual(result, { sha: "a".repeat(40), checkRunId: 17, checkRunIds: [17, 16], conclusion: "success" });
  assert.deepEqual(waits, [45_000]);
});

test("CI gate also waits for the Browser Proof workflow when its path filter triggered it", async () => {
  const replies = [
    response({ check_runs: [check("completed", "success"), { ...check("in_progress"), name: "Playwright Red → Blue → Skeptic ratchet" }] }),
    response({ check_runs: [check("completed", "success"), { ...check("completed", "success"), name: "Playwright Red → Blue → Skeptic ratchet", id: 18 }] })
  ];
  const waits = [];
  const result = await waitForGitHubCheck({
    sha: "d".repeat(40),
    fetcher: async () => replies.shift(),
    sleep: async ms => waits.push(ms),
    now: () => 1,
    maxWaitMs: 90_000,
    pollMs: 45_000,
    log: () => {}
  });
  assert.deepEqual(result.checkRunIds, [18, 17]);
  assert.deepEqual(waits, [45_000]);
});

test("CI gate fails closed when a triggered Browser Proof check fails", async () => {
  await assert.rejects(
    waitForGitHubCheck({
      sha: "e".repeat(40),
      fetcher: async () => response({ check_runs: [check("completed", "success"), { ...check("completed", "failure"), name: "Playwright Red → Blue → Skeptic ratchet" }] }),
      sleep: async () => {},
      now: () => 1,
      maxWaitMs: 10,
      pollMs: 1,
      log: () => {}
    }),
    /GITHUB_CI_NOT_GREEN:Playwright Red.*failure/
  );
});

test("CI gate bounds each GitHub API request with an abort timeout", async () => {
  let signal;
  const result = await waitForGitHubCheck({
    sha: "f".repeat(40),
    fetcher: async (_url, options) => {
      signal = options.signal;
      return response({ check_runs: [check("completed", "success")] });
    },
    sleep: async () => {},
    now: () => 1,
    maxWaitMs: 90_000,
    pollMs: 45_000,
    requestTimeoutMs: 7_000,
    log: () => {}
  });
  assert.equal(result.conclusion, "success");
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
});

test("CI gate rejects invalid request timeout configuration", async () => {
  await assert.rejects(
    waitForGitHubCheck({ sha: "a".repeat(40), requestTimeoutMs: 0 }),
    /GITHUB_CI_WAIT_CONFIGURATION_INVALID/
  );
});

test("CI gate fails closed when the check is cancelled or fails", async () => {
  for (const conclusion of ["failure", "cancelled", "timed_out", "action_required"]) {
    await assert.rejects(
      waitForGitHubCheck({
        sha: "b".repeat(40),
        fetcher: async () => response({ check_runs: [check("completed", conclusion)] }),
        sleep: async () => {},
        now: () => 1,
        maxWaitMs: 10,
        pollMs: 1,
        log: () => {}
      }),
      new RegExp("GITHUB_CI_NOT_GREEN:verify:" + conclusion)
    );
  }
});

test("CI gate ignores similarly named checks from other apps", async () => {
  let time = 1;
  await assert.rejects(
    waitForGitHubCheck({
      sha: "c".repeat(40),
      fetcher: async () => response({ check_runs: [{ ...check("completed", "success"), app: { slug: "other-app" } }] }),
      sleep: async ms => { time += ms; },
      now: () => time,
      maxWaitMs: 2,
      pollMs: 1,
      log: () => {}
    }),
    /GITHUB_CI_WAIT_TIMEOUT/
  );
});

test("CI gate rejects missing or malformed commit SHAs", async () => {
  await assert.rejects(waitForGitHubCheck({ sha: "latest" }), /GITHUB_CI_COMMIT_SHA_INVALID/);
});
