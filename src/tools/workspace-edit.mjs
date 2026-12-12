import { applyWorkspaceEdits } from './workspace-apply-edits.mjs';

/**
 * Single-file convenience adapter. The atomic batch engine remains the only writer:
 * all path policy, SHA checks, bounded reads, immutable history and transaction semantics
 * are shared with workspace_apply_edits.
 */
export function createWorkspaceEditTools({ projectCoordinator, emit = () => {}, getMissionRunFence = null } = {}) {
  if (!projectCoordinator || typeof projectCoordinator.applyWorkspaceEdits !== 'function') return [];
  return [{
    name: 'workspace_edit_file',
    description: 'Precisely replace one exact string in one existing project file. Requires its current sha256; rejects missing or ambiguous matches unless replaceAll is explicit. Uses the same atomic, policy-checked workspace edit engine as multi-file edits.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['workspace.read', 'workspace.write'],
    effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 240 },
        oldString: { type: 'string', minLength: 1, maxLength: 48000 },
        newString: { type: 'string', maxLength: 48000 },
        expectedSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        replaceAll: { type: 'boolean' }
      },
      required: ['path', 'oldString', 'newString', 'expectedSha256'],
      additionalProperties: false
    },
    execute: async ({ path, oldString, newString, expectedSha256, replaceAll = false }) =>
      applyWorkspaceEdits({
        coordinator: projectCoordinator,
        edits: [{ path, expected_sha256: expectedSha256, replace: {
          old_string: oldString, new_string: newString, replace_all: replaceAll
        } }],
        emit,
        ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {})
      })
  }];
}
