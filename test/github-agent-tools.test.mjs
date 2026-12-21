import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubAgentTools } from '../src/runner/github-agent-tools.mjs';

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
  await assert.rejects(missing.tools[0].execute({}), /GITHUB_CONNECTION_NOT_FOUND/);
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
