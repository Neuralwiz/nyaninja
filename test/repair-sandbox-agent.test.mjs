import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [agent, config, dockerfile, worker, workerApi, chatRuntime, workerEnvironment, liveSmoke] = await Promise.all([
  readFile(new URL("../src/runner/repair-sandbox-agent.mjs", import.meta.url), "utf8"),
  readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
  readFile(new URL("../container/Dockerfile", import.meta.url), "utf8"),
  readFile(new URL("../src/runner/worker.mjs", import.meta.url), "utf8"),
  readFile(new URL("../src/runner/worker-api.mjs", import.meta.url), "utf8"),
  readFile(new URL("../src/runner/chat-runtime.mjs", import.meta.url), "utf8"),
  readFile(new URL("../src/runner/worker-environment.mjs", import.meta.url), "utf8"),
  readFile(new URL("../scripts/smoke-live-execution.mjs", import.meta.url), "utf8")
]);

test("repair sandbox is a separate Cloudflare container with public egress disabled", () => {
  assert.match(config, /"name":\s*"NYANINJA_REPAIR_SANDBOX"[\s\S]*?"class_name":\s*"NyaNinjaRepairSandbox"/);
  assert.match(config, /"class_name":\s*"NyaNinjaRepairSandbox"[\s\S]*?"image":\s*"registry\.cloudflare\.com\/[a-f0-9]{32}\/nyaninja-repair-control-nyaninjaexecutionagent-base@sha256:[a-f0-9]{64}"/);
  assert.match(config, /"tag":\s*"v3"[\s\S]*?"NyaNinjaRepairSandbox"/);
  assert.match(agent, /enableInternet:\s*false/);
  assert.doesNotMatch(agent, /enableInternet:\s*true/);
  assert.match(agent, /NETWORK_POLICY_KEY/);
  assert.match(agent, /RUNNING_POLICY_UNVERIFIED/);
  assert.match(worker, /export \{ NyaNinjaRepairSandbox \}/);
});

test("repair sandbox boundary probe requires host isolation, read-only workspace and blocked network", () => {
  assert.match(agent, /--unshare-user/);
  assert.match(agent, /--unshare-net/);
  assert.match(agent, /--ro-bind", "\/workspace", "\/workspace"/);
  assert.match(agent, /hostHidden === true/);
  assert.match(agent, /workspaceReadOnly === true/);
  assert.match(agent, /networkBlocked === true/);
  assert.match(agent, /probeIsolation\(\)/);
  assert.match(agent, /async evaluateCandidate\(/);
  assert.match(agent, /async evaluateLaboratoryCandidate\(/);
  assert.match(agent, /async evaluateRevisionCandidate\(/);
  assert.match(agent, /REVISION_TREE_SCRIPT/);
  assert.match(agent, /receipt\?\.treeDigest === cached\.treeDigest/);
  assert.match(agent, /constructor workspace is not authoritative|Constructor workspace is not authoritative|evaluateRevisionCandidate/);
  assert.doesNotMatch(agent, /enableInternet:\s*true/);
  assert.match(agent, /async probeCandidateExecution\(/);
  assert.match(agent, /LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS/);
  assert.match(agent, /--unshare-net/);
  assert.match(agent, /--ro-bind", workspaceRoot, "\/workspace"/);
  assert.match(agent, /--cpu=10/);
  assert.match(agent, /--nproc=64/);
  assert.match(agent, /REPAIR_SANDBOX_BASELINE_DIGEST_MISMATCH/);
  assert.match(agent, /REPAIR_SANDBOX_CANDIDATE_MANIFEST_MISMATCH/);
  assert.match(agent, /CANDIDATE_RUNNER_SOURCE/);
  assert.doesNotMatch(agent, /async evaluateCandidate\(\{[^}]*command/);
});

test("container image includes Bubblewrap for the isolated namespace probe", () => {
  assert.match(dockerfile, /bubblewrap/);
});

test("owner-authenticated production probe exercises the real isolated Durable Object", () => {
  assert.match(workerEnvironment, /NYANINJA_REPAIR_SANDBOX: env\.NYANINJA_REPAIR_SANDBOX/);
  assert.match(workerApi, /authorizeProjectPreview\(request, projectId, env\)/);
  assert.match(workerApi, /sandbox\.probeIsolation\(\)/);
  assert.match(workerApi, /sandbox\.probeCandidateExecution\(\)/);
  assert.match(workerApi, /sandbox\.probePythonEvaluation\(\)/);
  assert.match(agent, /async probePythonEvaluation\(/);
  assert.match(agent, /ALGORITHM_PYTHON_RUNNER/);
  assert.match(workerApi, /getByName\(projectId\)/);
  assert.match(workerApi, /sandbox\.probeIsolation\(\)/);
  assert.match(chatRuntime, /attachRepairSandboxEvidence\(rawRepairContext, env, requestedProjectId\)/);
  assert.match(chatRuntime, /sandboxBoundaryStatus: repairContext\.sandboxBoundary\?\.status/);
  assert.match(liveSmoke, /\/repair-sandbox\/probe/);
  assert.match(liveSmoke, /sandboxProbe\?\.sandbox\?\.status !== "verified"/);
});
