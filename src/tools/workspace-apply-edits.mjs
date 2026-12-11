/**
 * workspace_apply_edits: one hash-checked, atomic multi-file edit for the project workspace.
 *
 * Validation runs completely before anything is written (paths, write policy, duplicates,
 * limits, every expected sha256, every unified diff with strict context). Any failure
 * rejects the whole batch with a structured error per edit. The write itself is one CAS
 * batch in the project's Durable Object store (`applyWorkspaceEdits`), which re-checks all
 * hashes inside a single storage transaction, so a concurrent change also rejects everything.
 *
 * This is a tool adapter for the one agent loop: no loop, journal or store of its own.
 * Receipts carry paths, hashes and line counts only, never file content.
 */
import { createHash, randomUUID } from 'node:crypto';
import { normalizeProjectPath, isSensitiveProjectPath, authorizeProjectWorkspaceWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { USER_PROJECT_WRITE_PATHS } from '../policy/project-workspace-paths.mjs';

export const WORKSPACE_APPLY_EDITS_TOOL = 'workspace_apply_edits';
export const WORKSPACE_APPLY_EDITS_LIMITS = Object.freeze({
  maxEdits: 24,
  maxFileBytes: 256 * 1024,
  maxBatchBytes: 1024 * 1024,
  maxContentChars: 200000,
  maxDiffChars: 120000,
  readChunkChars: 24000
});
const HASH = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const byteLength = value => new TextEncoder().encode(value).byteLength;

export const WORKSPACE_APPLY_EDITS_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    edits: {
      type: 'array', minItems: 1, maxItems: WORKSPACE_APPLY_EDITS_LIMITS.maxEdits,
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', minLength: 1, maxLength: 240 },
          expected_sha256: { type: ['string', 'null'], maxLength: 64 },
          new_content: { type: 'string', maxLength: WORKSPACE_APPLY_EDITS_LIMITS.maxContentChars },
          unified_diff: { type: 'string', minLength: 1, maxLength: WORKSPACE_APPLY_EDITS_LIMITS.maxDiffChars },
          replace: {
            type: 'object',
            properties: {
              old_string: { type: 'string', minLength: 1, maxLength: 48000 },
              new_string: { type: 'string', maxLength: 48000 },
              replace_all: { type: 'boolean' }
            },
            required: ['old_string', 'new_string'], additionalProperties: false
          },
          delete: { type: 'boolean', enum: [true] }
        },
        required: ['path', 'expected_sha256'], additionalProperties: false
      }
    },
    dry_run: { type: 'boolean' }
  },
  required: ['edits'], additionalProperties: false
});

/** Parse a unified diff into hunks. Headers (diff/---/+++/index) are ignored; hunks are strict. */
export function parseUnifiedDiff(text) {
  if (typeof text !== 'string' || !text.length) throw new Error('DIFF_EMPTY');
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const hunks = [];
  let hunk = null;
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      hunk = { oldStart: Number(header[1]), oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]), newCount: header[4] === undefined ? 1 : Number(header[4]),
        lines: [], oldNoNewline: false, newNoNewline: false };
      hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (/^(?:diff |index |--- |\+\+\+ |new file mode|deleted file mode|similarity |rename )/.test(line)) continue;
      throw new Error('DIFF_TEXT_OUTSIDE_HUNK');
    }
    if (line.startsWith('\\')) {
      const previous = hunk.lines[hunk.lines.length - 1];
      if (!previous) throw new Error('DIFF_MARKER_INVALID');
      if (previous.kind !== '+') hunk.oldNoNewline = true;
      if (previous.kind !== '-') hunk.newNoNewline = true;
      continue;
    }
    const kind = line[0];
    if (kind === ' ' || kind === '-' || kind === '+') hunk.lines.push({ kind, text: line.slice(1) });
    else if (line === '') hunk.lines.push({ kind: ' ', text: '' });
    else throw new Error('DIFF_LINE_INVALID');
  }
  if (!hunks.length) throw new Error('DIFF_NO_HUNKS');
  for (const h of hunks) {
    const oldLen = h.lines.filter(l => l.kind !== '+').length;
    const newLen = h.lines.filter(l => l.kind !== '-').length;
    if (oldLen !== h.oldCount || newLen !== h.newCount) throw new Error('DIFF_HUNK_COUNT_MISMATCH');
    if (!h.lines.some(l => l.kind !== ' ')) throw new Error('DIFF_HUNK_EMPTY');
  }
  return hunks;
}

/**
 * Apply hunks with exact context. A hunk must match at its stated line; if it does not,
 * it may match at exactly one other place (moved by earlier unrelated edits). Ambiguous
 * or missing context rejects. Hunks must be in order and may not overlap.
 */
export function applyUnifiedDiff(source, diffText) {
  const hunks = parseUnifiedDiff(diffText);
  const hadTrailingNewline = source.length === 0 || source.endsWith('\n');
  const lines = source.length ? source.split('\n') : [];
  if (source.length && hadTrailingNewline) lines.pop();
  const out = [];
  let cursor = 0, added = 0, removed = 0, endNoNewline = null;
  for (const hunk of hunks) {
    const oldBlock = hunk.lines.filter(l => l.kind !== '+').map(l => l.text);
    const matchesAt = at => at >= cursor && at + oldBlock.length <= lines.length && oldBlock.every((text, i) => lines[at + i] === text);
    const stated = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    let at = -1;
    if (matchesAt(stated)) at = stated;
    else if (oldBlock.length) {
      const found = [];
      for (let i = cursor; i + oldBlock.length <= lines.length && found.length < 2; i++) if (matchesAt(i)) found.push(i);
      if (found.length === 1) at = found[0];
      else if (found.length > 1) throw new Error('DIFF_CONTEXT_AMBIGUOUS');
    }
    if (at < 0) throw new Error('DIFF_CONTEXT_MISMATCH');
    out.push(...lines.slice(cursor, at));
    for (const l of hunk.lines) {
      if (l.kind === '-') removed++;
      else { out.push(l.text); if (l.kind === '+') added++; }
    }
    cursor = at + oldBlock.length;
    if (cursor === lines.length) {
      if (hunk.oldNoNewline && hadTrailingNewline && source.length) throw new Error('DIFF_CONTEXT_MISMATCH');
      if (hunk.oldNoNewline || hunk.newNoNewline) endNoNewline = hunk.newNoNewline;
    }
  }
  out.push(...lines.slice(cursor));
  const trailing = endNoNewline === null ? hadTrailingNewline : !endNoNewline;
  const content = out.length ? out.join('\n') + (trailing ? '\n' : '') : '';
  return { content, added, removed };
}

function lineDelta(before, after) {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return { added: endB - start, removed: endA - start };
}

const REVIEW_PREVIEW_CHARS = 2400;

/** Bounded side-by-side source excerpts for a review surface; never a write authority. */
function reviewPreview(before, after, limit = REVIEW_PREVIEW_CHARS) {
  const oldLines = String(before ?? '').split('\n');
  const newLines = String(after ?? '').split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length, newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--; newEnd--;
  }
  const contextStart = Math.max(0, start - 3);
  const contextOldEnd = Math.min(oldLines.length, oldEnd + 3);
  const contextNewEnd = Math.min(newLines.length, newEnd + 3);
  const beforeText = oldLines.slice(contextStart, contextOldEnd).join('\n');
  const afterText = newLines.slice(contextStart, contextNewEnd).join('\n');
  return {
    before: beforeText.length > limit ? beforeText.slice(0, limit) + '\n…[preview truncated]' : beforeText,
    after: afterText.length > limit ? afterText.slice(0, limit) + '\n…[preview truncated]' : afterText,
    before_start_line: contextStart + 1,
    after_start_line: contextStart + 1,
    truncated: beforeText.length > limit || afterText.length > limit ||
      contextStart > 0 || contextOldEnd < oldLines.length || contextNewEnd < newLines.length
  };
}

function buildReviewCapsule({ batchId, baseRevision, plan }) {
  const files = plan.map(item => ({
    path: item.path,
    operation: item.op,
    old_sha256: item.oldSha256,
    new_sha256: item.newSha256,
    lines_added: item.linesAdded,
    lines_removed: item.linesRemoved,
    preview: reviewPreview(item.beforeContent ?? '', item.content ?? '')
  }));
  const body = { schema: 'nyaninja/workspace-review-capsule/v1', batch_id: batchId,
    base_revision: Number.isSafeInteger(baseRevision) ? baseRevision : null, files };
  return Object.freeze({ ...body, digest: sha256(JSON.stringify(body)) });
}

/** Read the whole current file through the bounded read API and verify it against its hash. */
async function readWholeFile(coordinator, path) {
  let first = await coordinator.readWorkspaceFile({ path, offset: 0, maxChars: WORKSPACE_APPLY_EDITS_LIMITS.readChunkChars });
  if (!first) return null;
  let content = first.content, next = first.nextOffset;
  while (next !== null && next !== undefined) {
    const page = await coordinator.readWorkspaceFile({ path, offset: next, maxChars: WORKSPACE_APPLY_EDITS_LIMITS.readChunkChars });
    if (!page || page.sha256 !== first.sha256) throw new Error('WORKSPACE_CHANGED_DURING_READ');
    content += page.content; next = page.nextOffset;
  }
  if (sha256(content) !== first.sha256) throw new Error('WORKSPACE_READ_HASH_MISMATCH');
  return { sha256: first.sha256, content };
}

const editError = (index, path, code, detail) => ({ index, path: typeof path === 'string' ? path.slice(0, 240) : null, code, ...(detail ? { detail } : {}) });

/** Validate and plan the whole batch. Returns { ok, plan|errors }. Writes nothing. */
export async function planWorkspaceEdits({ coordinator, edits, allowedWritePaths = USER_PROJECT_WRITE_PATHS }) {
  const errors = [];
  if (!Array.isArray(edits) || edits.length < 1) return { ok: false, errors: [editError(null, null, 'EDITS_EMPTY')] };
  if (edits.length > WORKSPACE_APPLY_EDITS_LIMITS.maxEdits) return { ok: false, errors: [editError(null, null, 'EDITS_TOO_MANY', 'max ' + WORKSPACE_APPLY_EDITS_LIMITS.maxEdits)] };
  const seen = new Map();
  const shaped = edits.map((edit, index) => {
    const raw = edit?.path;
    let path;
    try { path = normalizeProjectPath(raw); }
    catch (error) { errors.push(editError(index, raw, 'PATH_' + String(error.message).replace(/^WRITE_PATH_/, ''))); return null; }
    if (isSensitiveProjectPath(path)) { errors.push(editError(index, path, 'PATH_SENSITIVE_DENIED')); return null; }
    const decision = authorizeProjectWorkspaceWrite(path, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths });
    if (!decision.allowed) { errors.push(editError(index, path, 'PATH_WRITE_DENIED', decision.reason)); return null; }
    if (seen.has(path)) { errors.push(editError(index, path, 'PATH_DUPLICATE', 'also edits[' + seen.get(path) + ']')); return null; }
    seen.set(path, index);
    const modes = ['new_content', 'unified_diff', 'replace', 'delete'].filter(key => edit[key] !== undefined);
    if (modes.length !== 1 || (edit.delete !== undefined && edit.delete !== true)) { errors.push(editError(index, path, 'EDIT_MODE_INVALID', 'exactly one of new_content | unified_diff | replace | delete:true')); return null; }
    if (modes[0] === 'replace' && (!edit.replace || typeof edit.replace.old_string !== 'string' ||
        !edit.replace.old_string.length || typeof edit.replace.new_string !== 'string' ||
        (edit.replace.replace_all !== undefined && typeof edit.replace.replace_all !== 'boolean'))) {
      errors.push(editError(index, path, 'REPLACE_INPUT_INVALID')); return null;
    }
    let expected = edit.expected_sha256;
    if (expected === 'absent') expected = null;
    if (expected !== null && (typeof expected !== 'string' || !HASH.test(expected))) { errors.push(editError(index, path, 'EXPECTED_HASH_INVALID')); return null; }
    if (modes[0] === 'new_content' && (typeof edit.new_content !== 'string' || edit.new_content.includes('\0'))) { errors.push(editError(index, path, 'CONTENT_INVALID')); return null; }
    if (modes[0] === 'delete' && expected === null) { errors.push(editError(index, path, 'EXPECTED_HASH_REQUIRED')); return null; }
    return { index, path, mode: modes[0], expected, edit };
  });
  const planned = [];
  let batchBytes = 0;
  for (const item of shaped) {
    if (!item) continue;
    const { index, path, mode, expected, edit } = item;
    let current;
    try { current = await readWholeFile(coordinator, path); }
    catch (error) { errors.push(editError(index, path, 'READ_FAILED', String(error.message).slice(0, 120))); continue; }
    const currentSha = current?.sha256 ?? null;
    if (currentSha !== expected) {
      errors.push(editError(index, path, expected === null ? 'FILE_ALREADY_EXISTS' : currentSha === null ? 'FILE_NOT_FOUND' : 'HASH_MISMATCH',
        currentSha ? 'current sha256 ' + currentSha : 'file is absent'));
      continue;
    }
    if (mode === 'replace' && !current) {
      errors.push(editError(index, path, 'FILE_NOT_FOUND', 'exact replacement requires an existing file'));
      continue;
    }
    if (mode === 'delete') {
      const removed = current.content ? current.content.split('\n').length - (current.content.endsWith('\n') ? 1 : 0) : 0;
      planned.push({ index, path, op: 'delete', oldSha256: currentSha, newSha256: null, beforeContent: current.content, content: null, bytes: 0, linesAdded: 0, linesRemoved: removed });
      continue;
    }
    let content, added, removed;
    let matches = null;
    if (mode === 'new_content') {
      content = edit.new_content;
      ({ added, removed } = lineDelta(current?.content ?? '', content));
    } else if (mode === 'replace') {
      const { old_string: oldString, new_string: newString, replace_all: replaceAll = false } = edit.replace;
      let count = 0, offset = 0;
      while ((offset = current.content.indexOf(oldString, offset)) !== -1) { count++; offset += oldString.length; }
      if (!count) { errors.push(editError(index, path, 'REPLACE_MATCH_NOT_FOUND')); continue; }
      if (count > 1 && !replaceAll) { errors.push(editError(index, path, 'REPLACE_MATCH_NOT_UNIQUE', 'matches ' + count)); continue; }
      content = replaceAll ? current.content.split(oldString).join(newString) : current.content.replace(oldString, newString);
      matches = count;
      ({ added, removed } = lineDelta(current.content, content));
    } else {
      try { ({ content, added, removed } = applyUnifiedDiff(current?.content ?? '', edit.unified_diff)); }
      catch (error) { errors.push(editError(index, path, String(error.message).slice(0, 60))); continue; }
    }
    if (content.includes('\0')) { errors.push(editError(index, path, 'CONTENT_INVALID')); continue; }
    const bytes = byteLength(content);
    if (bytes > WORKSPACE_APPLY_EDITS_LIMITS.maxFileBytes) { errors.push(editError(index, path, 'FILE_TOO_LARGE', bytes + ' bytes')); continue; }
    const newSha = sha256(content);
    if (newSha === currentSha) { errors.push(editError(index, path, 'EDIT_NOOP')); continue; }
    batchBytes += bytes;
    planned.push({ index, path, op: currentSha === null ? 'create' : 'replace', oldSha256: currentSha, newSha256: newSha, beforeContent: current?.content ?? '', content, bytes, linesAdded: added, linesRemoved: removed, ...(matches === null ? {} : { matches }) });
  }
  if (batchBytes > WORKSPACE_APPLY_EDITS_LIMITS.maxBatchBytes) errors.push(editError(null, null, 'BATCH_TOO_LARGE', batchBytes + ' bytes'));
  if (errors.length) return { ok: false, errors: errors.sort((a, b) => (a.index ?? -1) - (b.index ?? -1)) };
  return { ok: true, plan: planned };
}

const receiptFile = (p, stored) => ({
  path: p.path, op: p.op, old_sha256: p.oldSha256, new_sha256: p.newSha256, bytes: p.bytes,
  lines_added: p.linesAdded, lines_removed: p.linesRemoved, ...(p.matches === undefined ? {} : { matches: p.matches }),
  ...(stored ? { version: stored.version, revision: stored.revision } : {})
});

/** Plan, then commit atomically through the coordinator. Always returns a structured result. */
export async function applyWorkspaceEdits({ coordinator, edits, dryRun = false, allowedWritePaths, emit = () => {}, newBatchId = () => randomUUID().replace(/-/g, '') }) {
  const batchId = newBatchId();
  const canPinRevision = typeof coordinator?.getWorkspaceSnapshot === 'function';
  const beforeSnapshot = dryRun === true && canPinRevision ? await coordinator.getWorkspaceSnapshot() : null;
  if (dryRun === true && (!canPinRevision || !Number.isSafeInteger(beforeSnapshot?.revision))) {
    return { status: 'rejected', applied: false, dry_run: true, batch_id: batchId,
      errors: [editError(null, null, 'WORKSPACE_REVISION_UNAVAILABLE')], files: [] };
  }
  const planned = await planWorkspaceEdits({ coordinator, edits, allowedWritePaths });
  if (!planned.ok) {
    emit({ type: 'workspace.edits_rejected', batchId, errorCount: planned.errors.length });
    return { status: 'rejected', applied: false, dry_run: dryRun === true, batch_id: batchId, errors: planned.errors, files: [] };
  }
  if (dryRun === true) {
    const afterSnapshot = await coordinator.getWorkspaceSnapshot();
    if (!Number.isSafeInteger(afterSnapshot?.revision)) {
      return { status: 'rejected', applied: false, dry_run: true, batch_id: batchId,
        errors: [editError(null, null, 'WORKSPACE_REVISION_UNAVAILABLE')], files: [] };
    }
    if (beforeSnapshot.revision !== afterSnapshot.revision) {
      return { status: 'rejected', applied: false, dry_run: true, batch_id: batchId,
        errors: [editError(null, null, 'WORKSPACE_REVISION_CHANGED_DURING_REVIEW')], files: [] };
    }
    const baseRevision = afterSnapshot.revision;
    const reviewCapsule = buildReviewCapsule({ batchId, baseRevision, plan: planned.plan });
    emit({ type: 'workspace.review_ready', reviewCapsule });
    return {
      status: 'validated', applied: false, dry_run: true, batch_id: batchId,
      base_revision: baseRevision, review_capsule: reviewCapsule,
      errors: [], files: planned.plan.map(p => receiptFile(p))
    };
  }
  emit({ type: 'workspace.edits_started', batchId, paths: planned.plan.map(p => p.path) });
  let stored;
  try {
    stored = await coordinator.applyWorkspaceEdits({
      batchId,
      edits: planned.plan.map(p => ({ path: p.path, op: p.op, expectedSha256: p.oldSha256, ...(p.op === 'delete' ? {} : { content: p.content }) })),
      ...(allowedWritePaths ? { allowedWritePaths } : {})
    });
  } catch (error) {
    const code = String(error?.message || 'WORKSPACE_EDITS_COMMIT_FAILED').slice(0, 120);
    emit({ type: 'workspace.edits_rejected', batchId, errorCount: 1 });
    return { status: 'rejected', applied: false, dry_run: false, batch_id: batchId, errors: [editError(null, null, 'COMMIT_REJECTED', code)], files: [] };
  }
  const byPath = new Map((stored?.files ?? []).map(file => [file.path, file]));
  for (const p of planned.plan) {
    const file = byPath.get(p.path);
    if (!file || file.sha256 !== p.newSha256) throw new Error('WORKSPACE_EDITS_RECEIPT_MISMATCH');
  }
  const result = {
    status: 'applied', applied: true, dry_run: false, batch_id: batchId,
    previous_revision: stored.previousRevision, revision: stored.revision, applied_at: stored.appliedAt,
    errors: [], files: planned.plan.map(p => receiptFile(p, byPath.get(p.path)))
  };
  emit({ type: 'workspace.edits_completed', batchId, revision: stored.revision, files: result.files.map(f => ({ path: f.path, op: f.op, sha256: f.new_sha256 })) });
  return result;
}

/** Paths a successful batch changed (for answer policy / changed-after-build checks). */
export function workspaceEditsChangedPaths(receipt) {
  if (receipt?.kind !== 'tool' || receipt.status !== 'ok' ||
      ![WORKSPACE_APPLY_EDITS_TOOL, 'workspace_edit_file'].includes(receipt.name)) return [];
  if (receipt.output?.status !== 'applied' || !Array.isArray(receipt.output.files)) return [];
  return receipt.output.files.filter(f => typeof f?.path === 'string')
    .map(f => ({ path: f.path, operation: f.op === 'delete' ? 'delete' : 'write' }));
}

export function createWorkspaceApplyEditsTool({ coordinator, emit = () => {}, allowedWritePaths } = {}) {
  if (!coordinator) throw new Error('WORKSPACE_APPLY_EDITS_COORDINATOR_INVALID');
  return {
    name: WORKSPACE_APPLY_EDITS_TOOL,
    description: 'Preferred way to change project files. Applies several file edits as ONE atomic, hash-checked batch: either every edit lands or nothing does. ' +
      'Each edit: {path, expected_sha256, and exactly one of unified_diff | replace | new_content | delete:true}. expected_sha256 is the exact sha256 from your latest workspace_read_file or edit receipt; use null for a new file. ' +
      'Prefer unified_diff (standard "@@ -a,b +c,d @@" hunks with unchanged context) for multi-line changes, replace:{old_string,new_string} for exact unique edits, and new_content for new or tiny files. ' +
      'All paths, policies, hashes and diffs are validated first; any problem rejects the whole batch with a per-edit error (e.g. HASH_MISMATCH with the current sha256, DIFF_CONTEXT_MISMATCH) so you can re-read and retry. ' +
      'Before any repair write, call with dry_run:true and show the returned review_capsule to the owner. Do not apply until the owner explicitly approves; apply only the files they selected, using the exact expected hashes from the review. dry_run validates and returns bounded before/after excerpts, old/new hashes, a workspace revision and a SHA-256 review digest without writing. The digest is review identity, not an authorization token.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['workspace.read', 'workspace.write', 'workspace.delete'],
    effects: ['workspace.write', 'workspace.delete'],
    inputSchema: WORKSPACE_APPLY_EDITS_INPUT_SCHEMA,
    execute: async ({ edits, dry_run: dryRun = false } = {}) =>
      applyWorkspaceEdits({ coordinator, edits, dryRun, emit, ...(allowedWritePaths ? { allowedWritePaths } : {}) }),
    toModelOutput: ({ output, receipt }) => ({
      receipt: receipt?.id ?? null, status: output?.status, applied: output?.applied, dry_run: output?.dry_run,
      batch_id: output?.batch_id, revision: output?.revision ?? null, base_revision: output?.base_revision ?? null,
      review_capsule: output?.review_capsule ?? null, errors: output?.errors ?? [], files: output?.files ?? [],
      next: output?.status === 'rejected' ? 'Nothing was written. Re-read the listed files, fix the edits and send the whole batch again.'
        : output?.dry_run === true ? 'Review the capsule with the owner. Wait for explicit approval, then apply only selected files with their exact old hashes.' : undefined
    })
  };
}
