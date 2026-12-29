import { createHash } from 'node:crypto';
import { projectMutation } from './project-outcome.mjs';
import { workspaceCheck, isTestCommand, isProductSourceCheckCwd } from '../core/engineering-check.mjs';
import { tapFailureObserved } from '../core/failed-candidate-evidence.mjs';

export { workspaceCheck, isTestCommand };

const SHA256 = /^[a-f0-9]{64}$/;
const PRODUCT_SOURCE_ROOT = '/opt/nyaninja-source';

export function checkInputsDigest(files) {
  const inputs = files.filter(({ path }) =>
    /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|contracts?|schemas?|\.github)(?:\/|$)|(?:^|[.\/_-])(?:test|spec)(?:[._-]|$)|(?:^|\/)(?:package(?:-lock)?\.json|[^/]*config\.[^/]+|pyproject\.toml|Cargo\.(?:toml|lock)|go\.(?:mod|sum))$/i.test(path));
  return createHash('sha256').update(JSON.stringify(inputs.map(file => [file.path, file.sha256]).sort())).digest('hex');
}

function engineeringMutation(row) {
  if (projectMutation(row)) return true;
  return row?.kind === 'tool' && row.name === 'mission_laboratory_construct' &&
    (row.status === 'unknown' || (row.status === 'ok' && row.output?.status === 'applied'));
}

function sessionCwd(row) {
  return row?.output?.session?.cwd ?? row?.input?.cwd ?? row?.output?.cwd ?? null;
}

function productSourceCheck(row) {
  return isProductSourceCheckCwd(sessionCwd(row)) || isProductSourceCheckCwd(row?.input?.cwd);
}

function savedPatchIdentity(rows) {
  const saved = [...(Array.isArray(rows) ? rows : [])].reverse().find(row =>
    row?.kind === 'tool' && ['product_source_save_patch', 'mission_laboratory_export'].includes(row.name) && row.status === 'ok' &&
    row.output?.status === 'saved' && SHA256.test(row.output?.sha256 ?? ''));
  return saved ? { patchSha256: saved.output.sha256, commitSha: saved.output.commitSha ?? null, path: saved.output.path ?? null } : null;
}

function parsePatchWritePaths(content) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const paths = [];
  for (const match of content.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    const path = String(match[2] || match[1] || '').trim();
    if (path && !paths.includes(path)) paths.push(path);
    if (paths.length >= 16) break;
  }
  return paths;
}

function laboratoryDeliveryCall(rows) {
  const patch = savedPatchIdentity(rows);
  if (!patch?.commitSha || !/^[a-f0-9]{40}$/.test(patch.commitSha)) return null;
  const independent = independentLaboratoryVerification(rows, patch.patchSha256);
  const verifyAttempted = (Array.isArray(rows) ? rows : []).some(row =>
    row?.kind === 'tool' && ['laboratory_verify', 'mission_laboratory_verify'].includes(row.name));
  if (verifyAttempted && independent.status !== 'passed') return null;
  const exported = [...(Array.isArray(rows) ? rows : [])].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'mission_laboratory_export' &&
    (row.status === 'ok' || row.output?.verification === 'passed') &&
    (row.output?.sha256 === patch.patchSha256 || row.output?.patchSha256 === patch.patchSha256 || row.output?.saved === true));
  if (independent.status === 'passed') {
    return exported ? null : { name: 'mission_laboratory_export', arguments: { commitSha: patch.commitSha } };
  }
  const patchRead = [...(Array.isArray(rows) ? rows : [])].reverse().find(row =>
    row?.kind === 'tool' && ['workspace_read_file', 'mission_workspace_read'].includes(row.name) &&
    row.status === 'ok' && typeof row.output?.content === 'string' &&
    (row.output?.path ?? row.input?.path) === patch.path);
  const allowedWritePaths = parsePatchWritePaths(patchRead?.output?.content ?? '');
  if (!allowedWritePaths.length && patch.path) {
    return { name: 'workspace_read_file', arguments: { path: patch.path } };
  }
  const tests = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const command = typeof row?.input?.command === 'string' ? row.input.command : '';
    for (const match of command.matchAll(/(?:^|[\s"'=])((?:test|tests)\/[A-Za-z0-9._/-]+\.test\.mjs)/g)) {
      if (!tests.includes(match[1])) tests.push(match[1]);
    }
  }
  if (!allowedWritePaths.length || !tests.length) return null;
  return {
    name: 'mission_laboratory_verify',
    arguments: {
      commitSha: patch.commitSha,
      allowedWritePaths,
      candidateId: 'patch-' + patch.patchSha256.slice(0, 16),
      acceptanceTests: tests.slice(0, 8),
      verificationScope: 'focused'
    }
  };
}

function boundPatchSha256(row) {
  const candidates = [
    row?.output?.patchSha256, row?.input?.patchSha256,
    row?.output?.verification?.patchSha256, row?.output?.evaluation?.patchSha256,
    row?.output?.patchDigest
  ];
  return candidates.find(value => SHA256.test(value ?? '')) ?? null;
}

function patchBound(bound, patchSha256) {
  if (!patchSha256) return SHA256.test(bound ?? '');
  return bound === patchSha256;
}

export function independentLaboratoryVerification(rows, patchSha256 = null) {
  const list = Array.isArray(rows) ? rows : [];
  for (let index = list.length - 1; index >= 0; index--) {
    const row = list[index];
    const bound = boundPatchSha256(row);
    if (row?.kind === 'verification' && patchBound(bound, patchSha256)) {
      const statuses = [row.status, row.output?.status].filter(value => value != null);
      const status = statuses.includes('failed') ? 'failed'
        : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
      if (status !== 'not_run') return { status, patchSha256: bound };
    }
    if (row?.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(row.name)) {
      const status = row.output?.verification === 'passed' || row.status === 'passed' ? 'passed'
        : row.output?.verification === 'failed' || row.status === 'failed' ? 'failed' : 'not_run';
      if (status !== 'not_run' && patchBound(bound, patchSha256)) return { status, patchSha256: bound };
    }
    if (row?.kind === 'tool' && row.name === 'laboratory_verify' && row.status === 'ok') {
      const verification = row.output?.verification;
      if (verification?.independent === true && ['accepted', 'passed'].includes(verification.status) &&
          patchBound(bound, patchSha256)) {
        return { status: 'passed', patchSha256: bound };
      }
      if (verification?.status === 'failed' && patchBound(bound, patchSha256)) {
        return { status: 'failed', patchSha256: bound };
      }
    }
    if (row?.kind === 'tool' && row.name === 'mission_laboratory_verify' &&
        row.output?.verification === 'passed' && patchBound(bound, patchSha256)) {
      return { status: 'passed', patchSha256: bound };
    }
  }
  return { status: 'not_run', patchSha256: patchSha256 ?? null };
}

function checkResult(row) {
  if (row.kind !== 'tool' || row.status === 'duplicate') return null;
  const out = row.output ?? {};
  if (row.name === 'project_build') {
    const passed = row.status === 'ok' && out.schema === 'nyaninja/project-build-result/v1' &&
      out.status === 'commands_passed' && out.workspaceIntegrityStatus === 'verified' &&
      out.stages?.length && out.stages.every(s => s.status === 'passed' && s.exitCode === 0);
    return { check: 'project_build', revision: out.workspaceRevision, status: passed ? 'passed'
      : out.status === 'failed' ? 'failed' : 'inconclusive', receipt: row.id };
  }
  const check = row.name === 'terminal_exec' && workspaceCheck(row.input);
  if (!check) return null;
  const sync = out.workspaceSync;
  const sourceCheck = productSourceCheck(row);
  const cwdOk = sourceCheck
    ? isProductSourceCheckCwd(out.session?.cwd ?? sessionCwd(row))
    : out.session?.cwd === '/workspace';
  const identityOk = sourceCheck
    ? SHA256.test(out.patchSha256 ?? '') && SHA256.test(out.checkInputsDigest ?? '')
    : /^[a-f0-9]{64}$/.test(out.checkInputsDigest ?? '');
  const observed = row.status === 'ok' && Number.isSafeInteger(out.exitCode) && !out.timedOut &&
    sync?.complete === true && sync.exportComplete === true && sync.rejected?.length === 0 &&
    sync.saved?.length === 0 && sync.deleted?.length === 0 && sync.revision === out.workspaceRevision &&
    cwdOk && identityOk;
  const tapFailed = tapFailureObserved([out.stdout, out.stderr].filter(value => typeof value === 'string').join('\n'));
  return { check, cwd: sessionCwd(row) ?? row.input?.cwd ?? null, revision: out.workspaceRevision,
    inputs: out.checkInputsDigest, receipt: row.id,
    patchSha256: SHA256.test(out.patchSha256 ?? '') ? out.patchSha256 : null, productSource: sourceCheck,
    status: !observed ? 'inconclusive' : (out.exitCode !== 0 || tapFailed) ? 'failed' : out.success === true ? 'passed' : 'inconclusive' };
}

function checkKey(result) {
  return (result?.check ?? '') + '\0' + (result?.cwd ?? '');
}

function productSourceWork(rows) {
  return (Array.isArray(rows) ? rows : []).some(row =>
    row?.kind === 'tool' && (
      row.name === 'product_source_save_patch' ||
      row.name === 'product_source_checkout' ||
      (row.name === 'terminal_exec' && productSourceCheck(row))
    ));
}

/** A check is command evidence only. Independent verification and delivery remain separate. */
export function engineeringFeedback(rows, revision) {
  const checks = new Map();
  let changed = false, uncertain = false;
  for (const row of rows) {
    if (engineeringMutation(row)) {
      changed = true;
      if (row.status === 'unknown') uncertain = true;
      const savedDigest = row.name === 'product_source_save_patch' && row.status === 'ok' ? row.output?.sha256 : null;
      for (const item of checks.values()) {
        // Saving the exact patch a check already ran against does not change that candidate.
        if (item.productSource && savedDigest && item.patchSha256 === savedDigest) continue;
        item.stale = true;
      }
    }
    const result = checkResult(row);
    if (!result) continue;
    const prior = checks.get(checkKey(result));
    // Product-source checkInputsDigest currently carries checkout identity, which
    // changes when the patch changes. That is patch binding, not a changed evaluator.
    if (!result.productSource && result.inputs && prior?.inputs && prior.inputs !== result.inputs) {
      result.status = 'inputs_changed';
    }
    if (result.check === 'project_build' && row.input?.includeTests === false) result.status = 'inconclusive';
    const stale = result.productSource
      ? Boolean(result.patchSha256 && savedPatchIdentity(rows)?.patchSha256 &&
        result.patchSha256 !== savedPatchIdentity(rows).patchSha256)
      : !Number.isSafeInteger(revision) || revision !== result.revision;
    checks.set(checkKey(result), { ...result, inputs: prior?.inputs ?? result.inputs,
      baseline: prior?.baseline ?? prior?.status, stale });
  }
  if (!changed && !checks.size) return null;
  const current = [...checks.values()];
  const failed = current.find(c => !c.stale && c.status === 'failed');
  const pending = failed ?? current.find(c => c.stale || c.status !== 'passed');
  const patch = savedPatchIdentity(rows);
  const independent = independentLaboratoryVerification(rows, patch?.patchSha256 ?? current.find(c => c.patchSha256)?.patchSha256 ?? null);
  const sourceWork = productSourceWork(rows) || Boolean(patch);
  let next = uncertain ? 'reconcile' : failed ? 'diagnose' : pending?.status === 'inputs_changed'
    ? 'review_check_inputs' : pending || !current.length ? 'verify' : 'review_diff';
  if (sourceWork && next === 'review_diff' && independent.status !== 'passed') next = 'independent_verify';
  const outstanding = pending ?? current.at(-1) ?? null;
  return { revision, changed, next, check: outstanding?.check ?? null, cwd: outstanding?.cwd ?? null,
    patchSha256: patch?.patchSha256 ?? null, independentVerification: independent.status,
    checks: current.map(({ inputs, ...check }) => check), authority: 'command_evidence_only' };
}

export function engineeringGuard(feedback, rows) {
  if (!feedback || feedback.next === 'review_diff' || feedback.next === 'reconcile') return null;
  const reason = 'ENGINEERING_' + feedback.next.toUpperCase();
  // One correction per evidence boundary, including after checkpoint recovery.
  if (rows.slice(rows.findLastIndex(r => engineeringMutation(r) || checkResult(r)) + 1)
    .some(r => r.kind === 'mission' && r.name === 'finish_guard' && r.output?.reason === reason)) return null;
  const message = feedback.next === 'diagnose'
    ? 'Inspect the failing assertion and its callers. Test a different hypothesis, make a scoped correction and repeat the same check. Report an environment blocker explicitly.'
    : feedback.next === 'review_check_inputs'
      ? 'Test or configuration inputs changed. Review the diff against the original checks. Do not infer a fix from a changed evaluator.'
      : feedback.next === 'independent_verify'
        ? 'Constructor tests are not independent verification. Run laboratory_verify or the committed mission_laboratory_verify path against the exact saved patch digest. Missing or unbound evidence stays not_run.'
        : 'Verify the changed revision using the original check in /workspace or /opt/nyaninja-source, or the declared project build with tests. Report any missing runner or unavailable check.';
  return { reason, message: message + ' ' + JSON.stringify(feedback) };
}

function allowedRetestCwd(cwd) {
  return cwd == null || cwd === '/workspace' || isProductSourceCheckCwd(cwd);
}

// Replay only an observed, failed, foreground root check after an actual source
// mutation. Do not copy model-provided shell arguments, flags or session changes.
export async function finishEngineeringStep(rows, revision, getSnapshot) {
  const feedback = engineeringFeedback(rows, revision);
  const delivery = feedback?.next === 'independent_verify' || (feedback?.next === 'review_diff' && feedback?.independentVerification === 'passed')
    ? laboratoryDeliveryCall(rows) : null;
  if (delivery) {
    return {
      reason: 'ENGINEERING_INDEPENDENT_VERIFY',
      message: 'The saved patch is bound to a committed Laboratory verification and export. Constructor tests are not independent verification.',
      retest: delivery
    };
  }
  const guard = engineeringGuard(feedback, rows);
  if (!guard || feedback.next !== 'verify' || !feedback.changed || !Number.isSafeInteger(revision)) return guard;
  if (!feedback.check) return guard;
  const prior = rows.findLast(row => row.kind === 'tool' && row.name === 'terminal_exec' &&
    row.status !== 'duplicate' && workspaceCheck(row.input) === feedback.check &&
    (!feedback.cwd || sessionCwd(row) === feedback.cwd || row.input?.cwd === feedback.cwd));
  const sourceRetest = productSourceCheck(prior ?? {});
  if (!prior || checkResult(prior)?.status !== 'failed' || !allowedRetestCwd(prior.input?.cwd) ||
      (!sourceRetest && prior.output.workspaceRevision >= revision) ||
      !rows.slice(rows.lastIndexOf(prior) + 1).some(engineeringMutation)) return guard;
  let snapshot;
  try { snapshot = await getSnapshot(); } catch { return guard; }
  if (snapshot?.revision !== revision || !Array.isArray(snapshot.files)) return guard;
  if (!sourceRetest && checkInputsDigest(snapshot.files) !== prior.output.checkInputsDigest) {
    return engineeringGuard({...feedback, next:'review_check_inputs'}, rows);
  }
  const cwd = isProductSourceCheckCwd(prior.input?.cwd) ? prior.input.cwd
    : sourceRetest ? PRODUCT_SOURCE_ROOT : '/workspace';
  return {...guard, message:'The original check is being dispatched on the edited revision. Inspect its new result before concluding.',
    retest:{name:'terminal_exec', arguments:{command:feedback.check, cwd}}};
}

export function needsClosingEngineeringRetest(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const feedback = engineeringFeedback(rows, rows.findLast(row => Number.isSafeInteger(row?.output?.workspaceRevision))?.output.workspaceRevision ?? null);
  if (!feedback || !feedback.changed) return null;
  if (feedback.next === 'diagnose' || feedback.next === 'verify') {
    const prior = [...rows].reverse().find(row => row?.kind === 'tool' && row.name === 'terminal_exec' &&
      row.status !== 'duplicate' && workspaceCheck(row.input) === feedback.check &&
      (!feedback.cwd || sessionCwd(row) === feedback.cwd || row.input?.cwd === feedback.cwd));
    if (!prior || !allowedRetestCwd(prior.input?.cwd ?? feedback.cwd)) return null;
    const cwd = isProductSourceCheckCwd(prior.input?.cwd) || productSourceCheck(prior)
      ? (prior.input?.cwd ?? feedback.cwd ?? PRODUCT_SOURCE_ROOT) : '/workspace';
    return { name: 'terminal_exec', arguments: { command: feedback.check, cwd } };
  }
  return null;
}
