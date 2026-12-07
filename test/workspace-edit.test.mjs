import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceEditTools } from '../src/tools/workspace-edit.mjs';

test('workspace_edit_file is unavailable without the atomic workspace coordinator', () => {
  assert.deepEqual(createWorkspaceEditTools({ projectCoordinator: {} }), []);
});
