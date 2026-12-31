/**
 * Restore a confirmed game regression through the existing workspace revision
 * history. This does not add a snapshot store: it replays recorded revisions
 * and restores files with restoreWorkspaceFile.
 */
import { createHash } from 'node:crypto';
import { standaloneArtifactBundle } from '../build/ninja-build-plan.mjs';

const DIGEST = /^[a-f0-9]{64}$/;

function fileSetDigest(files) {
  return createHash('sha256').update(JSON.stringify(
    [...files].map(file => [file.path, file.sha256]).sort((left, right) => left[0].localeCompare(right[0]))
  )).digest('hex');
}

export function confirmedGameRegression(quality) {
  return Boolean(
    quality &&
    quality.recommendation === 'retain_baseline' &&
    quality.comparisonStatus === 'candidate_regressed' &&
    Array.isArray(quality.regressions) && quality.regressions.length > 0 &&
    ['comparable', 'not_applicable'].includes(quality.assetComparison?.status) &&
    DIGEST.test(quality.baselineDigest ?? '') &&
    DIGEST.test(quality.artifactDigest ?? '') &&
    quality.artifactDigest !== quality.baselineDigest &&
    Number.isSafeInteger(quality.baselineRevision) && quality.baselineRevision >= 0
  );
}

export async function workspaceFilesAtRevision(coordinator, revision) {
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  if (typeof coordinator?.listWorkspaceRevisions !== 'function') return null;
  const events = await coordinator.listWorkspaceRevisions({ limit: 500 });
  if (!Array.isArray(events)) return null;
  if (events.length === 500 && events[0]?.seq > 1) return null;
  const files = new Map();
  for (const event of events) {
    if (!Number.isSafeInteger(event?.seq) || event.seq > revision) continue;
    if (typeof event.path !== 'string' || !event.path) return null;
    if (event.sha256 == null || event.type === 'file.deleted') {
      files.delete(event.path);
      continue;
    }
    if (!DIGEST.test(event.sha256) || !Number.isSafeInteger(event.version) || event.version < 1) return null;
    files.set(event.path, { path: event.path, sha256: event.sha256, version: event.version });
  }
  return [...files.values()].sort((left, right) => left.path.localeCompare(right.path));
}

async function currentFiles(coordinator) {
  const snapshot = await coordinator.getWorkspaceSnapshot();
  return Array.isArray(snapshot?.files) ? snapshot.files : [];
}

async function restoreBaselineFiles({ coordinator, target, fence }) {
  const current = await currentFiles(coordinator);
  const wanted = new Map(target.map(file => [file.path, file]));
  for (const file of current) {
    if (wanted.has(file.path)) continue;
    await coordinator.deleteWorkspaceFile({
      path: file.path, expectedSha256: file.sha256, missionRunFence: fence
    });
  }
  for (const file of target) {
    const live = (await currentFiles(coordinator)).find(row => row.path === file.path) ?? null;
    if (live?.sha256 === file.sha256) continue;
    await coordinator.restoreWorkspaceFile({
      path: file.path,
      version: file.version,
      expectedSha256: live?.sha256 ?? null,
      missionRunFence: fence
    });
  }
}

function mappedOutputsMatch(expected, artifactFiles) {
  if (!Array.isArray(expected) || !Array.isArray(artifactFiles) || expected.length !== artifactFiles.length) return false;
  const actual = new Map();
  for (const row of artifactFiles) {
    if (typeof row?.path !== 'string' || !DIGEST.test(row?.sha256 ?? '') || actual.has(row.path)) return false;
    actual.set(row.path, row.sha256);
  }
  return expected.every(file => actual.get(file.path) === file.sha256);
}

async function expectedStandaloneOutputs(coordinator, binaryAssets) {
  if (typeof coordinator?.getWorkspaceReferenceSnapshot !== 'function') return null;
  const snapshot = await coordinator.getWorkspaceReferenceSnapshot();
  if (!Array.isArray(snapshot?.files)) return null;
  const bundle = standaloneArtifactBundle({ files: snapshot.files, binaryAssets });
  return bundle.files.map(file => ({ path: file.path, sha256: file.sha256 }));
}

function claimsMatch(baselineClaims, candidateClaims) {
  if (!Array.isArray(baselineClaims) || !Array.isArray(candidateClaims)) return false;
  if (baselineClaims.length !== candidateClaims.length) return false;
  const next = new Map(candidateClaims.map(row => [row.id, row.status]));
  return baselineClaims.every(row => next.get(row.id) === row.status);
}

async function recordReceipt(journal, status, output) {
  if (typeof journal?.append !== 'function') return null;
  return journal.append({
    kind: 'tool',
    name: 'game_regression_rollback',
    status,
    input: {
      baselineDigest: output.baselineDigest ?? null,
      baselineRevision: output.baselineRevision ?? null,
      candidateDigest: output.candidateDigest ?? null
    },
    output
  });
}

/**
 * Roll back only a confirmed, comparable regression. Unknown and not_run stay
 * unrestored. A restored digest that does not match the baseline fails closed.
 */
export async function rollbackConfirmedGameRegression({
  quality, coordinator, journal, fence = null, baselineClaims = null, retest, loadBinaryAssets = null
} = {}) {
  if (!confirmedGameRegression(quality)) {
    return Object.freeze({
      status: 'not_run',
      reason: 'REGRESSION_NOT_CONFIRMED',
      restored: false
    });
  }
  const baselineDigest = quality.baselineDigest;
  const baselineRevision = quality.baselineRevision;
  const candidateDigest = quality.artifactDigest;
  const fail = async (reason, extra = {}) => {
    const output = {
      status: 'failed', reason, restored: extra.restored === true,
      baselineDigest, baselineRevision, candidateDigest, ...extra
    };
    await recordReceipt(journal, 'failed', output);
    return Object.freeze(output);
  };

  const target = await workspaceFilesAtRevision(coordinator, baselineRevision);
  if (!target) return fail('BASELINE_REVISION_UNAVAILABLE');
  const expectedDigest = fileSetDigest(target);
  try {
    await restoreBaselineFiles({ coordinator, target, fence });
  } catch (error) {
    return fail(/^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
      ? String(error.message) : 'BASELINE_RESTORE_FAILED');
  }
  const restored = await currentFiles(coordinator);
  const restoredDigest = fileSetDigest(restored);
  if (restoredDigest !== expectedDigest) {
    return fail('RESTORED_DIGEST_MISMATCH', { restored: true, restoredDigest, expectedDigest });
  }
  if (typeof retest !== 'function') return fail('ROLLBACK_RETEST_UNAVAILABLE', { restored: true, restoredDigest });

  let rebuilt = null;
  try { rebuilt = await retest(); }
  catch { return fail('ROLLBACK_RETEST_FAILED', { restored: true, restoredDigest }); }
  const artifactDigest = rebuilt?.artifactManifest?.artifactDigest ?? rebuilt?.artifactDigest ?? null;
  const restoredSnapshot = await coordinator.getWorkspaceSnapshot();
  const restoredRevision = restoredSnapshot?.revision;
  if (!Number.isSafeInteger(restoredRevision) ||
      rebuilt?.workspaceRevision !== restoredRevision ||
      rebuilt?.artifactManifest?.workspaceRevision !== restoredRevision) {
    return fail('RESTORED_REVISION_MISMATCH', {
      restored: true, restoredDigest, artifactDigest, restoredRevision: restoredRevision ?? null
    });
  }
  if (rebuilt?.mode != null && rebuilt.mode !== 'standalone_html') {
    return fail('RESTORED_ARTIFACT_MAPPING_UNAVAILABLE', { restored: true, restoredDigest, artifactDigest });
  }
  let binaryAssets = [];
  if (typeof loadBinaryAssets === 'function') {
    try {
      const reference = typeof coordinator.getWorkspaceReferenceSnapshot === 'function'
        ? await coordinator.getWorkspaceReferenceSnapshot() : restoredSnapshot;
      binaryAssets = await loadBinaryAssets(reference);
    }
    catch { return fail('RESTORED_BINARY_ASSETS_UNAVAILABLE', { restored: true, restoredDigest, artifactDigest }); }
    if (!Array.isArray(binaryAssets)) {
      return fail('RESTORED_BINARY_ASSETS_UNAVAILABLE', { restored: true, restoredDigest, artifactDigest });
    }
  }
  let expectedOutputs = null;
  try { expectedOutputs = await expectedStandaloneOutputs(coordinator, binaryAssets); }
  catch { expectedOutputs = null; }
  const artifactFiles = Array.isArray(rebuilt?.artifactManifest?.files) ? rebuilt.artifactManifest.files : [];
  if (!DIGEST.test(artifactDigest ?? '') || !mappedOutputsMatch(expectedOutputs, artifactFiles)) {
    return fail('RESTORED_ARTIFACT_FILES_MISMATCH', {
      restored: true, restoredDigest, artifactDigest
    });
  }
  const claims = rebuilt?.claimLedger?.claims ?? rebuilt?.claims ?? null;
  if (rebuilt?.claimLedger?.artifactDigest !== artifactDigest) {
    return fail('RESTORED_PLAYTEST_UNBOUND', { restored: true, restoredDigest, artifactDigest });
  }
  if (baselineClaims && !claimsMatch(baselineClaims, claims)) {
    return fail('RESTORED_PLAYTEST_MISMATCH', { restored: true, restoredDigest, artifactDigest });
  }
  const output = {
    status: 'verified',
    reason: null,
    restored: true,
    baselineDigest,
    baselineRevision,
    candidateDigest,
    restoredDigest,
    artifactDigest,
    playtestVerified: true
  };
  const receipt = await recordReceipt(journal, 'ok', output);
  return Object.freeze({ ...output, receiptId: receipt?.id ?? null });
}
