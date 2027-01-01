import { isGameWorkIntent } from '../core/game-requirement-contract.mjs';
import { isProductSourceCheckCwd, workspaceCheck } from '../core/engineering-check.mjs';
import { compactLedger } from '../core/game-claim-ledger.mjs';
import { isExplorationOnlyEvidence } from '../adapters/game/artifact-exploration.mjs';

const WRITE_TOOLS = new Set([
  'workspace_write_file', 'workspace_append_file', 'workspace_restore_file', 'workspace_delete_file',
  'game_install_runtime_kit', 'game_install_moments', 'slot_design_math', 'web_scaffold_app',
  // Binary assets live in the project asset store/R2 before they are hydrated into a build.
  // Treat every asset-producing or asset-binding operation as a source mutation so a build
  // made before the operation can never certify the newer project state.
  'game_asset_generate', 'game_asset_generate_set', 'game_asset_edit', 'game_asset_upload',
  'game_asset_process', 'game_asset_generate_procedural_sprite', 'project_asset_delete',
  'project_asset_upload', 'project_visual_asset_generate'
]);

const BUILD_TARGET_PATH = /(?:^|\/)(?:package\.json|index\.html|project\.godot)$/;
const READ_ONLY_CHECKOUT = /^(?:rg|grep|cat|head|tail|wc|stat|file|ls|find|pwd)(?:\s+[A-Za-z0-9_./:=+-]+)*$/;
const TERMINAL_UNSAFE = /[;&|<>`$\\\n\r]/;
const FIND_MUTATION = /(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fprint|fprintf|fls)\b/;

function isReadOnlyCheckoutInspection(input) {
  const command = typeof input?.command === 'string' ? input.command.trim() : '';
  if (!command || TERMINAL_UNSAFE.test(command) || !READ_ONLY_CHECKOUT.test(command)) return false;
  if (command.startsWith('find') && FIND_MUTATION.test(command)) return false;
  return true;
}

export function mutationPaths(receipt) {
  const output = receipt?.output ?? {};
  const paths = new Set();
  const add = item => {
    const path = typeof item === 'string' ? item : item?.path;
    if (typeof path === 'string' && path.length) paths.add(path);
  };
  add(output.path);
  for (const entries of [output.files, output.workspaceSync?.saved, output.workspaceSync?.deleted]) {
    if (Array.isArray(entries)) for (const item of entries) add(item);
  }
  return [...paths];
}

/** npm/HTML/Godot builds are required only when a mutation touched a build target, or paths are unknown. */
export function mutationsNeedProjectBuild(receipts) {
  const mutations = (Array.isArray(receipts) ? receipts : []).filter(projectMutation);
  if (!mutations.length) return false;
  const paths = mutations.flatMap(mutationPaths);
  if (mutations.some(row => mutationPaths(row).length === 0)) return true;
  if (latestProjectBuild(Array.isArray(receipts) ? receipts : []) >= 0) return true;
  return paths.some(path => BUILD_TARGET_PATH.test(path) || /\.(?:tsx|jsx|css|scss|vue|svelte|html)$/i.test(path));
}

export function projectMutation(receipt) {
  if (receipt?.kind !== 'tool') return false;
  // A timed-out write may have reached durable storage. Do not certify the old build.
  if (receipt.status === 'unknown') return WRITE_TOOLS.has(receipt.name) ||
    ['chat_asset_bind', 'workspace_apply_edits', 'workspace_edit_file', 'terminal_exec', 'game_register_requirements',
      'product_source_save_patch'].includes(receipt.name);
  if (receipt.status !== 'ok') return false;
  if (receipt.name === 'chat_asset_bind') return receipt.output?.mutation ?? Boolean(receipt.output?.bind);
  if (receipt.name === 'game_register_requirements') return receipt.output?.status === 'registered';
  if (receipt.name === 'product_source_save_patch') return receipt.output?.status === 'saved';
  const output = receipt.output ?? {};
  if (receipt.name === 'game_asset_generate_set') {
    return output.status === 'created' || Number(output.created) > 0 || ['created', 'restyled'].includes(output.artBible?.action);
  }
  if (receipt.name === 'game_asset_process') {
    return output.status === 'created' || (output.status === 'partial' && Array.isArray(output.created) && output.created.length > 0);
  }
  if (receipt.name === 'game_asset_generate_procedural_sprite') return output.status === 'created';
  if (receipt.name === 'project_asset_delete') return output.status === 'deleted';
  if (WRITE_TOOLS.has(receipt.name)) return output.unchanged !== true;
  if (['workspace_apply_edits', 'workspace_edit_file'].includes(receipt.name)) return output.status === 'applied';
  if (receipt.name === 'terminal_exec') {
    const sync = receipt.output?.workspaceSync;
    if (sync && ((sync.saved?.length ?? 0) || (sync.deleted?.length ?? 0))) return true;
    if (workspaceCheck(receipt.input)) return false;
    const cwd = receipt.output?.session?.cwd ?? receipt.input?.cwd ?? receipt.output?.cwd;
    return typeof cwd === 'string' && (cwd === '/opt/nyaninja-source' || cwd.startsWith('/opt/nyaninja-source/') ||
      isProductSourceCheckCwd(cwd)) &&
      !isReadOnlyCheckoutInspection(receipt.input);
  }
  return false;
}

// Neither a replay nor a refused extra attempt built anything. Every other newer
// attempt supersedes earlier proof, including an exception with no structured result.
export function latestProjectBuild(rows) {
  let refused = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row?.kind !== 'tool' || row.name !== 'project_build') continue;
    if (row.status === 'duplicate' && row.output?.priorStatus === 'completed') {
      if (refused < 0) refused = i;
      continue;
    }
    if (row.status !== 'ok' || row.output?.mode !== 'blocked' ||
        row.output?.reason !== 'PROJECT_BUILD_ATTEMPT_LIMIT') return i;
    if (refused < 0) refused = i;
  }
  return refused;
}

export function boundGameLedger(build) {
  const artifactDigest = build.artifactManifest?.artifactDigest;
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
      typeof row.id === 'string' && /^[a-z0-9:_.-]{1,80}$/i.test(row.id) &&
      typeof row.label === 'string' && row.label.length <= (row.id.startsWith('project:') ? 600 : 240) &&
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
    (rawClaimLedger.verdict !== 'proven' || rawClaimLedger.contractPresent) &&
    rawClaimLedger.schema === 'nyaninja/game-claim-ledger/v1' &&
    /^[a-f0-9]{64}$/.test(artifactDigest ?? '') &&
    rawClaimLedger.artifactDigest === artifactDigest &&
    new Set(ledgerRows.map(row => row.id)).size === ledgerRows.length;
  return ledgerBindingValid ? rawClaimLedger : null;
}

function latestGameplayProbe(rows, buildIndex) {
  return rows.slice(buildIndex + 1).findLast(row => row?.kind === 'tool' &&
    row.name === 'gameplay_probe_artifact' && row.status !== 'duplicate' && !isExplorationOnlyEvidence(row.output));
}

/**
 * Projects the latest build and its matching verification receipts into a conservative
 * project outcome. This is a pure projection: it does not authorize or execute work.
 */
export function summarizeProjectOutcome(receipts, goal = '', { workspaceRevision, assetInventoryDigest } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const buildIndex = latestProjectBuild(rows);
  const buildReceipt = rows[buildIndex];
  const gameRequired = isGameWorkIntent(String(goal)) || Boolean(buildReceipt?.output?.claimLedger ||
    ['ready', 'blocked'].includes(buildReceipt?.output?.genreGate?.status) || rows.some(row => row?.kind === 'tool' && row.name === 'gameplay_probe_artifact'));
  if (buildIndex < 0) return {
    status: gameRequired ? 'not_run' : 'not_applicable',
    reason: gameRequired ? 'PROJECT_BUILD_NOT_RUN' : null,
    gameRequired,
    gameplayStatus: 'not_run'
  };
  if (buildReceipt.status === 'ok' && buildReceipt.output?.schema === 'nyaninja/project-build-result/v1' &&
      buildReceipt.output?.status === 'not_applicable') {
    return {
      status: gameRequired ? 'not_run' : 'not_applicable',
      reason: buildReceipt.output.reason ?? 'NO_BUILD_TARGET',
      gameRequired,
      gameplayStatus: 'not_run'
    };
  }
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
    return { ...base, artifactPreviewUrl: null, status: 'failed', reason: 'PROJECT_BUILD_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.assetAudit?.status === 'failed') {
    return { ...base, artifactPreviewUrl: null, status: 'failed', reason: 'PROJECT_ASSET_DELIVERY_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.browserStatus === 'failed') {
    return { ...base, status: 'incomplete', reason: 'PROJECT_PREVIEW_DELIVERY_FAILED', gameplayStatus: 'not_run' };
  }
  if (build.status !== 'commands_passed' || build.workspaceIntegrityStatus !== 'verified' ||
      build.artifactStatus !== 'captured' || build.artifactPreview?.status !== 'available' ||
      build.browserStatus !== 'inspected' ||
      !['verified', 'not_applicable'].includes(build.assetAudit?.status)) {
    return { ...base, artifactPreviewUrl: null, status: 'incomplete', reason: 'PROJECT_DELIVERY_EVIDENCE_INCOMPLETE', gameplayStatus: 'not_run' };
  }
  const claimLedger = compactLedger(boundGameLedger(build));
  if (gameRequired && build.claimLedger && !claimLedger) {
    return { ...base, artifactPreviewUrl: null, status: 'incomplete',
      reason: 'GAMEPLAY_EVIDENCE_ARTIFACT_MISMATCH', gameplayStatus: 'not_run', claimLedgerArtifactMismatch: true };
  }
  // A green browserStatus flag is not proof. Delivery requires an inspected
  // browser receipt bound to the exact artifact digest.
  if (!/^[a-f0-9]{64}$/.test(artifactDigest ?? '') ||
      build.browserEvidence?.status !== 'inspected' ||
      build.browserEvidence?.artifactDigest !== artifactDigest) {
    return { ...base, artifactPreviewUrl: null, status: 'incomplete',
      reason: 'PROJECT_ARTIFACT_EVIDENCE_MISMATCH', gameplayStatus: 'not_run' };
  }
  const builtRevision = build.artifactManifest.workspaceRevision ?? build.workspaceRevision;
  if (!Number.isSafeInteger(builtRevision) || builtRevision < 0 ||
      rows.slice(buildIndex + 1).some(projectMutation) ||
      (workspaceRevision !== undefined && (!Number.isSafeInteger(workspaceRevision) || workspaceRevision !== builtRevision)) ||
      (build.workspaceRevision != null && build.workspaceRevision !== builtRevision) ||
      (assetInventoryDigest !== undefined && (!/^[a-f0-9]{64}$/.test(assetInventoryDigest ?? '') ||
        assetInventoryDigest !== build.assetInventoryDigest))) {
    return { ...base, artifactPreviewUrl: null, status:'incomplete', reason:'PROJECT_CHANGED_AFTER_BUILD', gameplayStatus:'not_run', ...(claimLedger ? { claimLedger, claimLedgerStale: true } : {}) };
  }
  if (!gameRequired) return { ...base, status: 'passed', reason: null, gameplayStatus: 'not_required' };
  const observation = latestGameplayProbe(rows, buildIndex);
  const probe = observation?.output;
  if (observation && (observation.status !== 'ok' || probe?.artifactDigest !== artifactDigest)) {
    return { ...base, status: 'incomplete', reason: 'GAMEPLAY_VERIFICATION_NOT_PASSED', gameplayStatus: 'not_run' };
  }
  if (probe?.status === 'failed' || probe?.verification === 'failed') {
    return { ...base, artifactPreviewUrl: null, status: 'failed', reason: 'GAMEPLAY_CONTRACT_FAILED', gameplayStatus: 'failed' };
  }
  if (observation && (probe.status !== 'passed' || probe.verification !== 'passed')) {
    return { ...base, status: 'incomplete', reason: 'GAMEPLAY_VERIFICATION_NOT_PASSED', gameplayStatus: 'not_run' };
  }
  if (claimLedger) {
    const verdict = claimLedger.verdict;
    return { ...base, claimLedger, ...(build.qualityFeedback ? { qualityFeedback: build.qualityFeedback } : {}),
      status: verdict === 'proven' ? 'passed' : verdict === 'unplayable' ? 'failed' : 'incomplete',
      reason: verdict === 'proven' ? null : verdict === 'unplayable' ? 'GAME_UNPLAYABLE' : verdict === 'not_run' ? 'GAME_PLAYTEST_NOT_RUN' : 'GAME_CLAIMS_UNPROVEN',
      gameplayStatus: verdict === 'proven' ? 'passed' : verdict === 'unplayable' ? 'failed' : verdict === 'partial' ? 'partial' : 'not_run' };
  }
  if (!probe) {
    return { ...base, status: 'incomplete', reason: 'GAMEPLAY_VERIFICATION_NOT_PASSED', gameplayStatus: 'not_run' };
  }
  return { ...base, status: 'passed', reason: null, gameplayStatus: 'passed' };
}

/** Owner-visible build/playtest verdict without artifact URLs or ledger payloads. */
const NEXT_STEPS = new Set(['diagnose', 'verify', 'independent_verify', 'review_check_inputs', 'reconcile', 'review_pull_request']);

export function chatNextStep(value) {
  return NEXT_STEPS.has(value) ? value : null;
}

export function compactProjectOutcomeForChat(outcome) {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return null;
  if (typeof outcome.status !== 'string' || !outcome.status) return null;
  return Object.freeze({
    status: outcome.status.slice(0, 32),
    reason: typeof outcome.reason === 'string' && outcome.reason ? outcome.reason.slice(0, 80) : null,
    gameRequired: outcome.gameRequired === true,
    ...(chatNextStep(outcome.nextStep) ? { nextStep: outcome.nextStep } : {})
  });
}
