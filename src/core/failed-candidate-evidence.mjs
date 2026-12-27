/**
 * Journal projection of a failed repair candidate.
 * This reads existing tool and verification receipts. It does not store a
 * second memory, authorize tools, or treat model prose as evidence.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const FAILED_CANDIDATE_SCHEMA = 'nyaninja/failed-candidate-evidence/v1';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const TEST_INVOKE = /(?:^|[\n;&|])\s*(?:node --test\b|npm test\b|npm run test\b|(?:python3? -m )?pytest\b|cargo test\b|go test\b)/;
const SOURCE_WRITE = /(?:write_text\s*\(|writeFile(?:Sync)?\s*\(|\.write_text\s*\(|\bsed\s+-i\b|\bgit\s+apply\b|\btee\s+\S+)/;
const ROLLBACK = /(?:^|[\n;&|])\s*git\s+(?:checkout|restore)\b/;
const MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file'
]);
// product_source_save_patch persists the current checkout diff. It is a delivery
// mutation for engineering feedback, not a new source candidate.

const clip = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function outputText(entry) {
  const output = entry?.output && typeof entry.output === 'object' ? entry.output : {};
  return [output.stdout, output.stderr, output.error, output.message]
    .filter(value => typeof value === 'string')
    .join('\n');
}

export function invokesTestRunner(command) {
  return typeof command === 'string' && TEST_INVOKE.test(command);
}

export function tapFailureObserved(text) {
  return typeof text === 'string' && (/(?:^|\n)not ok \d+/.test(text) || /(?:^|\n)# fail [1-9]\d*/.test(text));
}

export function terminalTestObservation(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'terminal_exec' || !invokesTestRunner(entry.input?.command)) return null;
  const output = entry.output && typeof entry.output === 'object' ? entry.output : {};
  const text = outputText(entry);
  const exitCode = Number.isSafeInteger(output.exitCode) ? output.exitCode : null;
  if (entry.status === 'timed_out' || output.timedOut === true || exitCode === 124) {
    return Object.freeze({ status: 'infrastructure', exitCode, receiptId: entry.id ?? null });
  }
  if (entry.status === 'unknown' || output.status === 'unknown') {
    return Object.freeze({ status: 'infrastructure', exitCode, receiptId: entry.id ?? null });
  }
  const failed = (exitCode !== null && exitCode !== 0) || tapFailureObserved(text) || entry.status === 'failed';
  if (failed) {
    return Object.freeze({
      status: 'failed',
      exitCode,
      receiptId: entry.id ?? null,
      command: clip(entry.input.command, 400),
      cwd: clip(entry.input?.cwd ?? output.session?.cwd ?? output.cwd, 240),
      failures: parseTapFailures(text),
      textDigest: sha256(text)
    });
  }
  if (exitCode === 0 && /(?:^|\n)# fail 0\b/.test(text) && !tapFailureObserved(text)) {
    return Object.freeze({
      status: 'passed',
      exitCode,
      receiptId: entry.id ?? null,
      command: clip(entry.input.command, 400),
      cwd: clip(entry.input?.cwd ?? output.session?.cwd ?? output.cwd, 240),
      textDigest: sha256(text)
    });
  }
  return Object.freeze({ status: 'inconclusive', exitCode, receiptId: entry.id ?? null });
}

export function parseTapFailures(text) {
  const source = typeof text === 'string' ? text : '';
  const failures = [];
  const blocks = source.split(/(?=^(?:not ok|ok) \d+)/m);
  for (const block of blocks) {
    const header = block.match(/^not ok \d+ - (.+)$/m);
    if (!header) continue;
    const expected = block.match(/^\s*expected:\s*(.+)$/m)?.[1] ?? null;
    const actual = block.match(/^\s*actual:\s*(.+)$/m)?.[1] ?? null;
    const location = block.match(/^\s*location:\s*'([^']+)'/m)?.[1] ?? null;
    failures.push(Object.freeze({
      name: clip(header[1], 180),
      expected: clip(expected, 160),
      actual: clip(actual, 160),
      location: clip(location, 240)
    }));
    if (failures.length >= 8) break;
  }
  return Object.freeze(failures);
}

function mutationPaths(entry) {
  const paths = [];
  const push = value => {
    if (typeof value === 'string' && value && !value.includes('..')) paths.push(value.replace(/^\/opt\/nyaninja-source\//, '').replace(/^\/workspace\//, ''));
  };
  push(entry?.input?.path);
  push(entry?.output?.path);
  const command = typeof entry?.input?.command === 'string' ? entry.input.command : '';
  for (const match of command.matchAll(/(?:\/opt\/nyaninja-source\/|\/workspace\/)?((?:src|test|scripts)\/[\w./-]+\.[A-Za-z0-9]+)/g)) {
    push(match[1]);
  }
  return [...new Set(paths)].slice(0, 8);
}

export function isCandidateMutation(entry) {
  if (entry?.kind !== 'tool' || entry.status === 'duplicate') return false;
  if (MUTATION_TOOLS.has(entry.name) && entry.status === 'ok') return true;
  if (entry.name !== 'terminal_exec' || typeof entry.input?.command !== 'string') return false;
  if (ROLLBACK.test(entry.input.command)) return false;
  return SOURCE_WRITE.test(entry.input.command) || /\bPath\([^)]*\)\.write_text\b/.test(entry.input.command) ||
    (/python3?\b/.test(entry.input.command) && /\.write_text\s*\(|p\.write_text\s*\(/.test(entry.input.command));
}

export function isCandidateRollback(entry) {
  if (entry?.kind !== 'tool') return false;
  if (entry.name === 'workspace_restore_file') return true;
  return entry.name === 'terminal_exec' && typeof entry.input?.command === 'string' && ROLLBACK.test(entry.input.command);
}

export function candidatePatchDigest(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const content = entry.input?.content ?? entry.input?.patch ?? entry.output?.content ?? null;
  if (typeof content === 'string' && content.length) return sha256(content);
  const command = typeof entry.input?.command === 'string' ? entry.input.command : '';
  const assigned = [...command.matchAll(/\bnew\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)];
  if (assigned.length) {
    const literal = assigned.at(-1)[1];
    try { return sha256(literal.startsWith('"') ? JSON.parse(literal) : literal.slice(1, -1)); }
    catch { return sha256(literal); }
  }
  if (SHA256.test(entry.output?.sha256 ?? '')) return entry.output.sha256;
  if (SHA256.test(entry.output?.contentSha256 ?? '')) return entry.output.contentSha256;
  if (command) return sha256(command);
  return null;
}

function checkoutIdentityFrom(row) {
  const output = row?.output && typeof row.output === 'object' ? row.output : {};
  const commitSha = COMMIT.test(output.commitSha ?? '') ? output.commitSha : null;
  if (!commitSha) return null;
  const digest = [output.identitySha256, output.checkInputsDigest, output.patchSha256]
    .find(value => SHA256.test(value ?? '')) ?? null;
  return digest ? { kind: 'checkout', commitSha, digest } : null;
}

function fileIdentityFrom(row, paths) {
  if (row?.name === 'workspace_read_file_version') return null;
  const path = row?.output?.path ?? row?.input?.path;
  if (paths.length && typeof path === 'string' && !paths.some(item => path.endsWith(item) || item.endsWith(path))) {
    return null;
  }
  const digest = [row?.output?.restoredSha256, row?.output?.sha256, row?.output?.fileDigest, row?.output?.contentSha256]
    .find(value => SHA256.test(value ?? '')) ?? null;
  if (digest) return { kind: 'file', commitSha: null, digest };
  if (typeof row?.output?.content === 'string') {
    return { kind: 'file', commitSha: null, digest: sha256(row.output.content) };
  }
  return null;
}

function receiptCwd(row) {
  const cwd = row?.input?.cwd ?? row?.output?.session?.cwd ?? row?.output?.cwd;
  return typeof cwd === 'string' ? cwd : null;
}

function isWorkspacePath(value) {
  return typeof value === 'string' && (value === '/workspace' || value.startsWith('/workspace/'));
}

function isProductSourcePath(value) {
  if (typeof value !== 'string') return false;
  if (value === '/opt/nyaninja-source' || value.startsWith('/opt/nyaninja-source/')) return true;
  return /^\/opt\/nyaninja-missions\/[A-Za-z0-9._-]+\/source(?:\/|$)/.test(value);
}

function mutationWorkspace(mutation, rollback, failedTest) {
  if (MUTATION_TOOLS.has(mutation?.name)) return 'workspace';
  const path = mutation?.input?.path ?? mutation?.output?.path;
  if (isWorkspacePath(path) || isWorkspacePath(receiptCwd(mutation))) return 'workspace';
  if (isProductSourcePath(path) || isProductSourcePath(receiptCwd(mutation))) return 'product';
  if (rollback?.name === 'workspace_restore_file' || isWorkspacePath(receiptCwd(rollback))) return 'workspace';
  if (isProductSourcePath(receiptCwd(rollback))) return 'product';
  if (isWorkspacePath(failedTest?.cwd)) return 'workspace';
  if (isProductSourcePath(failedTest?.cwd)) return 'product';
  return 'unknown';
}

function receiptIdentity(row, paths, workspace) {
  if (workspace === 'workspace') return fileIdentityFrom(row, paths);
  return checkoutIdentityFrom(row) ?? fileIdentityFrom(row, paths);
}

function sameIdentity(left, right) {
  if (!left || !right || left.kind !== right.kind || left.digest !== right.digest) return false;
  return left.kind !== 'checkout' || left.commitSha === right.commitSha;
}

function baselineIdentity(rows, mutationIndex, paths, workspace) {
  let file = null;
  for (let index = mutationIndex - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    if (workspace !== 'workspace') {
      const checkout = checkoutIdentityFrom(row);
      if (checkout) return checkout;
    }
    if (!file) file = fileIdentityFrom(row, paths);
  }
  return file;
}

function restoredIdentity(rows, rollbackIndex, paths, workspace) {
  const direct = receiptIdentity(rows[rollbackIndex], paths, workspace);
  if (direct) return direct;
  for (let index = rollbackIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    if (isCandidateMutation(row)) break;
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const observed = receiptIdentity(row, paths, workspace);
    if (observed) return observed;
  }
  return null;
}

function documentedHypothesis(rows) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind === 'tool' && row.name === 'update_plan' && Array.isArray(row.input?.findings)) {
      const finding = row.input.findings.find(item => typeof item === 'string' && item.trim());
      if (finding) return clip(finding, 240);
    }
    if (row?.kind === 'mission' && typeof row.output?.hypothesis === 'string') return clip(row.output.hypothesis, 240);
  }
  return null;
}

function boundDigest(row) {
  const candidates = [
    row?.output?.patchSha256, row?.input?.patchSha256,
    row?.output?.verification?.patchSha256, row?.output?.evaluation?.patchSha256,
    row?.output?.patchDigest
  ];
  return candidates.find(value => SHA256.test(value ?? '')) ?? null;
}

function savedPatchDigest(rows) {
  const saved = [...rows].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'product_source_save_patch' && row.status === 'ok' &&
    row.output?.status === 'saved' && SHA256.test(row.output?.sha256 ?? ''));
  return saved?.output.sha256 ?? null;
}

function latestVerification(rows) {
  const saved = savedPatchDigest(rows);
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind === 'verification') {
      const statuses = [row.status, row.output?.status].filter(value => value != null);
      const status = statuses.includes('failed') ? 'failed'
        : statuses.length && statuses.every(value => value === 'passed') ? 'passed' : 'not_run';
      const patchDigest = boundDigest(row);
      if (saved && patchDigest !== saved) continue;
      return {
        status,
        receiptId: row.id ?? null,
        resultDigest: SHA256.test(row.output?.resultDigest ?? '') ? row.output.resultDigest : patchDigest,
        patchDigest
      };
    }
    if (row?.kind === 'tool' && row.name === 'laboratory_verify' && row.status === 'ok' &&
        row.output?.verification?.independent === true) {
      const verification = row.output.verification;
      const patchDigest = boundDigest(row);
      if (saved && patchDigest !== saved) continue;
      const status = ['accepted', 'passed'].includes(verification.status) ? 'passed'
        : verification.status === 'failed' ? 'failed' : 'not_run';
      return { status, receiptId: row.id ?? null, resultDigest: patchDigest, patchDigest };
    }
    if (row?.kind === 'tool' && row.name === 'mission_laboratory_verify') {
      const patchDigest = boundDigest(row);
      if (saved && patchDigest !== saved) continue;
      const status = row.output?.verification === 'passed' || row.status === 'passed' ? 'passed'
        : row.output?.verification === 'failed' || row.status === 'failed' ? 'failed' : 'not_run';
      if (status === 'not_run') continue;
      return { status, receiptId: row.id ?? null, resultDigest: patchDigest, patchDigest };
    }
  }
  return { status: 'not_run', receiptId: null, resultDigest: null, patchDigest: null };
}

function causeOf(rows, mutationIndex, failedTest) {
  for (let index = mutationIndex - 1; index >= 0; index--) {
    const observed = terminalTestObservation(rows[index]);
    if (!observed) continue;
    if (observed.status === 'passed') return 'candidate';
    const sameAssertion = (observed.failures ?? []).some(item => (failedTest.failures ?? []).some(failed => failed.name === item.name));
    if (observed.status === 'failed' && (observed.textDigest === failedTest.textDigest || sameAssertion)) return 'baseline';
    if (observed.status === 'failed') return 'unknown';
  }
  return 'unknown';
}

export function projectFailedCandidateEvidence(receipts = [], { workspaceRevision = null } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  let mutationIndex = -1;
  for (let index = 0; index < rows.length; index++) {
    if (!isCandidateMutation(rows[index])) continue;
    const failedHere = rows.slice(index).some((row, offset) => {
      if (offset > 0 && isCandidateMutation(row)) return false;
      return terminalTestObservation(row)?.status === 'failed' || terminalTestObservation(row)?.status === 'infrastructure';
    });
    if (failedHere) mutationIndex = index;
  }
  if (mutationIndex < 0) return null;
  const mutation = rows[mutationIndex];
  const patchDigest = candidatePatchDigest(mutation);
  const paths = mutationPaths(mutation);
  let failedTest = null;
  let failedIndex = -1;
  let passedAfter = null;
  // A compound command can both write the candidate and run the test.
  for (let index = mutationIndex; index < rows.length; index++) {
    const observed = terminalTestObservation(rows[index]);
    if (!observed) continue;
    if (observed.status === 'failed' && !failedTest) {
      failedTest = observed;
      failedIndex = index;
    } else if (observed.status === 'passed' && failedTest && index > failedIndex) {
      const latestMutation = rows.findLastIndex(isCandidateMutation);
      if (index > latestMutation) passedAfter = observed;
    } else if (observed.status === 'infrastructure' && !failedTest) {
      failedTest = observed;
      failedIndex = index;
    }
  }
  if (!failedTest) return null;

  let rollbackIndex = -1;
  for (let index = Math.max(mutationIndex, failedIndex) + 1; index < rows.length; index++) {
    if (isCandidateRollback(rows[index])) rollbackIndex = index;
  }
  const workspace = mutationWorkspace(mutation, rollbackIndex >= 0 ? rows[rollbackIndex] : null, failedTest);
  const baseline = baselineIdentity(rows, mutationIndex, paths, workspace);
  const restored = rollbackIndex >= 0 ? restoredIdentity(rows, rollbackIndex, paths, workspace) : null;
  const baselineSha256 = baseline?.digest ?? null;
  const restoredSha256 = restored?.digest ?? null;
  const rollbackExit = rollbackIndex >= 0 ? rows[rollbackIndex].output?.exitCode ?? null : null;
  let rollbackStatus = 'not_run';
  if (rollbackIndex >= 0 && (rows[rollbackIndex].status !== 'ok' || (Number.isSafeInteger(rollbackExit) && rollbackExit !== 0))) {
    rollbackStatus = 'failed';
  } else if (rollbackIndex >= 0 && sameIdentity(baseline, restored)) {
    rollbackStatus = 'verified';
  } else if (rollbackIndex >= 0) {
    rollbackStatus = 'unverified';
  }

  const verification = latestVerification(rows);
  const laterMutation = rows.slice(mutationIndex + 1).some((row, offset) => isCandidateMutation(row) && mutationIndex + 1 + offset > failedIndex);
  let status = 'failed_unrestored';
  if (failedTest.status === 'infrastructure') status = 'infrastructure';
  else if (rollbackStatus === 'failed' || rollbackStatus === 'unverified') status = rollbackStatus === 'failed' ? 'rollback_failed' : 'rollback_unverified';
  else if (rollbackStatus === 'verified' && !laterMutation) status = 'awaiting_correction';
  else if (laterMutation && passedAfter && verification.status === 'passed' &&
      verification.patchDigest && verification.resultDigest) {
    const latest = rows.findLast(isCandidateMutation);
    const expected = savedPatchDigest(rows) ?? latest?.output?.sha256 ?? candidatePatchDigest(latest);
    status = verification.patchDigest === expected ? 'verified' : 'awaiting_verification';
  } else if (laterMutation && passedAfter) status = 'awaiting_verification';
  else if (laterMutation) status = 'correction_untested';
  else if (rollbackStatus === 'not_run') status = 'failed_unrestored';

  const disproven = [];
  for (let index = 0; index < rows.length; index++) {
    if (!isCandidateMutation(rows[index])) continue;
    const digest = candidatePatchDigest(rows[index]);
    let laterFail = false;
    for (let cursor = index; cursor < rows.length; cursor++) {
      if (cursor > index && (isCandidateMutation(rows[cursor]) || isCandidateRollback(rows[cursor]))) break;
      if (terminalTestObservation(rows[cursor])?.status === 'failed') { laterFail = true; break; }
    }
    if (digest && laterFail) disproven.push(digest);
  }

  const body = {
    schema: FAILED_CANDIDATE_SCHEMA,
    status,
    candidateReceiptId: mutation.id ?? null,
    patchDigest,
    paths,
    workspaceRevision: Number.isSafeInteger(mutation.output?.workspaceRevision)
      ? mutation.output.workspaceRevision
      : (Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null),
    hypothesis: documentedHypothesis(rows),
    testCommand: failedTest.command ?? null,
    testReceiptId: failedTest.receiptId,
    exitCode: failedTest.exitCode,
    failures: failedTest.failures ?? [],
    expected: failedTest.failures?.[0]?.expected ?? null,
    observed: failedTest.failures?.[0]?.actual ?? null,
    refutedAssumptions: (failedTest.failures ?? []).map(item => item.name).filter(Boolean),
    cause: failedTest.status === 'infrastructure' ? 'infrastructure' : causeOf(rows, mutationIndex, failedTest),
    rollbackStatus,
    baselineSha256,
    restoredSha256,
    baselineCommitSha: baseline?.commitSha ?? null,
    restoredCommitSha: restored?.commitSha ?? null,
    rollbackReceiptId: rollbackIndex >= 0 ? rows[rollbackIndex].id ?? null : null,
    reusable: Object.freeze({
      testReceiptId: failedTest.receiptId,
      patchDigest,
      baselineSha256,
      assertions: (failedTest.failures ?? []).map(item => item.name)
    }),
    disprovenPatchDigests: Object.freeze([...new Set(disproven)]),
    verification,
    budgetPhase: status === 'awaiting_verification' ? 'independent_verification'
      : status === 'awaiting_correction' ? 'next_candidate'
        : status === 'verified' ? 'report' : 'diagnose',
    authority: 'journal_evidence_only'
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function formatFailedCandidateEvidence(brief) {
  if (!brief || brief.schema !== FAILED_CANDIDATE_SCHEMA) return null;
  const failures = (brief.failures ?? []).map(item =>
    item.name + (item.expected || item.actual ? ' expected ' + (item.expected ?? '?') + ' observed ' + (item.actual ?? '?') : '')
  ).join('; ') || 'no parsed assertion';
  return [
    'FAILED CANDIDATE (journal evidence; not permission and not a successful repair):',
    'Status: ' + brief.status + '. Cause: ' + brief.cause + '. Rollback: ' + brief.rollbackStatus + '.',
    'Patch digest: ' + (brief.patchDigest ?? 'unknown') + '. Files: ' + ((brief.paths ?? []).join(', ') || 'unknown') + '.',
    'Test: ' + (brief.testCommand ?? 'unknown') + ' exit ' + (brief.exitCode ?? 'unknown') + '. Receipt: ' + (brief.testReceiptId ?? 'unknown') + '.',
    'Failures: ' + failures + '.',
    brief.hypothesis ? 'Documented hypothesis: ' + brief.hypothesis + '.' : 'Documented hypothesis: none recorded.',
    'Do not reapply a disproven patch digest while the baseline is unchanged: ' + ((brief.disprovenPatchDigests ?? []).join(', ') || 'none') + '.',
    'Reuse receipt ' + (brief.reusable?.testReceiptId ?? 'none') + ' instead of repeating an identical failed test. Next budget phase: ' + brief.budgetPhase + '.',
    'Independent verification: ' + (brief.verification?.status ?? 'not_run') + '.'
  ].join('\n');
}

export function repeatedDisprovenCandidate(brief, toolName, args) {
  if (!brief || !['awaiting_correction', 'failed_unrestored', 'rollback_failed', 'rollback_unverified'].includes(brief.status)) return false;
  if (brief.rollbackStatus !== 'verified' && brief.status !== 'awaiting_correction') return false;
  const digest = candidatePatchDigest({ name: toolName, input: args, output: {} });
  return Boolean(digest && (brief.disprovenPatchDigests ?? []).includes(digest));
}

export function failedCandidateBlocksExecution(brief) {
  return Boolean(brief && ['rollback_failed', 'rollback_unverified', 'infrastructure'].includes(brief.status));
}

export function failedCandidateAllowsDispatch(brief, toolName, args) {
  if (!failedCandidateBlocksExecution(brief)) return true;
  return isCandidateRollback({ kind: 'tool', name: toolName, input: args, status: 'ok' });
}

export function failedCandidateFinishGuard(brief, { verificationRequired = false } = {}) {
  if (!brief || brief.schema !== FAILED_CANDIDATE_SCHEMA) return null;
  if (brief.status === 'verified') return null;
  if (['rollback_failed', 'rollback_unverified', 'failed_unrestored', 'infrastructure'].includes(brief.status)) {
    return {
      reason: 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED',
      blocked: true,
      message: 'A candidate failed and the workspace rollback is not verified. Stop and reconcile the exact restored revision before any new mutation. ' + formatFailedCandidateEvidence(brief)
    };
  }
  if (brief.status === 'correction_untested') {
    return {
      reason: 'FAILED_CANDIDATE_RETEST_REQUIRED',
      message: 'The replacement patch has not been retested. Run the same check on the current revision before claiming a repair. ' + formatFailedCandidateEvidence(brief)
    };
  }
  if (brief.status === 'awaiting_verification' && verificationRequired !== true) return null;
  if (brief.status === 'awaiting_verification' || brief.status === 'awaiting_correction') {
    return {
      reason: brief.status === 'awaiting_verification' ? 'FAILED_CANDIDATE_VERIFICATION_REQUIRED' : 'FAILED_CANDIDATE_UNRESOLVED',
      message: 'A failed candidate is not a finished repair. Use the recorded counterevidence, apply a different patch, retest, and obtain digest-bound independent verification. ' + formatFailedCandidateEvidence(brief)
    };
  }
  return null;
}

function productSourceCwd(cwd) {
  if (typeof cwd !== 'string') return false;
  if (cwd === '/opt/nyaninja-source' || cwd.startsWith('/opt/nyaninja-source/')) return true;
  return /^\/opt\/nyaninja-missions\/[A-Za-z0-9._-]+\/source(?:\/|$)/.test(cwd);
}

export function findReusableTerminalTest({ receipts = [], command = null, cwd = null, fileDigest = null, patchSha256 = null } = {}) {
  if (!invokesTestRunner(command)) return null;
  const rows = Array.isArray(receipts) ? receipts : [];
  const productSource = productSourceCwd(cwd);
  let currentDigest = productSource
    ? (SHA256.test(patchSha256 ?? '') ? patchSha256 : null)
    : (SHA256.test(fileDigest ?? '') ? fileDigest : null);
  if (!currentDigest) {
    for (let index = rows.length - 1; index >= 0; index--) {
      const digest = productSource
        ? rows[index]?.output?.patchSha256
        : (rows[index]?.output?.fileDigest ?? rows[index]?.output?.sha256 ?? null);
      if (SHA256.test(digest ?? '')) { currentDigest = digest; break; }
    }
  }
  if (!currentDigest) return null;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    const observed = terminalTestObservation(row);
    if (!observed || !['failed', 'passed'].includes(observed.status)) continue;
    if (row.input?.command !== command) continue;
    if (cwd != null && (row.input?.cwd ?? null) !== cwd) continue;
    if (rows.slice(index + 1).some(entry => isCandidateMutation(entry) || isCandidateRollback(entry) ||
        (entry?.kind === 'tool' && entry.name === 'product_source_save_patch' && entry.status === 'ok'))) return null;
    const recorded = productSource
      ? row.output?.patchSha256
      : (row.output?.fileDigest ?? row.output?.sha256 ?? null);
    if (!SHA256.test(recorded ?? '') || recorded !== currentDigest) return null;
    return row;
  }
  return null;
}
