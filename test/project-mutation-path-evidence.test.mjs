import test from 'node:test';
import assert from 'node:assert/strict';
import { mutationPaths, mutationsNeedProjectBuild } from '../src/runner/project-outcome.mjs';

test('mutation evidence combines paths without dropping deleted files', () => {
  const receipt = {kind:'tool',name:'terminal_exec',status:'ok',output:{
    path:'notes.txt',files:[{path:'notes.txt'}],
    workspaceSync:{saved:[{path:'readme.md'}],deleted:['project.godot']}
  }};
  assert.deepEqual(mutationPaths(receipt),['notes.txt','readme.md','project.godot']);
  assert.equal(mutationsNeedProjectBuild([receipt]),true);
});
test('unknown mutation paths still require a build', () => {
  assert.equal(mutationsNeedProjectBuild([{kind:'tool',name:'terminal_exec',status:'unknown'}]),true);
});
