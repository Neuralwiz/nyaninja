import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { classifyVerificationScope, requiredWorkflowsForScope } from "./verification-scope.mjs";

const REPOSITORY = "Neuralwiz/nyaninja";
const CHECK_NAME = "verify";
const DEFAULT_MAX_WAIT_MS = 20 * 60 * 1000;
const DEFAULT_POLL_MS = 60 * 1000;
const DEFAULT_EMPTY_COMMIT_GRACE_MS = 3 * 60 * 1000;
const TOKEN_404_MAX_RETRIES = 2;
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

function defaultCommitChangedFiles(sha) {
  try {
    return execFileSync("git", ["diff", "--name-only", sha + "^", sha], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .map(file => file.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

function defaultCommitChangesNothing(sha) {
  const files = defaultCommitChangedFiles(sha);
  return Array.isArray(files) && files.length === 0;
}

function defaultParentSha(sha) {
  try {
    const parent = execFileSync("git", ["rev-parse", sha + "^"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^[0-9a-f]{40}$/i.test(parent) ? parent : null;
  } catch {
    return null;
  }
}

/** Matches the CI workflow paths-ignore list: documentation-only commits start no verify run. */
export function isDocumentationOnlyPath(file) {
  return file === "README.md" || file === "AGENTS.md" || file.startsWith("docs/") || file.endsWith(".md");
}

function documentationOnlyChange(files) {
  return Array.isArray(files) && files.length > 0 && files.every(isDocumentationOnlyPath);
}

function requiredWorkflowsForFiles(files) {
  if (!Array.isArray(files)) return null;
  return requiredWorkflowsForScope(classifyVerificationScope(files));
}

function workflowMatchesRequired(run, required) {
  return run?.path === required.path || run?.name === required.name;
}

function resolveGithubToken(explicitToken) {
  if (explicitToken === null || explicitToken === "") return null;
  if (explicitToken !== undefined) return String(explicitToken);
  const fromEnv = process.env.NYANINJA_CI_READ_TOKEN;
  return fromEnv && String(fromEnv).length > 0 ? String(fromEnv) : null;
}

function requestOptions(githubToken, requestTimeoutMs) {
  return {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "nyaninja-workers-build",
      ...(githubToken ? { authorization: "Bearer " + githubToken } : {})
    },
    signal: AbortSignal.timeout(requestTimeoutMs)
  };
}

function rateLimitRetryDelayMs(failedResponse, now) {
  const retryAfter = failedResponse.headers?.get?.("retry-after");
  const reset = failedResponse.headers?.get?.("x-ratelimit-reset");
  let retryDelayMs = 0;
  const retrySeconds = retryAfter == null ? NaN : Number(retryAfter);
  const retryDate = retryAfter == null ? NaN : Date.parse(retryAfter);
  const resetSeconds = reset == null ? NaN : Number(reset);
  if (Number.isFinite(retrySeconds) && retrySeconds >= 0) retryDelayMs = Math.max(retryDelayMs, retrySeconds * 1000);
  else if (Number.isFinite(retryDate)) retryDelayMs = Math.max(retryDelayMs, retryDate - now());
  if (failedResponse.headers?.get?.("x-ratelimit-remaining") === "0" && Number.isFinite(resetSeconds)) {
    retryDelayMs = Math.max(retryDelayMs, resetSeconds * 1000 - now());
  }
  return retryDelayMs;
}

async function responseImpliesRateLimit(response, bodyText) {
  if (response.status === 429 || response.status >= 500) return true;
  if (response.headers?.get?.("x-ratelimit-remaining") === "0") return true;
  if (response.status === 403) {
    if (typeof bodyText === "string" && /rate limit/i.test(bodyText)) return true;
    const remaining = response.headers?.get?.("x-ratelimit-remaining");
    if (remaining === "0") return true;
  }
  return false;
}

function authRequiredError() {
  return new Error(
    "GITHUB_CI_API_AUTH_REQUIRED: GitHub returned 401/404 without authentication. " +
    "Private repositories and unauthenticated Actions API access require a read token. " +
    "Configure the NYANINJA_CI_READ_TOKEN secret for Workers Builds with repo (or actions read) scope."
  );
}

function authDeniedError(status) {
  return new Error(
    "GITHUB_CI_API_HTTP_" + status + ": Authenticated GitHub API access was denied or the resource was not found. " +
    "Confirm NYANINJA_CI_READ_TOKEN has read access to this repository and GitHub Actions metadata, " +
    "that the commit SHA exists on the default branch, and that the repository name is correct."
  );
}

async function fetchStatusPair(fetcher, checkEndpoint, workflowEndpoint, githubToken, requestTimeoutMs) {
  const options = requestOptions(githubToken, requestTimeoutMs);
  const [checkResponse, workflowResponse] = await Promise.all([
    fetcher(checkEndpoint, options),
    fetcher(workflowEndpoint, options)
  ]);
  return { checkResponse, workflowResponse };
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
  githubToken: githubTokenOption = undefined,
  emptyCommitGraceMs = DEFAULT_EMPTY_COMMIT_GRACE_MS,
  commitChangesNothing = defaultCommitChangesNothing,
  commitChangedFiles = defaultCommitChangedFiles,
  parentSha = defaultParentSha,
  token404MaxRetries = TOKEN_404_MAX_RETRIES
} = {}) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error("GITHUB_CI_COMMIT_SHA_INVALID");
  }
  if (!Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1 ||
      !Number.isSafeInteger(pollMs) || pollMs < 1 ||
      !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1) {
    throw new Error("GITHUB_CI_WAIT_CONFIGURATION_INVALID");
  }

  const configuredToken = resolveGithubToken(githubTokenOption);
  const started = now();
  const deadline = started + maxWaitMs;
  let lastState = "";
  let usePublicApiOnly = false;
  let token404Retries = 0;
  let evidenceSha = sha;

  while (now() <= deadline) {
    let retryDelayMs = usePublicApiOnly ? Math.max(pollMs, DEFAULT_POLL_MS) : pollMs;
    let readyToParse = false;
    const checkEndpoint = "https://api.github.com/repos/" + REPOSITORY + "/commits/" + evidenceSha + "/check-runs?per_page=100";
    const workflowEndpoint = "https://api.github.com/repos/" + REPOSITORY + "/actions/runs?head_sha=" + evidenceSha + "&per_page=100";
    try {
      const tokenForRequest = usePublicApiOnly ? null : configuredToken;
      let { checkResponse, workflowResponse } = await fetchStatusPair(
        fetcher, checkEndpoint, workflowEndpoint, tokenForRequest, requestTimeoutMs
      );
      if (!checkResponse.ok || !workflowResponse.ok) {
        const failedResponse = !checkResponse.ok ? checkResponse : workflowResponse;
        let bodyText = "";
        if (typeof failedResponse.text === "function") {
          try {
            bodyText = await failedResponse.text();
          } catch {
            bodyText = "";
          }
        }
        const retryable = await responseImpliesRateLimit(failedResponse, bodyText);
        if (retryable) {
          const extraDelay = rateLimitRetryDelayMs(failedResponse, now);
          if (extraDelay > 0) retryDelayMs = Math.max(retryDelayMs, extraDelay);
          lastState = "GitHub API temporarily unavailable (" + failedResponse.status + ")";
          if (retryDelayMs > deadline - now()) throw new Error("GITHUB_CI_RATE_LIMIT_BEYOND_DEADLINE");
        } else if ((failedResponse.status === 401 || failedResponse.status === 404) && !tokenForRequest) {
          throw authRequiredError();
        } else if (failedResponse.status === 401 && tokenForRequest) {
          throw authDeniedError(401);
        } else if (failedResponse.status === 404 && tokenForRequest && !usePublicApiOnly) {
          if (token404Retries < token404MaxRetries) {
            token404Retries += 1;
            lastState = "GitHub API returned 404 with token; retrying for eventual consistency (" +
              token404Retries + "/" + token404MaxRetries + ")";
          } else {
            const publicPair = await fetchStatusPair(fetcher, checkEndpoint, workflowEndpoint, null, requestTimeoutMs);
            const publicFailed = !publicPair.checkResponse.ok
              ? publicPair.checkResponse
              : (!publicPair.workflowResponse.ok ? publicPair.workflowResponse : null);
            if (!publicFailed) {
              usePublicApiOnly = true;
              retryDelayMs = Math.max(retryDelayMs, DEFAULT_POLL_MS);
              log("Authenticated GitHub API returned 404; using unauthenticated public API for this public repository.");
              checkResponse = publicPair.checkResponse;
              workflowResponse = publicPair.workflowResponse;
              readyToParse = true;
            } else if (publicFailed.status === 401 || publicFailed.status === 404) {
              throw authRequiredError();
            } else {
              throw authDeniedError(404);
            }
          }
        } else if (failedResponse.status === 404 && usePublicApiOnly) {
          throw authRequiredError();
        } else {
          throw new Error("GITHUB_CI_API_HTTP_" + failedResponse.status);
        }
      } else {
        readyToParse = true;
      }

      if (readyToParse) {
        token404Retries = 0;
        const [checkBody, workflowBody] = await Promise.all([checkResponse.json(), workflowResponse.json()]);
        if (!Array.isArray(checkBody?.check_runs)) throw new Error("GITHUB_CI_CHECK_RUNS_INVALID");
        if (!Array.isArray(workflowBody?.workflow_runs)) throw new Error("GITHUB_CI_WORKFLOW_RUNS_INVALID");

        // A commit can trigger several workflows, each with its own check suite.
        // Keep only the latest run for each workflow/event on main; old cancelled
        // attempts must not block a newer run for the same workflow.
        const byWorkflow = new Map();
        for (const run of workflowBody.workflow_runs
          .filter(item => item?.head_sha === evidenceSha && item?.event === "push" && item?.head_branch === "main")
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

        const requiredForChange = requiredWorkflowsForFiles(commitChangedFiles(evidenceSha));
        const missingRequired = Array.isArray(requiredForChange)
          ? requiredForChange.filter(required => !workflows.some(run => workflowMatchesRequired(run, required)))
          : [];

        if (requiredPassed && allWorkflowsPassed && allTriggeredChecksPassed && missingRequired.length === 0) {
          const ids = checks.map(run => run.id).join(",");
          log("GitHub Actions " + workflows.length + " workflow(s), " + verifyChecks.length +
            " required verify check(s) and " + (checks.length - verifyChecks.length) +
            " other check(s) passed for " + evidenceSha.slice(0, 7) +
            (evidenceSha === sha ? "" : " as evidence for documentation-only " + sha.slice(0, 7)) +
            " (checks " + ids + ").");
          return { sha, checkRunId: verifyChecks[0].id, checkRunIds: checks.map(run => run.id), conclusion: "success" };
        }

        if (missingRequired.length && now() - started >= emptyCommitGraceMs && workflows.length) {
          throw new Error("GITHUB_CI_REQUIRED_WORKFLOW_MISSING:" + missingRequired.map(item => item.name).join(","));
        }

        // An empty merge can start Workers Builds while GitHub starts no workflow,
        // because the tree did not change. After a short grace period, accept that
        // unchanged tree. A commit that changed files still fails closed if CI never appears.
        if (!workflows.length && now() - started >= emptyCommitGraceMs && commitChangesNothing(evidenceSha)) {
          log("commit " + evidenceSha.slice(0, 7) + " changes no files and GitHub started no workflow; accepting the unchanged tree.");
          return { sha, checkRunId: null, checkRunIds: [], conclusion: "success" };
        }

        // Documentation-only main commits are ignored by CI path filters, so the
        // exact HEAD never receives a verify run. After the same grace period,
        // bind the gate to the nearest ancestor whose production-relevant files
        // actually changed, without accepting an unverified runtime tree.
        if (!workflows.length && now() - started >= emptyCommitGraceMs &&
            documentationOnlyChange(commitChangedFiles(evidenceSha))) {
          const ancestor = parentSha(evidenceSha);
          if (typeof ancestor === "string" && /^[0-9a-f]{40}$/i.test(ancestor) && ancestor !== evidenceSha) {
            log("commit " + evidenceSha.slice(0, 7) + " changed only documentation and GitHub started no workflow; using ancestor " + ancestor.slice(0, 7) + ".");
            evidenceSha = ancestor;
            token404Retries = 0;
            lastState = "waiting for ancestor " + ancestor.slice(0, 7) + " main-branch push workflows";
            continue;
          }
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
            .map(run => run.name + " is " + String(run.status)),
          ...missingRequired.map(item => "waiting for required workflow " + item.name)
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
  const configuredPoll = process.env.NYANINJA_CI_POLL_MS;
  await waitForGitHubCheck({
    sha,
    ...(configuredWait !== undefined ? { maxWaitMs: Number(configuredWait) } : {}),
    // Faster authenticated polling stays within the normal Actions API quota.
    // Keep conservative polling for unauthenticated builds.
    pollMs: configuredPoll !== undefined ? Number(configuredPoll) :
      (resolveGithubToken(undefined) ? 15_000 : DEFAULT_POLL_MS)
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("[ci-gate] " + String(error?.message ?? error));
    process.exitCode = 1;
  });
}