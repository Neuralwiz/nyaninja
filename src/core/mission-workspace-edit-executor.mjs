import { planWorkspaceEdits } from '../tools/workspace-apply-edits.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/**
 * Safe first Mission write adapter. It translates the existing atomic
 * workspace_apply_edits contract into a candidate against the pinned snapshot.
 * It never calls the original tool executor (which is bound to the shared DO).
 */
export function createMissionWorkspaceEditExecutor({ reviewCandidate } = {}) {
  if (typeof reviewCandidate !== 'function') fail('MISSION_WORKSPACE_EDIT_REVIEW_REQUIRED');

  return async function executeWorkspaceTask({ task, tool, arguments: args, taskWorkspace } = {}) {
    if (tool?.name !== 'workspace_apply_edits' ||
        !Array.isArray(tool.effects) ||
        !tool.effects.includes('workspace.write') ||
        !isRecord(args) || args.dry_run === true ||
        !isRecord(taskWorkspace) || !Array.isArray(taskWorkspace.snapshot?.files)) {
      fail('MISSION_WORKSPACE_EDIT_ADAPTER_UNSUPPORTED');
    }

    const files = new Map(taskWorkspace.snapshot.files.map(file => [file.path, file]));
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
      return {
        output: {
          status: 'rejected', applied: false, dry_run: false, batch_id: null,
          errors: planned.errors, files: []
        },
        edits: [],
        reviewCandidate: async () => ({ status: 'rejected', reviewer: 'mission-workspace-policy' })
      };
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
  };
}
