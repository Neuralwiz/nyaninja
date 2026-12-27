import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyInvestigationTarget,
  composeSourceKnowledgeState,
  composeObservationWorkingSet,
  resolveSourceInspectionRequest,
  sourceInspectionRemainsIncomplete,
  sourceInvestigationFinishGuard,
  unsubstantiatedSourceClaim
} from '../src/core/investigation-target.mjs';
import { createGitHubPublicInspectTool } from '../src/runner/github-agent-tools.mjs';
import { chatAnswerPolicy } from '../src/runner/worker-api.mjs';
import { createMissionReplaySnapshot } from '../src/core/mission-replay-projection.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

function snapshotProvider({ files, contents, failCreate = null }) {
  return {
    probePublicRepository: async ({ repository }) => ({ repository, private: false, commitSha: 'a'.repeat(40) }),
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

test('diagnose-only inspection cannot finish before a source read', () => {
  const confirmed = sourceInvestigationFinishGuard([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { sourceReadiness: 'public_repository_confirmed', publicRead: true, connection: 'missing' }
  }]);
  assert.equal(confirmed.reason, 'SOURCE_NOT_READ');
  const limited = sourceInvestigationFinishGuard([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { publicError: 'GITHUB_RATE_LIMITED', publicRead: false, connection: 'missing' }
  }]);
  assert.equal(limited.reason, 'SOURCE_INCOMPLETE');
  const authorized = sourceInvestigationFinishGuard([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { publicError: 'GITHUB_RATE_LIMITED', publicRead: false, connection: 'connected' }
  }]);
  assert.equal(authorized.reason, 'SOURCE_NOT_READ');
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

test('verified checkout content reads count as source reads and checkout alone does not', () => {
  const diagnose = {
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { sourceReadiness: 'public_repository_confirmed' }
  };
  const checkout = {
    kind: 'tool', name: 'product_source_checkout', status: 'ok',
    output: { commitSha: 'a'.repeat(40), root: '/opt/nyaninja-source' }
  };
  const listing = {
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'ls src', cwd: '/opt/nyaninja-source' },
    output: { exitCode: 0, stdout: 'expiry.mjs\n', session: { cwd: '/opt/nyaninja-source' } }
  };
  const unread = {
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'cat src/expiry.mjs', cwd: '/opt/nyaninja-source' },
    output: { exitCode: 0, stdout: 'export function expired() {}\n', session: { cwd: '/opt/nyaninja-source' } }
  };
  assert.equal(sourceInspectionRemainsIncomplete([diagnose, checkout, listing]), true);
  assert.equal(sourceInvestigationFinishGuard([diagnose, checkout]).reason, 'SOURCE_NOT_READ');
  assert.match(sourceInvestigationFinishGuard([diagnose, checkout]).message, /cat of that path/);
  const read = composeSourceKnowledgeState([diagnose, checkout, unread]);
  assert.equal(read.sourceRead, true);
  assert.equal(read.checkoutSourceRead, true);
  assert.equal(read.commitSha, 'a'.repeat(40));
  assert.equal(sourceInspectionRemainsIncomplete([diagnose, checkout, unread]), false);
  assert.equal(sourceInvestigationFinishGuard([diagnose, checkout, unread]), null);
  assert.equal(sourceInspectionRemainsIncomplete([diagnose, unread]), true);
});

test('unread source or diagnose-only inspection cannot be treated as completed work', () => {
  assert.equal(sourceInspectionRemainsIncomplete([{
    kind: 'tool', name: 'github_inspect_public_source', status: 'failed',
    output: { failureCode: 'GITHUB_RATE_LIMITED' }
  }]), true);
  assert.equal(sourceInspectionRemainsIncomplete([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { publicError: 'GITHUB_RATE_LIMITED', sourceReadiness: 'not_confirmed' }
  }]), true);
  assert.equal(sourceInspectionRemainsIncomplete([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { sourceReadiness: 'public_repository_confirmed' }
  }, {
    kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    output: { sourceRead: true, content: 'export function health() {}', path: 'src/runner/worker-api.mjs' }
  }]), false);
  assert.equal(sourceInspectionRemainsIncomplete([{
    kind: 'tool', name: 'github_diagnose_source', status: 'ok',
    output: { sourceReadiness: 'public_repository_confirmed' }
  }], { sourceInspectRequested: false }), false);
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


test('observation retention distinguishes request-only page offsets and keeps latest duplicate', () => {
  const read = (id, offset) => ({ id, kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/a.mjs', offset }, output: { path: 'src/a.mjs', content: 'page '+offset, sha256: 'a'.repeat(64), workspaceRevision: 3 } });
  const state = composeObservationWorkingSet({ receipts: [read('first', 0), read('second', 100), read('latest', 0)], workspaceRevision: 3 });
  assert.equal(state.radar.repeatedIdenticalReads, 1);
  assert.deepEqual(state.retained.map(row => [row.receiptId, row.offset]), [['second', 100], ['latest', 0]]);
  const stale = composeObservationWorkingSet({ receipts: [read('first', 0)], workspaceRevision: 4 });
  assert.equal(stale.retained.length, 0);
  assert.equal(stale.invalidated[0].staleReason, 'workspace_revision_changed');
});
