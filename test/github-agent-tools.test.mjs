import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubAgentTools, createGitHubPublicInspectTool, createGitHubSourceDiagnoseTool } from '../src/runner/github-agent-tools.mjs';

const projectId = 'a'.repeat(32);
const identity = { accountId: '42', login: 'Neuralwiz', installationCount: 1 };
function fixture({ connections = [{ provider: 'github', accountId: '42' }], identityValue = identity,
  repositories = [{ id: 7, fullName: 'Neuralwiz/nyaninja', private: true, defaultBranch: 'main', permissions: { admin: true } }],
  vaultAvailable = true, loadError = null, source = 'first\nsecond\nthird' } = {}) {
  const calls = [];
  const coordinator = {
    projectConnectionVaultAvailable: async () => vaultAvailable,
    listProjectConnections: async input => { calls.push(['list', input]); return structuredClone(connections); }
  };
  const loadConnection = async accountId => {
    calls.push(['load', accountId]);
    if (loadError) throw new Error(loadError);
    return { credentials: { accessToken: 'never-return-this-token' } };
  };
  const providerFactory = ({ accessToken }) => {
    assert.equal(accessToken, 'never-return-this-token');
    return {
      verifyConnection: async () => structuredClone(identityValue),
      listAccessibleRepositories: async () => structuredClone(repositories),
      createSnapshot: async () => ({manifest:{repository:'Neuralwiz/nyaninja',resolvedCommitSha:'a'.repeat(40)}}),
      readSnapshotFile: async () => ({content:source,verified:true,commitSha:'a'.repeat(40)})
    };
  };
  return { tools: createGitHubAgentTools({ coordinator, projectId, loadConnection, providerFactory }), calls };
}

test('GitHub connection preflight verifies the project-bound account without returning credentials', async () => {
  const { tools } = fixture();
  const result = await tools[0].execute({});
  assert.equal(result.status, 'verified');
  assert.equal(result.accountId, '42');
  assert.equal(result.subject, 'Neuralwiz');
  assert.equal(result.hasInstallations, true);
  assert.equal(result.settingsWriteCapability, false);
  assert.doesNotMatch(JSON.stringify(result), /never-return-this-token/);
});

test('GitHub repository listing returns only bounded granted repository metadata', async () => {
  const { tools } = fixture();
  const result = await tools[1].execute({});
  assert.equal(result.count, 1);
  assert.equal(result.repositories[0].fullName, 'Neuralwiz/nyaninja');
  assert.equal(result.repositories[0].permissions.admin, true);
});

test('missing connection and multiple accounts become explicit owner-action blockers', async () => {
  const missing = fixture({ connections: [] });
  const missingResult = await missing.tools[0].execute({});
  assert.equal(missingResult.status, 'missing');
  assert.equal(missingResult.privateRead, false);
  assert.equal(missingResult.publicReadUnaffected, true);
  await assert.rejects(missing.tools[1].execute({}), /GITHUB_CONNECTION_NOT_FOUND/);
  const multiple = fixture({ connections: [
    { provider: 'github', accountId: '42', subject: 'Neuralwiz' },
    { provider: 'github', accountId: '84', subject: 'SecondAccount' }
  ] });
  const selection = await multiple.tools[0].execute({});
  assert.equal(selection.status, 'account_selection_required');
  assert.deepEqual(selection.accounts, [
    { accountId: '42', subject: 'Neuralwiz' },
    { accountId: '84', subject: 'SecondAccount' }
  ]);
  await assert.rejects(multiple.tools[1].execute({}), /GITHUB_ACCOUNT_SELECTION_REQUIRED/);
  const selected = fixture({ connections: [
    { provider: 'github', accountId: '42' }, { provider: 'github', accountId: '84' }
  ], identityValue: { accountId: '84', login: 'SecondAccount', installationCount: 2 } });
  const selectedResult = await selected.tools[0].execute({ accountId: '84' });
  assert.equal(selectedResult.accountId, '84');
});

test('GitHub tool preflight distinguishes unavailable vault, expired token and identity mismatch', async () => {
  const unavailable = fixture({ vaultAvailable: false });
  await assert.rejects(unavailable.tools[0].execute({}), /PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE/);
  const expired = fixture({ loadError: 'GITHUB_TOKEN_REAUTH_REQUIRED' });
  await assert.rejects(expired.tools[0].execute({}), /GITHUB_TOKEN_REAUTH_REQUIRED/);
  const mismatch = fixture({ identityValue: { ...identity, accountId: '84' } });
  await assert.rejects(mismatch.tools[0].execute({}), /GITHUB_ACCOUNT_IDENTITY_MISMATCH/);
});

test('GitHub agent tools stay read-only until snapshot storage is available', () => {
  const { tools } = fixture();
  assert.ok(tools.every(tool => tool.risk === 'read'));
  assert.ok(tools.every(tool => tool.effects.includes('network.read')));
  assert.deepEqual(tools.map(tool => tool.name), [
    'github_connection_check', 'github_list_repositories', 'github_inspect_source'
  ]);
  assert.throws(() => createGitHubAgentTools({ projectId: '../project' }), /GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID/);
});

test('GitHub snapshot and materialize tools register only when the project store can persist them', async () => {
  const stored = [];
  const coordinator = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [{ provider: 'github', accountId: '42' }],
    putGitHubRepositorySnapshot: async input => {
      stored.push(input);
      return { snapshotId: input.snapshotId, repository: input.manifest.repository, resolvedCommitSha: input.manifest.resolvedCommitSha };
    },
    getGitHubRepositorySnapshot: async () => null,
    listGitHubRepositorySnapshots: async () => stored.map(item => ({
      snapshotId: item.snapshotId, repository: item.manifest.repository,
      resolvedCommitSha: item.manifest.resolvedCommitSha, manifestSha256: item.manifestSha256
    })),
    getWorkspaceSnapshot: async () => ({ revision: 0, files: [] }),
    getWorkspaceRepositoryImportReceipt: async () => null,
    verifyWorkspaceRepositoryImportReceipt: async () => null,
    importWorkspaceRepositorySnapshot: async () => null
  };
  const tools = createGitHubAgentTools({
    coordinator,
    projectId,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => ({
      verifyConnection: async () => identity,
      listAccessibleRepositories: async () => [],
      createSnapshot: async () => ({
        manifest: {
          schema: 'nyaninja/github-repository-manifest/v1', provider: 'github',
          repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40),
          upstreamTreeSha: 'b'.repeat(40), complete: true, status: 'ready',
          fileCount: 1, totalBytes: 12, excludedPaths: [], unsupportedPaths: [],
          files: [{ path: 'src/index.js', sha: 'c'.repeat(40), size: 12 }]
        },
        manifestSha256: 'd'.repeat(64)
      })
    })
  });
  assert.deepEqual(tools.map(tool => tool.name), [
    'github_connection_check', 'github_list_repositories', 'github_inspect_source',
    'github_list_snapshots', 'github_snapshot_repository', 'github_materialize_workspace'
  ]);
  const pinned = await tools.find(tool => tool.name === 'github_snapshot_repository')
    .execute({ accountId: '42', repository: 'Neuralwiz/nyaninja' });
  assert.equal(pinned.status, 'pinned');
  assert.equal(pinned.materialization, 'not_run');
  assert.equal(pinned.materializationPreflight.ready, true);
  assert.equal(stored.length, 1);
  assert.doesNotMatch(JSON.stringify(pinned), /never-return-this-token/);
});

test('source range pagination never skips lines at the character budget boundary',async()=>{
  const {tools}=fixture({source:['a'.repeat(15000),'b'.repeat(15000),'last'].join('\n')});
  const tool=tools.find(item=>item.name==='github_inspect_source');
  const input={accountId:'42',repository:'Neuralwiz/nyaninja',path:'src/main.mjs'};
  const first=await tool.execute(input);
  assert.equal(first.endLine,1);
  assert.equal(first.nextStartLine,2);
  assert.equal(first.characterTruncated,true);
  const next=await tool.execute({...input,startLine:first.nextStartLine});
  assert.equal(next.endLine,3);
  assert.equal(next.hasMore,false);
  assert.equal(next.verified,true);
  await assert.rejects(tool.execute({...input,startLine:4}),/GITHUB_SOURCE_RANGE_OUT_OF_BOUNDS/);
});

test('public source inspection needs no account and never returns credentials', async () => {
  const calls = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      createSnapshot: async input => {
        calls.push(input);
        return {
          manifest: {
            repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40), complete: true, fileCount: 1,
            files: [{ path: 'src/core/agent-loop.mjs', size: 12, sha: 'c'.repeat(40) }]
          },
          manifestSha256: 'd'.repeat(64)
        };
      },
      readSnapshotFile: async () => ({ content: 'export {}\n', verified: true, commitSha: 'a'.repeat(40), path: 'src/core/agent-loop.mjs' })
    })
  });
  assert.equal(tool.name, 'github_inspect_public_source');
  assert.deepEqual(tool.inputSchema.required, ['repository']);
  const listed = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(listed.files[0].path, 'src/core/agent-loop.mjs');
  const read = await tool.execute({ repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' });
  assert.equal(read.content, 'export {}\n');
  assert.equal(read.hasMore, false);
  assert.equal(calls.length, 1, 'the pinned public snapshot is reused for later reads in the same tool');
  assert.doesNotMatch(JSON.stringify({ listed, read }), /token|authorization/i);
});

test('public source query searches verified file contents instead of filenames', async () => {
  const reads = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      createSnapshot: async () => ({
        manifest: {
          repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40), complete: true, fileCount: 2,
          files: [
            { path: 'README.md', size: 12, sha: 'b'.repeat(40) },
            { path: 'src/runner/worker-api.mjs', size: 80, sha: 'c'.repeat(40) }
          ]
        },
        manifestSha256: 'd'.repeat(64)
      }),
      readSnapshotFile: async ({ path }) => {
        reads.push(path);
        return {
          content: path === 'src/runner/worker-api.mjs'
            ? "if (url.pathname === '/health' && request.method === 'GET') {\n"
            : 'NyaNinja studio\n',
          verified: true, commitSha: 'a'.repeat(40), path
        };
      }
    })
  });
  const found = await tool.execute({ repository: 'Neuralwiz/nyaninja', prefix: 'src/', query: "pathname === '/health'" });
  assert.equal(found.matches.length, 1);
  assert.equal(found.matches[0].path, 'src/runner/worker-api.mjs');
  assert.equal(found.matches[0].line, 1);
  assert.deepEqual(reads, ['src/runner/worker-api.mjs']);
  await assert.rejects(tool.execute({ repository: 'Neuralwiz/nyaninja', query: 'x' }), /GITHUB_SOURCE_QUERY_INVALID/);
});

test('public inspection searches a URL path and can use an inspect index larger than the import limit', async () => {
  const reads = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      createSnapshot: async () => { throw new Error('GITHUB_REPOSITORY_FILE_LIMIT_EXCEEDED'); },
      createInspectIndex: async () => ({
        inspect: true,
        manifest: {
          repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40), complete: true, fileCount: 2,
          files: [
            { path: 'README.md', size: 12, sha: 'b'.repeat(40) },
            { path: 'src/runner/worker-api.mjs', size: 80, sha: 'c'.repeat(40) }
          ]
        },
        manifestSha256: 'd'.repeat(64)
      }),
      readSnapshotFile: async ({ path }) => {
        reads.push(path);
        return {
          content: path === 'src/runner/worker-api.mjs'
            ? "if (url.pathname === '/api/connections/github/callback' && request.method === 'GET') {\n"
            : 'NyaNinja studio\n',
          verified: true, commitSha: 'a'.repeat(40), path
        };
      }
    })
  });
  const found = await tool.execute({
    repository: 'Neuralwiz/nyaninja',
    path: '/api/connections/github/callback'
  });
  assert.equal(found.query, 'api/connections/github/callback');
  assert.equal(found.matches[0].path, 'src/runner/worker-api.mjs');
  assert.equal(reads.includes('src/runner/worker-api.mjs'), true);
});

test('public inspection uses an installation identity only after confirming the repository is public', async () => {
  const calls = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      createSnapshot: async () => { throw new Error('public provider should not be used'); },
      readSnapshotFile: async () => { throw new Error('public provider should not be used'); }
    }),
    resolveProvider: async () => ({
      confirmPublicRepository: async ({ repository }) => {
        calls.push(['confirm', repository]);
        return { repository, private: false };
      },
      createSnapshot: async input => {
        calls.push(['snapshot', input.repository]);
        return {
          manifest: {
            repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40), complete: true, fileCount: 1,
            files: [{ path: 'src/core/agent-loop.mjs', size: 12, sha: 'c'.repeat(40) }]
          },
          manifestSha256: 'd'.repeat(64)
        };
      },
      readSnapshotFile: async () => ({ content: 'export {}\n', verified: true, commitSha: 'a'.repeat(40), path: 'src/core/agent-loop.mjs' })
    })
  });
  const listed = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(listed.files[0].path, 'src/core/agent-loop.mjs');
  assert.deepEqual(calls, [['confirm', 'Neuralwiz/nyaninja'], ['snapshot', 'Neuralwiz/nyaninja']]);
});

test('source diagnosis reports public read separately from a missing private connection', async () => {
  const tool = createGitHubSourceDiagnoseTool({
    projectId,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => []
    },
    providerFactory: () => ({
      probePublicRepository: async () => ({ repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), private: false })
    })
  });
  const result = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.visibility, 'public');
  assert.equal(result.connection, 'missing');
  assert.equal(result.publicRead, true);
  assert.equal(result.privateRead, false);
  assert.equal(result.gitHubWrite, false);
  assert.equal(result.pullRequest, false);
  assert.match(result.next, /github_inspect_public_source|product_source_checkout/);
});

test('source diagnosis reports a public rate limit without recommending an immediate unauthenticated retry', async () => {
  const tool = createGitHubSourceDiagnoseTool({
    projectId,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => []
    },
    providerFactory: () => ({
      probePublicRepository: async () => { throw new Error('GITHUB_RATE_LIMITED'); }
    })
  });
  const result = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.publicError, 'GITHUB_RATE_LIMITED');
  assert.equal(result.connection, 'missing');
  assert.match(result.next, /rate-limited/);
  assert.doesNotMatch(result.next, /Inspect with github_inspect_public_source/);
});
