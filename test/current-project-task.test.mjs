import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWorkspaceSurfaces, hasCurrentProjectInspection, inspectionStillValid, isProjectStatusRequest,
  leftoverPresentedAsCurrent, renderCurrentProjectTask, resolveCurrentProjectTask,
  withCurrentProjectStatusAnswerPolicy
} from '../src/core/current-project-task.mjs';

const mixedFiles = [
  { path: 'index.html' },
  { path: 'game.js' },
  { path: 'flowly-app/package.json' },
  { path: 'flowly-app/src/App.tsx' }
];

test('a project status question is recognized without treating every question as status', () => {
  assert.equal(isProjectStatusRequest('Vad kan du säga om nyaninja projektet nu?'), true);
  assert.equal(isProjectStatusRequest('Bygg en webbapp som heter Flowly'), false);
  assert.equal(isProjectStatusRequest('hej'), false);
});

test('status after Flowly work keeps the nested app current and marks the root game leftover', () => {
  const surfaces = classifyWorkspaceSurfaces(mixedFiles, [{ binding: { gameObjectId: 'warden' } }]);
  assert.equal(surfaces.leftoverRootGame, true);
  const task = resolveCurrentProjectTask({
    message: 'Vad kan du säga om nyaninja projektet nu?',
    ownerGoal: 'Bygg ett 2D-spel i en mörk skog',
    recentMessages: ['Bygg en komplett webbapp som heter Flowly', 'Fortsätt spelet'],
    files: mixedFiles
  });
  assert.equal(task.kind, 'product');
  assert.equal(task.statusRequest, true);
  assert.equal(task.inspection, 'workspace_analyze_project');
  assert.deepEqual(task.leftover, ['root_game']);
  const rendered = renderCurrentProjectTask(task, { revision: 128, fileCount: 25 });
  assert.match(rendered, /Kind: product/);
  assert.match(rendered, /Leftover surfaces: root_game/);
  assert.match(rendered, /inventory/);
  assert.match(rendered, /Workspace revision: 128/);
});

test('a standalone website mission does not inherit a leftover game project', () => {
  const task = resolveCurrentProjectTask({
    message: 'Gå till apple.com och undersök startsidan',
    ownerGoal: 'Bygg ett 2D-spel i en mörk skog',
    recentMessages: ['Fortsätt spelet'],
    files: [{ path: 'index.html' }, { path: 'game.js' }],
    independentWeb: true
  });
  assert.equal(task.kind, 'web');
  assert.equal(task.inspection, null);
  assert.equal(task.rootGame, true);
});

test('an explicit game continuation still inspects the game and does not hide a nested app as current', () => {
  const task = resolveCurrentProjectTask({
    message: 'Fortsätt spelet och förbättra striden',
    ownerGoal: 'Bygg ett 2D-spel',
    recentMessages: ['Bygg en webbapp som heter Flowly'],
    files: mixedFiles
  });
  assert.equal(task.kind, 'game');
  assert.equal(task.inspection, 'game_inspect_project');
  assert.deepEqual(task.leftover, ['nested_app:flowly-app']);
});

test('a project status answer is rejected until the current surface has been inspected', async () => {
  const task = resolveCurrentProjectTask({
    message: 'Vad kan du säga om nyaninja projektet nu?',
    ownerGoal: 'Bygg en webbapp som heter Flowly',
    files: mixedFiles
  });
  const policy = withCurrentProjectStatusAnswerPolicy({
    validate: async () => ({ ok: true, violations: [] }),
    strip: async text => text
  }, task);
  const inventoryOnly = await policy.validate('Spelet har game.js v71 och 29 assets.', []);
  assert.equal(inventoryOnly.ok, false);
  assert.deepEqual(inventoryOnly.violations, ['PROJECT_STATUS_INSPECTION_REQUIRED']);
  const stripped = await policy.strip('Spelet har game.js v71.', [], inventoryOnly.violations);
  assert.match(stripped, /inspekterats/);
  const inspected = await policy.validate('Flowly är den aktuella appen. Det gamla rot-spelet är leftover.', [{
    kind: 'tool', name: 'workspace_analyze_project', status: 'ok', output: { currentProjectTask: task }
  }]);
  assert.equal(inspected.ok, true);
});

test('an inspected status answer still cannot present leftover game inventory as the current project', async () => {
  const task = resolveCurrentProjectTask({
    message: 'Vad kan du säga om nyaninja projektet nu?',
    ownerGoal: 'Bygg ett 2D-spel i en mörk skog',
    recentMessages: ['Bygg en komplett webbapp som heter Flowly'],
    files: mixedFiles
  });
  const mixedInventory = [
    'Spelprojektet är ett 2D-spel med warden och aska-vargar.',
    'game.js är på version 71 och index.html på version 12.',
    'Webbappen flowly-app ligger separat.'
  ].join(' ');
  assert.equal(leftoverPresentedAsCurrent(mixedInventory, task), true);
  const policy = withCurrentProjectStatusAnswerPolicy({
    validate: async () => ({ ok: true, violations: [] }),
    strip: async text => text
  }, task);
  const receipt = [{ kind: 'tool', name: 'workspace_analyze_project', status: 'ok', output: { currentProjectTask: task } }];
  const rejected = await policy.validate(mixedInventory, receipt);
  assert.equal(rejected.ok, false);
  assert.deepEqual(rejected.violations, ['PROJECT_STATUS_LEFTOVER_AS_CURRENT']);
  const stripped = await policy.strip(mixedInventory, receipt, rejected.violations);
  assert.match(stripped, /flowly-app/);
  assert.match(stripped, /leftover/);
  const accepted = await policy.validate('Flowly är den aktuella appen. Det gamla rot-spelet är leftover och overifierat.', receipt);
  assert.equal(accepted.ok, true);
});

test('inspectionStillValid tracks workspace revision for project inspect tools', () => {
  const receipt = [{
    kind: 'tool', status: 'ok', name: 'game_inspect_project',
    output: { workspaceRevision: 12 }
  }];
  assert.equal(hasCurrentProjectInspection(receipt, 'game_inspect_project'), true);
  assert.equal(inspectionStillValid(receipt, { inspection: 'game_inspect_project', workspaceRevision: 12 }), true);
  assert.equal(inspectionStillValid(receipt, { inspection: 'game_inspect_project', workspaceRevision: 13 }), false);
  assert.equal(inspectionStillValid(receipt, { inspection: 'workspace_analyze_project', workspaceRevision: 12 }), true);
  assert.equal(inspectionStillValid([{
    kind: 'tool', status: 'ok', name: 'game_inspect_project', output: {}
  }], { inspection: 'game_inspect_project', workspaceRevision: 12 }), true);
});
