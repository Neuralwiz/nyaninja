import { execFileSync } from "node:child_process";

const endpoint = process.env.NYANINJA_HEALTH_URL || "https://nyaninja.cryptchat.chat/health";
const expected = new URL("https://nyaninja.cryptchat.chat/health");
const target = new URL(endpoint);
if (target.origin !== expected.origin || target.pathname !== expected.pathname) {
  throw new Error("PRODUCTION_HEALTH_URL_NOT_ALLOWED");
}

const deployablePaths = [
  "wrangler.jsonc", "package.json", "package-lock.json",
  "src", "demo/studio", "container"
];
const expectedCommit = execFileSync("git", [
  "log", "-1", "--format=%H", "HEAD", "--", ...deployablePaths
], { encoding: "utf8" }).trim();
if (!/^[a-f0-9]{40}$/.test(expectedCommit)) {
  throw new Error("DEPLOYABLE_COMMIT_NOT_FOUND_IN_CHECKOUT_HISTORY");
}
const commitSeconds = Number(execFileSync("git", [
  "log", "-1", "--format=%ct", "HEAD", "--", ...deployablePaths
], { encoding: "utf8" }).trim());
if (!Number.isFinite(commitSeconds) || commitSeconds <= 0) throw new Error("EXPECTED_COMMIT_TIME_INVALID");
const expectedCommitTime = commitSeconds * 1000;

const maxAttempts = Number.parseInt(process.env.NYANINJA_HEALTH_ATTEMPTS ?? "90", 10);
if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 360) throw new Error("HEALTH_ATTEMPTS_INVALID");

let lastFailure = "no response";
for (let attempt = 1; attempt <= maxAttempts; attempt++) {
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
    const body = await response.json().catch(() => null);
    const deployedAt = Date.parse(body?.version?.timestamp ?? "");
    const versionId = body?.version?.id;
    if (response.ok && body?.ok === true && body?.service === "nyaninja-repair-control" &&
        typeof versionId === "string" && versionId.length > 10 &&
        body.version.tag === expectedCommit &&
        Number.isFinite(deployedAt) && deployedAt >= expectedCommitTime) {
      console.log(JSON.stringify({
        status: "passed",
        endpoint: target.href,
        httpStatus: response.status,
        service: body.service,
        versionId,
        versionTag: body.version.tag,
        expectedCommit,
        versionTimestamp: body.version.timestamp,
        expectedCommitTime: new Date(expectedCommitTime).toISOString(),
        attempts: attempt
      }));
      process.exit(0);
    }
    lastFailure = "health/version tag did not match deployable commit " + expectedCommit.slice(0, 12) +
      " (HTTP " + response.status + ", observed " + String(body?.version?.tag ?? "no-tag").slice(0, 12) + ")";
  } catch (error) {
    lastFailure = String(error?.message ?? error).slice(0, 180);
  }
  if (attempt < maxAttempts) await new Promise(resolve => setTimeout(resolve, 5_000));
}
throw new Error("PRODUCTION_VERSION_SMOKE_FAILED: " + lastFailure);
