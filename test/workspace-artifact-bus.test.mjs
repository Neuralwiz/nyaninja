import test from 'node:test';
import assert from 'node:assert/strict';
import {
  artifactFilePath, isArtifactContainerPath, isContainerReadPath, isContainerWritePath
} from '../src/runner/workspace-artifact-bus.mjs';

test('artifact bus paths accept nested artifact files and reject workspace source writes', () => {
  assert.equal(artifactFilePath('sales.csv'), '/workspace/.artifacts/sales.csv');
  assert.equal(isContainerWritePath('/workspace/.artifacts/sales.csv'), true);
  assert.equal(isContainerWritePath('/workspace/.artifacts/browser-diagnostics.json'), true);
  assert.equal(isContainerWritePath('/root/downloads/legacy.csv'), true);
  assert.equal(isContainerWritePath('/tmp/scratch.bin'), true);
  assert.equal(isContainerWritePath('/workspace/app.js'), false);
  assert.equal(isContainerWritePath('/workspace/.artifacts/../secret.bin'), false);
  assert.equal(isContainerReadPath('/workspace/app.js'), true);
  assert.equal(isContainerReadPath('/workspace/.artifacts/sales.csv'), true);
  assert.equal(isArtifactContainerPath('/workspace/.artifacts/blob.bin'), true);
  assert.equal(isArtifactContainerPath('/workspace/app.js'), false);
});
