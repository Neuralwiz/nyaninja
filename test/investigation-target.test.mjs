import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyInvestigationTarget,
  composeSourceKnowledgeState,
  resolveSourceInspectionRequest,
  sourceInvestigationFinishGuard,
  unsubstantiatedSourceClaim
} from '../src/core/investigation-target.mjs';
import { createGitHubPublicInspectTool } from '../src/runner/github-agent-tools.mjs';
import { chatAnswerPolicy } from '../src/runner/worker-api.mjs';
import { createMissionReplaySnapshot } from '../src/core/mission-replay-projection.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

function snapshotProvider({ files, contents, failCreate = null }) {
  return {
    createSnapshot: async () => {
      if (failCreate) throw new Error(failCreate);
      return {
        manifest: {
          repository: 'Neuralwiz/nyaninja',
          resolvedCommitSha: 'a'.repeat(40),
          complete: true,
          fileCount: files.length,
          files
        },
        manifestSha256: 'd'.repeat(64)
      };
    },
    readSnapshotFile: async ({ path }) => {
      if (!(path in contents)) throw new Error('GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT');
      return { content: contents[path], verified: true, commitSha: 'a'.repeat(40), path };
    }
  };
}

test('investigation targets distinguish routes, URLs, files, symbols and functions', () => {
  assert.equal(classifyInvestigationTarget('GET /ready').kind, 'http_route');
  assert.equal(classifyInvestigationTarget('/ready').kind, 'http_route');
  assert.equal(classifyInvestigationTarget('https://example.test/ready').kind, 'url');
  assert.equal(classifyInvestigationTarget('src/runner/worker-api.mjs').kind, 'file_path');
  assert.equal(classifyInvestigationTarget('/src/runner/worker-api.mjs').kind, 'file_path');
  assert.equal(classifyInvestigationTarget('composeAdaptiveResourcePlan').kind, 'symbol');
  assert.equal(classifyInvestigationTarget('composeAdaptiveResourcePlan()').kind, 'function');
  const rewritten = resolveSourceInspectionRequest({ path: 'GET /ready' });
  assert.equal(rewritten.path, null);
  assert.equal(rewritten.query, '/ready');
  assert.equal(rewritten.rewritten, true);
});

test('public inspect searches a route and recovers a missing file with one query', async () => {
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => snapshotProvider({
      files: [
        { path: 'README.md', size: 12, sha: 'b'.repeat(40) },
        { path: 'src/runner/worker-api.mjs', size: 80, sha: 'c'.repeat(40) }
      ],
      contents: {
        'README.md': 'NyaNinja studio\n',
        'src/runner/worker-api.mjs': "if (url.pathname === '/ready' && request.method === 'GET') {\n"
      }
    })
  });
  const route = await tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'GET /ready' });
  assert.equal(route.sourceRead, true);
  assert.equal(route.targetKind, 'http_route');
  assert.equal(route.matches[0].path, 'src/runner/worker-api.mjs');
  const missing = await tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'src/missing-ready.mjs' });
  assert.equal(missing.requestedPathRead, false);
  assert.equal(missing.alternativeStrategy, 'query');
  assert.equal(missing.sourceRead, false);
  assert.equal(missing.status, 'incomplete');
});

test('a failed or empty source call is not treated as a successful read', async () => {
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => snapshotProvider({
      files: [{ path: 'README.md', size: 12, sha: 'b'.repeat(40) }],
      contents: { 'README.md': 'NyaNinja studio\n' },
      failCreate: 'GITHUB_RATE_LIMITED'
    })
  });
  await assert.rejects(tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'health' }), /GITHUB_RATE_LIMITED/);
  const knowledge = composeSourceKnowledgeState([{
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { path: 'health' }, output: { failureCode: 'GITHUB_RATE_LIMITED' }
  }]);
  assert.equal(knowledge.sourceRead, false);
  assert.equal(knowledge.incomplete, true);
  assert.equal(knowledge.rateLimited, true);
  assert.equal(knowledge.alternativeAvailable, false);
});

test('contradictory source observations stay incomplete', () => {
  const knowledge = composeSourceKnowledgeState([
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return version', commitSha: 'a'.repeat(40), sourceRead: true }
    },
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return unknown', commitSha: 'b'.repeat(40), sourceRead: true }
    }
  ]);
  assert.equal(knowledge.contradicted, true);
  assert.equal(knowledge.sourceRead, false);
  assert.equal(unsubstantiatedSourceClaim('The root cause is that the handler returns unknown.', [
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return version', sourceRead: true }
    },
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return unknown', sourceRead: true }
    }
  ]), 'CONTRADICTED_SOURCE_CLAIM');
  assert.equal(unsubstantiatedSourceClaim('The root cause is that the handler returns a version tag.', [
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return version', sourceRead: true }
    },
    {
      kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
      input: { path: 'src/runner/worker-api.mjs' },
      output: { path: 'src/runner/worker-api.mjs', content: 'return unknown', sourceRead: true }
    }
  ]), 'CONTRADICTED_SOURCE_CLAIM');
});

test('answer policy rejects an unsubstantiated root cause after a failed source read', async () => {
  const policy = chatAnswerPolicy();
  const failed = [{
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    output: { failureCode: 'GITHUB_RATE_LIMITED' }
  }];
  const invented = await policy.validate('The root cause is that the handler returns a placeholder.', failed);
  assert.equal(invented.ok, false);
  assert.equal(invented.violations.includes('UNSUBSTANTIATED_SOURCE_CLAIM'), true);
  const honest = await policy.validate('The source was not read because GitHub was rate limited. The result is incomplete.', failed);
  assert.equal(honest.ok, true);
  const stripped = await policy.strip('The root cause is that the handler returns unknown.', failed, invented.violations);
  assert.match(stripped, /lästes inte|ofullständigt/);
});

test('finish guard asks for one alternative query before accepting an unread source', () => {
  const nudge = sourceInvestigationFinishGuard([{
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { path: 'GET /ready' }, output: { failureCode: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT' }
  }]);
  assert.equal(nudge.reason, 'SOURCE_NOT_READ');
  const blocked = sourceInvestigationFinishGuard([{
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    output: { failureCode: 'GITHUB_RATE_LIMITED' }
  }]);
  assert.equal(blocked.reason, 'SOURCE_INCOMPLETE');
});

test('Mission Replay binds goalDigest when the mission goal is supplied', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-goal-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    input: { missionId: 'mission-alpha', repository: 'Neuralwiz/nyaninja', path: 'GET /ready' },
    output: { failureCode: 'GITHUB_RATE_LIMITED' }
  });
  const unbound = await createMissionReplaySnapshot({
    journal: runtime.journal, missionId: 'mission-alpha'
  });
  assert.equal(unbound.outcome.goalDigest, null);
  const bound = await createMissionReplaySnapshot({
    journal: runtime.journal,
    missionId: 'mission-alpha',
    goal: 'Inspect GET /ready and report the observed source.',
    executionStatus: 'completed'
  });
  assert.match(bound.outcome.goalDigest, /^[a-f0-9]{64}$/);
  assert.equal(bound.outcome.executionStatus, 'completed');
  assert.equal(bound.outcome.outcomeVerification, 'not_run');
});
