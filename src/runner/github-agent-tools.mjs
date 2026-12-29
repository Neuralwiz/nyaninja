import { createHash, randomUUID } from 'node:crypto';
import { fallbackQueryFromPath, resolveSourceInspectionRequest } from '../core/investigation-target.mjs';
import {
  createSourceReadBudget,
  rememberSourceCache,
  sourceCacheScope,
  withCacheFlight
} from '../core/source-read-budget.mjs';
import { createGitHubPublicRepositoryProvider, createGitHubRepositoryProvider } from './github-repository-provider.mjs';
import { loadGitHubConnection } from './github-connection-credentials.mjs';
import {
  OWNER_CONNECTION_PROJECT_ID,
  ownerCoordinator
} from './owner-connections.mjs';
import { projectAllowsResource, readProjectAccessPolicy } from './project-access-policy.mjs';
import {
  consumeGitHubWorkspaceMaterializePermit,
  runStoredGitHubWorkspaceMaterialization
} from './github-workspace-materialization.mjs';
import { assessRepositoryWorkspaceManifest } from './repository-workspace-preflight.mjs';
import {
  consumeGitHubWritebackPermit,
  prepareGitHubWriteback,
  publishGitHubWriteback,
  verifyGitHubWriteback
} from './github-writeback.mjs';

const ACCOUNT_ID = /^\d{1,20}$/;
const SNAPSHOT_ID = /^[a-f0-9-]{36}$/i;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function assertGitHubProjectAccess(coordinator, projectId) {
  const policy = await readProjectAccessPolicy(coordinator, projectId);
  if (!projectAllowsResource(policy, 'github')) throw new Error('PROJECT_ACCESS_POLICY_DENIED');
}

async function listGitHubVaultConnections(coordinator, projectId) {
  if (!coordinator || typeof coordinator.projectConnectionVaultAvailable !== 'function' ||
      typeof coordinator.listProjectConnections !== 'function' || typeof projectId !== 'string') {
    return [];
  }
  if (!(await coordinator.projectConnectionVaultAvailable())) return [];
  return (await coordinator.listProjectConnections({ projectId }))
    .filter(item => item?.provider === 'github' && ACCOUNT_ID.test(item.accountId ?? ''));
}

async function readOwnerGitHubConnections({ coordinator, projectId, env, ownerDirectAccess }) {
  if (ownerDirectAccess !== true) return [];
  await assertGitHubProjectAccess(coordinator, projectId);
  return listGitHubVaultConnections(ownerCoordinator(env), OWNER_CONNECTION_PROJECT_ID);
}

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

function snapshotToolsAvailable(coordinator) {
  return typeof coordinator.putGitHubRepositorySnapshot === 'function' &&
    typeof coordinator.getGitHubRepositorySnapshot === 'function' &&
    typeof coordinator.listGitHubRepositorySnapshots === 'function';
}

function materializeToolsAvailable(coordinator) {
  return snapshotToolsAvailable(coordinator) &&
    typeof coordinator.getWorkspaceSnapshot === 'function' &&
    typeof coordinator.getWorkspaceRepositoryImportReceipt === 'function' &&
    typeof coordinator.verifyWorkspaceRepositoryImportReceipt === 'function' &&
    typeof coordinator.importWorkspaceRepositorySnapshot === 'function';
}

const SOURCE_QUERY = /^[^\u0000-\u001f\u007f]{3,80}$/;
const SOURCE_SEARCH_FILE_LIMIT = 24;
const SOURCE_SEARCH_MATCH_LIMIT = 12;
const SOURCE_SEARCH_FILE_BYTES = 120_000;
const COMMIT_SHA = /^[a-f0-9]{40}$/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function cachedFileContent(cache, key) {
  const cached = cache?.get(key);
  if (typeof cached === 'string') return { content: cached, contentSha256: sha256(cached) };
  if (cached && typeof cached.content === 'string' && cached.contentSha256 === sha256(cached.content)) {
    return cached;
  }
  if (cached) cache.delete(key);
  return null;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new Error('AGENT_ABORTED');
}

async function authorizePublicSource(provider, publicProvider, repository) {
  if (typeof provider?.confirmPublicRepository === 'function') {
    await provider.confirmPublicRepository({ repository });
    return;
  }
  if (typeof publicProvider?.probePublicRepository === 'function') {
    await publicProvider.probePublicRepository({ repository });
    return;
  }
  if (typeof provider?.probePublicRepository === 'function') {
    await provider.probePublicRepository({ repository });
    return;
  }
  throw new Error('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
}

async function authorizePrivateSource(provider, repository) {
  if (typeof provider?.listAccessibleRepositories !== 'function') {
    throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
  }
  const repositories = await provider.listAccessibleRepositories();
  if (!Array.isArray(repositories)) throw new Error('GITHUB_REPOSITORY_LIST_INVALID');
  const granted = repositories.some(item => String(item?.fullName ?? '').toLowerCase() === String(repository ?? '').toLowerCase());
  if (!granted) throw new Error('GITHUB_REPOSITORY_NOT_GRANTED');
}

function assertPinnedCommit(requestedRef, resolvedCommitSha) {
  if (!COMMIT_SHA.test(resolvedCommitSha ?? '')) throw new Error('GITHUB_REPOSITORY_COMMIT_INVALID');
  if (COMMIT_SHA.test(requestedRef ?? '') && resolvedCommitSha.toLowerCase() !== String(requestedRef).toLowerCase()) {
    throw new Error('GITHUB_REPOSITORY_COMMIT_MISMATCH');
  }
}

function searchCandidateScore(file, needle) {
  const path = String(file?.path ?? '').toLowerCase();
  let score = 0;
  if (path.includes(needle)) score += 8;
  if (/\.(?:mjs|js|ts|json|md)$/.test(path)) score += 4;
  if (path.startsWith('src/')) score += 2;
  return score;
}

async function inspectSnapshotSource(provider, { repository, ref, path, prefix = '', query = null, startLine = 1, lineCount = 200 } = {}, cache = null, {
  signal = null,
  authorize = null,
  cacheScope = ''
} = {}) {
  throwIfAborted(signal);
  if (typeof authorize === 'function') await authorize({ repository, ref });
  throwIfAborted(signal);
  const createIndex = typeof provider.createInspectIndex === 'function' ? provider.createInspectIndex.bind(provider) : provider.createSnapshot?.bind(provider);
  if (typeof createIndex !== 'function' || typeof provider.readSnapshotFile !== 'function') {
    throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
  }
  const scoped = cacheScope ? cacheScope + ':' : '';
  const cacheKey = scoped + String(repository ?? '').toLowerCase() + '@' + String(ref ?? '');
  // Mutable refs must be resolved again; only exact commits can reuse an index.
  const immutableRef = typeof ref === 'string' && COMMIT_SHA.test(ref);
  let snapshot = immutableRef ? (cache?.get(cacheKey) ?? null) : null;
  let snapshotCoalesced = false;
  if (!snapshot) {
    // Mutable refs are resolved again after the flight, but concurrent reads of
    // the same requested ref must share one verified snapshot.
    const flight = await withCacheFlight(cache, 'snapshot:' + cacheKey, async () => {
      const cached = immutableRef ? (cache?.get(cacheKey) ?? null) : null;
      if (cached) return cached;
      const created = await createIndex({ repository, ref });
      assertPinnedCommit(ref, created?.manifest?.resolvedCommitSha);
      if (immutableRef) rememberSourceCache(cache, cacheKey, created);
      if (created?.manifest?.resolvedCommitSha) {
        rememberSourceCache(cache, scoped + String(repository ?? '').toLowerCase() + '@' + created.manifest.resolvedCommitSha, created);
      }
      return created;
    });
    snapshot = flight.value;
    snapshotCoalesced = flight.coalesced === true;
  }
  throwIfAborted(signal);
  const manifest = snapshot.manifest;
  assertPinnedCommit(ref, manifest?.resolvedCommitSha);
  const revisionCacheKey = scoped + String(manifest.repository ?? repository).toLowerCase() + '@' + manifest.resolvedCommitSha + ':' + snapshot.manifestSha256;
  const resolved = resolveSourceInspectionRequest({ path, query, prefix });
  const searchContents = async (needleQuery, extra = {}) => {
    if (typeof needleQuery !== 'string' || !SOURCE_QUERY.test(needleQuery)) throw new Error('GITHUB_SOURCE_QUERY_INVALID');
    const matches = manifest.files.filter(file => file.path.startsWith(prefix));
    const needle = needleQuery.toLowerCase();
    const ranked = matches
      .filter(file => Number.isSafeInteger(file.size) && file.size > 0 && file.size <= SOURCE_SEARCH_FILE_BYTES)
      .sort((left, right) => searchCandidateScore(right, needle) - searchCandidateScore(left, needle) || left.path.localeCompare(right.path));
    const candidates = ranked.slice(0, SOURCE_SEARCH_FILE_LIMIT);
    const hits = [];
    let scannedFiles = 0;
    for (const file of candidates) {
      let content = '';
      try {
        throwIfAborted(signal);
        const fileCacheKey = revisionCacheKey + ':file:' + file.path;
        const cached = cachedFileContent(cache, fileCacheKey);
        if (cached) content = cached.content;
        else {
          const flight = await withCacheFlight(cache, fileCacheKey, async () => {
            const again = cachedFileContent(cache, fileCacheKey);
            if (again) return again.content;
            const read = await provider.readSnapshotFile({ snapshot, path: file.path });
            const next = typeof read?.content === 'string' ? read.content : '';
            rememberSourceCache(cache, fileCacheKey, { content: next, contentSha256: sha256(next) });
            return next;
          });
          content = flight.value;
        }
      } catch (error) {
        if (error?.message === 'GITHUB_RATE_LIMITED') throw error;
        continue;
      }
      scannedFiles += 1;
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].toLowerCase().includes(needle)) continue;
        hits.push({
          path: file.path,
          line: index + 1,
          text: lines[index].trim().slice(0, 240)
        });
        if (hits.length >= SOURCE_SEARCH_MATCH_LIMIT) break;
      }
      if (hits.length >= SOURCE_SEARCH_MATCH_LIMIT) break;
    }
    const truncated = matches.length > candidates.length || scannedFiles < candidates.length || hits.length >= SOURCE_SEARCH_MATCH_LIMIT;
    const sourceRead = hits.length > 0;
    return {
      status: sourceRead ? 'ok' : 'incomplete',
      repository: manifest.repository, commitSha: manifest.resolvedCommitSha,
      manifestSha256: snapshot.manifestSha256, complete: manifest.complete, fileCount: manifest.fileCount,
      query: needleQuery, prefix, matchingCount: matches.length, scannedFiles, truncated, matches: hits,
      sourceRead,
      knowledgeState: sourceRead ? 'source_read' : 'source_not_read',
      targetKind: extra.targetKind ?? resolved.targetKind,
      rewritten: extra.rewritten ?? resolved.rewritten,
      originalTarget: extra.originalTarget ?? resolved.original,
      requestedPathRead: extra.requestedPathRead ?? false,
      alternativeStrategy: extra.alternativeStrategy ?? (resolved.rewritten ? 'query' : null)
    };
  };
  if (resolved.path) {
    const fileCacheKey = revisionCacheKey + ':file:' + resolved.path;
    try {
      const cached = cachedFileContent(cache, fileCacheKey);
      let fileCoalesced = false;
      let file;
      if (cached) {
        file = { content: cached.content, verified: true, commitSha: manifest.resolvedCommitSha, path: resolved.path };
      } else {
        const flight = await withCacheFlight(cache, fileCacheKey, async () => {
          const again = cachedFileContent(cache, fileCacheKey);
          if (again) return { content: again.content, verified: true, commitSha: manifest.resolvedCommitSha, path: resolved.path };
          const read = await provider.readSnapshotFile({ snapshot, path: resolved.path });
          if (typeof read?.content === 'string') {
            rememberSourceCache(cache, fileCacheKey, { content: read.content, contentSha256: sha256(read.content) });
          }
          return read;
        });
        file = flight.value;
        fileCoalesced = flight.coalesced === true;
      }
      throwIfAborted(signal);
      if (file?.commitSha && COMMIT_SHA.test(file.commitSha) && file.commitSha.toLowerCase() !== manifest.resolvedCommitSha.toLowerCase()) {
        throw new Error('GITHUB_REPOSITORY_COMMIT_MISMATCH');
      }
      const contentSha256 = typeof file?.content === 'string' ? sha256(file.content) : null;
      if (typeof file?.content === 'string') {
        rememberSourceCache(cache, fileCacheKey, { content: file.content, contentSha256 });
      }
      if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(lineCount) || lineCount < 1 || lineCount > 400) {
        throw new Error('GITHUB_SOURCE_RANGE_INVALID');
      }
      const { content, ...metadata } = file;
      const lines = content.split(/\r?\n/);
      if (startLine > lines.length) throw new Error('GITHUB_SOURCE_RANGE_OUT_OF_BOUNDS');
      const maxChars = 24000;
      const selected = [];
      let chars = 0;
      for (const line of lines.slice(startLine - 1, startLine - 1 + lineCount)) {
        if (chars + line.length + (selected.length ? 1 : 0) > maxChars) {
          if (!selected.length) throw new Error('GITHUB_SOURCE_LINE_TOO_LARGE');
          break;
        }
        chars += line.length + (selected.length ? 1 : 0);
        selected.push(line);
      }
      const endLine = startLine + selected.length - 1;
      return {
        ...metadata, status: 'ok', startLine, endLine, totalLines: lines.length, content: selected.join('\n'),
        characterTruncated: selected.length < Math.min(lineCount, lines.length - startLine + 1),
        hasMore: endLine < lines.length, nextStartLine: endLine < lines.length ? endLine + 1 : null,
        sourceRead: true, knowledgeState: 'source_read', targetKind: 'file_path',
        rewritten: resolved.rewritten, originalTarget: resolved.original, requestedPathRead: true,
        contentSha256, cacheHit: Boolean(cached), coalesced: fileCoalesced || snapshotCoalesced,
        observation: {
          repository: manifest.repository, commitSha: manifest.resolvedCommitSha,
          path: resolved.path, startLine, endLine, contentSha256,
          cacheHit: Boolean(cached), coalesced: fileCoalesced || snapshotCoalesced
        }
      };
    } catch (error) {
      if (String(error?.message ?? '') !== 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT') throw error;
      const fallback = fallbackQueryFromPath(resolved.path);
      if (!fallback) {
        return {
          status: 'incomplete', sourceRead: false, knowledgeState: 'source_not_read',
          targetKind: 'file_path', rewritten: resolved.rewritten, originalTarget: resolved.original,
          requestedPath: resolved.path, requestedPathRead: false,
          reason: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT',
          commitSha: manifest.resolvedCommitSha, repository: manifest.repository
        };
      }
      return searchContents(fallback, {
        targetKind: 'file_path', rewritten: true, originalTarget: resolved.original,
        requestedPathRead: false, alternativeStrategy: 'query'
      });
    }
  }
  if (resolved.query != null) {
    return searchContents(resolved.query);
  }
  const listed = manifest.files.filter(file => file.path.startsWith(prefix));
  return {
    status: 'ok', repository: manifest.repository, commitSha: manifest.resolvedCommitSha,
    manifestSha256: snapshot.manifestSha256, complete: manifest.complete, fileCount: manifest.fileCount,
    matchingCount: listed.length, truncated: listed.length > 100,
    files: listed.slice(0, 100).map(({ path, size, sha }) => ({ path, size, sha })),
    sourceRead: false, knowledgeState: 'manifest_listed', targetKind: 'manifest'
  };
}

/** Diagnose public source, connection and write limits before any GitHub mutation path. */
export function createGitHubSourceDiagnoseTool({
  coordinator = null,
  projectId = null,
  providerFactory = createGitHubPublicRepositoryProvider,
  resolveProvider = null,
  env = {},
  ownerDirectAccess = false
} = {}) {
  if (typeof providerFactory !== 'function') throw new Error('GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID');
  if (resolveProvider != null && typeof resolveProvider !== 'function') throw new Error('GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID');
  return Object.freeze({
    name: 'github_diagnose_source',
    description: 'Read-only preflight for repository work. Reports product repository identity, whether the named GitHub repository is confirmed public, whether a project GitHub connection exists, and whether writeback tools are available. Publishing still requires contents write and owner approval. Call this before searching the web for NyaNinja’s own source or treating a missing connection as a missing codebase.',
    risk: 'read', version: '1.0.0', capabilities: ['github.repositories.read'], effects: ['network.read'],
    concurrency: 'serial',
    inputSchema: {
      type: 'object',
      properties: { repository: { type: 'string', maxLength: 201 } },
      additionalProperties: false
    },
    execute: async ({ repository = 'Neuralwiz/nyaninja' } = {}) => {
      if (coordinator && typeof projectId === 'string' &&
          (typeof coordinator.getProjectAccessPolicy === 'function' || ownerDirectAccess === true)) {
        try {
          await assertGitHubProjectAccess(coordinator, projectId);
        } catch (error) {
          if (String(error?.message ?? '') === 'PROJECT_ACCESS_POLICY_DENIED') {
            return {
              status: 'denied',
              repository,
              visibility: 'unknown',
              commitSha: null,
              publicError: 'PROJECT_ACCESS_POLICY_DENIED',
              connection: 'policy_denied',
              publicRead: false,
              privateRead: false,
              privateReadVerification: 'unavailable',
              sourceReadiness: 'not_confirmed',
              authenticatedRead: false,
              workspaceImport: 'separate_and_limited',
              gitHubWrite: false,
              pullRequest: false,
              writebackTools: 'unavailable',
              failureCode: 'PROJECT_ACCESS_POLICY_DENIED',
              next: 'Project access policy denies GitHub for this project. Do not fall back to unauthenticated public GitHub reads. Exact error: PROJECT_ACCESS_POLICY_DENIED.'
            };
          }
          throw error;
        }
      }
      let authorized = null;
      if (typeof resolveProvider === 'function') {
        try { authorized = await resolveProvider(); } catch (error) {
          if (String(error?.message ?? '') === 'PROJECT_ACCESS_POLICY_DENIED') {
            return {
              status: 'denied',
              repository,
              visibility: 'unknown',
              commitSha: null,
              publicError: 'PROJECT_ACCESS_POLICY_DENIED',
              connection: 'policy_denied',
              publicRead: false,
              privateRead: false,
              privateReadVerification: 'unavailable',
              sourceReadiness: 'not_confirmed',
              authenticatedRead: false,
              workspaceImport: 'separate_and_limited',
              gitHubWrite: false,
              pullRequest: false,
              writebackTools: 'unavailable',
              failureCode: 'PROJECT_ACCESS_POLICY_DENIED',
              next: 'Project access policy denies GitHub for this project. Do not fall back to unauthenticated public GitHub reads. Exact error: PROJECT_ACCESS_POLICY_DENIED.'
            };
          }
          authorized = null;
        }
      }
      const publicProvider = providerFactory();
      let visibility = 'unknown';
      let commitSha = null;
      let publicError = null;
      let authenticated = false;
      const probeWith = async provider => {
        if (typeof provider?.confirmPublicRepository === 'function') {
          const confirmed = await provider.confirmPublicRepository({ repository });
          const snapshot = await provider.createSnapshot({ repository: confirmed.repository });
          return {
            repository: confirmed.repository,
            commitSha: snapshot?.manifest?.resolvedCommitSha ?? snapshot?.source?.resolvedCommitSha ?? null
          };
        }
        if (typeof provider?.probePublicRepository === 'function') {
          return provider.probePublicRepository({ repository });
        }
        return provider.createSnapshot({ repository });
      };
      try {
        const probe = authorized ? await probeWith(authorized) : await probeWith(publicProvider);
        visibility = 'public';
        commitSha = probe?.commitSha ?? probe?.manifest?.resolvedCommitSha ?? null;
        authenticated = Boolean(authorized);
      } catch (error) {
        publicError = String(error?.message ?? 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE').slice(0, 120);
        visibility = publicError === 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE' ? 'unavailable' : 'unknown';
      }
      let connection = 'unavailable';
      let source = null;
      if (coordinator && typeof coordinator.projectConnectionVaultAvailable === 'function' &&
          typeof coordinator.listProjectConnections === 'function' && typeof projectId === 'string') {
        try {
          if (!(await coordinator.projectConnectionVaultAvailable())) connection = 'vault_unavailable';
          else {
            const stored = (await coordinator.listProjectConnections({ projectId }))
              .filter(item => item?.provider === 'github');
            connection = stored.length || authenticated ? 'connected' : 'missing';
            if (stored.length) source = 'connection';
          }
        } catch {
          connection = authenticated ? 'connected' : 'unknown';
        }
      } else if (authenticated) {
        connection = 'connected';
      }
      if (connection !== 'connected' && connection !== 'policy_denied') {
        try {
          const ownerStored = await readOwnerGitHubConnections({
            coordinator, projectId, env, ownerDirectAccess
          });
          if (ownerStored.length) {
            connection = 'connected';
            source = 'owner_connection';
          }
        } catch (error) {
          if (String(error?.message ?? '') === 'PROJECT_ACCESS_POLICY_DENIED') {
            return {
              status: 'denied',
              repository,
              visibility: 'unknown',
              commitSha: null,
              publicError: 'PROJECT_ACCESS_POLICY_DENIED',
              connection: 'policy_denied',
              publicRead: false,
              privateRead: false,
              privateReadVerification: 'unavailable',
              sourceReadiness: 'not_confirmed',
              authenticatedRead: false,
              workspaceImport: 'separate_and_limited',
              gitHubWrite: false,
              pullRequest: false,
              writebackTools: 'unavailable',
              failureCode: 'PROJECT_ACCESS_POLICY_DENIED',
              next: 'Project access policy denies GitHub for this project. Do not fall back to unauthenticated public GitHub reads. Exact error: PROJECT_ACCESS_POLICY_DENIED.'
            };
          }
        }
      }
      const rateLimited = publicError === 'GITHUB_RATE_LIMITED';
      return {
        status: 'ok',
        repository,
        visibility,
        commitSha,
        publicError,
        connection,
        ...(source ? { source } : {}),
        publicRead: visibility === 'public' ? true : (rateLimited ? null : false),
        privateRead: false,
        privateReadVerification: connection === 'connected' ? 'not_run' : 'unavailable',
        sourceReadiness: visibility === 'public' ? 'public_repository_confirmed' : 'not_confirmed',
        authenticatedRead: authenticated,
        workspaceImport: 'separate_and_limited',
        gitHubWrite: false,
        pullRequest: false,
        writebackTools: typeof coordinator?.putGitHubWriteback === 'function' &&
          typeof coordinator?.getGitHubWriteback === 'function' ? 'available' : 'unavailable',
        failureCode: publicError,
        next: rateLimited
          ? (connection === 'connected' || authenticated
            ? 'Unauthenticated public GitHub reads are rate-limited. Retry public inspection with the authorized GitHub identity. Do not bypass the rate limit or invent credentials. Exact error: GITHUB_RATE_LIMITED.'
            : 'Unauthenticated public GitHub reads are rate-limited and no authorized GitHub identity is available. Do not retry the same unauthenticated call, do not treat a missing private connection as a public-read substitute, and do not bypass the rate limit. Wait for backoff or ask the owner to connect an authorized GitHub identity. Exact error: GITHUB_RATE_LIMITED.')
          : visibility === 'public'
          ? 'Inspect with github_inspect_public_source or product_source_checkout. A missing connection does not block public reads. Save edits with product_source_save_patch, then use github_writeback_prepare. Publishing requires a connected grant with contents write and owner approval.'
          : 'Public source is unavailable. Private access requires a verified project GitHub connection and repository grant.'
      };
    }
  });
}

/** Read-only public GitHub source inspection. Uses a project installation identity when one is available. */
export function createGitHubPublicInspectTool({
  providerFactory = createGitHubPublicRepositoryProvider,
  resolveProvider = null,
  readBudget = null,
  projectId = null,
  accountId = null
} = {}) {
  if (typeof providerFactory !== 'function') throw new Error('GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID');
  if (resolveProvider != null && typeof resolveProvider !== 'function') throw new Error('GITHUB_AGENT_TOOLS_CONFIGURATION_INVALID');
  const providerCaches = new WeakMap();
  const budget = readBudget ?? createSourceReadBudget();
  const cacheFor = provider => {
    if (!providerCaches.has(provider)) providerCaches.set(provider, new Map());
    return providerCaches.get(provider);
  };
  const publicProvider = providerFactory();
  const currentProvider = async () => {
    if (!resolveProvider) return publicProvider;
    try {
      return await resolveProvider() ?? publicProvider;
    } catch (error) {
      if (String(error?.message ?? '') === 'PROJECT_ACCESS_POLICY_DENIED') throw error;
      return publicProvider;
    }
  };
  const cacheScope = sourceCacheScope({ projectId, accountId, visibility: 'public' });
  return Object.freeze({
    name: 'github_inspect_public_source',
    description: 'Read confirmed-public GitHub source at an exact commit. Use Neuralwiz/nyaninja for NyaNinja’s own codebase. When the project has an authorized GitHub installation, that identity is used for the public read so unauthenticated rate limits are avoided. Omit path to list the first 100 manifest paths matching prefix; provide path only for a repository file. A URL, HTTP route, symbol or function is searched with query instead of being opened as a file. A missing file is retried once as a content query. A failed or empty read is incomplete and is not a successful source read. Private, missing or unconfirmed repositories fail closed. Does not modify GitHub or the workspace, and does not import files.',
    risk: 'read', version: '1.0.0', capabilities: ['github.repositories.read'], effects: ['network.read'],
    concurrency: 'parallel',
    inputSchema: {
      type: 'object',
      properties: {
        repository: { type: 'string', maxLength: 201 },
        ref: { type: 'string', maxLength: 255 },
        path: { type: 'string', maxLength: 512 },
        prefix: { type: 'string', maxLength: 512 },
        query: { type: 'string', minLength: 3, maxLength: 80 },
        startLine: { type: 'integer', minimum: 1 },
        lineCount: { type: 'integer', minimum: 1, maximum: 400 }
      },
      required: ['repository'],
      additionalProperties: false
    },
    execute: async ({ repository, ref, path, prefix = '', query = null, startLine = 1, lineCount = 200 } = {}, context = {}) => budget.run(async () => {
      throwIfAborted(context.signal);
      const provider = await currentProvider();
      const request = { repository, ref, path, prefix, query, startLine, lineCount };
      if (provider !== publicProvider) {
        try {
          return await inspectSnapshotSource(provider, request, cacheFor(provider), {
            signal: context.signal,
            cacheScope,
            authorize: () => authorizePublicSource(provider, publicProvider, repository)
          });
        } catch (error) {
          if (!['GITHUB_REPOSITORY_NOT_GRANTED', 'GITHUB_PERMISSION_DENIED'].includes(String(error?.message ?? ''))) throw error;
        }
      }
      return inspectSnapshotSource(publicProvider, request, cacheFor(publicProvider), {
        signal: context.signal,
        cacheScope,
        authorize: () => authorizePublicSource(publicProvider, publicProvider, repository)
      });
    })
  });
}

/**
 * Project-scoped GitHub tools for the Operator registry.
 * Credentials remain in the project vault and are never returned to the model.
 * Snapshot pinning stores a manifest. Workspace materialization is a separate
 * owner-approved write into an empty project workspace.
 */
export function createGitHubAgentTools({
  coordinator,
  projectId,
  missionId = null,
  loadConnection,
  providerFactory = createGitHubRepositoryProvider,
  readPatch = null,
  readBudget = null,
  env = {},
  ownerDirectAccess = false,
  writebackVerification = null
} = {}) {
  validateInput({ coordinator, projectId, loadConnection, providerFactory });
  const sourceCaches = new Map();
  const budget = readBudget ?? createSourceReadBudget();
  let connectionFingerprint = null;
  const cacheForAccount = accountId => {
    const key = projectId + ':' + accountId;
    if (!sourceCaches.has(key)) sourceCaches.set(key, new Map());
    return sourceCaches.get(key);
  };

  const listStoredConnections = async () => {
    if (!(await coordinator.projectConnectionVaultAvailable())) {
      throw new Error('PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE');
    }
    const stored = (await coordinator.listProjectConnections({ projectId }))
      .filter(item => item?.provider === 'github' && ACCOUNT_ID.test(item.accountId ?? ''));
    const fingerprint = stored.map(item => item.accountId).sort().join(',');
    if (connectionFingerprint !== null && connectionFingerprint !== fingerprint) sourceCaches.clear();
    connectionFingerprint = fingerprint;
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

  const tools = [
    Object.freeze({
      name: 'github_connection_check',
      description: 'Read-only preflight for private GitHub work. Verify the project-bound GitHub OAuth connection, current token and account identity before attempting any private repository operation. A missing connection blocks private access only; confirmed-public source can still be read with github_inspect_public_source. If multiple accounts are connected, return their safe account IDs and subjects so the agent can ask the owner which identity to use before any private repository call. This tool cannot change repository settings or grant permissions.',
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
        await assertGitHubProjectAccess(coordinator, projectId);
        let stored;
        try {
          stored = await listStoredConnections();
        } catch (error) {
          if (String(error?.message ?? '') === 'GITHUB_CONNECTION_NOT_FOUND') {
            const ownerStored = await readOwnerGitHubConnections({
              coordinator, projectId, env, ownerDirectAccess
            });
            if (!ownerStored.length) {
              return {
                status: 'missing',
                provider: 'github',
                privateRead: false,
                publicReadUnaffected: true,
                next: 'A missing private GitHub connection does not block confirmed-public source reads. Connect GitHub only when private repository access is required.'
              };
            }
            if (!accountId && ownerStored.length > 1) {
              return {
                status: 'account_selection_required',
                source: 'owner_connection',
                accounts: ownerStored.map(item => ({ accountId: item.accountId, subject: item.subject ?? item.accountId }))
              };
            }
            const selectedAccountId = accountId ?? ownerStored[0].accountId;
            if (!ACCOUNT_ID.test(selectedAccountId) || !ownerStored.some(item => item.accountId === selectedAccountId)) {
              throw new Error('GITHUB_CONNECTION_NOT_FOUND');
            }
            const owner = ownerCoordinator(env);
            const loaded = await loadGitHubConnection(owner, OWNER_CONNECTION_PROJECT_ID, selectedAccountId, env);
            if (!loaded?.credentials || typeof loaded.credentials.accessToken !== 'string' ||
                !loaded.credentials.accessToken) throw new Error('GITHUB_CONNECTION_CREDENTIAL_INVALID');
            const provider = providerFactory({ accessToken: loaded.credentials.accessToken });
            if (typeof provider?.verifyConnection !== 'function' ||
                typeof provider?.listAccessibleRepositories !== 'function') {
              throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
            }
            const identity = await provider.verifyConnection();
            if (identity?.accountId !== selectedAccountId) throw new Error('GITHUB_ACCOUNT_IDENTITY_MISMATCH');
            return {
              status: 'verified',
              provider: 'github',
              source: 'owner_connection',
              accountId: selectedAccountId,
              subject: identity.login,
              installationCount: identity.installationCount,
              hasInstallations: identity.installationCount > 0,
              settingsWriteCapability: false
            };
          }
          throw error;
        }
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
      description: 'Read authorized repository source at an exact commit. Omit path to list the first 100 manifest paths matching prefix; provide path only for a repository file. A URL, HTTP route, symbol or function is searched with query. A missing file is retried once as a content query. A failed or empty read is incomplete. Use the returned commit SHA for subsequent reads. Does not modify GitHub or the workspace.',
      risk: 'read', version: '1.0.0', capabilities: ['github.repositories.read'], effects: ['network.read'],
      concurrency: 'parallel',
      inputSchema: {type:'object',properties:{accountId:{type:'string',pattern:'^\\d{1,20}$'},repository:{type:'string',maxLength:201},ref:{type:'string',maxLength:255},path:{type:'string',maxLength:512},prefix:{type:'string',maxLength:512},query:{type:'string',minLength:3,maxLength:80},startLine:{type:'integer',minimum:1},lineCount:{type:'integer',minimum:1,maximum:400}},required:['accountId','repository'],additionalProperties:false},
      execute: async ({accountId,repository,ref,path,prefix='',query=null,startLine=1,lineCount=200}={}, context = {})=>budget.run(async()=>{
        throwIfAborted(context.signal);
        const {provider,accountId:resolvedAccountId}=await resolveConnection(accountId);
        return inspectSnapshotSource(provider, { repository, ref, path, prefix, query, startLine, lineCount }, cacheForAccount(resolvedAccountId), {
          signal: context.signal,
          cacheScope: sourceCacheScope({ projectId, accountId: resolvedAccountId, visibility: 'private' }),
          authorize: () => authorizePrivateSource(provider, repository)
        });
      })
    })
  ];

  if (snapshotToolsAvailable(coordinator)) {
    tools.push(Object.freeze({
      name: 'github_list_snapshots',
      description: 'List pinned GitHub source snapshots already stored for this project. Use this before creating another snapshot of the same repository and commit. Listing does not import files into the workspace.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['github.snapshot.read'],
      effects: ['project.snapshot.read'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
        additionalProperties: false
      },
      execute: async ({ limit = 20 } = {}) => {
        const snapshots = await coordinator.listGitHubRepositorySnapshots({ projectId, limit });
        return { status: 'ok', count: snapshots.length, snapshots };
      }
    }));
    tools.push(Object.freeze({
      name: 'github_snapshot_repository',
      description: 'Pin an authorized GitHub repository to an exact commit and store the immutable source manifest for this project. Reuses an existing snapshot of the same repository and commit. Returns materialization preflight blockers. Does not copy files into the workspace and does not modify GitHub.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['github.snapshot.write'],
      effects: ['network.read', 'project.snapshot.write'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: {
          accountId: { type: 'string', pattern: '^\\d{1,20}$' },
          repository: { type: 'string', maxLength: 201 },
          ref: { type: 'string', maxLength: 255 }
        },
        required: ['accountId', 'repository'],
        additionalProperties: false
      },
      execute: async ({ accountId, repository, ref } = {}) => {
        const { provider } = await resolveConnection(accountId);
        if (typeof provider.createSnapshot !== 'function') throw new Error('GITHUB_AGENT_PROVIDER_INVALID');
        const snapshot = await provider.createSnapshot({ repository, ref });
        const existing = (await coordinator.listGitHubRepositorySnapshots({ projectId, limit: 50 }))
          .find(item => item.repository === snapshot.manifest.repository &&
            item.resolvedCommitSha === snapshot.manifest.resolvedCommitSha &&
            item.manifestSha256 === snapshot.manifestSha256);
        const stored = existing ?? await coordinator.putGitHubRepositorySnapshot({
          projectId,
          snapshotId: randomUUID(),
          manifest: snapshot.manifest,
          manifestSha256: snapshot.manifestSha256
        });
        const snapshotId = stored.snapshotId;
        const preflight = assessRepositoryWorkspaceManifest(snapshot.manifest);
        return {
          status: 'pinned',
          reused: Boolean(existing),
          snapshotId,
          repository: snapshot.manifest.repository,
          commitSha: snapshot.manifest.resolvedCommitSha,
          manifestSha256: snapshot.manifestSha256,
          fileCount: snapshot.manifest.fileCount,
          totalBytes: snapshot.manifest.totalBytes,
          materialization: 'not_run',
          materializationPreflight: preflight
        };
      }
    }));
  }

  if (materializeToolsAvailable(coordinator)) {
    tools.push(Object.freeze({
      name: 'github_materialize_workspace',
      description: 'Import one pinned GitHub snapshot into this project workspace after owner approval. The workspace must be empty. Protected paths, oversized files and incomplete manifests fail closed. A previously verified import of the same snapshot is replayed. Does not push to GitHub or run repository scripts.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['github.workspace.materialize'],
      effects: ['network.read', 'workspace.write'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: {
          snapshotId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
          accountId: { type: 'string', pattern: '^\\d{1,20}$' }
        },
        required: ['snapshotId', 'accountId'],
        additionalProperties: false
      },
      execute: async ({ snapshotId, accountId } = {}) => {
        if (!SNAPSHOT_ID.test(snapshotId ?? '')) throw new Error('GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND');
        const result = await runStoredGitHubWorkspaceMaterialization({
          coordinator,
          projectId,
          snapshotId,
          accountId,
          loadConnection,
          providerFactory
        });
        if (result.replayed !== true) {
          try {
            await consumeGitHubWorkspaceMaterializePermit({
              coordinator, projectId, missionId, snapshotId, accountId
            });
          } catch {
            // The import receipt is the authority. A consume failure must not
            // hide a verified workspace import from the owner.
          }
        }
        return result;
      }
    }));
  }

  if (typeof readPatch === 'function' && typeof missionId === 'string' && missionId &&
      typeof coordinator.putGitHubWriteback === 'function' &&
      typeof coordinator.getGitHubWriteback === 'function') {
    tools.push(Object.freeze({
      name: 'github_writeback_prepare',
      description: 'Bind a saved self-repair patch to one granted repository and exact base commit. Reports whether the connected GitHub grant can write contents. Does not push, open a pull request, or import files into the project workspace.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['github.repositories.read'],
      effects: ['network.read'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: {
          accountId: { type: 'string', pattern: '^\\d{1,20}$' },
          repository: { type: 'string', maxLength: 201 },
          ref: { type: 'string', maxLength: 255 },
          patchPath: { type: 'string', maxLength: 120 }
        },
        required: ['accountId', 'repository', 'patchPath'],
        additionalProperties: false
      },
      execute: async ({ accountId, repository, ref, patchPath } = {}) => {
        const { provider } = await resolveConnection(accountId);
        return prepareGitHubWriteback({
          provider, coordinator, projectId, missionId, repository, ref, patchPath, readPatch
        });
      }
    }));
    tools.push(Object.freeze({
      name: 'github_writeback_publish',
      description: 'After owner approval, apply one saved patch onto a new mission branch and open or reuse a pull request. Never updates the default branch, never force-pushes, and fails closed when contents write is missing, the base commit moved, the branch diverged, or the patch touches a protected path. Neuralwiz/nyaninja patches also need a passed independent Laboratory verification of the exact patch and base commit in this Mission. A resumed publish reuses the existing branch and pull request.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['github.writeback'],
      effects: ['network.write'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: {
          accountId: { type: 'string', pattern: '^\\d{1,20}$' },
          repository: { type: 'string', maxLength: 201 },
          baseSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
          patchPath: { type: 'string', maxLength: 120 },
          patchSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          title: { type: 'string', minLength: 1, maxLength: 120 },
          body: { type: 'string', minLength: 1, maxLength: 4000 }
        },
        required: ['accountId', 'repository', 'baseSha', 'patchPath', 'patchSha256', 'title', 'body'],
        additionalProperties: false
      },
      execute: async ({ accountId, repository, baseSha, patchPath, patchSha256, title, body } = {}) => {
        const { provider } = await resolveConnection(accountId);
        const laboratory = typeof writebackVerification === 'function'
          ? await writebackVerification({ repository, commitSha: baseSha, patchSha256 }) : null;
        const result = await publishGitHubWriteback({
          provider, coordinator, projectId, missionId, repository, baseSha, patchPath, patchSha256, title, body, readPatch
        });
        if (result.replayed !== true) {
          try {
            await consumeGitHubWritebackPermit({
              coordinator, projectId, missionId, repository, baseSha, patchSha256, title, body
            });
          } catch {
            // The writeback receipt is the authority. A consume failure must not hide a published pull request.
          }
        }
        return laboratory?.status === 'passed' ? { ...result, laboratoryVerification: laboratory } : result;
      }
    }));
    tools.push(Object.freeze({
      name: 'github_writeback_verify',
      description: 'Read back one writeback receipt, the mission branch head, and GitHub check runs. Reports passed only when the branch still matches the recorded commit and every observed check succeeded. Missing checks stay not_run.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['github.repositories.read'],
      effects: ['network.read'],
      concurrency: 'serial',
      inputSchema: {
        type: 'object',
        properties: {
          accountId: { type: 'string', pattern: '^\\d{1,20}$' },
          writebackId: { type: 'string', pattern: '^[a-f0-9]{32}$' }
        },
        required: ['accountId', 'writebackId'],
        additionalProperties: false
      },
      execute: async ({ accountId, writebackId } = {}) => {
        const { provider } = await resolveConnection(accountId);
        return verifyGitHubWriteback({ provider, coordinator, projectId, writebackId });
      }
    }));
  }

  return Object.freeze(tools);
}
