import { isUserProjectWorkspacePath } from "../policy/project-workspace-paths.mjs";

export const REPOSITORY_WORKSPACE_LIMITS = Object.freeze({
  files: 300,
  totalBytes: 4 * 1024 * 1024,
  fileBytes: 256 * 1024
});

function validSize(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Check whether a pinned GitHub manifest can be represented by the current
 * Linux project-workspace importer without dropping files or exceeding its
 * actual limits. This is preflight only; it does not fetch or materialize data.
 */
export function assessRepositoryWorkspaceManifest(manifest) {
  const blockers = [];
  if (!manifest || manifest.schema !== "nyaninja/github-repository-manifest/v1" ||
      manifest.provider !== "github" || !Array.isArray(manifest.files)) {
    return { status: "blocked", ready: false, blockers: [{ code: "REPOSITORY_MANIFEST_INVALID" }] };
  }
  if (manifest.complete !== true) blockers.push({ code: "REPOSITORY_MANIFEST_INCOMPLETE" });
  if (manifest.files.length > REPOSITORY_WORKSPACE_LIMITS.files) {
    blockers.push({ code: "WORKSPACE_FILE_COUNT_LIMIT", actual: manifest.files.length, limit: REPOSITORY_WORKSPACE_LIMITS.files });
  }
  let totalBytes = 0;
  const seen = new Set();
  const folded = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string" || !validSize(file.size) ||
        typeof file.sha !== "string" || !/^[a-f0-9]{40,64}$/i.test(file.sha)) {
      blockers.push({ code: "REPOSITORY_FILE_ENTRY_INVALID", path: typeof file?.path === "string" ? file.path.slice(0, 240) : null });
      continue;
    }
    totalBytes += file.size;
    const lower = file.path.toLocaleLowerCase("en-US");
    if (seen.has(file.path) || folded.has(lower)) {
      blockers.push({ code: "REPOSITORY_PATH_COLLISION", path: file.path });
    }
    seen.add(file.path);
    folded.add(lower);
    if (!isUserProjectWorkspacePath(file.path)) {
      blockers.push({ code: "RUNNER_PATH_POLICY_BLOCKED", path: file.path });
    }
    if (file.size > REPOSITORY_WORKSPACE_LIMITS.fileBytes) {
      blockers.push({ code: "WORKSPACE_FILE_SIZE_LIMIT", path: file.path, actual: file.size, limit: REPOSITORY_WORKSPACE_LIMITS.fileBytes });
    }
  }
  if (totalBytes > REPOSITORY_WORKSPACE_LIMITS.totalBytes) {
    blockers.push({ code: "WORKSPACE_TOTAL_SIZE_LIMIT", actual: totalBytes, limit: REPOSITORY_WORKSPACE_LIMITS.totalBytes });
  }
  if (manifest.fileCount !== manifest.files.length) {
    blockers.push({ code: "REPOSITORY_FILE_COUNT_MISMATCH", declared: manifest.fileCount, observed: manifest.files.length });
  }
  const laboratoryEligible = manifest.complete === true &&
    manifest.files.length >= 1 && manifest.files.length <= 20_000;
  return {
    status: blockers.length ? "blocked" : "ready",
    ready: blockers.length === 0,
    fileCount: manifest.files.length,
    totalBytes,
    limits: REPOSITORY_WORKSPACE_LIMITS,
    laboratoryEligible,
    recommendedPath: blockers.length === 0 ? "studio_workspace" : laboratoryEligible ? "laboratory_checkout" : "blocked",
    blockers
  };
}

/** Fail closed rather than silently filtering protected paths from a runner import. */
export function assertWorkspaceSnapshotPaths(files) {
  if (!Array.isArray(files)) throw new Error("WORKSPACE_SNAPSHOT_INVALID");
  const rejected = files.filter(file => !file || typeof file.path !== "string" || !isUserProjectWorkspacePath(file.path));
  if (rejected.length) throw new Error("WORKSPACE_SNAPSHOT_PATH_REJECTED");
  const paths = files.map(file => file.path);
  if (new Set(paths).size !== paths.length ||
      new Set(paths.map(path => path.toLocaleLowerCase("en-US"))).size !== paths.length) {
    throw new Error("WORKSPACE_SNAPSHOT_PATH_COLLISION");
  }
  return files;
}
