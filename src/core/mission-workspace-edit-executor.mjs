import { createHash } from 'node:crypto';
import { planWorkspaceEdits } from '../tools/workspace-apply-edits.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const HASH = /^[a-f0-9]{64}$/;

function snapshotFiles(taskWorkspace) {
  if (!isRecord(taskWorkspace) || !Array.isArray(taskWorkspace.snapshot?.files)) {
    fail('MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED');
  }
  return new Map(taskWorkspace.snapshot.files.map(file => [file.path, file]));
}

function candidateResult({ task, reviewCandidate, output, edits }) {
  return {
    output,
    edits,
    reviewCandidate: input => reviewCandidate({
      ...input,
      task: { id: task.id, goal: task.goal },
      changedFiles: edits.map(edit => ({
        path: edit.path, op: edit.op, expectedSha256: edit.expectedSha256,
        content: edit.content ?? null
      }))
    })
  };
}

async function executeApplyEdits({ task, args, taskWorkspace, reviewCandidate }) {
  const files = snapshotFiles(taskWorkspace);
  const snapshotReader = {
    async readWorkspaceFile({ path, offset = 0, maxChars = 24_000 } = {}) {
      const file = files.get(path);
      if (!file) return null;
      if (!Number.isSafeInteger(offset) || offset < 0 ||
          !Number.isSafeInteger(maxChars) || maxChars < 1 || maxChars > 24_000) {
        fail('MISSION_WORKSPACE_EDIT_READ_INVALID');
      }
      const content = file.content.slice(offset, offset + maxChars);
      const nextOffset = offset + content.length < file.content.length ? offset + content.length : null;
      return { path, content, sha256: file.sha256, nextOffset };
    }
  };
  const planned = await planWorkspaceEdits({
    coordinator: snapshotReader,
    edits: args.edits
  });
  if (!planned.ok) {
    const error = new Error('MISSION_WORKSPACE_EDIT_PLAN_REJECTED');
    error.details = planned.errors;
    throw error;
  }

  const edits = planned.plan.map(item => ({
    path: item.path,
    op: item.op,
    expectedSha256: item.oldSha256,
    ...(item.op === 'delete' ? {} : { content: item.content })
  }));
  const output = {
    status: 'applied', applied: true, dry_run: false, batch_id: null,
    errors: [],
    files: planned.plan.map(item => ({
      path: item.path, op: item.op,
      old_sha256: item.oldSha256, new_sha256: item.newSha256,
      bytes: item.bytes, lines_added: item.linesAdded, lines_removed: item.linesRemoved
    }))
  };
  return candidateResult({ task, reviewCandidate, output, edits });
}

function executeWriteFile({ task, args, taskWorkspace, reviewCandidate }) {
  const files = snapshotFiles(taskWorkspace);
  if (typeof args.path !== 'string' || !args.path.trim() || args.path.length > 240 ||
      typeof args.content !== 'string' || args.content.length > 48_000 ||
      !['create', 'replace'].includes(args.mode) ||
      !(args.expectedSha256 === null || HASH.test(args.expectedSha256 ?? ''))) {
    fail('MISSION_WORKSPACE_WRITE_ADAPTER_INVALID');
  }
  const current = files.get(args.path) ?? null;
  if (args.mode === 'create') {
    if (current || args.expectedSha256 !== null) fail('MISSION_WORKSPACE_WRITE_CREATE_CONFLICT');
  } else if (!current || current.sha256 !== args.expectedSha256) {
    fail('MISSION_WORKSPACE_WRITE_HASH_MISMATCH');
  }
  const digest = sha256(args.content);
  const edits = [{
    path: args.path,
    op: args.mode === 'create' ? 'create' : 'replace',
    expectedSha256: args.mode === 'create' ? null : args.expectedSha256,
    content: args.content
  }];
  return candidateResult({
    task,
    reviewCandidate,
    edits,
    output: {
      path: args.path,
      sha256: digest,
      version: current ? (Number.isSafeInteger(current.version) ? current.version + 1 : 2) : 1
    }
  });
}

/**
 * Isolated Mission write adapter. It translates existing workspace write tools
 * into a candidate against the pinned snapshot and never calls the shared
 * coordinator executor.
 */
export function createMissionWorkspaceEditExecutor({ reviewCandidate } = {}) {
  if (typeof reviewCandidate !== 'function') fail('MISSION_WORKSPACE_EDIT_REVIEW_REQUIRED');

  return async function executeWorkspaceTask({ task, tool, arguments: args, taskWorkspace } = {}) {
    if (!Array.isArray(tool?.effects) || !tool.effects.includes('workspace.write') ||
        !isRecord(args) || args.dry_run === true) {
      fail('MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED');
    }
    if (tool.name === 'workspace_apply_edits') {
      return executeApplyEdits({ task, args, taskWorkspace, reviewCandidate });
    }
    if (tool.name === 'workspace_write_file') {
      return executeWriteFile({ task, args, taskWorkspace, reviewCandidate });
    }
    fail('MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED');
  };
}
