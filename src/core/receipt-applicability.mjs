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

export function receiptSceneDigest(entry) {
  const value = entry?.sceneDigest ?? entry?.output?.sceneDigest ?? entry?.output?.scene?.digest ??
    entry?.input?.sceneDigest;
  return SHA256.test(value ?? '') ? value : null;
}

const IDENTITY_READERS = Object.freeze({
  workspaceRevision: receiptWorkspaceRevision,
  repository: receiptRepository,
  commitSha: receiptCommitSha,
  environmentDigest: receiptEnvironmentDigest,
  sceneDigest: receiptSceneDigest,
  capabilityVersion: receiptCapabilityVersion
});

function currentIdentity(context, key) {
  if (key === 'commitSha') {
    const value = context?.commitSha ?? context?.sourceCommitSha;
    return typeof value === 'string' && COMMIT.test(value) ? value.toLowerCase() : null;
  }
  if (key === 'workspaceRevision') {
    return Number.isSafeInteger(context?.workspaceRevision) ? context.workspaceRevision : null;
  }
  const value = context?.[key];
  if (key === 'environmentDigest' || key === 'sceneDigest') return SHA256.test(value ?? '') ? value : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Compare the identities a conclusion actually depends on.
 * same: every required identity is present on both sides and matches.
 * changed: both sides present and at least one differs.
 * unknown: a required identity is missing. Unknown is never treated as same.
 */
export function compareEvidenceIdentity(entry, context = {}, { require = [] } = {}) {
  const required = Array.isArray(require) ? require.filter(key => IDENTITY_READERS[key]) : [];
  if (!required.length) {
    const applicable = receiptAppliesToCurrentContext(entry, context);
    return Object.freeze({
      state: applicable ? 'same' : 'changed',
      applicable,
      missing: Object.freeze([]),
      mismatched: Object.freeze([])
    });
  }
  const missing = [];
  const mismatched = [];
  for (const key of required) {
    const recorded = IDENTITY_READERS[key](entry);
    const current = currentIdentity(context, key);
    if (recorded == null || current == null) missing.push(key);
    else if (recorded !== current) mismatched.push(key);
  }
  if (mismatched.length) {
    return Object.freeze({
      state: 'changed', applicable: false,
      missing: Object.freeze(missing), mismatched: Object.freeze(mismatched)
    });
  }
  if (missing.length) {
    return Object.freeze({
      state: 'unknown', applicable: false,
      missing: Object.freeze(missing), mismatched: Object.freeze([])
    });
  }
  return Object.freeze({
    state: 'same', applicable: true,
    missing: Object.freeze([]), mismatched: Object.freeze([])
  });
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
  environmentDigest = null,
  sceneDigest = null
} = {}, { require = null } = {}) {
  if (Array.isArray(require) && require.length) {
    return compareEvidenceIdentity(entry, {
      workspaceRevision, repository, commitSha, environmentDigest, sceneDigest
    }, { require }).applicable === true;
  }
  const recordedRevision = receiptWorkspaceRevision(entry);
  if (workspaceRevision != null) {
    if (recordedRevision == null || recordedRevision !== workspaceRevision) return false;
  }
  const recordedRepository = receiptRepository(entry);
  if (typeof repository === 'string' && repository) {
    if (recordedRepository == null || recordedRepository !== repository) return false;
  }
  const recordedCommit = receiptCommitSha(entry);
  if (typeof commitSha === 'string' && COMMIT.test(commitSha)) {
    if (recordedCommit == null || recordedCommit !== commitSha.toLowerCase()) return false;
  }
  const recordedEnvironment = receiptEnvironmentDigest(entry);
  if (SHA256.test(environmentDigest ?? '')) {
    if (recordedEnvironment == null || recordedEnvironment !== environmentDigest) return false;
  }
  const recordedScene = receiptSceneDigest(entry);
  if (SHA256.test(sceneDigest ?? '')) {
    if (recordedScene == null || recordedScene !== sceneDigest) return false;
  }
  return true;
}
