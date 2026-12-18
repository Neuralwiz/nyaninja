import { isGameWorkIntent } from '../core/game-requirement-contract.mjs';
import { compactLedger } from '../core/game-claim-ledger.mjs';
import { isExplorationOnlyEvidence } from '../adapters/game/artifact-exploration.mjs';
import { workspaceEditsChangedPaths } from '../tools/workspace-apply-edits.mjs';

/**
 * Projects the latest build and its matching verification receipts into a conservative
 * project outcome. This is a pure projection: it does not authorize or execute work.
 */
export function summarizeProjectOutcome(receipts, goal = '') {
  const rows = Array.isArray(receipts) ? receipts : [];
  const gameRequired = isGameWorkIntent(String(goal));
  const buildIndexes = rows.map((receipt,index) => receipt?.kind === 'tool' && receipt.name === 'project_build' ? index : -1).filter(index => index >= 0);
  if (!buildIndexes.length) return {
    status: gameRequired ? 'not_run' : 'not_applicable',
    reason: gameRequired ? 'PROJECT_BUILD_NOT_RUN' : null,
    gameRequired,
    gameplayStatus: 'not_run'
  };
  // Only the newest build attempt is authoritative. Falling back to an older
  // successful artifact after a newer failed build can expose stale code as READY.
  // A call refused by the attempt limit never built anything, so the newest real attempt stays
  // authoritative (a failed attempt still invalidates); later edits are caught as changedAfterBuild.
  const realBuilds = buildIndexes.filter(index => !(rows[index].status === 'ok' && rows[index].output?.mode === 'blocked' &&
    rows[index].output?.reason === 'PROJECT_BUILD_ATTEMPT_LIMIT'));
  const buildIndex = realBuilds.length ? realBuilds[realBuilds.length - 1] : buildIndexes[buildIndexes.length - 1];
  const buildReceipt = rows[buildIndex];
  if (buildReceipt.status !== 'ok' || buildReceipt.output?.schema !== 'nyaninja/project-build-result/v1') {
    return {
      gameRequired, status:'incomplete', reason:'LATEST_PROJECT_BUILD_UNAVAILABLE',
      buildStatus:'unknown', artifactStatus:'not_captured', browserStatus:'not_run',
      assetAuditStatus:'not_run', artifactDigest:null, gameplayStatus:'not_run'
    };
  }
  const build = buildReceipt.output;
  const artifactDigest = build.artifactManifest?.artifactDigest ?? null;
  const base = {
    gameRequired,
    buildStatus: build.status ?? 'unknown',
    artifactStatus: build.artifactStatus ?? 'not_captured',
    browserStatus: build.browserStatus ?? 'not_run',
    assetAuditStatus: build.assetAudit?.status ?? 'not_run',
    artifactDigest,
    artifactPreviewUrl: build.artifactPreview?.status === 'available' && typeof build.artifactPreview.url === 'string'
      ? build.artifactPreview.url.slice(0, 2048) : null
  };
  if (build.status === 'failed') {
    return { ...base, status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.assetAudit?.status === 'failed') {
    return { ...base, status: 'failed', reason: 'PROJECT_ASSET_DELIVERY_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.browserStatus === 'failed') {
    return { ...base, status: 'incomplete', reason: 'PROJECT_PREVIEW_DELIVERY_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.status !== 'commands_passed' || build.workspaceIntegrityStatus !== 'verified' ||
      build.artifactStatus !== 'captured' || build.artifactPreview?.status !== 'available' ||
      build.browserStatus !== 'inspected' ||
      !['verified', 'not_applicable'].includes(build.assetAudit?.status)) {
    return { ...base, status: 'incomplete', reason: 'PROJECT_DELIVERY_EVIDENCE_INCOMPLETE', gameplayStatus: 'not_run' };
  }
  const changedAfterBuild = rows.slice(buildIndex + 1).some(receipt => {
    if (receipt?.status !== 'ok') return false;
    if (['workspace_write_file','workspace_append_file','workspace_restore_file','workspace_delete_file','game_install_runtime_kit','game_install_moments','slot_design_math','web_scaffold_app',
      'game_asset_generate','game_asset_generate_set','game_asset_edit','game_asset_upload','project_asset_upload','project_visual_asset_generate'].includes(receipt.name)) {
      return true;
    }
    if (workspaceEditsChangedPaths(receipt).length) return true;
    if (receipt.name === 'terminal_exec') {
      const sync = receipt.output?.workspaceSync;
      return Boolean(sync && ((Array.isArray(sync.saved) && sync.saved.length) ||
        (Array.isArray(sync.deleted) && sync.deleted.length)));
    }
    return false;
  });
  const rawClaimLedger = build.claimLedger;
  const ledgerRows = rawClaimLedger?.claims;
  const ledgerSummary = rawClaimLedger?.summary;
  const ledgerStatuses = new Set(['proven', 'failed', 'not_implemented', 'not_run']);
  const ledgerCounts = Array.isArray(ledgerRows) ? {
    total: ledgerRows.length,
    proven: ledgerRows.filter(row => row?.status === 'proven').length,
    failed: ledgerRows.filter(row => row?.status === 'failed').length,
    notImplemented: ledgerRows.filter(row => row?.status === 'not_implemented').length,
    notRun: ledgerRows.filter(row => row?.status === 'not_run').length
  } : null;
  const ledgerShapeValid = rawClaimLedger && Array.isArray(ledgerRows) && ledgerRows.length <= 64 &&
    ledgerRows.every(row => row && typeof row === 'object' && !Array.isArray(row) &&
      typeof row.id === 'string' && /^[a-z0-9:_-]{1,80}$/i.test(row.id) &&
      typeof row.label === 'string' && row.label.length <= 240 &&
      ledgerStatuses.has(row.status) &&
      (row.frames == null || (Array.isArray(row.frames) && row.frames.length <= 14 &&
        row.frames.every(frame => frame && typeof frame === 'object' && !Array.isArray(frame) &&
          typeof frame.label === 'string' && frame.label.length <= 48)))) &&
    ledgerSummary && typeof ledgerSummary === 'object' && !Array.isArray(ledgerSummary) &&
    ledgerCounts && Object.entries(ledgerCounts).every(([key, value]) =>
      Number.isSafeInteger(ledgerSummary[key]) && ledgerSummary[key] === value) &&
    rawClaimLedger.verdict === (ledgerRows.length === 0 ? 'not_applicable'
      : ledgerCounts.notRun === ledgerRows.length ? 'not_run'
      : ledgerCounts.proven === ledgerRows.length ? 'proven'
      : ledgerRows.find(row => row.id === 'game_starts')?.status === 'failed' ? 'unplayable' : 'partial') &&
    typeof rawClaimLedger.contractPresent === 'boolean';
  const ledgerBindingValid = ledgerShapeValid &&
    rawClaimLedger.schema === 'nyaninja/game-claim-ledger/v1' &&
    /^[a-f0-9]{64}$/.test(artifactDigest ?? '') &&
    rawClaimLedger.artifactDigest === artifactDigest;
  // Never compact untrusted/corrupt evidence before checking its envelope. A
  // malformed ledger must become an incomplete outcome, not crash the mission.
  const claimLedger = ledgerBindingValid ? compactLedger(rawClaimLedger) : null;
  // A green ledger is useful only for the exact artifact produced by this build.
  // This is the same artifact-notary principle used by Ninja's game candidate gate,
  // adapted to NyaNinja's signed-artifact and claim-ledger pipeline.
  if (gameRequired && rawClaimLedger && !ledgerBindingValid) {
    return { ...base, artifactPreviewUrl: null, status: 'incomplete',
      reason: 'GAMEPLAY_EVIDENCE_ARTIFACT_MISMATCH', gameplayStatus: 'not_run',
      ...(claimLedger ? { claimLedger, claimLedgerArtifactMismatch: true } : {}),
      claimLedgerArtifactMismatch: true };
  }
  if (changedAfterBuild) {
    return { ...base, artifactPreviewUrl: null, status:'incomplete', reason:'PROJECT_CHANGED_AFTER_BUILD', gameplayStatus:'not_run', ...(claimLedger ? { claimLedger, claimLedgerStale: true } : {}) };
  }
  if (!gameRequired) return { ...base, status: 'passed', reason: null, gameplayStatus: 'not_required' };
  if (claimLedger) {
    const verdict = claimLedger.verdict;
    return { ...base, claimLedger,
      status: verdict === 'proven' ? 'passed' : verdict === 'unplayable' ? 'failed' : 'incomplete',
      reason: verdict === 'proven' ? null : verdict === 'unplayable' ? 'GAME_UNPLAYABLE' : verdict === 'not_run' ? 'GAME_PLAYTEST_NOT_RUN' : 'GAME_CLAIMS_UNPROVEN',
      gameplayStatus: verdict === 'proven' ? 'passed' : verdict === 'unplayable' ? 'failed' : 'partial' };
  }
  const probes = rows.filter(receipt => receipt?.kind === 'tool' && receipt.name === 'gameplay_probe_artifact' &&
    receipt.status === 'ok' && receipt.output?.artifactDigest === artifactDigest &&
    !isExplorationOnlyEvidence(receipt.output));
  const probe = probes[probes.length - 1]?.output ?? null;
  if (probe?.status === 'failed') return { ...base, status: 'failed', reason: 'GAMEPLAY_CONTRACT_FAILED', gameplayStatus: 'failed' };
  if (probe?.status !== 'passed' || probe?.verification !== 'passed') {
    return { ...base, status: 'incomplete', reason: 'GAMEPLAY_VERIFICATION_NOT_PASSED', gameplayStatus: probe?.status ?? 'not_run' };
  }
  return { ...base, status: 'passed', reason: null, gameplayStatus: 'passed' };
}
