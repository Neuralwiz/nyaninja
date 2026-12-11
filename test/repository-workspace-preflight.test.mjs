import test from "node:test";
import assert from "node:assert/strict";
import {
  assessRepositoryWorkspaceManifest,
  assertWorkspaceSnapshotPaths
} from "../src/runner/repository-workspace-preflight.mjs";

const agentManifest = {
  schema: "nyaninja/github-repository-manifest/v1",
  provider: "github",
  repository: "Neuralwiz/agent",
  requestedRef: "main",
  resolvedCommitSha: "9939f5eb30fb2f0834cd491761393246f257abbb",
  upstreamTreeSha: "499132f4015adbb7b360267b04365278696f447d",
  complete: true,
  fileCount: 5,
  totalBytes: 11145,
  files: [
    { path: ".dev.vars.example", sha: "38af865812ecc09b9d1837e08ae5e02213760014", size: 79 },
    { path: ".github/workflows/deploy.yml", sha: "0f23ffb143715ce1b8002df4ab35a13a21da0116", size: 1468 },
    { path: ".gitignore", sha: "4a3c1d5a1811e66a4e7b5287f6030937f282d480", size: 130 },
    { path: "src/core/security.ts", sha: "28d2d7850a966fdf58542faa7b3da8d43f4c6630", size: 8410 },
    { path: "wrangler.jsonc", sha: "9ffd8588d8668e1f437fa150d6ae8562f4219896", size: 1058 }
  ]
};

test("Agent's pinned repository exposes files the current Linux workspace importer cannot materialize", () => {
  const result = assessRepositoryWorkspaceManifest(agentManifest);
  assert.equal(result.status, "blocked");
  assert.equal(result.ready, false);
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
  const result = assessRepositoryWorkspaceManifest({
    ...agentManifest,
    fileCount: 1,
    totalBytes: 8410,
    files: [agentManifest.files.find(file => file.path === "src/core/security.ts")]
  });
  assert.equal(result.status, "ready");
  assert.equal(result.ready, true);
  assert.deepEqual(result.blockers, []);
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
