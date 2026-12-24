import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Ninja build adapter is connected to the existing NyaNinja chat Operator', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const chatHttp = await readFile(new URL('../src/runner/chat-http-handler.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ runNinjaBuildPlan, selectBuildRoot, workspaceHasBuildTarget \} from '\.\.\/build\/ninja-build-plan\.mjs'/);
  assert.match(source, /name: 'project_build'/);
  assert.match(source, /projectCoordinator\.getWorkspaceExecutionSnapshot\(\)/);
  assert.match(source, /executeCommand: async \(\{ command \}\) => executionAgent\.executeTerminal/);
  assert.match(source, /const EXECUTION_TOOL_CAPABILITIES = Object\.freeze\(\[/);
  assert.match(source, /const WORKSPACE_TOOL_CAPABILITIES = Object\.freeze\(\[/);
  assert.match(source, /'process.execute'/);
  assert.match(source, /'project.build'/);
  assert.match(source, /'browser.inspect'/);
  assert.match(source, /const capabilities = new Set\(tool.capabilities \?\? \[\]\)/);
  assert.match(source, /automatically installs declared project dependencies/);
  const buildSource = await readFile(new URL('../src/build/ninja-build-plan.mjs', import.meta.url), 'utf8');
  assert.match(buildSource, /npm install --no-save --package-lock=false --no-audit --no-fund/);
  assert.match(source, /captureBuildArtifacts\(/);
  assert.match(source, /content-addressed store/);
  assert.match(chatHttp, /requestUrl: request\.url/);
  assert.match(source, /buildArtifactPreviewUrl\(requestUrl,/);
  assert.match(source, /projectPreviewUrl\(requestUrl, requestedProjectId\)/);
});

test('npm build runtime profile requires Node/npm but records Python and Git as optional capabilities', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /node --version && npm --version && \(python3 --version 2>\/dev\/null \|\| echo MISSING\)/);
  assert.match(source, /pythonVersion === 'MISSING'[\s\S]*status: 'unavailable'/);
  assert.match(source, /gitVersion === 'MISSING'[\s\S]*status: 'unavailable'/);
});

test('build adapter keeps artifact, browser and gameplay evidence separate', async () => {
  const source = await readFile(new URL('../src/build/ninja-build-plan.mjs', import.meta.url), 'utf8');
  assert.match(source, /artifactStatus: 'not_captured'/);
  assert.match(source, /browserStatus: 'not_run'/);
  assert.match(source, /gameplayStatus: 'not_run'/);
  assert.match(source, /sourceMutations/);
});
