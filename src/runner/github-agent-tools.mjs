import { createGitHubRepositoryProvider } from './github-repository-provider.mjs';

const ACCOUNT_ID = /^\d{1,20}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateInput({ coordinator, projectId, loadConnection, providerFactory }) {
  if (!isRecord(coordinator) ||
      typeof coordinator.projectConnectionVaultAvailable !== 'function' ||
      typeof coordinator.listProjectConnections !== 'function' ||
      typeof loadConnection !== 'function' ||
      typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
      typeof providerFactory !== 'function') {
    throw new Error('GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID');
  }
}

/**
 * Project-scoped, read-only GitHub tools for the Operator registry.
 * Credentials remain in the project vault and are never returned to the model.
 */
export function createGitHubAgentTools({
  coordinator,
  projectId,
  loadConnection,
  providerFactory = createGitHubRepositoryProvider
} = {}) {
  validateInput({ coordinator, projectId, loadConnection, providerFactory });

  const listStoredConnections = async () => {
    if (!(await coordinator.projectConnectionVaultAvailable())) {
      throw new Error('PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE');
    }
    const stored = (await coordinator.listProjectConnections({ projectId }))
      .filter(item => item?.provider === 'github' && ACCOUNT_ID.test(item.accountId ?? ''));
    if (!stored.length) throw new Error('GITHUB_CONNECTION_NOT_FOUND');
    return stored;
  };

  const resolveConnection = async (accountId, stored = null) => {
    const connections = stored ?? await listStoredConnections();
    const selectedAccountId = accountId ?? (connections.length === 1 ? connections[0].accountId : null);
    if (!selectedAccountId) throw new Error('GITHUB_ACCOUNT_SELECTION_REQUIRED');
    if (!ACCOUNT_ID.test(selectedAccountId) || !connections.some(item => item.accountId === selectedAccountId)) {
      throw new Error('GITHUB_CONNECTION_NOT_FOUND');
    }
    const loaded = await loadConnection(selectedAccountId);
    if (!loaded?.credentials || typeof loaded.credentials.accessToken !== 'string' ||
        !loaded.credentials.accessToken) throw new Error('GITHUB_CONNECTION_CREDENTIAL_INVALID');
    const provider = providerFactory({ accessToken: loaded.credentials.accessToken });
    if (typeof provider?.verifyConnection !== 'function' ||
        typeof provider?.listAccessibleRepositories !== 'function') {
      throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
    }
    const identity = await provider.verifyConnection();
    if (identity?.accountId !== selectedAccountId) throw new Error('GITHUB_ACCOUNT_IDENTITY_MISMATCH');
    return { accountId: selectedAccountId, subject: identity.login, identity, provider };
  };

  return Object.freeze([
    Object.freeze({
      name: 'github_connection_check',
      description: 'Read-only preflight for GitHub work. Verify the project-bound GitHub OAuth connection, current token and account identity before attempting any private repository operation. If no connection exists or it needs reauthentication, the runtime will stop and ask the owner to connect GitHub. If multiple accounts are connected, return their safe account IDs and subjects so the agent can ask the owner which identity to use before any repository call. This tool cannot change repository settings or grant permissions.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['github.connection.read'],
      effects: ['network.read'],
      inputSchema: {
        type: 'object',
        properties: { accountId: { type: 'string', pattern: '^\\d{1,20}$' } },
        additionalProperties: false
      },
      execute: async ({ accountId } = {}) => {
        const stored = await listStoredConnections();
        if (!accountId && stored.length > 1) {
          return {
            status: 'account_selection_required',
            accounts: stored.map(item => ({ accountId: item.accountId, subject: item.subject ?? item.accountId }))
          };
        }
        const connection = await resolveConnection(accountId, stored);
        return {
          status: 'verified',
          provider: 'github',
          accountId: connection.accountId,
          subject: connection.subject,
          installationCount: connection.identity.installationCount,
          hasInstallations: connection.identity.installationCount > 0,
          settingsWriteCapability: false
        };
      }
    }),
    Object.freeze({
      name: 'github_list_repositories',
      observations: ['github.repositories'],
      description: 'Read-only list of repositories actually granted to the connected GitHub account through its installations. Use after github_connection_check or as a preflight when a repository name is unknown. This tool does not read branch protection, secrets or repository administration settings and cannot modify anything.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['github.repositories.read'],
      effects: ['network.read'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: { accountId: { type: 'string', pattern: '^\\d{1,20}$' } },
        required: ['accountId'],
        additionalProperties: false
      },
      execute: async ({ accountId } = {}) => {
        const connection = await resolveConnection(accountId);
        const repositories = await connection.provider.listAccessibleRepositories();
        if (!Array.isArray(repositories)) throw new Error('GITHUB_REPOSITORY_LIST_INVALID');
        return {
          accountId: connection.accountId,
          subject: connection.subject,
          count: repositories.length,
          repositories: repositories.slice(0, 100).map(item => ({
            id: item.id,
            fullName: item.fullName,
            private: item.private === true,
            defaultBranch: item.defaultBranch ?? null,
            permissions: item.permissions ?? null
          }))
        };
      }
    }),
    Object.freeze({
      name: 'github_inspect_source',
      observations: ['github.source'],
      description: 'Read authorized repository source at an exact commit. Omit path to list the first 100 manifest paths matching prefix; provide path to read a verified text file in bounded line ranges (startLine, lineCount). Use the returned commit SHA for subsequent reads. Does not modify GitHub or the workspace.',
      risk: 'read', version: '1.0.0', capabilities: ['github.repositories.read'], effects: ['network.read'],
      concurrency: 'serial',
      inputSchema: {type:'object',properties:{accountId:{type:'string',pattern:'^\\d{1,20}$'},repository:{type:'string',maxLength:201},ref:{type:'string',maxLength:255},path:{type:'string',maxLength:512},prefix:{type:'string',maxLength:512},startLine:{type:'integer',minimum:1},lineCount:{type:'integer',minimum:1,maximum:400}},required:['accountId','repository'],additionalProperties:false},
      execute: async ({accountId,repository,ref,path,prefix='',startLine=1,lineCount=200}={})=>{
        const {provider}=await resolveConnection(accountId);
        if(typeof provider.createSnapshot!=='function'||typeof provider.readSnapshotFile!=='function')throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
        const snapshot=await provider.createSnapshot({repository,ref});
        const manifest=snapshot.manifest;
        if(path){
          const file=await provider.readSnapshotFile({snapshot,path});
          if(!Number.isSafeInteger(startLine)||startLine<1||!Number.isSafeInteger(lineCount)||lineCount<1||lineCount>400)throw new Error('GITHUB_SOURCE_RANGE_INVALID');
          const {content,...metadata}=file;
          const lines=content.split(/\r?\n/);
          if(startLine>lines.length)throw new Error('GITHUB_SOURCE_RANGE_OUT_OF_BOUNDS');
          const maxChars=24000;
          const selected=[];
          let chars=0;
          for(const line of lines.slice(startLine-1,startLine-1+lineCount)){
            if(chars+line.length+(selected.length?1:0)>maxChars){
              if(!selected.length)throw new Error('GITHUB_SOURCE_LINE_TOO_LARGE');
              break;
            }
            chars+=line.length+(selected.length?1:0);
            selected.push(line);
          }
          const endLine=startLine+selected.length-1;
          return {...metadata,status:'ok',startLine,endLine,totalLines:lines.length,content:selected.join('\n'),characterTruncated:selected.length<Math.min(lineCount,lines.length-startLine+1),hasMore:endLine<lines.length,nextStartLine:endLine<lines.length?endLine+1:null};
        }
        const matches=manifest.files.filter(file=>file.path.startsWith(prefix));
        return {status:'ok',repository:manifest.repository,commitSha:manifest.resolvedCommitSha,manifestSha256:snapshot.manifestSha256,complete:manifest.complete,fileCount:manifest.fileCount,matchingCount:matches.length,truncated:matches.length>100,files:matches.slice(0,100).map(({path,size,sha})=>({path,size,sha}))};
      }
    })
  ]);
}
