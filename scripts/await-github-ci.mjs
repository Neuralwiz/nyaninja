import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const REPOSITORY = "Neuralwiz/nyaninja";
const CHECK_NAME = "verify";
const DEFAULT_MAX_WAIT_MS = 20 * 60 * 1000;
const DEFAULT_POLL_MS = 60 * 1000;
const DEFAULT_EMPTY_COMMIT_GRACE_MS = 3 * 60 * 1000;
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

function defaultCommitChangesNothing(sha) {
  try {
    return execFileSync("git", ["diff", "--name-only", sha + "^", sha], { encoding: "utf8" }).trim() === "";
  } catch {
    return false;
  }
}

/**
 * Wait for every latest GitHub Actions workflow on this exact main-branch commit.
 * Workflow-run conclusions are authoritative; check runs prove the required verify
 * job exists. A completed successful workflow can settle a stale in-progress check
 * run, but a failed completed check is never overridden.
 */
export async function waitForGitHubCheck({
  sha,
  fetcher = fetch,
  sleep = sleepDefault,
  now = Date.now,
  log = message => console.log("[ci-gate] " + message),
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  pollMs = DEFAULT_POLL_MS,
  requestTimeoutMs = 10_000,
  githubToken = null,
  emptyCommitGraceMs = DEFAULT_EMPTY_COMMIT_GRACE_MS,
  commitChangesNothing = defaultCommitChangesNothing
} = {}) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error("GITHUB_CI_COMMIT_SHA_INVALID");
  }
  if (!Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1 ||
      !Number.isSafeInteger(pollMs) || pollMs < 1 ||
      !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1) {
    throw new Error("GITHUB_CI_WAIT_CONFIGURATION_INVALID");
  }

  const checkEndpoint = "https://api.github.com/repos/" + REPOSITORY + "/commits/" + sha + "/check-runs?per_page=100";
  const workflowEndpoint = "https://api.github.com/repos/" + REPOSITORY + "/actions/runs?head_sha=" + sha + "&per_page=100";
  const requestOptions = () => ({
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "nyaninja-workers-build",
      ...(githubToken ? { authorization: "Bearer " + githubToken } : {})
    },
    signal: AbortSignal.timeout(requestTimeoutMs)
  });
  const started = now();
  const deadline = started + maxWaitMs;
  let lastState = "";

  while (now() <= deadline) {
    let retryDelayMs = pollMs;
    try {
      const [checkResponse, workflowResponse] = await Promise.all([
        fetcher(checkEndpoint, requestOptions()),
        fetcher(workflowEndpoint, requestOptions())
      ]);
      const failedResponse = [checkResponse, workflowResponse].find(item => !item.ok);
      if (failedResponse) {
        const retryable = failedResponse.status === 429 || failedResponse.status >= 500 ||
          (failedResponse.status === 403 && failedResponse.headers?.get?.("x-ratelimit-remaining") === "0");
        if (!retryable) {
          if (failedResponse.status === 404) {
            throw new Error(githubToken
              ? "GITHUB_CI_API_HTTP_404: NYANINJA_CI_READ_TOKEN cannot see Neuralwiz/nyaninja (private). Refresh a classic PAT or fine-grained token with Actions:read + Contents:read on this repo."
              : "GITHUB_CI_API_HTTP_404: set Workers Builds secret NYANINJA_CI_READ_TOKEN; unauthenticated GitHub API cannot read this private repository.");
          }
          throw new Error("GITHUB_CI_API_HTTP_" + failedResponse.status);
        }
        const retryAfter = failedResponse.headers?.get?.("retry-after");
        const reset = failedResponse.headers?.get?.("x-ratelimit-reset");
        const retrySeconds = retryAfter == null ? NaN : Number(retryAfter);
        const retryDate = retryAfter == null ? NaN : Date.parse(retryAfter);
        const resetSeconds = reset == null ? NaN : Number(reset);
        if (Number.isFinite(retrySeconds) && retrySeconds >= 0) retryDelayMs = Math.max(retryDelayMs, retrySeconds * 1000);
        else if (Number.isFinite(retryDate)) retryDelayMs = Math.max(retryDelayMs, retryDate - now());
        if (failedResponse.headers?.get?.("x-ratelimit-remaining") === "0" && Number.isFinite(resetSeconds)) {
          retryDelayMs = Math.max(retryDelayMs, resetSeconds * 1000 - now());
        }
        lastState = "GitHub API temporarily unavailable (" + failedResponse.status + ")";
        if (retryDelayMs > deadline - now()) throw new Error("GITHUB_CI_RATE_LIMIT_BEYOND_DEADLINE");
      } else {
        const [checkBody, workflowBody] = await Promise.all([checkResponse.json(), workflowResponse.json()]);
        if (!Array.isArray(checkBody?.check_runs)) throw new Error("GITHUB_CI_CHECK_RUNS_INVALID");
        if (!Array.isArray(workflowBody?.workflow_runs)) throw new Error("GITHUB_CI_WORKFLOW_RUNS_INVALID");

        // A commit can trigger several workflows, each with its own check suite.
        // Keep only the latest run for each workflow/event on main; old cancelled
        // attempts must not block a newer run for the same workflow.
        const byWorkflow = new Map();
        for (const run of workflowBody.workflow_runs
          .filter(item => item?.head_sha === sha && item?.event === "push" && item?.head_branch === "main")
          .sort((a, b) => Number(b.id) - Number(a.id))) {
          const identity = String(run.workflow_id ?? run.path ?? run.name) + ":" + run.event + ":" + run.head_branch;
          if (!byWorkflow.has(identity)) byWorkflow.set(identity, run);
        }
        const workflows = [...byWorkflow.values()];
        const suiteIds = new Set(workflows.map(run => String(run.check_suite_id)));
        const workflowBySuite = new Map(workflows.map(run => [String(run.check_suite_id), run]));

        // Check runs are tied to the latest workflow suites above. A workflow run
        // marked successful is authoritative if GitHub's check-run status lags behind.
        const bySuiteAndName = new Map();
        for (const run of checkBody.check_runs
          .filter(item => item?.app?.slug === "github-actions" &&
            typeof item.name === "string" && suiteIds.has(String(item.check_suite?.id)))
          .sort((a, b) => Number(b.id) - Number(a.id))) {
          const identity = String(run.check_suite.id) + ":" + run.name;
          if (!bySuiteAndName.has(identity)) bySuiteAndName.set(identity, run);
        }
        const rawChecks = [...bySuiteAndName.values()];
        const checks = rawChecks.map(run => {
          const workflow = workflowBySuite.get(String(run.check_suite?.id));
          if (workflow?.status === "completed" && workflow.conclusion === "success" && run.status !== "completed") {
            return { ...run, status: "completed", conclusion: "success" };
          }
          return run;
        });
        const verifyChecks = checks.filter(run => run.name === CHECK_NAME);
        const verifySuiteIds = new Set(verifyChecks.map(run => String(run.check_suite?.id)));

        const failedWorkflow = workflows.find(run => run.status === "completed" &&
          run.conclusion !== "success" && !(run.conclusion === "skipped" && !verifySuiteIds.has(String(run.check_suite_id))));
        if (failedWorkflow) {
          throw new Error("GITHUB_CI_WORKFLOW_NOT_GREEN:" + String(failedWorkflow.name ?? failedWorkflow.path ?? failedWorkflow.workflow_id) +
            ":" + String(failedWorkflow.conclusion ?? "unknown"));
        }
        const failedCheck = checks.find(run => run.status === "completed" &&
          run.conclusion !== "success" && !(run.name !== CHECK_NAME && run.conclusion === "skipped"));
        if (failedCheck) {
          throw new Error("GITHUB_CI_NOT_GREEN:" + failedCheck.name + ":" + String(failedCheck.conclusion ?? "unknown"));
        }

        const primarySuites = new Set(workflows.filter(run => run.path === ".github/workflows/ci.yml" && run.name === "NyaNinja CI").map(run => String(run.check_suite_id)));
        const requiredPassed = verifyChecks.some(run => primarySuites.has(String(run.check_suite?.id))) && verifyChecks.every(run =>
          run.status === "completed" && run.conclusion === "success");
        const allWorkflowsPassed = workflows.length > 0 && workflows.every(run =>
          run.status === "completed" && (run.conclusion === "success" ||
            (run.conclusion === "skipped" && !verifySuiteIds.has(String(run.check_suite_id)))));
        const allTriggeredChecksPassed = checks.every(run =>
          run.status === "completed" && (run.conclusion === "success" || (run.name !== CHECK_NAME && run.conclusion === "skipped")));

        if (requiredPassed && allWorkflowsPassed && allTriggeredChecksPassed) {
          const ids = checks.map(run => run.id).join(",");
          log("GitHub Actions " + workflows.length + " workflow(s), " + verifyChecks.length +
            " required verify check(s) and " + (checks.length - verifyChecks.length) +
            " other check(s) passed for " + sha.slice(0, 7) + " (checks " + ids + ").");
          return { sha, checkRunId: verifyChecks[0].id, checkRunIds: checks.map(run => run.id), conclusion: "success" };
        }

        // An empty merge can start Workers Builds while GitHub starts no workflow,
        // because the tree did not change. After a short grace period, accept that
        // unchanged tree. A commit that changed files still fails closed if CI never appears.
        if (!workflows.length && now() - started >= emptyCommitGraceMs && commitChangesNothing(sha)) {
          log("commit " + sha.slice(0, 7) + " changes no files and GitHub started no workflow; accepting the unchanged tree.");
          return { sha, checkRunId: null, checkRunIds: [], conclusion: "success" };
        }

        const pending = [
          ...(!workflows.length ? ["waiting for main-branch push workflows to appear"] :
            workflows.filter(run => run.status !== "completed")
              .map(run => String(run.name ?? run.path ?? run.workflow_id) + " workflow is " + String(run.status))),
          ...(!verifyChecks.length ? ["waiting for GitHub Actions verify check to appear"] :
            verifyChecks.filter(run => run.status !== "completed" || run.conclusion !== "success")
              .map(run => "GitHub Actions verify #" + run.id + " is " + String(run.status) +
                (run.conclusion ? "/" + run.conclusion : ""))),
          ...checks.filter(run => run.name !== CHECK_NAME && run.status !== "completed")
            .map(run => run.name + " is " + String(run.status))
        ];
        lastState = pending.join("; ");
      }
    } catch (error) {
      if (String(error?.message ?? error).startsWith("GITHUB_CI_")) throw error;
      lastState = error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "GitHub API request timed out; retrying"
        : "GitHub API request failed; retrying";
    }

    const remaining = deadline - now();
    if (remaining <= 0) break;
    log(lastState);
    await sleep(Math.min(retryDelayMs, remaining));
  }

  throw new Error("GITHUB_CI_WAIT_TIMEOUT:" + lastState);
}

async function main() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA;
  const configuredWait = process.env.NYANINJA_CI_MAX_WAIT_MS;
  await waitForGitHubCheck({ sha, githubToken: process.env.NYANINJA_CI_READ_TOKEN || null,
    ...(configuredWait !== undefined ? { maxWaitMs: Number(configuredWait) } : {}) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("[ci-gate] " + String(error?.message ?? error));
    process.exitCode = 1;
  });
}
