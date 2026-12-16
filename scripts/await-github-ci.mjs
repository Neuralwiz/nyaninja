import { pathToFileURL } from "node:url";

const REPOSITORY = "Neuralwiz/nyaninja";
const CHECK_NAME = "verify";
const DEFAULT_MAX_WAIT_MS = 20 * 60 * 1000;
const DEFAULT_POLL_MS = 60 * 1000;
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Wait for every GitHub Actions verify check and every triggered workflow on this exact commit.
 * Cloudflare Workers Builds must not deploy a commit whose required CI is
 * missing, cancelled, failed, or timed out.
 */
export async function waitForGitHubCheck({
  sha,
  fetcher = fetch,
  sleep = sleepDefault,
  now = Date.now,
  log = message => console.log("[ci-gate] " + message),
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  pollMs = DEFAULT_POLL_MS,
  requestTimeoutMs = 10_000
} = {}) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error("GITHUB_CI_COMMIT_SHA_INVALID");
  }
  if (!Number.isSafeInteger(maxWaitMs) || maxWaitMs < 1 ||
      !Number.isSafeInteger(pollMs) || pollMs < 1 ||
      !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1) {
    throw new Error("GITHUB_CI_WAIT_CONFIGURATION_INVALID");
  }

  const endpoint = `https://api.github.com/repos/${REPOSITORY}/commits/${sha}/check-runs?per_page=100`;
  const deadline = now() + maxWaitMs;
  let lastState = "";

  while (now() <= deadline) {
    try {
      const response = await fetcher(endpoint, {
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "nyaninja-workers-build"
        },
        // Never let a stalled outbound request pin a Cloudflare build until the outer timeout.
        signal: AbortSignal.timeout(requestTimeoutMs)
      });

      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500 ||
          (response.status === 403 && response.headers?.get?.("x-ratelimit-remaining") === "0");
        if (!retryable) throw new Error("GITHUB_CI_API_HTTP_" + response.status);
        lastState = "GitHub API temporarily unavailable (" + response.status + ")";
      } else {
        const body = await response.json();
        if (!Array.isArray(body?.check_runs)) throw new Error("GITHUB_CI_CHECK_RUNS_INVALID");
        // Keep one latest attempt per check-suite + job name. Different workflows can legitimately
        // expose the same job name (for example two independent `verify` jobs); never collapse them.
        const bySuiteAndName = new Map();
        for (const run of body.check_runs
          .filter(item => item?.app?.slug === "github-actions" && typeof item.name === "string")
          .sort((a, b) => Number(b.id) - Number(a.id))) {
          const suiteId = run.check_suite?.id ?? run.id;
          const identity = String(suiteId) + ":" + run.name;
          if (!bySuiteAndName.has(identity)) bySuiteAndName.set(identity, run);
        }
        const checks = [...bySuiteAndName.values()];
        const verifyChecks = checks.filter(run => run.name === CHECK_NAME);
        const check = verifyChecks[0] ?? null;
        const failed = checks.find(run => run.status === "completed" &&
          run.conclusion !== "success" && !(run.name !== CHECK_NAME && run.conclusion === "skipped"));
        if (failed) {
          throw new Error("GITHUB_CI_NOT_GREEN:" + failed.name + ":" + String(failed.conclusion ?? "unknown"));
        }
        const requiredPassed = verifyChecks.length > 0 && verifyChecks.every(run =>
          run.status === "completed" && run.conclusion === "success");
        const allTriggeredChecksPassed = checks.every(run =>
          run.status === "completed" && (run.conclusion === "success" || (run.name !== CHECK_NAME && run.conclusion === "skipped")));
        if (requiredPassed && allTriggeredChecksPassed) {
          const ids = checks.map(run => run.id).join(",");
          log(`GitHub Actions ${verifyChecks.length} required verify check(s) and ${checks.length - verifyChecks.length} other triggered check(s) passed for ${sha.slice(0, 7)} (checks ${ids}).`);
          return { sha, checkRunId: check.id, checkRunIds: checks.map(run => run.id), conclusion: "success" };
        }
        const pending = [
          ...(verifyChecks.length
            ? verifyChecks.filter(run => run.status !== "completed" || run.conclusion !== "success")
              .map(run => "GitHub Actions verify #" + run.id + " is " + String(run.status) + (run.conclusion ? "/" + run.conclusion : ""))
            : ["waiting for GitHub Actions verify to appear"]),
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
    await sleep(Math.min(pollMs, remaining));
  }

  throw new Error("GITHUB_CI_WAIT_TIMEOUT:" + lastState);
}

async function main() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA;
  await waitForGitHubCheck({ sha });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("[ci-gate] " + String(error?.message ?? error));
    process.exitCode = 1;
  });
}
