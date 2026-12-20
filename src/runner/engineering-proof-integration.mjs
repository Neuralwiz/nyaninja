import { createHash } from 'node:crypto';
import { projectMutation } from './project-outcome.mjs';

// Only these exact, foreground invocations can use revision-scoped replay.
// Never infer a test from a substring, a shell pipeline or a log message.
const CHECK = /^(?:node --test|npm (?:test|run (?:test|typecheck|lint|check))|(?:python3? -m )?pytest|cargo test|go test \.\/\.\.\.)$/;
export function workspaceCheck(input) {
  return typeof input?.command === 'string' && CHECK.test(input.command) &&
    (input.cwd == null || input.cwd === '/workspace') ? input.command : null;
}

export function checkInputsDigest(files) {
  const inputs = files.filter(({ path }) =>
    /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|contracts?|schemas?|\.github)(?:\/|$)|(?:^|[.\/_-])(?:test|spec)(?:[._-]|$)|(?:^|\/)(?:package(?:-lock)?\.json|[^/]*config\.[^/]+|pyproject\.toml|Cargo\.(?:toml|lock)|go\.(?:mod|sum))$/i.test(path));
  return createHash('sha256').update(JSON.stringify(inputs.map(file => [file.path, file.sha256]).sort())).digest('hex');
}

export function isTestCommand(input) {
  const command = workspaceCheck(input);
  return Boolean(command && !['npm run typecheck','npm run lint','npm run check'].includes(command));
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
  const observed = row.status === 'ok' && Number.isSafeInteger(out.exitCode) && !out.timedOut &&
    sync?.complete === true && sync.exportComplete === true && sync.rejected?.length === 0 &&
    sync.saved?.length === 0 && sync.deleted?.length === 0 && sync.revision === out.workspaceRevision &&
    out.session?.cwd === '/workspace' && /^[a-f0-9]{64}$/.test(out.checkInputsDigest ?? '');
  return { check, revision: out.workspaceRevision, inputs: out.checkInputsDigest, receipt: row.id,
    status: !observed ? 'inconclusive' : out.exitCode !== 0 ? 'failed' : out.success === true ? 'passed' : 'inconclusive' };
}

/** A check is command evidence only. Independent verification and delivery remain separate. */
export function engineeringFeedback(rows, revision) {
  const checks = new Map();
  let changed = false, uncertain = false;
  for (const row of rows) {
    if (projectMutation(row)) {
      changed = true;
      if (row.status === 'unknown') uncertain = true;
      for (const item of checks.values()) item.stale = true;
    }
    const result = checkResult(row);
    if (!result) continue;
    const prior = checks.get(result.check);
    if (result.inputs && prior?.inputs && prior.inputs !== result.inputs) result.status = 'inputs_changed';
    if (result.check === 'project_build' && row.input?.includeTests === false) result.status = 'inconclusive';
    checks.set(result.check, { ...result, inputs: prior?.inputs ?? result.inputs,
      baseline: prior?.baseline ?? prior?.status, stale: !Number.isSafeInteger(revision) || revision !== result.revision });
  }
  if (!changed && !checks.size) return null;
  const current = [...checks.values()];
  const failed = current.find(c => !c.stale && c.status === 'failed');
  const pending = failed ?? current.find(c => c.stale || c.status !== 'passed');
  const next = uncertain ? 'reconcile' : failed ? 'diagnose' : pending?.status === 'inputs_changed'
    ? 'review_check_inputs' : pending || !current.length ? 'verify' : 'review_diff';
  return { revision, changed, next, check: pending?.check ?? null,
    checks: current.map(({ inputs, ...check }) => check), authority: 'command_evidence_only' };
}

export function engineeringGuard(feedback, rows) {
  if (!feedback || feedback.next === 'review_diff' || feedback.next === 'reconcile') return null;
  const reason = 'ENGINEERING_' + feedback.next.toUpperCase();
  // One correction per evidence boundary, including after checkpoint recovery.
  if (rows.slice(rows.findLastIndex(r => projectMutation(r) || checkResult(r)) + 1)
    .some(r => r.kind === 'mission' && r.name === 'finish_guard' && r.output?.reason === reason)) return null;
  const message = feedback.next === 'diagnose'
    ? 'Inspect the failing assertion and its callers. Test a different hypothesis, make a scoped correction and repeat the same check. Report an environment blocker explicitly.'
    : feedback.next === 'review_check_inputs'
      ? 'Test or configuration inputs changed. Review the diff against the original checks. Do not infer a fix from a changed evaluator.'
      : 'Verify the changed revision using the original check in /workspace or the declared project build with tests. Report any missing runner or unavailable check.';
  return { reason, message: message + ' ' + JSON.stringify(feedback) };
}

// Replay only an observed, failed, foreground root check after an actual source
// mutation. Do not copy model-provided shell arguments, flags or session changes.
export async function finishEngineeringStep(rows, revision, getSnapshot) {
  const feedback = engineeringFeedback(rows, revision);
  const guard = engineeringGuard(feedback, rows);
  if (!guard || feedback.next !== 'verify' || !feedback.changed || !Number.isSafeInteger(revision)) return guard;
  if (!feedback.check) return guard;
  const prior = rows.findLast(row => row.kind === 'tool' && row.name === 'terminal_exec' &&
    row.status !== 'duplicate' && workspaceCheck(row.input) === feedback.check);
  if (!prior || checkResult(prior)?.status !== 'failed' ||
      prior.input.cwd !== '/workspace' || prior.output.workspaceRevision >= revision ||
      !rows.slice(rows.lastIndexOf(prior) + 1).some(projectMutation)) return guard;
  let snapshot;
  try { snapshot = await getSnapshot(); } catch { return guard; }
  if (snapshot?.revision !== revision || !Array.isArray(snapshot.files)) return guard;
  if (checkInputsDigest(snapshot.files) !== prior.output.checkInputsDigest) {
    return engineeringGuard({...feedback, next:'review_check_inputs'}, rows);
  }
  return {...guard, message:'The original check is being dispatched on the edited revision. Inspect its new result before concluding.',
    retest:{name:'terminal_exec', arguments:{command:feedback.check, cwd:'/workspace'}}};
}
