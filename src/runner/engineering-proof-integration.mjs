/**
 * Receipt-based finish guard for persistent software engineering work.
 *
 * It never executes tools or decides permissions. It only detects when a source
 * mutation has not yet been followed by a meaningful verification attempt.
 */
const WRITE_TOOLS = new Set([
  'workspace_write_file', 'workspace_append_file', 'workspace_restore_file',
  'workspace_delete_file', 'workspace_apply_edits', 'workspace_edit_file'
]);
const TEST_COMMAND = /(?:^|[;&|\s])(?:npm|pnpm|yarn|bun|node|npx|vitest|jest|mocha|pytest|cargo|go|make|wrangler|tsc|eslint|biome)(?:\s|$)/i;
const VERIFY_WORD = /\b(?:test|tests|spec|check|typecheck|type-check|tsc|eslint|lint|build|verify|validate|ci)\b/i;
const ok = receipt => receipt?.kind === 'tool' && receipt.status === 'ok';
const output = receipt => receipt?.output ?? {};
const commandOf = receipt => String(receipt?.input?.command ?? receipt?.input?.cmd ?? receipt?.input?.script ?? '');

function isSourceMutation(receipt) {
  if (!ok(receipt)) return false;
  const result = output(receipt);
  if (WRITE_TOOLS.has(receipt.name)) {
    if (['workspace_apply_edits', 'workspace_edit_file'].includes(receipt.name)) return result.status === 'applied';
    if (receipt.name === 'workspace_delete_file') return result.status === 'deleted' || result.deleted === true;
    return true;
  }
  if (receipt.name === 'terminal_exec') {
    const sync = result.workspaceSync;
    return Boolean(sync && ((sync.saved?.length ?? 0) > 0 || (sync.deleted?.length ?? 0) > 0));
  }
  if (receipt.name === 'project_asset_upload') {
    // The real upload adapter returns a content-addressed asset record, not a status field.
    return typeof result.path === 'string' && /^[a-f0-9]{64}$/.test(result.sha256 ?? '') &&
      Number.isSafeInteger(result.version) && result.version > 0;
  }
  if (receipt.name === 'project_asset_delete') {
    return result.deleted === true || result.status === 'deleted';
  }
  if (['game_asset_upload', 'game_asset_generate', 'game_asset_edit'].includes(receipt.name)) {
    // These tools may return an asset record or a structured successful mutation receipt.
    return (typeof result.assetId === 'string' && /^[a-f0-9]{64}$/.test(result.sha256 ?? '')) ||
      ['created', 'updated', 'uploaded', 'edited'].includes(String(result.status ?? '').toLowerCase());
  }
  return false;
}

function verificationAttempt(receipt) {
  if (receipt?.kind !== 'tool') return null;
  if (receipt.name === 'terminal_exec') {
    const command = commandOf(receipt);
    if (!TEST_COMMAND.test(command) || !VERIFY_WORD.test(command)) return null;
    const result = output(receipt);
    const exitCode = result.exitCode ?? result.code ?? result.statusCode;
    if (receipt.status !== 'ok' || (Number.isInteger(exitCode) && exitCode !== 0)) {
      return { status: 'failed', command: command.slice(0, 180), reason: result.error || result.stderr || 'COMMAND_FAILED' };
    }
    if (Number.isInteger(exitCode) && exitCode === 0) return { status: 'passed', command: command.slice(0, 180) };
    return null;
  }
  if (receipt.name === 'project_build') {
    const result = output(receipt);
    if (receipt.status !== 'ok' || result.mode === 'blocked' || ['failed', 'error', 'blocked'].includes(String(result.status ?? '').toLowerCase())) {
      return { status: 'failed', command: 'project_build', reason: result.reason ?? result.error ?? 'BUILD_FAILED' };
    }
    if (result.schema === 'nyaninja/project-build-result/v1' && result.mode !== 'blocked') {
      return { status: 'passed', command: 'project_build' };
    }
  }
  return null;
}

export function createEngineeringFinishGuard({ enabled = false } = {}) {
  if (!enabled) return null;
  return receipts => {
    const rows = Array.isArray(receipts) ? receipts : [];
    let lastMutation = -1;
    let lastVerification = null;
    let lastVerificationIndex = -1;
    for (let index = 0; index < rows.length; index++) {
      if (isSourceMutation(rows[index])) lastMutation = index;
      const attempt = verificationAttempt(rows[index]);
      // A command that also changed source cannot establish a later verification boundary.
      if (attempt && !isSourceMutation(rows[index])) {
        lastVerification = attempt;
        lastVerificationIndex = index;
      }
    }
    if (lastMutation < 0 || lastVerificationIndex > lastMutation && lastVerification?.status === 'passed') {
      return null;
    }
    if (lastVerification?.status === 'failed' && lastVerificationIndex > lastMutation) {
      return {
        reason: 'ENGINEERING_VERIFICATION_FAILED',
        message: 'The latest relevant verification failed (' + String(lastVerification.reason ?? 'CHECK_FAILED').slice(0, 180) + '). Do not rerun the same unchanged command. Inspect its actual output, identify the first concrete cause, make a targeted correction if it is a source defect, and then rerun the relevant check. If it is an environment or missing-capability blocker, stop and report that blocker.'
      };
    }
    return {
      reason: lastVerificationIndex < 0 ? 'ENGINEERING_CHANGES_NOT_VERIFIED' : 'ENGINEERING_SOURCE_CHANGED_AFTER_VERIFICATION',
      message: 'You changed the persistent project but have not yet verified the latest source revision. Read the project-declared test/build/typecheck/lint commands from the project map and run the narrowest relevant checks through an authorized isolated runner. Inspect the actual exit status and output. If no trustworthy check exists or the runner is unavailable, preserve the result as unverified and explain the blocker; do not claim the code change is complete.'
    };
  };
}
