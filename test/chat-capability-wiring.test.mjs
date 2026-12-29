import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('chat Operator authorizes registered GitHub, repair and product-inspection tools', async () => {
  const api = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /'product\.experience\.inspect'/);
  assert.match(source, /'repair\.execute'/);
  assert.match(source, /const GITHUB_READ_CAPABILITIES = Object\.freeze\(\['github\.connection\.read', 'github\.repositories\.read', 'github\.snapshot\.read'\]\)/);
  assert.match(source, /githubReadCapabilities\.has\(value\)/);
  assert.match(source, /github\.snapshot\.write/);
  assert.match(source, /authorizeGitHubWorkspaceMaterialize/);
  const githubRoutes = await readFile(new URL('../src/runner/github-project-routes.mjs', import.meta.url), 'utf8');
  assert.match(api, /handleGitHubProjectRoutes\(request, env, url, parts, projectId, \{ authorizeProjectPreview, response, readJson \}\)/);
  assert.match(githubRoutes, /runStoredGitHubWorkspaceMaterialization/);
  assert.match(source, /isPublicResearchRequest\(policyMessage, \{ ownerGoal \}\)/);
  assert.match(source, /restoreGameRequirementContract\(prior\?\.events, ownerGoal\)/);
  assert.match(source, /workspaceRevision: chatWorkspaceRevision \?\? projectMemoryContext\?\.workspaceRevision \?\? null/);
  assert.match(source, /createProjectFinishGuard\(/);
  assert.match(source, /MISSION_RESEARCH_NOT_REQUESTED/);
  assert.match(source, /'genesis_beam_evolution'/);
  assert.match(source, /'algorithm_evaluate'/);
  assert.match(source, /createAlgorithmEvaluateTool/);
  assert.match(source, /CURRENT PROJECT STATE:/);
  assert.match(source, /renderCurrentProjectTask/);
  assert.match(source, /resolveCurrentProjectTask/);
  assert.match(source, /withCurrentProjectStatusAnswerPolicy/);
});
