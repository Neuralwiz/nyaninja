import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  assessRepositoryWorkspaceManifest,
  assertWorkspaceSnapshotPaths
} from "../src/runner/repository-workspace-preflight.mjs";

const agentManifest = JSON.parse(await readFile(
  new URL("../fixtures/repository-rescue/agent-main-manifest.json", import.meta.url), "utf8"
));

test("the complete pinned Agent repository exposes runner-policy blockers before materialization", () => {
  assert.equal(agentManifest.fileCount, 49);
  assert.equal(agentManifest.totalBytes, 198672);
  const result = assessRepositoryWorkspaceManifest(agentManifest);
  assert.equal(result.status, "blocked");
  assert.equal(result.ready, false);
  assert.equal(result.fileCount, 49);
  assert.equal(result.totalBytes, 198672);
  assert.deepEqual(result.blockers
    .filter(item => item.code === "RUNNER_PATH_POLICY_BLOCKED")
    .map(item => item.path)
    .sort(), [
      ".dev.vars.example",
      ".github/workflows/deploy.yml",
      ".gitignore",
      "wrangler.jsonc"
    ]);
  assert.equal(result.blockers.some(item => item.path === "src/core/security.ts"), false);
});

test("repository workspace preflight accepts a bounded, ordinary source manifest", () => {
  const source = agentManifest.files.find(file => file.path === "src/core/security.ts");
  const result = assessRepositoryWorkspaceManifest({
    ...agentManifest,
    fileCount: 1,
    totalBytes: source.size,
    files: [source]
  });
  assert.equal(result.status, "ready");
  assert.equal(result.ready, true);
  assert.equal(result.recommendedPath, "studio_workspace");
  assert.deepEqual(result.blockers, []);
});

test("a repository larger than the Studio workspace is routed to laboratory checkout", () => {
  const files = Array.from({ length: 1332 }, (_, index) => ({
    path: "src/file-" + index + ".mjs",
    sha: "a".repeat(40),
    size: 12
  }));
  const result = assessRepositoryWorkspaceManifest({
    ...agentManifest,
    complete: true,
    fileCount: files.length,
    files
  });
  assert.equal(result.ready, false);
  assert.equal(result.laboratoryEligible, true);
  assert.equal(result.recommendedPath, "laboratory_checkout");
});

test("runner import rejects a protected file instead of silently omitting it", () => {
  assert.throws(() => assertWorkspaceSnapshotPaths([
    { path: "src/core/security.ts" },
    { path: "wrangler.jsonc" }
  ]), /WORKSPACE_SNAPSHOT_PATH_REJECTED/);
  assert.deepEqual(assertWorkspaceSnapshotPaths([
    { path: "src/core/security.ts" },
    { path: "tests/security.test.ts" }
  ]).map(file => file.path), ["src/core/security.ts", "tests/security.test.ts"]);
});

test("repository workspace preflight detects case-folding collisions", () => {
  const result = assessRepositoryWorkspaceManifest({
    ...agentManifest,
    fileCount: 2,
    totalBytes: 2,
    files: [
      { path: "src/Security.ts", sha: "a".repeat(40), size: 1 },
      { path: "src/security.ts", sha: "b".repeat(40), size: 1 }
    ]
  });
  assert.ok(result.blockers.some(item => item.code === "REPOSITORY_PATH_COLLISION"));
});
