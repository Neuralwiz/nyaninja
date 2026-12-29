import { isProductSourceCheckCwd, workspaceCheck } from './engineering-check.mjs';
import {
  browserComputerObservation,
  browserObservationStaleReason,
  composeComputerKnowledge,
  isLinuxComputerMutation,
  linuxComputerObservation,
  linuxObservationStaleReason
} from './computer-working-set.mjs';
import { composeObservationBatch, observationBatchRemainsIncomplete } from './observation-batch.mjs';
import { constructionProductUnderstanding } from './construction-finish-guard.mjs';

const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/i;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;
const SYMBOL = /^[A-Za-z_$][\w$]{2,79}$/;
const FUNCTION = /^([A-Za-z_$][\w$]{2,79})\s*\(/;
const SOURCE_QUERY = /^[^\u0000-\u001f\u007f]{3,80}$/;
const SOURCE_TOOLS = new Set([
  'github_inspect_public_source',
  'github_inspect_source',
  'mission_repository_observe'
]);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function queryFromLocator(locator) {
  const value = String(locator ?? '').trim();
  if (!SOURCE_QUERY.test(value)) return null;
  return value;
}

/**
 * Classify an investigation locator before a source tool is chosen.
 * A URL path, HTTP route, file path, symbol and function are different kinds
 * of evidence and must not be treated as interchangeable file names.
 */
export function classifyInvestigationTarget(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return Object.freeze({ kind: 'empty', locator: null, query: null });
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const locator = url.pathname || '/';
      return Object.freeze({
        kind: 'url',
        locator,
        host: url.host,
        query: queryFromLocator(locator === '/' ? url.host : locator)
      });
    } catch {
      return Object.freeze({ kind: 'url', locator: raw, query: queryFromLocator(raw) });
    }
  }
  const methodRoute = HTTP_METHOD.exec(raw);
  if (methodRoute) {
    return Object.freeze({
      kind: 'http_route',
      locator: methodRoute[2],
      method: methodRoute[1].toUpperCase(),
      query: queryFromLocator(methodRoute[2])
    });
  }
  if (raw.startsWith('/') && FILE_EXTENSION.test(raw) && !/\s/.test(raw)) {
    return Object.freeze({ kind: 'file_path', locator: raw.replace(/^\/+/, ''), query: null });
  }
  if (raw.startsWith('/') && !/\s/.test(raw)) {
    return Object.freeze({ kind: 'http_route', locator: raw, query: queryFromLocator(raw) });
  }
  const fn = FUNCTION.exec(raw);
  if (fn) {
    return Object.freeze({ kind: 'function', locator: fn[1], query: queryFromLocator(fn[1]) });
  }
  if ((raw.includes('/') || FILE_EXTENSION.test(raw)) && !/\s/.test(raw) && !raw.includes('..')) {
    return Object.freeze({ kind: 'file_path', locator: raw, query: fallbackQueryFromPath(raw) });
  }
  if (SYMBOL.test(raw)) {
    return Object.freeze({ kind: 'symbol', locator: raw, query: queryFromLocator(raw) });
  }
  return Object.freeze({ kind: 'unknown', locator: raw, query: queryFromLocator(raw) });
}

export function fallbackQueryFromPath(path) {
  const value = String(path ?? '').trim();
  if (!value) return null;
  const base = value.split('/').filter(Boolean).at(-1) ?? '';
  const stem = base.replace(FILE_EXTENSION, '');
  return queryFromLocator(stem.length >= 3 ? stem : base);
}

/**
 * Rewrite a source-inspect request so a route, URL, symbol or function is
 * searched instead of being opened as a file path.
 */
export function resolveSourceInspectionRequest({ path = null, query = null, prefix = '' } = {}) {
  const classifiedPath = path == null || path === '' ? null : classifyInvestigationTarget(path);
  const classifiedQuery = query == null || query === '' ? null : classifyInvestigationTarget(query);
  if (classifiedQuery && classifiedQuery.kind !== 'file_path' && classifiedQuery.query) {
    return Object.freeze({
      path: null,
      query: classifiedQuery.query,
      prefix,
      targetKind: classifiedQuery.kind,
      rewritten: classifiedQuery.kind !== 'unknown' || classifiedQuery.query !== String(query).trim(),
      original: String(query)
    });
  }
  if (query != null && query !== '') {
    return Object.freeze({
      path: classifiedPath?.kind === 'file_path' ? classifiedPath.locator : null,
      query: String(query),
      prefix,
      targetKind: classifiedPath?.kind ?? 'unknown',
      rewritten: false,
      original: path ?? query
    });
  }
  if (!classifiedPath) {
    return Object.freeze({
      path: null, query: null, prefix, targetKind: 'manifest', rewritten: false, original: null
    });
  }
  if (classifiedPath.kind === 'file_path') {
    return Object.freeze({
      path: classifiedPath.locator,
      query: null,
      prefix,
      targetKind: 'file_path',
      rewritten: classifiedPath.locator !== String(path),
      original: String(path)
    });
  }
  if (classifiedPath.query) {
    return Object.freeze({
      path: null,
      query: classifiedPath.query,
      prefix,
      targetKind: classifiedPath.kind,
      rewritten: true,
      original: String(path)
    });
  }
  return Object.freeze({
    path: String(path),
    query: null,
    prefix,
    targetKind: classifiedPath.kind,
    rewritten: false,
    original: String(path)
  });
}

function receiptFailureCode(entry) {
  const output = entry?.output;
  if (typeof output === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output)) return output;
  if (isRecord(output)) {
    for (const key of ['failureCode', 'error', 'reason', 'code', 'publicError']) {
      if (typeof output[key] === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output[key])) return output[key];
    }
  }
  return null;
}

function contentFingerprint(output) {
  if (!isRecord(output)) return null;
  if (typeof output.content === 'string') return output.path + ':' + output.content;
  if (Array.isArray(output.matches)) {
    return output.matches.map(item => (item?.path ?? '') + ':' + (item?.line ?? '') + ':' + (item?.text ?? '')).join('|');
  }
  return null;
}

function sourceWasRead(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) return false;
  const output = entry.output;
  if (!isRecord(output)) return false;
  if (output.sourceRead === false) return false;
  if (output.status === 'incomplete') return false;
  if (typeof output.content === 'string' && output.content.length > 0) return true;
  if (Array.isArray(output.matches) && output.matches.length > 0) return true;
  if (entry.name === 'workspace_search' && Array.isArray(output.matches) && output.matches.length > 0) return true;
  return output.sourceRead === true;
}

const CHECKOUT_CONTENT_READ = /^(?:cat|head|tail)\s+\S/;
const CHECKOUT_READ_UNSAFE = /[\n\r;&|<>`$\\]/;
const CHECKOUT_COMMIT = /^[a-f0-9]{40}$/i;

function checkoutContentPaths(command) {
  if (typeof command !== 'string') return null;
  const trimmed = command.trim();
  if (!trimmed || CHECKOUT_READ_UNSAFE.test(trimmed) || !CHECKOUT_CONTENT_READ.test(trimmed)) return null;
  const paths = [];
  for (const token of trimmed.split(/\s+/).slice(1)) {
    if (/^-[A-Za-z]+$/.test(token) || /^--[A-Za-z0-9-]+(?:=\S+)?$/.test(token) ||
        /^\d+$/.test(token) || /^-\d+$/.test(token) || /^\+\d+$/.test(token)) continue;
    if (token.startsWith('-')) return null;
    if (!/^[A-Za-z0-9_./-]+$/.test(token) || token.includes('..') || token.includes('\\')) return null;
    if (token.startsWith('/') && token !== '/opt/nyaninja-source' && !token.startsWith('/opt/nyaninja-source/') &&
        !/^\/opt\/nyaninja-missions\/[A-Za-z0-9._-]+\/source(?:\/|$)/.test(token)) return null;
    if (token === '/opt/nyaninja-source' || token.endsWith('/')) return null;
    paths.push(token);
  }
  return paths.length ? paths : null;
}

// A leading read in a successful && chain has run. Later segments may do other
// work, but nothing may redirect, background or override the chain's exit status.
function leadingCheckoutContentPaths(command) {
  const direct = checkoutContentPaths(command);
  if (direct || typeof command !== 'string' || !command.includes('&&')) return direct;
  const segments = command.split('&&');
  if (segments.some(segment => !segment.trim() || /[\n\r;&|<>`$\\]/.test(segment))) return null;
  return checkoutContentPaths(segments[0]);
}

function laboratoryReceiptVerified(entry) {
  return entry?.kind === 'tool' && entry.status === 'ok' && entry.output?.verification === 'passed' &&
    /^[a-f0-9]{64}$/.test(entry.output?.resultDigest ?? '') && CHECKOUT_COMMIT.test(entry.output?.commitSha ?? '');
}

function verifiedCheckoutCommit(rows, beforeIndex) {
  const prior = rows.slice(0, beforeIndex < 0 ? rows.length : beforeIndex);
  const checkout = [...prior].reverse().find(entry =>
    (entry?.kind === 'tool' && entry.name === 'product_source_checkout' && entry.status === 'ok' &&
      CHECKOUT_COMMIT.test(entry.output?.commitSha ?? '')) ||
    (entry?.name === 'mission_laboratory_checkout' && laboratoryReceiptVerified(entry)));
  return checkout?.output?.commitSha ?? null;
}

function checkoutSourceWasRead(entry, rows) {
  if (entry?.name === 'mission_laboratory_inspect') {
    return laboratoryReceiptVerified(entry) && entry.output.commitSha === entry.input?.commitSha &&
      entry.output.path === entry.input?.path && /^[a-f0-9]{64}$/.test(entry.output.sha256 ?? '') &&
      typeof entry.output.content === 'string' && entry.output.content.length > 0;
  }
  if (entry?.kind !== 'tool' || entry.name !== 'terminal_exec' || entry.status !== 'ok') return false;
  const output = isRecord(entry.output) ? entry.output : {};
  if (output.success === false || output.timedOut === true) return false;
  if (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0) return false;
  if (typeof output.stdout !== 'string' || !output.stdout.trim()) return false;
  const cwd = entry.input?.cwd ?? output.session?.cwd;
  if (!isProductSourceCheckCwd(cwd)) return false;
  if (!leadingCheckoutContentPaths(entry.input?.command)) return false;
  return Boolean(verifiedCheckoutCommit(rows, rows.indexOf(entry)));
}

/**
 * Derive the current source-knowledge state from journal receipts.
 * A failed or incomplete source call is not a successful read.
 */
export function composeSourceKnowledgeState(receipts = []) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const attempts = rows.filter(entry => entry?.kind === 'tool' && SOURCE_TOOLS.has(entry.name));
  const checkoutReads = rows.filter(entry => checkoutSourceWasRead(entry, rows));
  const reads = [...attempts.filter(sourceWasRead), ...checkoutReads];
  const failed = attempts.filter(entry => ['failed', 'blocked', 'unknown'].includes(entry.status) ||
    entry.output?.sourceRead === false || entry.output?.status === 'incomplete');
  const fingerprints = new Map();
  const hashes = new Map();
  let contradicted = false;
  for (const entry of reads) {
    // A Laboratory checkout is edited in place, so a later read may legitimately differ.
    if (entry.name === 'mission_laboratory_inspect') continue;
    const key = String(entry.output?.path ?? entry.input?.path ?? entry.output?.query ?? entry.input?.query ?? entry.name);
    const fingerprint = contentFingerprint(entry.output);
    if (fingerprint) {
      const prior = fingerprints.get(key);
      if (prior && prior !== fingerprint) contradicted = true;
      fingerprints.set(key, fingerprint);
    }
    const hash = typeof entry.output?.contentSha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.output.contentSha256)
      ? entry.output.contentSha256 : null;
    const commitSha = typeof entry.output?.commitSha === 'string' ? entry.output.commitSha : '';
    if (hash) {
      const hashKey = commitSha + ':' + key;
      const priorHash = hashes.get(hashKey);
      if (priorHash && priorHash !== hash) contradicted = true;
      hashes.set(hashKey, hash);
    }
  }
  const lastAttempt = checkoutReads.at(-1) ?? attempts.at(-1) ?? null;
  const lastFailure = failed.at(-1) ?? null;
  const alternativeTried = attempts.some(entry =>
    entry.status === 'ok' && (entry.input?.query || entry.output?.alternativeStrategy === 'query' || entry.output?.rewritten === true));
  const rateLimited = failed.some(entry => receiptFailureCode(entry) === 'GITHUB_RATE_LIMITED');
  const sourceRead = reads.length > 0 && !contradicted;
  const applies = attempts.length > 0 || checkoutReads.length > 0;
  let knowledgeState = 'not_attempted';
  if (contradicted) knowledgeState = 'contradicted';
  else if (sourceRead) knowledgeState = 'source_read';
  else if (applies) knowledgeState = 'source_not_read';
  const commitSha = [...reads].reverse().map(entry => entry.output?.commitSha).find(value => typeof value === 'string')
    ?? (checkoutReads.length ? verifiedCheckoutCommit(rows, rows.length) : null);
  return Object.freeze({
    schema: 'nyaninja/source-knowledge-state/v1',
    applies,
    sourceRead,
    checkoutSourceRead: checkoutReads.length > 0 && !contradicted,
    contradicted,
    knowledgeState,
    incomplete: applies && (!sourceRead || contradicted),
    attemptCount: attempts.length,
    successfulReads: reads.length,
    failedReads: failed.length,
    lastTool: lastAttempt?.name ?? null,
    lastFailureCode: lastFailure ? receiptFailureCode(lastFailure) : null,
    alternativeTried,
    alternativeAvailable: applies && !sourceRead && !rateLimited,
    rateLimited,
    commitSha,
    caveat: 'A failed or incomplete source call is not evidence that the source was read.'
  });
}

export function formatSourceKnowledgeInstruction(state) {
  if (!state?.applies) return null;
  if (state.contradicted) {
    return 'SOURCE KNOWLEDGE STATE: observations contradict each other. Do not pick a root cause or patch until a later authorized read resolves the contradiction. Classify the result as incomplete.';
  }
  if (state.sourceRead) {
    return 'SOURCE KNOWLEDGE STATE: source was read' +
      (state.commitSha ? ' at commit ' + state.commitSha : '') +
      '. Bind technical conclusions and any proposed patch to that evidence. A tool receipt is not independent outcome verification.';
  }
  return 'SOURCE KNOWLEDGE STATE: the source was not read. A failed or incomplete source call changes the knowledge state and must not be treated as a successful read. ' +
    (state.alternativeAvailable
      ? 'Try one authorized alternative read, such as a content query for a route, symbol or missing path, if it is still within budget. '
      : 'No further unauthenticated retry is authorized. ') +
    'Preserve uncertainty and classify the result as incomplete. Do not invent a root cause or patch.';
}

export function sourceInspectionRemainsIncomplete(receipts = [], { sourceInspectRequested = true } = {}) {
  const state = composeSourceKnowledgeState(receipts);
  if (state.incomplete) return true;
  if (sourceInspectRequested !== true) return false;
  const rows = Array.isArray(receipts) ? receipts : [];
  const diagnoseAttempted = rows.some(entry => entry?.kind === 'tool' && entry.name === 'github_diagnose_source');
  return diagnoseAttempted && !state.sourceRead;
}

export function sourceInvestigationFinishGuard(receipts = []) {
  const state = composeSourceKnowledgeState(receipts);
  const batch = composeObservationBatch({ receipts });
  if (batch?.status === 'conflict') {
    return {
      reason: 'SOURCE_HASH_CONFLICT',
      message: 'Conflicting content hashes were observed for the same revision and path. Fail closed, re-read the exact commit, and do not treat either observation as established.'
    };
  }
  if (state.sourceRead && batch && observationBatchRemainsIncomplete(batch) && state.checkoutSourceRead !== true) {
    return {
      reason: 'SOURCE_INCOMPLETE',
      message: 'The observation batch is incomplete. Missing files and unread source stay incomplete. Do not invent a root cause or patch.'
    };
  }
  if (state.sourceRead) return null;
  const rows = Array.isArray(receipts) ? receipts : [];
  const diagnose = [...rows].reverse().find(entry => entry?.kind === 'tool' && entry.name === 'github_diagnose_source');
  const checkoutCommit = verifiedCheckoutCommit(rows, rows.length);
  if (!state.applies) {
    if (!diagnose) return null;
    const publicError = typeof diagnose.output?.publicError === 'string' ? diagnose.output.publicError : null;
    const connection = typeof diagnose.output?.connection === 'string' ? diagnose.output.connection : null;
    if (publicError === 'GITHUB_RATE_LIMITED' && connection === 'connected') {
      return {
        reason: 'SOURCE_NOT_READ',
        message: 'Unauthenticated GitHub diagnosis was rate-limited, but a project installation identity is connected. Read the same public source with that authorized identity through github_inspect_source, or product_source_checkout followed by a content read such as cat of the failing file. Do not retry the unauthenticated call and do not treat diagnosis or checkout as a source read.'
      };
    }
    if (publicError === 'GITHUB_RATE_LIMITED') {
      return {
        reason: 'SOURCE_INCOMPLETE',
        message: 'GitHub diagnosis was rate-limited and no authorized read identity is available. Report the blocker, preserve uncertainty, and classify the result as incomplete. Do not invent a root cause or patch.'
      };
    }
    return {
      reason: 'SOURCE_NOT_READ',
      message: checkoutCommit
        ? 'Repository diagnosis and product_source_checkout are not source reads. Read the failing file from the verified checkout with terminal_exec, for example cat of that path in /opt/nyaninja-source, or inspect it with github_inspect_public_source or github_inspect_source. Answer only from that receipt. If the read cannot run, report the result as incomplete.'
        : 'Repository diagnosis is not a source read. Inspect the requested file or query with github_inspect_public_source or github_inspect_source, then answer only from that receipt. If the read cannot run, report the result as incomplete.'
    };
  }
  if (state.alternativeAvailable && !state.alternativeTried) {
    return {
      reason: 'SOURCE_NOT_READ',
      message: 'The requested source has not been read. A failed path read is not source evidence. Search with github_inspect_public_source query for the route, symbol or missing name, then answer only from the resulting receipt. If that alternative also fails, report the result as incomplete.'
    };
  }
  return {
    reason: 'SOURCE_INCOMPLETE',
    message: 'The requested source remains unread or contradicted. Report the exact blocker, preserve uncertainty, and classify the result as incomplete. Do not invent a root cause or patch.'
  };
}

const SOURCE_FACT = /\b(?:root cause|rotorsak|the handler|handler(?:n)?|returns|returnerar|implemented in|implementerad i|the code|koden|because the (?:route|handler|function)|eftersom (?:routen|handlern|funktionen))\b/i;
const ADMITS_GAP = /\b(?:incomplete|ofullständig(?:t)?|not read|was not read|kunde inte läsa|lästes inte|unread|unverified|overifierad|contradict(?:ion|ed)?|motstrid\w*|preserve uncertainty|behåll(?:er)? osäkerheten)\b/i;

export function unsubstantiatedSourceClaim(text, receipts = []) {
  const state = composeSourceKnowledgeState(receipts);
  if (!state.applies) return null;
  const answer = String(text ?? '');
  if (state.contradicted && SOURCE_FACT.test(answer) && !ADMITS_GAP.test(answer)) {
    return 'CONTRADICTED_SOURCE_CLAIM';
  }
  if (!state.sourceRead && SOURCE_FACT.test(answer) && !ADMITS_GAP.test(answer)) {
    return 'UNSUBSTANTIATED_SOURCE_CLAIM';
  }
  return null;
}

export const OBSERVATION_WORKING_SET_SCHEMA = 'nyaninja/observation-working-set/v1';
const WORKSPACE_READ_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const WORKSPACE_MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);
const CHECK_TOOLS = new Set(['terminal_exec', 'project_build', 'run_tests']);
const PENDING_CHECK_STATUSES = new Set([
  'unknown', 'not_run', 'blocked', 'running', 'queued', 'cancelled', 'in_progress', 'awaiting_input', 'awaiting_approval'
]);
const SHA256 = /^[a-f0-9]{64}$/;

function terminalCheckCommand(entry) {
  // A digest is runtime evidence for an exact workspace check. It is never
  // sufficient by itself: a self-declared hash on `ls` is not a check.
  return Boolean(workspaceCheck(entry?.input));
}

function stampedCheckInputsDigest(entry) {
  return SHA256.test(entry?.output?.checkInputsDigest ?? '');
}

/**
 * Classify an engineering check receipt. Observation, execution and independent
 * verification stay distinct: a successful terminal command is not a passed test
 * unless it is an exact check invocation or a dedicated check tool.
 */
export function classifyEngineeringCheck(entry) {
  if (entry?.kind !== 'tool' || !CHECK_TOOLS.has(entry.name)) return null;
  const output = entry.output;
  if (entry.name === 'terminal_exec' && !terminalCheckCommand(entry)) return null;
  if (PENDING_CHECK_STATUSES.has(entry.status) || PENDING_CHECK_STATUSES.has(output?.status)) return 'not_run';
  if (entry.status === 'failed' || output?.status === 'failed' || output?.ok === false ||
      (Number.isSafeInteger(output?.exitCode) && output.exitCode !== 0)) return 'failed';
  if (entry.name === 'project_build') {
    if (entry.status === 'ok' && output?.schema === 'nyaninja/project-build-result/v1' &&
        output?.status === 'commands_passed') return 'passed';
    if (entry.status === 'ok' && (output?.status === 'passed' || output?.ok === true)) return 'passed';
    return 'not_run';
  }
  if (entry.name === 'terminal_exec') {
    // Passed terminal checks must be bound to the worker-stamped input digest.
    if (entry.status === 'ok' && output?.exitCode === 0 && stampedCheckInputsDigest(entry)) return 'passed';
    return 'not_run';
  }
  if (entry.status === 'ok' && (output?.exitCode === 0 || output?.status === 'passed' || output?.ok === true)) return 'passed';
  return 'not_run';
}

const OPS_CLOUDFLARE_WRITE_ACTIONS = new Set(['create_service_token', 'attach_service_auth_policy']);
const COMMIT = /^[a-f0-9]{7,64}$/i;
const clip = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function observationPath(entry) {
  return clip(entry?.output?.path ?? entry?.input?.path, 240);
}

function observationExcerpt(output) {
  if (typeof output?.content === 'string' && output.content) return output.content.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (Array.isArray(output?.matches) && output.matches.length) {
    return output.matches.slice(0, 3).map(item =>
      [item?.path, item?.line, item?.text].filter(value => value != null && value !== '').join(':')
    ).join(' | ').slice(0, 180);
  }
  return null;
}

function workspaceObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !WORKSPACE_READ_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const path = observationPath(entry);
  if (!path || typeof output.content !== 'string') return null;
  const sha256 = SHA256.test(output.sha256 ?? '') ? output.sha256 : null;
  const offset = Number.isSafeInteger(output.offset) ? output.offset : (Number.isSafeInteger(entry.input?.offset) ? entry.input.offset : 0);
  return {
    kind: 'workspace_file',
    tool: entry.name,
    path,
    receiptId: clip(entry.id, 200),
    sha256,
    version: Number.isSafeInteger(output.version) ? output.version : null,
    offset,
    workspaceRevision: Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null,
    excerpt: observationExcerpt(output),
    identity: JSON.stringify(['ws', path, sha256 ?? 'unknown', offset])
  };
}

function githubObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) return null;
  if (!sourceWasRead(entry)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const repository = clip(output.repository ?? entry.input?.repository, 201);
  const commitSha = COMMIT.test(output.commitSha ?? '') ? output.commitSha : null;
  const path = observationPath(entry);
  const query = clip(output.query ?? entry.input?.query, 80);
  if (!repository || (!path && !query)) return null;
  const startLine = Number.isSafeInteger(output.startLine) ? output.startLine : (Number.isSafeInteger(entry.input?.startLine) ? entry.input.startLine : null);
  const contentSha256 = typeof output.contentSha256 === 'string' && /^[a-f0-9]{64}$/.test(output.contentSha256)
    ? output.contentSha256 : null;
  return {
    kind: 'github_source',
    tool: entry.name,
    path: path ?? null,
    query: query ?? null,
    receiptId: clip(entry.id, 200),
    repository,
    commitSha,
    startLine,
    contentSha256,
    excerpt: observationExcerpt(output),
    identity: 'gh:' + repository + ':' + (commitSha ?? 'unknown') + ':' + (path ?? query) + ':' + (startLine ?? 0) +
      (contentSha256 ? ':' + contentSha256 : '')
  };
}

function searchObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || entry.name !== 'workspace_search') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  if (!Array.isArray(output.matches) || !output.matches.length) return null;
  const query = clip(entry.input?.query ?? output.query, 160);
  if (!query) return null;
  return {
    kind: 'workspace_search',
    tool: entry.name,
    path: null,
    query,
    receiptId: clip(entry.id, 200),
    workspaceRevision: Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null,
    excerpt: observationExcerpt(output),
    identity: 'search:' + query + ':' + (clip(entry.input?.pathPrefix, 120) ?? '')
  };
}

function opsObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const obs = isRecord(output.observation) ? output.observation : null;
  if (entry.name === 'ops_http') {
    const host = clip(obs?.host, 120) ?? (() => { try { return new URL(output.url ?? entry.input?.url ?? '').hostname.toLowerCase(); } catch { return null; } })();
    if (!host) return null;
    const path = clip(obs?.path, 160) ?? '/';
    const status = Number.isInteger(output.status) ? output.status : (Number.isInteger(obs?.status) ? obs.status : null);
    const expectedStatus = Number.isInteger(output.expectedStatus) ? output.expectedStatus : (Number.isInteger(obs?.expectedStatus) ? obs.expectedStatus : null);
    const matchedExpected = typeof output.matchedExpected === 'boolean' ? output.matchedExpected : (expectedStatus !== null && status !== null ? status === expectedStatus : null);
    const method = clip(output.method ?? obs?.method ?? 'GET', 12) ?? 'GET';
    const usedSecretsCount = Array.isArray(output.usedSecrets) ? output.usedSecrets.length : (Number.isInteger(obs?.usedSecretsCount) ? obs.usedSecretsCount : 0);
    return {
      kind: 'ops_http',
      tool: 'ops_http',
      path: host + path,
      host,
      status,
      expectedStatus,
      matchedExpected,
      redirected: output.redirected === true || obs?.redirected === true,
      usedSecretsCount,
      receiptId: clip(entry.id, 200),
      excerpt: method + ' https://' + host + path + ' -> HTTP ' + (status ?? '?') + (expectedStatus !== null ? ' (expected ' + expectedStatus + ')' : ''),
      identity: 'ops:http:' + method + ':' + host + path + ':auth=' + (usedSecretsCount > 0 ? '1' : '0')
    };
  }
  if (entry.name === 'cloudflare_ops') {
    const action = clip(output.action ?? obs?.action ?? entry.input?.action, 64);
    if (!action) return null;
    const target = clip(output.scriptName ?? output.appId ?? obs?.scriptName ?? obs?.appId, 120);
    return {
      kind: 'ops_cloudflare',
      tool: 'cloudflare_ops',
      path: target ? action + ':' + target : action,
      action,
      isWrite: OPS_CLOUDFLARE_WRITE_ACTIONS.has(action),
      count: Number.isInteger(output.count) ? output.count : (Number.isInteger(obs?.count) ? obs.count : null),
      activeVersionTag: clip(obs?.activeVersionTag, 64),
      receiptId: clip(entry.id, 200),
      excerpt: 'cloudflare_ops ' + action + (target ? ' (' + target + ')' : '') + (obs?.activeVersionTag ? ' version ' + obs.activeVersionTag : ''),
      identity: 'ops:cf:' + action + ':' + (target ?? 'account')
    };
  }
  if (entry.name === 'secrets_list') {
    const readyNames = Array.isArray(obs?.readyNames)
      ? obs.readyNames.filter(n => typeof n === 'string').slice(0, 32)
      : Array.isArray(output.secrets)
        ? output.secrets.map(s => s?.name).filter(n => typeof n === 'string').slice(0, 32)
        : [];
    return {
      kind: 'ops_secrets',
      tool: 'secrets_list',
      path: 'vault:secrets',
      count: readyNames.length,
      readyNames,
      receiptId: clip(entry.id, 200),
      excerpt: 'vault secrets ready: ' + readyNames.length + (readyNames.length ? ' [' + readyNames.slice(0, 8).join(', ') + ']' : ''),
      identity: 'ops:secrets:list'
    };
  }
  return null;
}


function browserObservation(entry) {
  return browserComputerObservation(entry);
}

function linuxObservation(entry) {
  return linuxComputerObservation(entry);
}

function terminalFailed(entry) {
  const output = isRecord(entry?.output) ? entry.output : {};
  const text = [output.stdout, output.stderr].filter(value => typeof value === 'string').join('\n');
  const tapFailed = typeof entry?.input?.command === 'string' &&
    /(?:^|[\n;&|])\s*(?:node --test\b|npm test\b|npm run test\b)/.test(entry.input.command) &&
    (/(?:^|\n)not ok \d+/.test(text) || /(?:^|\n)# fail [1-9]\d*/.test(text));
  return entry?.status === 'failed' || output.ok === false || tapFailed ||
    (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0);
}

function terminalObservation(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'terminal_exec') return null;
  if (!['ok', 'failed'].includes(entry.status) && !terminalFailed(entry)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const command = clip(entry.input?.command, 160);
  if (!command) return null;
  const stdout = typeof output.stdout === 'string' ? output.stdout : '';
  const stderr = typeof output.stderr === 'string' ? output.stderr : '';
  const excerpt = (stderr || stdout).replace(/\s+/g, ' ').trim().slice(0, 180) || null;
  const exitCode = Number.isSafeInteger(output.exitCode) ? output.exitCode : null;
  const workspaceRevision = Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision
    : Number.isSafeInteger(output.workspaceSync?.revision) ? output.workspaceSync.revision : null;
  return {
    kind: 'terminal_command',
    tool: entry.name,
    path: command,
    command,
    receiptId: clip(entry.id, 200),
    exitCode,
    failed: terminalFailed(entry),
    workspaceRevision,
    excerpt,
    identity: JSON.stringify(['term', command, exitCode, excerpt ?? '', workspaceRevision ?? 'unknown'])
  };
}

function terminalSyncedPaths(entry) {
  if (entry?.kind !== 'tool' || entry.name !== 'terminal_exec' || !['ok', 'unknown'].includes(entry.status)) return [];
  const sync = isRecord(entry.output?.workspaceSync) ? entry.output.workspaceSync : null;
  if (!sync) return [];
  const paths = [];
  for (const item of [...(Array.isArray(sync.saved) ? sync.saved : []), ...(Array.isArray(sync.deleted) ? sync.deleted : [])].slice(0, 24)) {
    const path = clip(typeof item === 'string' ? item : item?.path, 240);
    if (path) paths.push(path);
  }
  return [...new Set(paths)];
}

function mutatedPaths(entry) {
  if (entry?.kind !== 'tool') return [];
  if (entry.name === 'terminal_exec') return terminalSyncedPaths(entry);
  if (!WORKSPACE_MUTATION_TOOLS.has(entry.name)) return [];
  if (!['ok', 'unknown'].includes(entry.status)) return [];
  const paths = [];
  const single = clip(entry.output?.path ?? entry.input?.path, 240);
  if (single) paths.push(single);
  if (Array.isArray(entry.input?.edits)) {
    for (const edit of entry.input.edits.slice(0, 24)) {
      const path = clip(edit?.path, 240);
      if (path) paths.push(path);
    }
  }
  if (Array.isArray(entry.output?.files)) {
    for (const file of entry.output.files.slice(0, 24)) {
      const path = clip(typeof file === 'string' ? file : file?.path, 240);
      if (path) paths.push(path);
    }
  }
  return [...new Set(paths)];
}

/**
 * A workspace mutation is accounted only when the receipt names every changed
 * path. An unnamed mutation, restore or incomplete terminal sync cannot prove
 * that an earlier file observation is still valid.
 */
function workspaceChangeAccounting(entry) {
  if (entry?.kind !== 'tool') return null;
  if (entry.name === 'terminal_exec') {
    const paths = terminalSyncedPaths(entry);
    if (paths.length) return { accounted: true, paths };
    if (entry.output?.workspaceSync && entry.output.workspaceSync.complete !== true) {
      return { accounted: false, paths: [] };
    }
    return null;
  }
  if (!WORKSPACE_MUTATION_TOOLS.has(entry.name) || !['ok', 'unknown'].includes(entry.status)) return null;
  const paths = mutatedPaths(entry);
  return paths.length ? { accounted: true, paths } : { accounted: false, paths: [] };
}

function laterWorkspaceChange(rows, index) {
  let accounted = false;
  let unaccounted = false;
  for (const later of rows.slice(index + 1)) {
    const change = workspaceChangeAccounting(later);
    if (!change) continue;
    if (change.accounted) accounted = true;
    else unaccounted = true;
  }
  return { accounted, unaccounted, known: accounted || unaccounted };
}

/**
 * Receipt-derived observation working set for the existing Operator loop.
 * Recomputed from the current journal. It is not a memory store, not permission
 * and not proof. Observations become stale when revision, commit or file hash change.
 */
export function composeObservationWorkingSet({
  receipts = [],
  workspaceRevision = null,
  repository = null,
  sourceCommitSha = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const invalidated = [];
  const seen = new Map();
  let repeatedIdenticalReads = 0;
  const pinnedRepository = clip(repository, 201);
  const pinnedCommit = COMMIT.test(sourceCommitSha ?? '') ? sourceCommitSha : null;
  let lastRepository = pinnedRepository;
  let lastCommit = pinnedCommit;
  const currentRevision = Number.isSafeInteger(workspaceRevision) && workspaceRevision >= 0 ? workspaceRevision : null;
  const computer = composeComputerKnowledge({ receipts: rows });
  const latestShaByPath = new Map();
  const latestGitHubHash = new Map();
  const githubHashSets = new Map();
  const mutated = new Map();
  const observeSourceIdentity = (repo, commit) => {
    if (pinnedRepository && repo && repo.toLowerCase() !== pinnedRepository.toLowerCase()) return;
    if (!pinnedRepository && repo && repo !== lastRepository) {
      lastRepository = repo;
      if (!pinnedCommit) lastCommit = null;
    }
    if (!pinnedCommit && COMMIT.test(commit ?? '')) lastCommit = commit;
  };

  for (const [index, entry] of rows.entries()) {
    if (entry?.kind === 'tool' && entry.status === 'ok' &&
        ['github_diagnose_source', 'product_source_checkout'].includes(entry.name) && isRecord(entry.output)) {
      observeSourceIdentity(clip(entry.output.repository ?? entry.input?.repository, 201), entry.output.commitSha);
    }
    const github = githubObservation(entry);
    if (github?.commitSha) observeSourceIdentity(github.repository, github.commitSha);
    if (github?.path && github.contentSha256) {
      const hashKey = (github.repository ?? '') + '@' + (github.commitSha ?? '') + ':' + github.path;
      latestGitHubHash.set(hashKey, github.contentSha256);
      if (!githubHashSets.has(hashKey)) githubHashSets.set(hashKey, new Set());
      githubHashSets.get(hashKey).add(github.contentSha256);
    }
    const workspace = workspaceObservation(entry);
    if (workspace?.path && workspace.sha256) latestShaByPath.set(workspace.path, workspace.sha256);
    for (const path of mutatedPaths(entry)) mutated.set(path, index);
  }

  for (const [index, entry] of rows.entries()) {
    const observation = workspaceObservation(entry) ?? githubObservation(entry) ?? searchObservation(entry) ?? opsObservation(entry) ?? browserObservation(entry) ?? linuxObservation(entry) ?? terminalObservation(entry);
    if (!observation) continue;
    let staleReason = null;
    if (observation.kind === 'workspace_file') {
      if (observation.path && mutated.has(observation.path) && mutated.get(observation.path) > index) {
        staleReason = 'file_mutated';
      } else if (observation.path && observation.sha256 && latestShaByPath.get(observation.path) &&
          latestShaByPath.get(observation.path) !== observation.sha256) {
        staleReason = 'file_hash_changed';
      } else {
        // Keep the file observation only when every later change names its paths
        // and this path was not among them. Unknown edits or an unexplained
        // revision change stay stale.
        const later = laterWorkspaceChange(rows, index);
        const revisionChanged = currentRevision !== null && observation.workspaceRevision !== null &&
          observation.workspaceRevision !== currentRevision;
        if (later.unaccounted || (revisionChanged && !later.known)) staleReason = 'workspace_revision_changed';
      }
    } else if (observation.kind === 'github_source') {
      if (lastCommit && observation.commitSha && observation.commitSha !== lastCommit) staleReason = 'commit_changed';
      else if (lastRepository && observation.repository && observation.repository.toLowerCase() !== lastRepository.toLowerCase()) staleReason = 'repository_changed';
      else if (observation.path && observation.contentSha256) {
        const hashKey = (observation.repository ?? '') + '@' + (observation.commitSha ?? '') + ':' + observation.path;
        const hashes = githubHashSets.get(hashKey);
        if (hashes && hashes.size > 1) staleReason = 'source_hash_conflict';
        else {
          const latest = latestGitHubHash.get(hashKey);
          if (latest && latest !== observation.contentSha256) staleReason = 'file_hash_changed';
        }
      }
    } else if (observation.kind === 'workspace_search' && currentRevision !== null &&
        observation.workspaceRevision !== null && observation.workspaceRevision !== currentRevision) {
      staleReason = 'workspace_revision_changed';
    } else if (observation.kind === 'browser_state') {
      staleReason = browserObservationStaleReason(observation, computer.latestBrowser);
    } else if (observation.kind === 'linux_computer' || observation.kind === 'linux_toolchain' || observation.kind === 'linux_job') {
      const laterMutation = rows.slice(index + 1).some(later => isLinuxComputerMutation(later));
      staleReason = linuxObservationStaleReason(observation, {
        laterMutation,
        latestDigest: computer.latestLinux?.digest ?? null
      });
    } else if (observation.kind === 'terminal_command') {
      if (currentRevision !== null && observation.workspaceRevision !== null && observation.workspaceRevision !== currentRevision) {
        staleReason = 'workspace_revision_changed';
      } else if ([...mutated.values()].some(mutatedAt => mutatedAt > index)) {
        staleReason = 'workspace_mutated';
      }
    }
    if (staleReason) {
      invalidated.push({ ...observation, staleReason });
      continue;
    }
    const prior = seen.get(observation.identity);
    if (prior) {
      repeatedIdenticalReads += 1;
      seen.delete(observation.identity);
    }
    seen.set(observation.identity, observation);
  }
  const retained = [...seen.values()];

  const source = composeSourceKnowledgeState(rows);
  const knowledgeGaps = [];
  if (source.applies && !source.sourceRead) knowledgeGaps.push('source_not_read');
  if (source.contradicted) knowledgeGaps.push('source_contradicted');
  if ([...githubHashSets.values()].some(hashes => hashes.size > 1)) knowledgeGaps.push('source_hash_conflict');
  const lastWrite = [...rows].reverse().find(entry => entry?.kind === 'tool' && entry.status === 'ok' &&
    (WORKSPACE_MUTATION_TOOLS.has(entry.name) || terminalSyncedPaths(entry).length > 0));
  if (lastWrite) {
    const laterCheck = rows.slice(rows.lastIndexOf(lastWrite) + 1).some(entry =>
      ['passed', 'failed'].includes(classifyEngineeringCheck(entry)) &&
      (lastWrite.historical === true || entry.historical !== true));
    if (!laterCheck) knowledgeGaps.push('check_missing_after_write');
  }
  const lastCheck = [...rows].reverse().find(entry => classifyEngineeringCheck(entry) !== null);
  if (classifyEngineeringCheck(lastCheck) === 'failed') knowledgeGaps.push('check_failed');
  const lastTerminal = [...rows].reverse().find(entry => entry?.kind === 'tool' && entry.name === 'terminal_exec');
  if (lastTerminal && classifyEngineeringCheck(lastTerminal) === null && terminalFailed(lastTerminal)) {
    knowledgeGaps.push('terminal_command_failed');
  }

  // Historical invalidations are audit evidence, not unresolved work if a fresh read supersedes them.
  const unresolvedInvalidations = invalidated.filter(old => !retained.some(fresh =>
    fresh.kind === old.kind && fresh.path === old.path &&
    (old.kind !== 'workspace_search' || fresh.query === old.query) &&
    (old.kind !== 'github_source' || (fresh.repository === old.repository && fresh.query === old.query)) &&
    (old.kind !== 'workspace_file' || fresh.offset === old.offset) &&
    (old.kind !== 'github_source' || fresh.startLine === old.startLine) &&
    (old.kind !== 'terminal_command' || fresh.command === old.command)));
  if (unresolvedInvalidations.length) knowledgeGaps.push('stale_observations_need_reread');
  const lastCheckout = [...rows].reverse().find(entry =>
    entry?.kind === 'tool' && entry.name === 'product_source_checkout');
  if (lastCheckout && lastCheckout.status === 'ok' && lastCheckout.output?.shallow === true) {
    knowledgeGaps.push('checkout_history_shallow');
  }
  if (lastCheckout && lastCheckout.status === 'ok' && Number.isSafeInteger(lastCheckout.output?.dirtyFiles) &&
      lastCheckout.output.dirtyFiles > 0) {
    knowledgeGaps.push('checkout_dirty_uncommitted');
  }
  // Ops expected-vs-observed checks and unverified ops mutations
  const latestOpsHttpByTarget = new Map();
  let lastOpsMutationIdx = -1;
  let lastOpsVerifyIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    const obs = opsObservation(rows[i]);
    if (!obs) continue;
    if (obs.kind === 'ops_http') {
      latestOpsHttpByTarget.set(obs.identity, obs);
      lastOpsVerifyIdx = i;
    } else if (obs.kind === 'ops_cloudflare') {
      if (obs.isWrite) lastOpsMutationIdx = i;
      else lastOpsVerifyIdx = i;
    }
  }
  if ([...latestOpsHttpByTarget.values()].some(obs => obs.matchedExpected === false)) {
    knowledgeGaps.push('ops_http_status_mismatch');
  }
  if (lastOpsMutationIdx >= 0 && lastOpsVerifyIdx < lastOpsMutationIdx) {
    knowledgeGaps.push('ops_mutation_unverified');
  }
  const engineeringReads = rows.some(entry => entry?.kind === 'tool' &&
    ['github_inspect_public_source', 'github_inspect_source', 'github_diagnose_source'].includes(entry.name));
  if (engineeringReads && !lastCheckout) knowledgeGaps.push('checkout_missing_for_large_repository');
  const product = constructionProductUnderstanding(rows);
  if (product?.inspection === 'not_run') knowledgeGaps.push('product_candidate_uninspected');
  if (product?.structuralStatus === 'failed') knowledgeGaps.push('product_structure_failed');
  if (product?.inspection === 'observed' && product.publishedRaster === 'not_published') {
    knowledgeGaps.push('product_raster_missing');
  }
  if (product?.inspection === 'observed' && product.visualInputs === 'not_supplied') {
    knowledgeGaps.push('product_visual_inputs_missing');
  }
  // Computer gaps change the next browser action; keep them ahead of the bound.
  const orderedGaps = [...computer.knowledgeGaps, ...knowledgeGaps];

  return Object.freeze({
    schema: OBSERVATION_WORKING_SET_SCHEMA,
    identity: Object.freeze({
      repository: lastRepository,
      commitSha: lastCommit,
      workspaceRevision: currentRevision
    }),
    failureFrames: Object.freeze(locateFailureFrames(rows).map(Object.freeze)),
    retained: Object.freeze(retained.slice(-8).map(item => Object.freeze(item))),
    invalidated: Object.freeze(invalidated.slice(-4).map(item => Object.freeze({
      path: item.path, tool: item.tool, receiptId: item.receiptId, staleReason: item.staleReason
    }))),
    radar: Object.freeze({
      repeatedIdenticalReads,
      retainedCount: retained.length,
      invalidatedCount: invalidated.length
    }),
    computer: Object.freeze({
      latestBrowser: computer.latestBrowser ? Object.freeze({
        receiptId: computer.latestBrowser.receiptId,
        authState: computer.latestBrowser.authState,
        domain: computer.latestBrowser.domain,
        url: computer.latestBrowser.url,
        digest: computer.latestBrowser.digest
      }) : null,
      latestLinux: computer.latestLinux ? Object.freeze({
        receiptId: computer.latestLinux.receiptId,
        digest: computer.latestLinux.digest,
        cpuSlots: computer.latestLinux.cpuSlots,
        availableMemoryBytes: computer.latestLinux.availableMemoryBytes,
        diskFreeBytes: computer.latestLinux.diskFreeBytes,
        activeRunnerJobs: computer.latestLinux.activeRunnerJobs,
        lostJobs: computer.latestLinux.lostJobs,
        availableTools: Object.freeze([...(computer.latestLinux.availableTools ?? [])]),
        imageIdentity: computer.latestLinux.imageIdentity ?? null,
        restoredFromSnapshot: computer.latestLinux.restoredFromSnapshot === true,
        processesPreserved: computer.latestLinux.processesPreserved === true,
        toolchainReused: computer.latestLinux.toolchainReused === true,
        environmentDigest: computer.latestLinux.environmentDigest ?? null,
        blender: computer.latestLinux.blender === true,
        mujoco: computer.latestLinux.mujoco === true,
        excerpt: computer.latestLinux.excerpt
      }) : null,
      escalation: computer.escalation ? Object.freeze({ ...computer.escalation }) : null
    }),
    product: product ? Object.freeze({ ...product }) : null,
    knowledgeGaps: Object.freeze([...new Set(orderedGaps)].slice(0, 12)),
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false })
  });
}

// Stack locations are candidate probes, never proof or authorization.
export function locateFailureFrames(receipts = []) {
  const check = receipts.findLast(row => classifyEngineeringCheck(row) !== null);
  if (!check || classifyEngineeringCheck(check) !== 'failed') return [];
  const output = check.output;
  const text = (typeof output === 'string' ? output : [output?.stderr, output?.stdout, output?.error, output?.message]
    .filter(value => typeof value === 'string').join('\n')).slice(-24000);
  const frames = new Map();
  for (const match of text.matchAll(/(?:^|[\s(])(?:\.\/)?((?:[\w@.-]+\/)*[\w@.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|py|rs|go|css)):(\d{1,7})(?::(\d{1,5}))?(?=[\s):,]|$)/gm)) {
    const [,path,line,column] = match;
    if (path.split('/').includes('..') || path.split('/').includes('node_modules')) continue;
    const key = path + ':' + line;
    if (!frames.has(key)) frames.set(key,{path,line:Number(line),column:column ? Number(column) : null});
    if (frames.size >= 12) break;
  }
  return [...frames.values()].slice(0,6);
}

export function formatObservationWorkingSet(workingSet) {
  if (!workingSet || workingSet.schema !== OBSERVATION_WORKING_SET_SCHEMA) return null;
  if (!workingSet.retained.length && !workingSet.invalidated.length && !workingSet.knowledgeGaps.length &&
      !workingSet.radar.repeatedIdenticalReads && !workingSet.identity.repository && !workingSet.identity.commitSha &&
      !Number.isSafeInteger(workingSet.identity.workspaceRevision) &&
      !workingSet.computer?.latestBrowser && !workingSet.computer?.latestLinux && !workingSet.computer?.escalation) {
    return null;
  }
  const identity = [
    workingSet.identity.repository ? 'repository ' + workingSet.identity.repository : null,
    workingSet.identity.commitSha ? 'commit ' + workingSet.identity.commitSha : null,
    Number.isSafeInteger(workingSet.identity.workspaceRevision) ? 'workspace revision ' + workingSet.identity.workspaceRevision : null
  ].filter(Boolean).join(', ') || 'unresolved';
  const retained = workingSet.retained.length
    ? workingSet.retained.map(item =>
      (item.receiptId ?? '?') + ' ' + item.tool + ' ' + (item.path ?? item.query ?? '') +
      (item.sha256 ? ' sha256 ' + item.sha256.slice(0, 12) : '') +
      (item.commitSha ? ' @' + item.commitSha.slice(0, 12) : '') +
      (item.excerpt ? ' :: ' + item.excerpt : '')
    ).join('\n')
    : '(none still valid)';
  const stale = workingSet.invalidated.length
    ? workingSet.invalidated.map(item => (item.path ?? item.tool) + ' (' + item.staleReason + ')').join('; ')
    : 'none';
  const gaps = workingSet.knowledgeGaps.length ? workingSet.knowledgeGaps.join(', ') : 'none';
  const browserComputer = workingSet.computer?.latestBrowser
    ? 'Computer: ' + [
        workingSet.computer.latestBrowser.authState,
        workingSet.computer.latestBrowser.domain,
        workingSet.computer.latestBrowser.url,
        workingSet.computer.latestBrowser.digest ? 'obs ' + workingSet.computer.latestBrowser.digest.slice(0, 12) : null
      ].filter(Boolean).join(' ') +
      (workingSet.computer.escalation
        ? '; escalation ' + (workingSet.computer.escalation.step ?? 'observe') +
          ' → ' + (workingSet.computer.escalation.action ?? 'browser_snapshot')
        : '') + '.'
    : workingSet.computer?.escalation
      ? 'Computer escalation: ' + (workingSet.computer.escalation.step ?? 'observe') +
        ' → ' + (workingSet.computer.escalation.action ?? 'browser_snapshot') + '.'
      : null;
  const linuxComputer = workingSet.computer?.latestLinux
    ? 'Linux computer: ' + (workingSet.computer.latestLinux.excerpt ?? 'observed') +
      '. Reuse this receipt until a later terminal, job or build changes the computer. Snapshot restore does not preserve running processes; reuse toolchain facts while the image identity is unchanged.'
    : null;
  const computer = [browserComputer, linuxComputer].filter(Boolean).join('\n') || null;
  return [
    'OBSERVATION WORKING SET (journal-derived; reuse still-valid receipts; not permission and not proof):',
    'Identity: ' + identity + '.',
    'Retained observations:\n' + retained,
    'Invalidated: ' + stale + '.',
    'Knowledge gaps: ' + gaps + '.',
    ...(computer ? [computer] : []),
    ...(workingSet.failureFrames?.length ? ['Failure location candidates (validate against current source; not root cause): ' + workingSet.failureFrames.map(frame => frame.path + ':' + frame.line).join(', ')] : []),
    workingSet.radar.repeatedIdenticalReads
      ? 'Radar: ' + workingSet.radar.repeatedIdenticalReads + ' repeated identical read(s). Reuse the retained receipt instead of reading the same unchanged source again.'
      : 'Radar: no repeated identical source reads in the current working set.',
    'A later mutation of the same file, a hash change, an unaccounted revision change or a commit change invalidates the matching observation. Unrelated files stay reusable when every later edit names its paths. Re-read only when the observation is stale.'
  ].join('\n');
}
