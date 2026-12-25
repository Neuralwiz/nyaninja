import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Ninja build adapter is connected to the existing NyaNinja chat Operator', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  const chatHttp = await readFile(new URL('../src/runner/chat-http-handler.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ createNinjaBuildPlan, filesForBuildRoot, runNinjaBuildPlan, selectBuildRoot, workspaceHasBuildTarget \} from '\.\.\/build\/ninja-build-plan\.mjs'/);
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
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /observeComputer\(currentMissionRunFence\(\)\)/);
  assert.match(source, /runtimeProfileFromComputerObservation\(computerObservation\)/);
  assert.match(source, /composeEnvironmentGenome\(/);
  assert.match(source, /inspectVerifiedBuildReuse\(/);
  assert.match(source, /recordReusableProjectBuild\(/);
  assert.match(source, /verifiedBuildIdentity\(/);
  const genome = await readFile(new URL('../src/core/environment-genome.mjs', import.meta.url), 'utf8');
  assert.match(genome, /python3: python &&/);
  assert.match(genome, /status: 'unavailable', version: null/);
  assert.match(genome, /compatibilityDigest/);
});

test('build adapter keeps artifact, browser and gameplay evidence separate', async () => {
  const source = await readFile(new URL('../src/build/ninja-build-plan.mjs', import.meta.url), 'utf8');
  assert.match(source, /artifactStatus: 'not_captured'/);
  assert.match(source, /browserStatus: 'not_run'/);
  assert.match(source, /gameplayStatus: 'not_run'/);
  assert.match(source, /sourceMutations/);
});
