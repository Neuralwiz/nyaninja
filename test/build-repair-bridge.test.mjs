import test from 'node:test';
import assert from 'node:assert/strict';
import { createBuildRepairContext, decideRepairAction } from '../src/repair/build-repair-bridge.mjs';

const workspaceFiles = [
  { path: 'src/app.js', sha256: 'a'.repeat(64), content: 'export const app = true;' },
  { path: 'package.json', sha256: 'b'.repeat(64), content: '{"scripts":{"build":"vite build"}}' }
];

test('failed build produces hash-bound repair context and actionable source hints', () => {
  const context = createBuildRepairContext({
    buildResult: {
      status: 'failed',
      workspaceRevision: 7,
      planDigest: 'c'.repeat(64),
      stages: [{
        id: 'build',
        status: 'failed',
        exitCode: 1,
        stdout: '',
        stderr: 'SyntaxError in src/app.js'
      }]
    },
    workspaceFiles
  });
  assert.equal(context.workspaceRevision, 7);
  assert.match(context.workspaceDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(context.suggestedInspectPaths, ['src/app.js']);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
});

test('browser failed images are retained as repair evidence even without console errors', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', stages: [] },
    workspaceFiles,
    browserObservations: {
      status: 'failed',
      consoleErrors: [],
      pageErrors: [],
      resourceErrors: [],
      failedImages: ['/assets/hero.webp']
    }
  });
  assert.equal(context.diagnostics.length, 1);
  assert.deepEqual(context.diagnostics[0].failedImages, ['/assets/hero.webp']);
  assert.equal(decideRepairAction(context).action, 'chat_agent_repair');
});

test('clean build and clean browser observation do not create a repair attempt', () => {
  const context = createBuildRepairContext({
    buildResult: { status: 'commands_passed', stages: [] },
    workspaceFiles,
    browserObservations: { status: 'inspected', consoleErrors: [], pageErrors: [], resourceErrors: [], failedImages: [] }
  });
  assert.equal(context, null);
  assert.deepEqual(decideRepairAction(context), { action: 'none', reason: 'BUILD_CLEAN' });
});
