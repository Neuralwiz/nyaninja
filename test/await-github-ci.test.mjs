import test from "node:test";
import assert from "node:assert/strict";
import { waitForGitHubCheck } from "../scripts/await-github-ci.mjs";

const response = body => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => body
});
const errorResponse = (status, options = {}) => ({
  ok: false,
  status,
  headers: { get: key => options.headers?.[key] ?? null },
  text: async () => options.body ?? "",
  json: async () => JSON.parse(options.body ?? "{}")
});
const check = (status, conclusion = null, options = {}) => ({
  id: options.id ?? 17,
  name: options.name ?? "verify",
  status,
  conclusion,
  app: { slug: options.appSlug ?? "github-actions" },
  check_suite: { id: options.suiteId ?? 17 },
  started_at: "2026-12-11T00:00:00Z"
});
const workflow = (sha, options = {}) => ({
  id: options.id ?? 1,
  workflow_id: options.workflowId ?? 1,
  name: options.name ?? "NyaNinja CI",
  path: options.path ?? ".github/workflows/ci.yml",
  event: options.event ?? "push",
  head_branch: options.branch ?? "main",
  head_sha: sha,
  check_suite_id: options.suiteId ?? 17,
  status: options.status ?? "completed",
  conclusion: options.conclusion === undefined ? "success" : options.conclusion
});
const fetcherFor = replies => {
  let index = 0;
  let served = 0;
  return async url => {
    const current = replies[Math.min(index, replies.length - 1)];
    const result = url.includes("/actions/runs?")
      ? response({ workflow_runs: current.workflow_runs })
      : response({ check_runs: current.check_runs });
    served += 1;
    if (served === 2) {
      served = 0;
      index += 1;
    }
    return result;
  };
};

test("CI gate waits for the exact commit check and proceeds only after success", async () => {
  const sha = "a".repeat(40);
  const replies = [
    {
      check_runs: [check("in_progress", null, { suiteId: 17 }), check("completed", "success", { id: 16, name: "other", suiteId: 17 })],
      workflow_runs: [workflow(sha, { suiteId: 17, status: "in_progress", conclusion: null })]
    },
    {
      check_runs: [check("completed", "success", { suiteId: 17 }), check("completed", "success", { id: 16, name: "other", suiteId: 17 })],
      workflow_runs: [workflow(sha, { suiteId: 17, status: "completed", conclusion: "success" })]
    }
  ];
  const waits = [];
  const result = await waitForGitHubCheck({
    sha, fetcher: fetcherFor(replies), sleep: async ms => waits.push(ms),
    now: () => 1, maxWaitMs: 90_000, pollMs: 45_000, log: () => {}
  });
  assert.deepEqual(result, { sha, checkRunId: 17, checkRunIds: [17, 16], conclusion: "success" });
  assert.deepEqual(waits, [45_000]);
});

test("CI gate also waits for the Browser Proof workflow when its path filter triggered it", async () => {
  const sha = "d".repeat(40);
  const replies = [
    {
      check_runs: [
        check("completed", "success", { id: 17, suiteId: 100 }),
        check("in_progress", null, { id: 18, name: "Playwright Red → Blue → Skeptic ratchet", suiteId: 200 })
      ],
      workflow_runs: [
        workflow(sha, { id: 1, workflowId: 1, suiteId: 100, status: "completed", conclusion: "success" }),
        workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Browser Proof", status: "in_progress", conclusion: null })
      ]
    },
    {
      check_runs: [
        check("completed", "success", { id: 17, suiteId: 100 }),
        check("completed", "success", { id: 18, name: "Playwright Red → Blue → Skeptic ratchet", suiteId: 200 })
      ],
      workflow_runs: [
        workflow(sha, { id: 1, workflowId: 1, suiteId: 100, status: "completed", conclusion: "success" }),
        workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Browser Proof", status: "completed", conclusion: "success" })
      ]
    }
  ];
  const waits = [];
  const result = await waitForGitHubCheck({
    sha, fetcher: fetcherFor(replies), sleep: async ms => waits.push(ms),
    now: () => 1, maxWaitMs: 90_000, pollMs: 45_000, log: () => {}
  });
  assert.deepEqual(result.checkRunIds, [18, 17]);
  assert.deepEqual(waits, [45_000]);
});

test("CI gate fails closed when a triggered Browser Proof check fails", async () => {
  const sha = "e".repeat(40);
  const replies = [{
    check_runs: [
      check("completed", "success", { id: 17, suiteId: 100 }),
      check("completed", "failure", { id: 18, name: "Playwright Red → Blue → Skeptic ratchet", suiteId: 200 })
    ],
    workflow_runs: [
      workflow(sha, { id: 1, workflowId: 1, suiteId: 100 }),
      workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Browser Proof", status: "in_progress", conclusion: null })
    ]
  }];
  await assert.rejects(
    waitForGitHubCheck({ sha, fetcher: fetcherFor(replies), sleep: async () => {}, now: () => 1, maxWaitMs: 10, pollMs: 1, log: () => {} }),
    /GITHUB_CI_NOT_GREEN:Playwright Red.*failure/
  );
});

test("CI gate waits for every distinct workflow suite that exposes the same verify job name", async () => {
  const sha = "9".repeat(40);
  const primary = check("completed", "success", { id: 20, suiteId: 100 });
  const assets = check("in_progress", null, { id: 30, suiteId: 200 });
  const chromium = check("completed", "success", { id: 40, name: "Real Chromium · site isolation on/off", suiteId: 300 });
  const replies = [
    {
      check_runs: [primary, assets, chromium],
      workflow_runs: [
        workflow(sha, { id: 1, workflowId: 1, suiteId: 100 }),
        workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Asset Readability", status: "in_progress", conclusion: null }),
        workflow(sha, { id: 3, workflowId: 3, suiteId: 300, name: "Browser Proof" })
      ]
    },
    {
      check_runs: [primary, { ...assets, status: "completed", conclusion: "success" }, chromium],
      workflow_runs: [
        workflow(sha, { id: 1, workflowId: 1, suiteId: 100 }),
        workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Asset Readability" }),
        workflow(sha, { id: 3, workflowId: 3, suiteId: 300, name: "Browser Proof" })
      ]
    }
  ];
  const waits = [];
  const result = await waitForGitHubCheck({
    sha, fetcher: fetcherFor(replies), sleep: async ms => waits.push(ms),
    now: () => 1, maxWaitMs: 90_000, pollMs: 45_000, log: () => {}
  });
  assert.equal(result.checkRunId, 30);
  assert.deepEqual(result.checkRunIds, [40, 30, 20]);
  assert.deepEqual(waits, [45_000]);
});

test("CI gate uses the latest attempt within a workflow suite without hiding another verify workflow", async () => {
  const sha = "8".repeat(40);
  const oldAttempt = check("completed", "failure", { id: 10, suiteId: 100 });
  const latestAttempt = check("completed", "success", { id: 20, suiteId: 100 });
  const otherWorkflow = check("completed", "success", { id: 30, suiteId: 200 });
  const replies = [{
    check_runs: [oldAttempt, latestAttempt, otherWorkflow],
    workflow_runs: [
      workflow(sha, { id: 1, workflowId: 1, suiteId: 100 }),
      workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Asset Readability" })
    ]
  }];
  const result = await waitForGitHubCheck({
    sha, fetcher: fetcherFor(replies), sleep: async () => {}, now: () => 1,
    maxWaitMs: 10, pollMs: 1, log: () => {}
  });
  assert.deepEqual(result.checkRunIds, [30, 20]);
});

test("CI gate fails if any distinct verify workflow fails", async () => {
  const sha = "7".repeat(40);
  const replies = [{
    check_runs: [
      check("completed", "success", { id: 20, suiteId: 100 }),
      check("completed", "failure", { id: 30, suiteId: 200 })
    ],
    workflow_runs: [
      workflow(sha, { id: 1, workflowId: 1, suiteId: 100 }),
      workflow(sha, { id: 2, workflowId: 2, suiteId: 200, name: "Asset Readability", conclusion: "failure" })
    ]
  }];
  await assert.rejects(
    waitForGitHubCheck({ sha, fetcher: fetcherFor(replies), sleep: async () => {}, now: () => 1, maxWaitMs: 10, pollMs: 1, log: () => {} }),
    /GITHUB_CI_WORKFLOW_NOT_GREEN:Asset Readability:failure/
  );
});

test("a successful workflow settles a lagging in-progress check run", async () => {
  const sha = "6".repeat(40);
  const replies = [{
    check_runs: [check("in_progress", null, { suiteId: 17 })],
    workflow_runs: [workflow(sha, { suiteId: 17, status: "completed", conclusion: "success" })]
  }];
  const result = await waitForGitHubCheck({
    sha, fetcher: fetcherFor(replies), sleep: async () => {}, now: () => 1,
    maxWaitMs: 10, pollMs: 1, log: () => {}
  });
  assert.deepEqual(result.checkRunIds, [17]);
});

test("CI gate bounds each GitHub API request with an abort timeout", async () => {
  const sha = "f".repeat(40);
  const signals = [];
  const result = await waitForGitHubCheck({
    sha,
    fetcher: async (url, options) => {
      signals.push(options.signal);
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(sha)] })
        : response({ check_runs: [check("completed", "success")] });
    },
    sleep: async () => {}, now: () => 1, maxWaitMs: 90_000, pollMs: 45_000,
    requestTimeoutMs: 7_000, log: () => {}
  });
  assert.equal(result.conclusion, "success");
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal instanceof AbortSignal && !signal.aborted));
});

test("CI gate rejects invalid request timeout configuration", async () => {
  await assert.rejects(
    waitForGitHubCheck({ sha: "a".repeat(40), requestTimeoutMs: 0 }),
    /GITHUB_CI_WAIT_CONFIGURATION_INVALID/
  );
});

test("CI gate ignores similarly named checks from other apps", async () => {
  const sha = "c".repeat(40);
  let time = 1;
  const replies = [{
    check_runs: [check("completed", "success", { appSlug: "other-app" })],
    workflow_runs: [workflow(sha)]
  }];
  await assert.rejects(
    waitForGitHubCheck({
      sha, fetcher: fetcherFor(replies), sleep: async ms => { time += ms; },
      now: () => time, maxWaitMs: 2, pollMs: 1, log: () => {}
    }),
    /GITHUB_CI_WAIT_TIMEOUT/
  );
});

test("CI gate fails closed when a workflow is cancelled or fails", async () => {
  const sha = "b".repeat(40);
  for (const conclusion of ["failure", "cancelled", "timed_out", "action_required"]) {
    const replies = [{
      check_runs: [check("completed", conclusion)],
      workflow_runs: [workflow(sha, { status: "completed", conclusion })]
    }];
    await assert.rejects(
      waitForGitHubCheck({
        sha, fetcher: fetcherFor(replies), sleep: async () => {}, now: () => 1,
        maxWaitMs: 10, pollMs: 1, log: () => {}
      }),
      new RegExp("GITHUB_CI_WORKFLOW_NOT_GREEN:NyaNinja CI:" + conclusion)
    );
  }
});

test("CI gate accepts an unchanged tree after GitHub starts no workflow", async () => {
  const sha = "c".repeat(40);
  let time = 0;
  const logs = [];
  const result = await waitForGitHubCheck({
    sha,
    fetcher: fetcherFor([{ check_runs: [], workflow_runs: [] }]),
    now: () => time,
    sleep: async ms => { time += ms; },
    maxWaitMs: 10_000,
    pollMs: 1_000,
    emptyCommitGraceMs: 2_000,
    commitChangesNothing: () => true,
    log: message => logs.push(message)
  });
  assert.equal(result.conclusion, "success");
  assert.equal(result.checkRunId, null);
  assert.match(logs.at(-1), /changes no files/);
});

test("CI gate still fails closed when a changed commit never receives a workflow", async () => {
  const sha = "b".repeat(40);
  let time = 0;
  await assert.rejects(waitForGitHubCheck({
    sha,
    fetcher: fetcherFor([{ check_runs: [], workflow_runs: [] }]),
    now: () => time,
    sleep: async ms => { time += ms; },
    maxWaitMs: 5_000,
    pollMs: 1_000,
    emptyCommitGraceMs: 0,
    commitChangesNothing: () => false,
    commitChangedFiles: () => ["src/runner/worker-api.mjs"],
    log: () => {}
  }), /GITHUB_CI_WAIT_TIMEOUT|GITHUB_CI_REQUIRED_WORKFLOW_MISSING/);
});

test("CI gate fails closed when a classified required workflow never appears", async () => {
  const sha = "f".repeat(40);
  await assert.rejects(waitForGitHubCheck({
    sha,
    fetcher: fetcherFor([{
      check_runs: [check("completed", "success", { suiteId: 17 })],
      workflow_runs: [workflow(sha, { suiteId: 17 })]
    }]),
    sleep: async () => {},
    now: () => 1,
    maxWaitMs: 10,
    pollMs: 1,
    emptyCommitGraceMs: 0,
    commitChangesNothing: () => false,
    commitChangedFiles: () => ["src/core/gameplay-contract.mjs"],
    log: () => {}
  }), /GITHUB_CI_REQUIRED_WORKFLOW_MISSING:Browser game exploit and repair proof/);
});

test("CI gate binds a documentation-only main HEAD to the verified ancestor", async () => {
  const sha = "d".repeat(40);
  const ancestor = "a".repeat(40);
  let time = 0;
  const logs = [];
  const result = await waitForGitHubCheck({
    sha,
    fetcher: async url => {
      if (url.includes(sha)) {
        return url.includes("/actions/runs?")
          ? response({ workflow_runs: [] })
          : response({ check_runs: [] });
      }
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(ancestor)] })
        : response({ check_runs: [check("completed", "success")] });
    },
    now: () => time,
    sleep: async ms => { time += ms; },
    maxWaitMs: 10_000,
    pollMs: 1_000,
    emptyCommitGraceMs: 0,
    commitChangesNothing: current => current === ancestor ? false : false,
    commitChangedFiles: current => current === sha
      ? ["docs/operations/production-worker.md"]
      : ["src/runner/worker-api.mjs"],
    parentSha: current => current === sha ? ancestor : null,
    log: message => logs.push(message)
  });
  assert.equal(result.sha, sha);
  assert.equal(result.conclusion, "success");
  assert.match(logs.join("\n"), /documentation-only/);
  assert.match(logs.join("\n"), /as evidence for documentation-only ddddddd/);
});

test("CI gate still fails closed when a documentation-only HEAD inherits a cancelled ancestor", async () => {
  const sha = "d".repeat(40);
  const ancestor = "a".repeat(40);
  await assert.rejects(waitForGitHubCheck({
    sha,
    fetcher: async url => {
      if (url.includes(sha)) {
        return url.includes("/actions/runs?")
          ? response({ workflow_runs: [] })
          : response({ check_runs: [] });
      }
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(ancestor, { conclusion: "cancelled" })] })
        : response({ check_runs: [check("completed", "cancelled")] });
    },
    sleep: async () => {},
    now: () => 1,
    maxWaitMs: 10,
    pollMs: 1,
    emptyCommitGraceMs: 0,
    commitChangesNothing: () => false,
    commitChangedFiles: current => current === sha
      ? ["docs/architecture/branch-governance.md"]
      : ["src/runner/worker-api.mjs"],
    parentSha: current => current === sha ? ancestor : null,
    log: () => {}
  }), /GITHUB_CI_WORKFLOW_NOT_GREEN:NyaNinja CI:cancelled/);
});

test("CI gate rejects missing or malformed commit SHAs", async () => {
  await assert.rejects(waitForGitHubCheck({ sha: "latest" }), /GITHUB_CI_COMMIT_SHA_INVALID/);
});

test("CI gate authenticates both status requests without exposing credentials in logs", async () => {
  const sha = "a".repeat(40);
  const logs = [];
  const headers = [];
  const result = await waitForGitHubCheck({
    sha, githubToken: "fixture-read-token",
    fetcher: async (url, options) => {
      headers.push(options.headers.authorization);
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(sha)] })
        : response({ check_runs: [check("completed", "success")] });
    },
    log: message => logs.push(message)
  });
  assert.equal(result.conclusion, "success");
  assert.deepEqual(headers, ["Bearer fixture-read-token", "Bearer fixture-read-token"]);
  assert.ok(logs.every(message => !message.includes("fixture-read-token")));
});

test("CI gate cannot deploy on an unrelated successful verify workflow", async () => {
  const sha = "a".repeat(40);
  let time = 0;
  await assert.rejects(waitForGitHubCheck({
    sha, fetcher: fetcherFor([{
      check_runs: [check("completed", "success")],
      workflow_runs: [workflow(sha, {name: "Other", path: ".github/workflows/other.yml"})]
    }]), now: () => time, sleep: async ms => {time += ms;},
    maxWaitMs: 10, pollMs: 5, log: () => {}
  }), /GITHUB_CI_WAIT_TIMEOUT/);
});

test("CI gate respects rate limit reset beyond the build deadline", async () => {
  let calls = 0;
  await assert.rejects(waitForGitHubCheck({
    sha: "a".repeat(40), now: () => 1000, maxWaitMs: 10000, pollMs: 1000,
    fetcher: async () => {
      calls++;
      return errorResponse(403, {
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "100" },
        body: '{"message":"API rate limit exceeded"}'
      });
    },
    sleep: async () => assert.fail("must not wait beyond deadline"), log: () => {}
  }), /GITHUB_CI_RATE_LIMIT_BEYOND_DEADLINE/);
  assert.equal(calls, 2);
});

test("CI gate requires auth when GitHub returns 404 without a token", async () => {
  const sha = "a".repeat(40);
  await assert.rejects(waitForGitHubCheck({
    sha,
    githubToken: "",
    fetcher: async () => errorResponse(404),
    sleep: async () => assert.fail("must not sleep"),
    now: () => 1,
    maxWaitMs: 10,
    pollMs: 1,
    log: () => {}
  }), /GITHUB_CI_API_AUTH_REQUIRED/);
});

test("CI gate rejects invalid tokens with explicit auth guidance", async () => {
  await assert.rejects(waitForGitHubCheck({
    sha: "a".repeat(40),
    githubToken: "stale-token",
    fetcher: async () => errorResponse(401),
    sleep: async () => assert.fail("must not sleep"),
    now: () => 1,
    maxWaitMs: 10,
    pollMs: 1,
    log: () => {}
  }), /GITHUB_CI_API_HTTP_401.*NYANINJA_CI_READ_TOKEN/);
});

test("CI gate falls back to the public API when a token gets 404 on a public repository", async () => {
  const sha = "a".repeat(40);
  const logs = [];
  let tokenCalls = 0;
  const result = await waitForGitHubCheck({
    sha,
    githubToken: "limited-token",
    token404MaxRetries: 0,
    fetcher: async (url, options) => {
      if (options.headers.authorization) {
        tokenCalls += 1;
        return errorResponse(404);
      }
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(sha)] })
        : response({ check_runs: [check("completed", "success")] });
    },
    sleep: async () => {},
    now: () => 1,
    maxWaitMs: 10,
    pollMs: 1,
    log: message => logs.push(message)
  });
  assert.equal(result.conclusion, "success");
  assert.equal(tokenCalls, 2);
  assert.ok(logs.some(message => /unauthenticated public API/i.test(message)));
});

test("CI gate retries token 404 briefly before using the public fallback", async () => {
  const sha = "a".repeat(40);
  let tokenCalls = 0;
  const waits = [];
  await waitForGitHubCheck({
    sha,
    githubToken: "limited-token",
    token404MaxRetries: 2,
    fetcher: async () => {
      tokenCalls += 1;
      return errorResponse(404);
    },
    sleep: async ms => waits.push(ms),
    now: () => 1,
    maxWaitMs: 90_000,
    pollMs: 100,
    log: () => {}
  }).then(
    () => assert.fail("expected auth failure after token retries"),
    error => assert.match(String(error?.message ?? error), /GITHUB_CI_API_AUTH_REQUIRED/)
  );
  // Two consistency retries with the token (2×2 calls), then one more token probe
  // plus an unauthenticated public fallback (2+2) before AUTH_REQUIRED.
  assert.equal(tokenCalls, 8);
  assert.deepEqual(waits, [100, 100]);
});

test("CI gate treats unauthenticated 403 rate-limit bodies as retryable", async () => {
  const sha = "a".repeat(40);
  let calls = 0;
  const result = await waitForGitHubCheck({
    sha,
    githubToken: "",
    fetcher: async url => {
      calls += 1;
      if (calls <= 2) {
        return errorResponse(403, { body: '{"message":"API rate limit exceeded"}' });
      }
      return url.includes("/actions/runs?")
        ? response({ workflow_runs: [workflow(sha)] })
        : response({ check_runs: [check("completed", "success")] });
    },
    sleep: async () => {},
    now: () => 1,
    maxWaitMs: 10_000,
    pollMs: 1,
    log: () => {}
  });
  assert.equal(result.conclusion, "success");
  assert.equal(calls, 4);
});
