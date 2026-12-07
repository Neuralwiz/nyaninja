import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorkspaceEditTools } from '../src/tools/workspace-edit.mjs';

test('workspace_edit_file is a single-file adapter over the shared atomic edit engine', async () => {
  const content = 'const speed = 1;\n';
  const expectedSha = createHash('sha256').update(content).digest('hex');
  let received = null;
  const coordinator = {
    readWorkspaceFile: async () => ({ content, sha256: expectedSha, nextOffset: null }),
    applyWorkspaceEdits: async input => {
      received = input;
      return { files: [{ path: 'src/game.js', sha256: createHash('sha256').update('const speed = 2;\n').digest('hex'), version: 2 }] };
    }
  };
  const events = [];
  const [tool] = createWorkspaceEditTools({ projectCoordinator: coordinator, emit: event => events.push(event) });
  const result = await tool.execute({ path: 'src/game.js', oldString: 'speed = 1', newString: 'speed = 2',
    expectedSha256: expectedSha, replaceAll: false });
  assert.equal(result.status, 'applied');
  assert.deepEqual(received.edits, [{ path: 'src/game.js', expected_sha256: expectedSha,
    replace: { old_string: 'speed = 1', new_string: 'speed = 2', replace_all: false } }]);
  assert.equal(events.length, 2, 'the shared atomic engine owns the journal events');
});

test('workspace_edit_file is unavailable without the atomic workspace coordinator', () => {
  assert.deepEqual(createWorkspaceEditTools({ projectCoordinator: {} }), []);
});
