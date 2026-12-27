/**
 * Reuse identical read-only source receipts within one Operator run.
 * This is not a cache store: it only matches still-valid journal receipts
 * from the current run and never applies to mutating tools.
 */
import { canonicalJson } from './journal.mjs';

const GITHUB_SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source']);
const WORKSPACE_SOURCE_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const WORKSPACE_MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);
const READ_ONLY_TERMINAL = /^(?:rg|grep|cat|head|tail|wc|stat|file|ls|find|pwd)\b/;
const TERMINAL_UNSAFE = /[;&|<>`$\\]/;
const COMMIT = /^[a-f0-9]{40}$/i;
const SHA256 = /^[a-f0-9]{64}$/;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function clip(value, max) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function normalizeGithubArgs(args = {}) {
  return {
    repository: clip(args.repository, 201)?.toLowerCase() ?? null,
    ref: clip(args.ref, 255),
    path: clip(args.path, 512),
    prefix: clip(args.prefix, 512) ?? '',
    query: clip(args.query, 80),
    startLine: Number.isSafeInteger(args.startLine) && args.startLine > 0 ? args.startLine : 1,
    lineCount: Number.isSafeInteger(args.lineCount) && args.lineCount > 0 ? args.lineCount : 200
  };
}

function normalizeWorkspaceArgs(args = {}) {
  return {
    path: clip(args.path, 240),
    offset: Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0,
    maxChars: Number.isSafeInteger(args.maxChars) && args.maxChars > 0 ? args.maxChars : 12000
  };
}

function normalizeTerminalArgs(args = {}) {
  return {
    command: clip(args.command, 2000),
    cwd: clip(args.cwd, 240)
  };
}

export function isReadOnlyProductSourceTerminal(args = {}) {
  const command = clip(args.command, 2000);
  if (!command) return false;
  if (TERMINAL_UNSAFE.test(command)) return false;
  return READ_ONLY_TERMINAL.test(command);
}

export function isReusableSourceRead(tool, args = {}) {
  if (!tool || typeof tool.name !== 'string') return false;
  if (GITHUB_SOURCE_TOOLS.has(tool.name) || WORKSPACE_SOURCE_TOOLS.has(tool.name)) {
    return tool.risk === 'read';
  }
  if (tool.name === 'terminal_exec') return isReadOnlyProductSourceTerminal(args);
  return false;
}

function normalizedArgs(toolName, args) {
  if (GITHUB_SOURCE_TOOLS.has(toolName)) return normalizeGithubArgs(args);
  if (WORKSPACE_SOURCE_TOOLS.has(toolName)) return normalizeWorkspaceArgs(args);
  return normalizeTerminalArgs(args);
}

function successfulSourceRead(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !isRecord(entry.output)) return false;
  if (entry.output.reused === true) return false;
  if (GITHUB_SOURCE_TOOLS.has(entry.name)) {
    if (entry.output.sourceRead === false || entry.output.status === 'incomplete') return false;
    return typeof entry.output.content === 'string' || Array.isArray(entry.output.matches) ||
      Array.isArray(entry.output.paths) || entry.output.sourceRead === true;
  }
  if (WORKSPACE_SOURCE_TOOLS.has(entry.name)) return typeof entry.output.content === 'string';
  if (entry.name === 'terminal_exec') {
    return isReadOnlyProductSourceTerminal(entry.input ?? {}) &&
      (entry.output.exitCode === 0 || entry.output.exitCode === undefined) &&
      entry.output.success !== false;
  }
  return false;
}

function mutatedPaths(entry) {
  if (entry?.kind !== 'tool' || !['ok', 'unknown'].includes(entry.status)) return [];
  if (entry.name === 'terminal_exec') {
    const sync = isRecord(entry.output?.workspaceSync) ? entry.output.workspaceSync : null;
    if (!sync) return [];
    const paths = [];
    for (const item of [...(Array.isArray(sync.saved) ? sync.saved : []), ...(Array.isArray(sync.deleted) ? sync.deleted : [])].slice(0, 24)) {
      const path = clip(typeof item === 'string' ? item : item?.path, 240);
      if (path) paths.push(path);
    }
    return paths;
  }
  if (!WORKSPACE_MUTATION_TOOLS.has(entry.name)) return [];
  const paths = [];
  const single = clip(entry.output?.path ?? entry.input?.path, 240);
  if (single) paths.push(single);
  if (Array.isArray(entry.input?.edits)) {
    for (const edit of entry.input.edits.slice(0, 24)) {
      const path = clip(edit?.path, 240);
      if (path) paths.push(path);
    }
  }
  return paths;
}

function githubCommitChanged(receipts, fromIndex, priorCommit, sourceCommitSha) {
  if (COMMIT.test(sourceCommitSha ?? '') && COMMIT.test(priorCommit ?? '') &&
      sourceCommitSha.toLowerCase() !== priorCommit.toLowerCase()) {
    return true;
  }
  for (const entry of receipts.slice(fromIndex + 1)) {
    const commit = COMMIT.test(entry?.output?.commitSha ?? '') ? entry.output.commitSha.toLowerCase() : null;
    if (commit && COMMIT.test(priorCommit ?? '') && commit !== priorCommit.toLowerCase()) return true;
  }
  return false;
}

function unnamedWorkspaceMutation(entry) {
  if (entry?.kind !== 'tool' || !['ok', 'unknown'].includes(entry.status)) return false;
  if (entry.name === 'terminal_exec') {
    return Boolean(entry.output?.workspaceSync) && mutatedPaths(entry).length === 0 &&
      entry.output.workspaceSync.complete !== true;
  }
  if (!WORKSPACE_MUTATION_TOOLS.has(entry.name)) return false;
  return mutatedPaths(entry).length === 0;
}

function workspaceObservationStale(receipts, fromIndex, path, currentRevision, currentDigest, prior) {
  const later = receipts.slice(fromIndex + 1);
  if (path) {
    if (later.some(entry => mutatedPaths(entry).includes(path))) return true;
  } else if (later.some(entry => mutatedPaths(entry).length > 0 || unnamedWorkspaceMutation(entry))) {
    return true;
  }
  if (later.some(unnamedWorkspaceMutation)) return true;
  if (typeof currentDigest === 'string' && SHA256.test(currentDigest) &&
      typeof prior?.output?.inputDigest === 'string' && SHA256.test(prior.output.inputDigest) &&
      currentDigest !== prior.output.inputDigest) {
    return true;
  }
  const priorRevision = Number.isSafeInteger(prior?.output?.workspaceRevision) ? prior.output.workspaceRevision : null;
  if (Number.isSafeInteger(currentRevision) && priorRevision !== null && currentRevision !== priorRevision) {
    // A later named mutation of a different path does not stale this file.
    // An unexplained revision change does.
    const accounted = later.some(entry => mutatedPaths(entry).length > 0);
    if (!accounted || (path && later.some(entry => mutatedPaths(entry).includes(path)))) return true;
    if (!path) return true;
  }
  return false;
}

/**
 * Find a still-valid identical source read from this run.
 * Returns the original successful receipt, or null when a fresh read is required.
 */
export function findReusableSourceRead({
  tool, args = {}, receipts = [], workspaceRevision = null, inputDigest = null, sourceCommitSha = null
} = {}) {
  if (!isReusableSourceRead(tool, args)) return null;
  const rows = Array.isArray(receipts) ? receipts : [];
  const wanted = canonicalJson(normalizedArgs(tool.name, args));
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (!successfulSourceRead(entry) || entry.name !== tool.name) continue;
    if (canonicalJson(normalizedArgs(entry.name, entry.input ?? {})) !== wanted) continue;
    if (GITHUB_SOURCE_TOOLS.has(tool.name)) {
      if (githubCommitChanged(rows, index, entry.output?.commitSha ?? sourceCommitSha, sourceCommitSha)) continue;
    } else {
      const path = WORKSPACE_SOURCE_TOOLS.has(tool.name)
        ? clip(args.path ?? entry.input?.path ?? entry.output?.path, 240)
        : null;
      if (workspaceObservationStale(rows, index, path, workspaceRevision, inputDigest, entry)) continue;
    }
    return entry;
  }
  return null;
}

export function reusedSourceReadNote(priorReceiptId) {
  const id = typeof priorReceiptId === 'string' && /^r[1-9][0-9]{0,5}$/.test(priorReceiptId)
    ? priorReceiptId : 'prior';
  return 'already read at this revision, receipt ' + id;
}

export function reusedSourceReadOutput(prior) {
  return {
    reused: true,
    priorReceipt: prior?.id ?? null,
    note: reusedSourceReadNote(prior?.id),
    repository: prior?.output?.repository ?? prior?.input?.repository ?? null,
    path: prior?.output?.path ?? prior?.input?.path ?? null,
    commitSha: prior?.output?.commitSha ?? null,
    workspaceRevision: Number.isSafeInteger(prior?.output?.workspaceRevision) ? prior.output.workspaceRevision : null
  };
}
