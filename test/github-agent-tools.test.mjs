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
    listProjectConnections: async input => { calls.push(['list', input]); return structuredClone(connections); },
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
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
      probePublicRepository: async ({ repository }) => ({ repository, private: false, commitSha: 'a'.repeat(40) }),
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
  assert.equal(calls.length, 2, 'an implicit default branch must be resolved again');
  const pinned = await tool.execute({ repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: 'src/core/agent-loop.mjs' });
  assert.equal(pinned.content, read.content);
  assert.equal(calls.length, 2, 'an explicitly pinned commit reuses the verified snapshot');
  assert.doesNotMatch(JSON.stringify({ listed, read }), /token|authorization/i);
});

test('public source query searches verified file contents instead of filenames', async () => {
  const reads = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      probePublicRepository: async ({ repository }) => ({ repository, private: false, commitSha: 'a'.repeat(40) }),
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
  assert.equal(result.writebackTools, 'unavailable');
  assert.match(result.next, /github_inspect_public_source|product_source_checkout/);
});

test('source diagnosis reports writeback tools separately from contents-write authority', async () => {
  const tool = createGitHubSourceDiagnoseTool({
    projectId,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [{ provider: 'github', accountId: '42' }],
      putGitHubWriteback: async () => ({}),
      getGitHubWriteback: async () => null
    },
    providerFactory: () => ({
      probePublicRepository: async () => ({ repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), private: false })
    })
  });
  const result = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.writebackTools, 'available');
  assert.equal(result.gitHubWrite, false);
  assert.equal(result.connection, 'connected');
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

function inspectProvider({ files, delayMs = 0, reads, indexes }) {
  return {
    probePublicRepository: async ({ repository }) => ({ repository, private: false, commitSha: 'a'.repeat(40) }),
    createSnapshot: async ({ repository, ref }) => {
      indexes.push({ repository, ref: ref ?? null });
      return {
        manifest: {
          repository: 'Neuralwiz/nyaninja', resolvedCommitSha: 'a'.repeat(40), complete: true, fileCount: files.length,
          files: files.map(file => ({ path: file.path, size: file.content.length, sha: 'c'.repeat(40) }))
        },
        manifestSha256: 'd'.repeat(64)
      };
    },
    readSnapshotFile: async ({ path }) => {
      reads.push(path);
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      const file = files.find(item => item.path === path);
      return { content: file.content, verified: true, commitSha: 'a'.repeat(40), path };
    }
  };
}

test('pinned public source reads reuse content-hash evidence and record provenance', async () => {
  const reads = [];
  const indexes = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => inspectProvider({
      files: [{ path: 'src/core/agent-loop.mjs', content: 'export async function runAgent() {}\n' }],
      reads, indexes
    })
  });
  assert.equal(tool.concurrency, 'parallel');
  const first = await tool.execute({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: 'src/core/agent-loop.mjs'
  });
  const second = await tool.execute({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: 'src/core/agent-loop.mjs'
  });
  assert.equal(first.cacheHit, false);
  assert.equal(second.cacheHit, true);
  assert.equal(first.contentSha256, second.contentSha256);
  assert.equal(first.observation.commitSha, 'a'.repeat(40));
  assert.equal(first.observation.path, 'src/core/agent-loop.mjs');
  assert.equal(reads.length, 1);
  assert.equal(indexes.length, 1);
});

test('independent pinned public reads overlap and stay inside the observation budget', async () => {
  const reads = [];
  const indexes = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const files = Array.from({ length: 6 }, (_, index) => ({
    path: 'src/file-' + index + '.mjs', content: 'export const n = ' + index + ';\n'
  }));
  const provider = inspectProvider({ files, reads, indexes });
  const originalRead = provider.readSnapshotFile;
  provider.readSnapshotFile = async input => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise(resolve => setTimeout(resolve, 40));
      return await originalRead(input);
    } finally { inFlight -= 1; }
  };
  const tool = createGitHubPublicInspectTool({ providerFactory: () => provider });
  const results = await Promise.all(files.map(file => tool.execute({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: file.path
  })));
  assert.equal(results.every(result => result.sourceRead === true), true);
  assert.equal(maxInFlight > 1, true);
  assert.equal(maxInFlight <= 4, true);
  assert.equal(indexes.length, 1, 'parallel pinned reads share one verified snapshot');
});

test('private source inspection reuses a pinned file and does not replay the blob read', async () => {
  const reads = [];
  const indexes = [];
  const coordinator = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [{ provider: 'github', accountId: '42' }]
  };
  const privateTools = createGitHubAgentTools({
    coordinator, projectId, loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => ({
      verifyConnection: async () => identity,
      listAccessibleRepositories: async () => [{ fullName: 'Neuralwiz/nyaninja', private: true }],
      ...inspectProvider({
        files: [{ path: 'src/main.mjs', content: 'first\nsecond\nthird' }],
        reads, indexes
      })
    })
  });
  const inspect = privateTools.find(item => item.name === 'github_inspect_source');
  const input = { accountId: '42', repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: 'src/main.mjs' };
  const first = await inspect.execute(input);
  const second = await inspect.execute(input);
  assert.equal(first.cacheHit, false);
  assert.equal(second.cacheHit, true);
  assert.equal(second.content, first.content);
  assert.equal(reads.length, 1);
  assert.equal(inspect.concurrency, 'parallel');
});

test('a different pinned commit does not reuse another commit file cache', async () => {
  const reads = [];
  const tool = createGitHubPublicInspectTool({
    providerFactory: () => ({
      probePublicRepository: async ({ repository }) => ({ repository, private: false }),
      createSnapshot: async ({ ref }) => ({
        manifest: {
          repository: 'Neuralwiz/nyaninja',
          resolvedCommitSha: ref === 'b'.repeat(40) ? 'b'.repeat(40) : 'a'.repeat(40),
          complete: true, fileCount: 1,
          files: [{ path: 'src/core/agent-loop.mjs', size: 12, sha: 'c'.repeat(40) }]
        },
        manifestSha256: ref === 'b'.repeat(40) ? 'e'.repeat(64) : 'd'.repeat(64)
      }),
      readSnapshotFile: async ({ path }) => {
        reads.push(path);
        return {
          content: reads.length === 1 ? 'export const first = 1;\n' : 'export const second = 2;\n',
          verified: true,
          commitSha: reads.length === 1 ? 'a'.repeat(40) : 'b'.repeat(40),
          path
        };
      }
    })
  });
  const first = await tool.execute({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40), path: 'src/core/agent-loop.mjs'
  });
  const second = await tool.execute({
    repository: 'Neuralwiz/nyaninja', ref: 'b'.repeat(40), path: 'src/core/agent-loop.mjs'
  });
  assert.equal(first.cacheHit, false);
  assert.equal(second.cacheHit, false);
  assert.notEqual(first.contentSha256, second.contentSha256);
  assert.equal(reads.length, 2);
});

function ownerConnectionEnv({
  accountId = '42',
  token = 'never-return-this-token',
  connections = [{ provider: 'github', accountId: '42', subject: 'Neuralwiz' }]
} = {}) {
  const owner = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async ({ projectId }) => {
      assert.equal(projectId, '0'.repeat(32));
      return structuredClone(connections);
    },
    getProjectConnectionCredential: async ({ projectId, accountId: requested }) => {
      assert.equal(projectId, '0'.repeat(32));
      if (requested !== accountId) return null;
      return { credentials: { accessToken: token }, metadata: { scopes: [], subject: 'Neuralwiz' } };
    }
  };
  return {
    env: {
      REPAIR_COORDINATOR: {
        getByName(name) {
          assert.equal(name, 'owner-connections-v1');
          return owner;
        }
      }
    },
    owner
  };
}

test('github_connection_check reports an authorized owner connection when the project vault is empty', async () => {
  const { env } = ownerConnectionEnv();
  const coordinator = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [],
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
  };
  const tools = createGitHubAgentTools({
    coordinator,
    projectId,
    env,
    ownerDirectAccess: true,
    loadConnection: async () => { throw new Error('PROJECT_CONNECTION_SHOULD_NOT_LOAD'); },
    providerFactory: ({ accessToken }) => {
      assert.equal(accessToken, 'never-return-this-token');
      return {
        verifyConnection: async () => identity,
        listAccessibleRepositories: async () => []
      };
    }
  });
  const result = await tools[0].execute({});
  assert.equal(result.status, 'verified');
  assert.equal(result.source, 'owner_connection');
  assert.equal(result.accountId, '42');
  assert.equal(result.subject, 'Neuralwiz');
  assert.doesNotMatch(JSON.stringify(result), /never-return-this-token/);
});

test('github_connection_check fails closed when project policy denies GitHub', async () => {
  const { env } = ownerConnectionEnv();
  const coordinator = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [],
    getProjectAccessPolicy: async () => ({ github: false, cloudflare: true })
  };
  const tools = createGitHubAgentTools({
    coordinator,
    projectId,
    env,
    ownerDirectAccess: true,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => ({
      verifyConnection: async () => identity,
      listAccessibleRepositories: async () => []
    })
  });
  await assert.rejects(() => tools[0].execute({}), /PROJECT_ACCESS_POLICY_DENIED/);
});

test('github_connection_check ignores the owner vault without ownerDirectAccess', async () => {
  const { env } = ownerConnectionEnv();
  const coordinator = {
    projectConnectionVaultAvailable: async () => true,
    listProjectConnections: async () => [],
    getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
  };
  const tools = createGitHubAgentTools({
    coordinator,
    projectId,
    env,
    ownerDirectAccess: false,
    loadConnection: async () => ({ credentials: { accessToken: 'never-return-this-token' } }),
    providerFactory: () => ({
      verifyConnection: async () => identity,
      listAccessibleRepositories: async () => []
    })
  });
  const result = await tools[0].execute({});
  assert.equal(result.status, 'missing');
  assert.equal(result.source, undefined);
});

test('github_diagnose_source reports owner_connection when the project vault is empty', async () => {
  const { env } = ownerConnectionEnv();
  const tool = createGitHubSourceDiagnoseTool({
    projectId,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [],
      getProjectAccessPolicy: async () => ({ github: true, cloudflare: true })
    },
    env,
    ownerDirectAccess: true,
    providerFactory: () => ({
      probePublicRepository: async () => ({ repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), private: false })
    })
  });
  const result = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.connection, 'connected');
  assert.equal(result.source, 'owner_connection');
  assert.equal(result.publicRead, true);
});

test('github_diagnose_source fails closed when project policy denies GitHub', async () => {
  const calls = [];
  const { env } = ownerConnectionEnv();
  const tool = createGitHubSourceDiagnoseTool({
    projectId,
    coordinator: {
      projectConnectionVaultAvailable: async () => true,
      listProjectConnections: async () => [],
      getProjectAccessPolicy: async () => ({ github: false, cloudflare: true })
    },
    env,
    ownerDirectAccess: true,
    providerFactory: () => ({
      probePublicRepository: async () => {
        calls.push('public');
        return { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), private: false };
      }
    })
  });
  const result = await tool.execute({ repository: 'Neuralwiz/nyaninja' });
  assert.equal(result.status, 'denied');
  assert.equal(result.connection, 'policy_denied');
  assert.equal(result.failureCode, 'PROJECT_ACCESS_POLICY_DENIED');
  assert.deepEqual(calls, []);
});
