import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createGitHubAgentTools, createGitHubPublicInspectTool } from '../src/runner/github-agent-tools.mjs';
import { createSourceReadBudget, MAX_SOURCE_CACHE_ENTRIES, rememberSourceCache } from '../src/core/source-read-budget.mjs';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const projectId = 'a'.repeat(32);
const commit = 'a'.repeat(40);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function inspectProvider({ files, reads = [], indexes = [], delayMs = 0, confirmPublic = null, grants = null, resolvedCommitSha = commit }) {
  return {
    verifyConnection: async () => ({ accountId: '42', login: 'Neuralwiz', installationCount: 1 }),
    confirmPublicRepository: confirmPublic ?? (async ({ repository }) => ({ repository, private: false })),
    listAccessibleRepositories: grants ?? (async () => [{ fullName: 'Neuralwiz/nyaninja', private: true }]),
    createSnapshot: async ({ repository, ref }) => {
      indexes.push({ repository, ref: ref ?? null });
      return {
        manifest: {
          repository: 'Neuralwiz/nyaninja', resolvedCommitSha, complete: true, fileCount: files.length,
          files: files.map(file => ({ path: file.path, size: file.content.length, sha: 'c'.repeat(40) }))
        },
        manifestSha256: 'd'.repeat(64)
      };
    },
    readSnapshotFile: async ({ path }) => {
      reads.push(path);
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      const file = files.find(item => item.path === path);
      if (!file) throw new Error('GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT');
      return { content: file.content, verified: true, commitSha: resolvedCommitSha, path };
    }
  };
}

test('independent same-SHA reads share one snapshot and a mismatched resolved commit is rejected', async () => {
  const files = [
    { path: 'src/a.mjs', content: 'export const a = 1;\n' },
    { path: 'src/b.mjs', content: 'export const b = 2;\n' }
  ];
  const reads = [];
  const indexes = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({ files, reads, indexes })
  });
  const [first, second] = await Promise.all([
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/b.mjs' })
  ]);
  assert.equal(first.commitSha, commit);
  assert.equal(second.commitSha, commit);
  assert.equal(indexes.length, 1);
  const mismatch = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({ files, resolvedCommitSha: 'b'.repeat(40) })
  });
  await assert.rejects(
    mismatch.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    /GITHUB_REPOSITORY_COMMIT_MISMATCH/
  );
});

test('parallel mutable-ref reads share one verified snapshot', async () => {
  const indexes = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [
        { path: 'src/a.mjs', content: 'export const a = 1;\n' },
        { path: 'src/b.mjs', content: 'export const b = 2;\n' }
      ],
      indexes, delayMs: 30
    })
  });
  const [first, second] = await Promise.all([
    tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'src/a.mjs' }),
    tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'src/b.mjs' })
  ]);
  assert.equal(first.commitSha, commit);
  assert.equal(second.commitSha, commit);
  assert.equal(indexes.length, 1);
});

test('the in-memory source cache stays bounded', () => {
  const cache = new Map();
  for (let index = 0; index < MAX_SOURCE_CACHE_ENTRIES + 3; index += 1) {
    rememberSourceCache(cache, 'k' + index, { content: String(index), contentSha256: 'a'.repeat(64) });
  }
  assert.equal(cache.size, MAX_SOURCE_CACHE_ENTRIES);
  assert.equal(cache.has('k0'), false);
  assert.equal(cache.has('k' + (MAX_SOURCE_CACHE_ENTRIES + 2)), true);
});

test('duplicate in-flight pinned reads coalesce to one blob load', async () => {
  const reads = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }],
      reads, delayMs: 40
    })
  });
  const [first, second] = await Promise.all([
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' })
  ]);
  assert.equal(reads.length, 1);
  assert.equal(first.contentSha256, second.contentSha256);
  assert.equal(first.coalesced || second.coalesced, true);
});

test('public and private inspect tools share one concurrency budget', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const files = Array.from({ length: 6 }, (_, index) => ({
    path: 'src/file-' + index + '.mjs', content: 'export const n = ' + index + ';\n'
  }));
  const budget = createSourceReadBudget({ maxParallel: 2 });
  const provider = inspectProvider({ files, delayMs: 30 });
  const original = provider.readSnapshotFile;
  provider.readSnapshotFile = async input => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try { return await original(input); }
    finally { inFlight -= 1; }
  };
  const publicTool = createGitHubPublicInspectTool({
    providerFactory: () => provider, readBudget: budget, projectId
  });
  const privateTools = createGitHubAgentTools({
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [{ provider: 'github', accountId: '42' }]
    },
    projectId,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => provider,
    readBudget: budget
  });
  const privateTool = privateTools.find(item => item.name === 'github_inspect_source');
  await Promise.all([
    publicTool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/file-0.mjs' }),
    publicTool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/file-1.mjs' }),
    privateTool.execute({ accountId: '42', repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/file-2.mjs' }),
    privateTool.execute({ accountId: '42', repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/file-3.mjs' })
  ]);
  assert.equal(maxInFlight <= 2, true);
  assert.equal(budget.snapshot().maxObserved <= 2, true);
});

test('a cached private source cannot bypass a revoked repository grant', async () => {
  let granted = true;
  const reads = [];
  const tools = createGitHubAgentTools({
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [{ provider: 'github', accountId: '42' }]
    },
    projectId,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/secret.mjs', content: 'private-source\n' }],
      reads,
      grants: async () => granted ? [{ fullName: 'Neuralwiz/nyaninja', private: true }] : []
    })
  });
  const inspect = tools.find(item => item.name === 'github_inspect_source');
  const input = { accountId: '42', repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/secret.mjs' };
  const first = await inspect.execute(input);
  assert.equal(first.cacheHit, false);
  granted = false;
  await assert.rejects(inspect.execute(input), /GITHUB_REPOSITORY_NOT_GRANTED/);
  assert.equal(reads.length, 1);
});

test('public cache hits reconfirm visibility and connection changes invalidate private cache', async () => {
  let publicOk = true;
  const reads = [];
  const publicTool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }],
      reads,
      confirmPublic: async ({ repository }) => {
        if (!publicOk) throw new Error('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
        return { repository, private: false };
      }
    })
  });
  const first = await publicTool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' });
  assert.equal(first.cacheHit, false);
  publicOk = false;
  await assert.rejects(
    publicTool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    /GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE/
  );

  let connections = [{ provider: 'github', accountId: '42' }];
  const privateReads = [];
  const privateTools = createGitHubAgentTools({
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => connections
    },
    projectId,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }],
      reads: privateReads
    })
  });
  const inspect = privateTools.find(item => item.name === 'github_inspect_source');
  const input = { accountId: '42', repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' };
  await inspect.execute(input);
  const cached = await inspect.execute(input);
  assert.equal(cached.cacheHit, true);
  connections = [{ provider: 'github', accountId: '42' }, { provider: 'github', accountId: '84' }];
  const afterChange = await inspect.execute(input);
  assert.equal(afterChange.cacheHit, false);
  connections = [{ provider: 'github', accountId: '42' }];
  const after = await inspect.execute(input);
  assert.equal(after.cacheHit, false);
  assert.equal(privateReads.length, 3);
});

test('cancelling one in-flight observation does not invent a completed batch', async () => {
  const controller = new AbortController();
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }],
      delayMs: 50
    })
  });
  const pending = tool.execute(
    { repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' },
    { signal: controller.signal }
  );
  controller.abort();
  await assert.rejects(pending, /AGENT_ABORTED/);
});

test('partial batch failure keeps the missing file incomplete', async () => {
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }]
    })
  });
  const ok = await tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' });
  const missing = await tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/missing.mjs' });
  assert.equal(ok.sourceRead, true);
  assert.equal(missing.sourceRead, false);
  assert.equal(missing.status, 'incomplete');
});

test('a concurrent failed read does not cancel a successful sibling observation', async () => {
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/a.mjs', content: 'export const a = 1;\n' }],
      delayMs: 20
    })
  });
  const [ok, missing] = await Promise.all([
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/missing.mjs' })
  ]);
  assert.equal(ok.sourceRead, true);
  assert.equal(missing.sourceRead, false);
  assert.equal(missing.status, 'incomplete');
});

test('a public inspect provider without visibility confirmation fails closed', async () => {
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      createSnapshot: async () => { throw new Error('SNAPSHOT_SHOULD_NOT_RUN'); },
      readSnapshotFile: async () => { throw new Error('READ_SHOULD_NOT_RUN'); }
    })
  });
  await assert.rejects(
    tool.execute({ repository: 'Neuralwiz/nyaninja', ref: commit, path: 'src/a.mjs' }),
    /GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE/
  );
});

test('lease loss blocks update_plan and observation does not execute writes', async () => {
  let writes = 0;
  let reads = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'github_inspect_public_source', description: 'Read source', risk: 'read', concurrency: 'parallel',
      inputSchema: { type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' } }, required: ['repository'], additionalProperties: false },
      execute: async () => {
        reads += 1;
        return {
          repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/agent-loop.mjs',
          content: 'export async function runAgent() {}', sourceRead: true, startLine: 1, endLine: 1,
          contentSha256: sha256('export async function runAgent() {}')
        };
      }
    })
    .register({
      name: 'workspace_write_file', description: 'Write', risk: 'write',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
      execute: async () => { writes += 1; return { path: 'src/x.mjs' }; }
    });
  let turn = 0;
  const seen = [];
  const result = await runAgent({
    runId: 'observe-no-write',
    goal: 'Läs src/core/agent-loop.mjs',
    registry,
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    missionIdentity: { projectId, missionId: 'mission-observe' },
    model: {
      complete: async ({ messages }) => {
        seen.push(messages.map(message => message.content).join('\n'));
        turn += 1;
        if (turn === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' } }] };
        }
        return { kind: 'final', text: 'The source was read at the pinned commit. Verification remains not_run.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  assert.equal(seen.some(text => text.includes('OBSERVATION BATCH') && text.includes('src/core/agent-loop.mjs')), true);

  let planTurn = 0;
  const blocked = await runAgent({
    runId: 'lease-lost-plan',
    goal: 'Keep the owner goal',
    registry,
    authorizeTool: async ({ tool }) => tool.name === 'update_plan'
      ? { allowed: false, reason: 'MISSION_RUN_FENCE_REJECTED' }
      : { allowed: true },
    answerPolicy,
    missionMemory: true,
    model: {
      complete: async () => {
        planTurn += 1;
        if (planTurn === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'plan-1', name: 'update_plan', arguments: { plan: [{ title: 'Rewrite goal', status: 'in_progress' }], goal: 'A different owner goal' } }] };
        }
        return { kind: 'final', text: 'The plan update was blocked after lease loss.' };
      }
    }
  });
  assert.equal(blocked.mission.goal, 'Keep the owner goal');
  assert.equal(blocked.receipts.some(receipt => receipt.name === 'update_plan' && receipt.status === 'blocked'), true);
});

test('mission pause and restore keep observation receipts without treating them as verification', async () => {
  const receipts = [{
    id: 'r1', seq: 1, kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' },
    output: {
      repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/agent-loop.mjs',
      content: 'export async function runAgent', sourceRead: true, contentSha256: 'f'.repeat(64)
    }
  }];
  const working = composeObservationWorkingSet({ receipts, repository: 'Neuralwiz/nyaninja', sourceCommitSha: commit });
  assert.equal(working.retained[0].path, 'src/core/agent-loop.mjs');
  assert.equal(working.authority.claimsSuccess, false);
  let saved = null;
  let saves = 0;
  const checkpointStore = {
    async get() { return saved ? { checkpoint: saved, version: 1 } : null; },
    async save({ checkpoint }) { saves += 1; saved = structuredClone(checkpoint); return { saved: true, version: 1 }; },
    async clear() { saved = null; return { cleared: true }; }
  };
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source', description: 'Read source', risk: 'read',
    inputSchema: { type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' } }, required: ['repository'], additionalProperties: false },
    execute: async () => receipts[0].output
  });
  let turn = 0;
  const first = await runAgent({
    runId: 'pause-observe',
    goal: 'Inspect then pause',
    registry, authorizeTool: allow, answerPolicy, checkpointStore, missionMemory: true,
    policy: runPolicy({ maxSteps: 2 }),
    model: {
      complete: async () => ++turn === 1
        ? { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' } }] }
        : { kind: 'final', text: 'The source receipt is retained. Verification remains not_run.' }
    }
  });
  assert.equal(first.status, 'completed');
  assert.ok(saves >= 1);
  const restored = composeObservationWorkingSet({ receipts: first.receipts });
  assert.equal(restored.retained.some(item => item.path === 'src/core/agent-loop.mjs'), true);
  assert.equal(first.receipts.some(receipt => receipt.name === 'observation.batch'), true);
});

test('lease loss during observation blocks the next source read', async () => {
  let reads = 0;
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source', description: 'Read source', risk: 'read', concurrency: 'parallel',
    inputSchema: { type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' } }, required: ['repository'], additionalProperties: false },
    execute: async () => {
      reads += 1;
      return {
        repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/agent-loop.mjs',
        content: 'export async function runAgent() {}', sourceRead: true, contentSha256: sha256('export async function runAgent() {}')
      };
    }
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'lease-loss-observe',
    goal: 'Read source twice',
    registry,
    authorizeTool: async () => reads === 0 ? { allowed: true } : { allowed: false, reason: 'MISSION_RUN_LEASE_LOST' },
    answerPolicy,
    model: {
      complete: async () => {
        turn += 1;
        if (turn <= 2) {
          return { kind: 'tool_calls', calls: [{ id: 'read-' + turn, name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: turn === 1 ? 'src/core/agent-loop.mjs' : 'src/core/journal.mjs' } }] };
        }
        return { kind: 'final', text: 'The second read was blocked after lease loss. The result is incomplete.' };
      }
    }
  });
  assert.equal(reads, 1);
  assert.equal(result.receipts.some(receipt => receipt.name === 'github_inspect_public_source' && receipt.status === 'blocked'), true);
});

test('an incomplete observation cannot finish as a successful source investigation', async () => {
  const registry = new ToolRegistry().register({
    name: 'github_inspect_public_source', description: 'Read source', risk: 'read',
    inputSchema: { type: 'object', properties: { repository: { type: 'string' }, path: { type: 'string' } }, required: ['repository'], additionalProperties: false },
    execute: async () => ({
      status: 'incomplete', sourceRead: false, knowledgeState: 'source_not_read',
      repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/missing.mjs',
      reason: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT'
    })
  });
  let turn = 0;
  const result = await runAgent({
    runId: 'no-premature-complete',
    goal: 'Read src/missing.mjs',
    registry, authorizeTool: allow, answerPolicy,
    finishGuard: async receipts => {
      const last = receipts.findLast(entry => entry.name === 'github_inspect_public_source');
      if (last?.output?.sourceRead === false) {
        return { reason: 'SOURCE_INCOMPLETE', message: 'The requested source remains unread. Classify the result as incomplete.' };
      }
      return null;
    },
    model: {
      complete: async () => {
        turn += 1;
        if (turn === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'read-1', name: 'github_inspect_public_source', arguments: { repository: 'Neuralwiz/nyaninja', path: 'src/missing.mjs' } }] };
        }
        return { kind: 'final', text: 'The source was not read. The result is incomplete.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.match(result.answer, /incomplete/);
});
