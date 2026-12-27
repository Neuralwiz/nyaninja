/**
 * Reuse verified read-only observations within one Operator run.
 * Matching is digest- and revision-bound. Any file-content or revision change
 * invalidates the prior receipt. Mutating tools are never reused.
 */
import { canonicalJson } from './journal.mjs';

const GITHUB_SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source']);
const WORKSPACE_SOURCE_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const LABORATORY_INSPECT_TOOLS = new Set(['mission_laboratory_inspect']);
const SEARCH_TOOLS = new Set(['workspace_search']);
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
    lineCount: Number.isSafeInteger(args.lineCount) && args.lineCount > 0 ? args.lineCount : 200,
    accountId: clip(args.accountId, 20)
  };
}

function normalizeLaboratoryInspectArgs(args = {}) {
  return {
    path: clip(args.path, 240),
    commitSha: COMMIT.test(args.commitSha ?? '') ? String(args.commitSha).toLowerCase() : null,
    offset: Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0,
    maxChars: Number.isSafeInteger(args.maxChars) && args.maxChars > 0 ? args.maxChars : 12000
  };
}

function normalizeWorkspaceArgs(args = {}) {
  return {
    path: clip(args.path, 240),
    offset: Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0,
    maxChars: Number.isSafeInteger(args.maxChars) && args.maxChars > 0 ? args.maxChars : 12000
  };
}

function normalizeSearchArgs(args = {}) {
  return {
    query: clip(args.query, 160),
    pathPrefix: clip(args.pathPrefix ?? args.path, 240) ?? ''
  };
}

function normalizeTerminalArgs(args = {}) {
  return {
    command: clip(args.command, 20000)?.replace(/\s+/g, ' ') ?? null,
    cwd: clip(args.cwd, 240)
  };
}

export function isReadOnlyProductSourceTerminal(args = {}) {
  const command = clip(args.command, 20000);
  if (!command) return false;
  if (TERMINAL_UNSAFE.test(command)) return false;
  return READ_ONLY_TERMINAL.test(command);
}

export function isReusableSourceRead(tool, args = {}) {
  if (!tool || typeof tool.name !== 'string') return false;
  if (GITHUB_SOURCE_TOOLS.has(tool.name) || WORKSPACE_SOURCE_TOOLS.has(tool.name) ||
      SEARCH_TOOLS.has(tool.name) || LABORATORY_INSPECT_TOOLS.has(tool.name)) {
    return tool.risk === 'read';
  }
  if (tool.name === 'terminal_exec') return isReadOnlyProductSourceTerminal(args);
  return false;
}

function normalizedArgs(toolName, args) {
  if (GITHUB_SOURCE_TOOLS.has(toolName)) return normalizeGithubArgs(args);
  if (WORKSPACE_SOURCE_TOOLS.has(toolName)) return normalizeWorkspaceArgs(args);
  if (LABORATORY_INSPECT_TOOLS.has(toolName)) return normalizeLaboratoryInspectArgs(args);
  if (SEARCH_TOOLS.has(toolName)) return normalizeSearchArgs(args);
  return normalizeTerminalArgs(args);
}

function contentDigest(entry) {
  const output = isRecord(entry?.output) ? entry.output : {};
  if (SHA256.test(output.sha256 ?? '')) return output.sha256;
  if (SHA256.test(output.contentSha256 ?? '')) return output.contentSha256;
  return null;
}

function successfulObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !isRecord(entry.output)) return false;
  if (entry.output.reused === true) return false;
  if (GITHUB_SOURCE_TOOLS.has(entry.name)) {
    if (entry.output.sourceRead === false || entry.output.status === 'incomplete') return false;
    return typeof entry.output.content === 'string' || Array.isArray(entry.output.matches) ||
      Array.isArray(entry.output.paths) || entry.output.sourceRead === true;
  }
  if (WORKSPACE_SOURCE_TOOLS.has(entry.name) || LABORATORY_INSPECT_TOOLS.has(entry.name)) {
    return typeof entry.output.content === 'string';
  }
  if (SEARCH_TOOLS.has(entry.name)) return Array.isArray(entry.output.matches);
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

function laterContentDigestChanged(receipts, fromIndex, path, priorDigest) {
  if (!path || !priorDigest) return false;
  return receipts.slice(fromIndex + 1).some(entry => {
    if (entry?.kind !== 'tool' || entry.status !== 'ok') return false;
    const observedPath = clip(entry.output?.path ?? entry.input?.path, 240);
    if (observedPath !== path) return false;
    const digest = contentDigest(entry);
    return Boolean(digest && digest !== priorDigest);
  });
}

function workspaceRevisionChanged(currentRevision, prior) {
  const priorRevision = Number.isSafeInteger(prior?.output?.workspaceRevision) ? prior.output.workspaceRevision : null;
  return Number.isSafeInteger(currentRevision) && priorRevision !== null && currentRevision !== priorRevision;
}

function workspaceObservationStale(receipts, fromIndex, path, currentRevision, currentDigest, prior) {
  const later = receipts.slice(fromIndex + 1);
  if (workspaceRevisionChanged(currentRevision, prior)) return true;
  if (path && later.some(entry => mutatedPaths(entry).includes(path))) return true;
  if (!path && later.some(entry => mutatedPaths(entry).length > 0 ||
      (entry?.name === 'terminal_exec' && entry.output?.workspaceSync && entry.output.workspaceSync.complete !== true) ||
      (entry?.name === 'terminal_exec' && ['ok', 'unknown', 'failed'].includes(entry.status) &&
        !isReadOnlyProductSourceTerminal(entry.input ?? {})) ||
      (entry?.name === 'product_source_checkout' && ['ok', 'unknown'].includes(entry.status)) ||
      (entry?.name === 'product_source_checkout' && entry.output?.preflight === 'BLOCKED'))) {
    return true;
  }
  const priorCommit = prior?.output?.commitSha ?? null;
  const laterCheckout = later.find(entry => entry?.name === 'product_source_checkout' && entry.status === 'ok');
  if (laterCheckout && typeof laterCheckout.output?.commitSha === 'string' &&
      typeof priorCommit === 'string' && laterCheckout.output.commitSha !== priorCommit) {
    return true;
  }
  const priorIdentity = prior?.output?.identitySha256 ?? prior?.output?.patchSha256 ?? null;
  const laterIdentity = [...later].reverse().find(entry =>
    typeof (entry?.output?.identitySha256 ?? entry?.output?.patchSha256) === 'string');
  if (typeof priorIdentity === 'string' && laterIdentity &&
      (laterIdentity.output.identitySha256 ?? laterIdentity.output.patchSha256) !== priorIdentity) {
    return true;
  }
  if (later.some(entry => WORKSPACE_MUTATION_TOOLS.has(entry?.name) && ['ok', 'unknown'].includes(entry.status) &&
      mutatedPaths(entry).length === 0)) {
    return true;
  }
  if (typeof currentDigest === 'string' && SHA256.test(currentDigest) &&
      typeof prior?.output?.inputDigest === 'string' && SHA256.test(prior.output.inputDigest) &&
      currentDigest !== prior.output.inputDigest) {
    return true;
  }
  if (laterContentDigestChanged(receipts, fromIndex, path, contentDigest(prior))) return true;
  return false;
}

/** Count mutations that can change a later identical source observation. */
export function sourceObservationEpoch(receipts = []) {
  let epoch = 0;
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool') continue;
    if (WORKSPACE_MUTATION_TOOLS.has(entry.name) && ['ok', 'unknown'].includes(entry.status)) {
      epoch++;
      continue;
    }
    if (entry.name === 'product_source_checkout' && ['ok', 'unknown'].includes(entry.status)) {
      epoch++;
      continue;
    }
    if (entry.name === 'terminal_exec' && ['ok', 'unknown', 'failed'].includes(entry.status) &&
        (!isReadOnlyProductSourceTerminal(entry.input ?? {}) ||
          (entry.output?.workspaceSync && entry.output.workspaceSync.complete !== true))) {
      epoch++;
    }
  }
  return epoch;
}

/**
 * Find a still-valid identical observation from this run.
 * Returns the original successful receipt, or null when a fresh observation is required.
 */
export function findReusableSourceRead({
  tool, args = {}, receipts = [], workspaceRevision = null, inputDigest = null, sourceCommitSha = null
} = {}) {
  if (!isReusableSourceRead(tool, args)) return null;
  const rows = Array.isArray(receipts) ? receipts : [];
  const wanted = canonicalJson(normalizedArgs(tool.name, args));
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (!successfulObservation(entry) || entry.name !== tool.name) continue;
    if (canonicalJson(normalizedArgs(entry.name, entry.input ?? {})) !== wanted) continue;
    if (GITHUB_SOURCE_TOOLS.has(tool.name) || LABORATORY_INSPECT_TOOLS.has(tool.name)) {
      if (githubCommitChanged(rows, index, entry.output?.commitSha ?? sourceCommitSha, sourceCommitSha)) continue;
      const path = clip(args.path ?? entry.input?.path ?? entry.output?.path, 512);
      if (laterContentDigestChanged(rows, index, path, contentDigest(entry))) continue;
      const laterMutation = rows.slice(index + 1).some(later =>
        later?.kind === 'tool' && ['ok', 'unknown'].includes(later.status) &&
        ['product_source_save_patch', 'mission_laboratory_construct', 'product_source_checkout', 'mission_laboratory_checkout'].includes(later.name));
      if (laterMutation) continue;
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
  return 'already observed at this revision, receipt ' + id;
}

export function reusedSourceReadOutput(prior) {
  return {
    reused: true,
    priorReceipt: prior?.id ?? null,
    note: reusedSourceReadNote(prior?.id),
    repository: prior?.output?.repository ?? prior?.input?.repository ?? null,
    path: prior?.output?.path ?? prior?.input?.path ?? null,
    query: prior?.output?.query ?? prior?.input?.query ?? null,
    commitSha: prior?.output?.commitSha ?? null,
    contentDigest: contentDigest(prior),
    workspaceRevision: Number.isSafeInteger(prior?.output?.workspaceRevision) ? prior.output.workspaceRevision : null
  };
}

function truncatedStoredText(value) {
  return typeof value === 'string' && (value.endsWith('…') || value.includes('[depth-limit]') ||
    value.includes('[circular]') || value.includes('…[truncated]') || value.includes('…[compacted]'));
}

function toolMessageText(message) {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) {
    return message.content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n');
  }
  return '';
}

/** True when the journal still holds the observation payload in full. */
export function observationOutputStoredInFull(prior) {
  if (!successfulObservation(prior)) return false;
  const output = prior.output;
  if (truncatedStoredText(output.content) || truncatedStoredText(output.stdout) || truncatedStoredText(output.stderr)) {
    return false;
  }
  if (GITHUB_SOURCE_TOOLS.has(prior.name)) {
    return typeof output.content === 'string' || Array.isArray(output.matches) || Array.isArray(output.paths);
  }
  if (WORKSPACE_SOURCE_TOOLS.has(prior.name) || LABORATORY_INSPECT_TOOLS.has(prior.name)) {
    return typeof output.content === 'string';
  }
  if (SEARCH_TOOLS.has(prior.name)) return Array.isArray(output.matches);
  if (prior.name === 'terminal_exec') return typeof output.stdout === 'string' || typeof output.stderr === 'string';
  return false;
}

/**
 * True when the prior receipt's tool message is still in `messages` uncompacted
 * and still contains the stored observation payload.
 */
export function priorObservationVisibleInFull(messages, prior) {
  // Journal storage may clip a long observation. If the current model context
  // still holds that receipt's payload, reuse it instead of fetching again.
  if (!successfulObservation(prior)) return false;
  const id = typeof prior?.id === 'string' ? prior.id : '';
  if (!/^r[1-9][0-9]{0,5}$/.test(id)) return false;
  const payload = typeof prior.output?.content === 'string' ? prior.output.content
    : typeof prior.output?.stdout === 'string' ? prior.output.stdout
      : Array.isArray(prior.output?.matches) ? JSON.stringify(prior.output.matches)
        : null;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'tool') continue;
    const text = toolMessageText(message);
    if (!text.includes('"receipt":"' + id + '"') && !text.includes('"receipt": "' + id + '"')) continue;
    if (text.includes('…[compacted]') || text.includes('…[truncated]')) return false;
    if (typeof payload === 'string' && payload.length) {
      const escaped = JSON.stringify(payload).slice(1, -1);
      if (!text.includes(payload) && !text.includes(escaped)) return false;
    }
    return true;
  }
  return false;
}

export function replayedSourceReadOutput(prior) {
  return {
    ...(isRecord(prior?.output) ? prior.output : {}),
    reused: true,
    replayed: true,
    priorReceipt: prior?.id ?? null,
    note: reusedSourceReadNote(prior?.id)
  };
}
