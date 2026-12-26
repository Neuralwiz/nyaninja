/**
 * Read execution identity from a historical receipt without substituting the
 * current run, revision, repository or environment. Missing identity stays
 * missing. A receipt field that is absent cannot be filled from the live run.
 */
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;

export function receiptWorkspaceRevision(entry) {
  if (Number.isSafeInteger(entry?.workspaceRevision)) return entry.workspaceRevision;
  if (Number.isSafeInteger(entry?.output?.workspaceRevision)) return entry.output.workspaceRevision;
  if (Number.isSafeInteger(entry?.input?.workspaceRevision)) return entry.input.workspaceRevision;
  return null;
}

export function receiptRepository(entry) {
  const value = entry?.repository ?? entry?.output?.repository ?? entry?.input?.repository;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function receiptCommitSha(entry) {
  const value = entry?.commitSha ?? entry?.sourceCommitSha ??
    entry?.output?.commitSha ?? entry?.output?.sourceCommitSha ??
    entry?.input?.commitSha ?? entry?.input?.sourceCommitSha;
  return typeof value === 'string' && COMMIT.test(value) ? value.toLowerCase() : null;
}

export function receiptEnvironmentDigest(entry) {
  const value = entry?.environmentDigest ?? entry?.output?.environmentDigest ?? entry?.input?.environmentDigest;
  return SHA256.test(value ?? '') ? value : null;
}

export function receiptCapabilityVersion(entry) {
  const value = entry?.capabilityVersion ?? entry?.output?.capabilityVersion ?? entry?.input?.capabilityVersion;
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 64) : null;
}

export function receiptArgumentFingerprint(entry) {
  const value = entry?.argumentFingerprint ?? entry?.output?.argumentFingerprint ?? entry?.input?.argumentFingerprint;
  return SHA256.test(value ?? '') ? value : null;
}

/**
 * Current decisions may use a receipt only when required identity is present
 * on the receipt and matches. Absent optional receipt fields stay absent; they
 * are not rewritten from the live context. A missing workspace revision is
 * insufficient when the current revision is known.
 */
export function receiptAppliesToCurrentContext(entry, {
  workspaceRevision = null,
  repository = null,
  commitSha = null,
  environmentDigest = null
} = {}) {
  const recordedRevision = receiptWorkspaceRevision(entry);
  if (workspaceRevision != null) {
    if (recordedRevision == null || recordedRevision !== workspaceRevision) return false;
  }
  const recordedRepository = receiptRepository(entry);
  if (recordedRepository != null && typeof repository === 'string' && repository &&
      recordedRepository !== repository) {
    return false;
  }
  const recordedCommit = receiptCommitSha(entry);
  if (recordedCommit != null && typeof commitSha === 'string' && COMMIT.test(commitSha) &&
      recordedCommit !== commitSha.toLowerCase()) {
    return false;
  }
  const recordedEnvironment = receiptEnvironmentDigest(entry);
  if (recordedEnvironment != null && SHA256.test(environmentDigest ?? '') &&
      recordedEnvironment !== environmentDigest) {
    return false;
  }
  return true;
}
