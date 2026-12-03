import { execFileSync } from "node:child_process";

const endpoint = process.env.NYANINJA_HEALTH_URL || "https://nyaninja.cryptchat.chat/health";
const expected = new URL("https://nyaninja.cryptchat.chat/health");
const target = new URL(endpoint);
if (target.origin !== expected.origin || target.pathname !== expected.pathname) {
  throw new Error("PRODUCTION_HEALTH_URL_NOT_ALLOWED");
}

const commitSeconds = Number(execFileSync("git", [
  "log", "-1", "--format=%ct", "HEAD", "--",
  "wrangler.jsonc", "package.json", "src", "demo/studio"
], { encoding: "utf8" }).trim());
if (!Number.isFinite(commitSeconds) || commitSeconds <= 0) throw new Error("EXPECTED_COMMIT_TIME_INVALID");
const expectedCommitTime = commitSeconds * 1000;

let lastFailure = "no response";
for (let attempt = 1; attempt <= 30; attempt++) {
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
    const body = await response.json().catch(() => null);
    const deployedAt = Date.parse(body?.version?.timestamp ?? "");
    const versionId = body?.version?.id;
    if (response.ok && body?.ok === true && body?.service === "nyaninja-repair-control" &&
        typeof versionId === "string" && versionId.length > 10 &&
        Number.isFinite(deployedAt) && deployedAt >= expectedCommitTime) {
      console.log(JSON.stringify({
        status: "passed",
        endpoint: target.href,
        httpStatus: response.status,
        service: body.service,
        versionId,
        versionTimestamp: body.version.timestamp,
        expectedCommitTime: new Date(expectedCommitTime).toISOString(),
        attempts: attempt
      }));
      process.exit(0);
    }
    lastFailure = "health/version metadata did not match this main commit (HTTP " + response.status + ")";
  } catch (error) {
    lastFailure = String(error?.message ?? error).slice(0, 180);
  }
  if (attempt < 30) await new Promise(resolve => setTimeout(resolve, 5_000));
}
throw new Error("PRODUCTION_VERSION_SMOKE_FAILED: " + lastFailure);
