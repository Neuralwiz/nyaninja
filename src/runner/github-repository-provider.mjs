import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { assessRepositoryWorkspaceManifest } from './repository-workspace-preflight.mjs';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
export const GITHUB_API_USER_AGENT = 'NyaNinja-Studio/1.0';
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_REPOSITORIES = 500;
const MAX_TREE_ENTRIES = 12_000;
const MAX_FILES = 1_000;
const MAX_PINNED_FILES = 12_000;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_PATH_BYTES = 512;
const MAX_INSPECT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;

function fail(code) { throw new Error(code); }
function validRepository(value) {
  return typeof value === 'string' && REPOSITORY.test(value) &&
    !value.split('/').some(part => part === '.' || part === '..');
}
function validRef(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}
function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH_BYTES ||
      value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const parts = value.split('/');
  return parts.every(part => part && part !== '.' && part !== '..' && part.length <= 255);
}
function isSensitivePath(path) {
  const name = path.split('/').at(-1).toLowerCase();
  return name === '.env' || name.startsWith('.env.') || name === '.npmrc' ||
    name === 'id_rsa' || name === 'id_ed25519' || name === 'credentials.json' ||
    name === 'service-account.json' || name === 'secrets.json' ||
    /\.(?:pem|key|p8|p12|pfx|keystore|jks|tfstate)$/i.test(name) ||
    /(^|\/)(?:secrets?|credentials?)(?:\/|$)/i.test(path);
}
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const WRITE_LEVELS = new Set(['write', 'admin']);

// GitHub reports App permissions on the installation. A repository's own
// permissions object only describes what the signed-in user may do there.
function installationGrant(installation, repositoryPermissions) {
  const app = installation?.permissions ?? {};
  const user = repositoryPermissions ?? {};
  const level = (name) => {
    const granted = typeof app[name] === 'string' ? app[name] : typeof user[name] === 'string' ? user[name] : null;
    if (WRITE_LEVELS.has(granted) && typeof user.push === 'boolean' && user.push !== true) return 'read';
    return granted;
  };
  return { contents: level('contents'), metadata: level('metadata'), pullRequests: level('pull_requests') };
}

export function createGitHubRepositoryProvider({ accessToken, fetchImpl = fetch, publicAccess = false } = {}) {
  if (typeof fetchImpl !== 'function' ||
      (publicAccess !== true && (typeof accessToken !== 'string' || accessToken.length < 8 || accessToken.length > 16_384)) ||
      (publicAccess === true && accessToken != null)) {
    throw new Error('GITHUB_PROVIDER_CONFIGURATION_INVALID');
  }

  async function request(method, path, body, { allowNotFound = false } = {}) {
    const headers = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': API_VERSION,
      'user-agent': GITHUB_API_USER_AGENT
    };
    if (publicAccess !== true) headers.authorization = 'Bearer ' + accessToken;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetchImpl(API + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (allowNotFound && response.status === 404) return null;
    if (response.status === 401) fail(publicAccess === true ? 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE' : 'GITHUB_TOKEN_REAUTH_REQUIRED');
    if (response.status === 429) fail('GITHUB_RATE_LIMITED');
    if (response.status === 403) {
      if (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.get('retry-after') != null) fail('GITHUB_RATE_LIMITED');
      fail(publicAccess === true ? 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE' : 'GITHUB_PERMISSION_DENIED');
    }
    if (response.status === 404) fail(publicAccess === true ? 'GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE' : 'GITHUB_RESOURCE_NOT_FOUND');
    if (response.status === 422) fail('GITHUB_WRITE_REJECTED');
    if (!response.ok) fail('GITHUB_API_REQUEST_FAILED');
    if (response.status === 204) return null;
    try { return await response.json(); }
    catch { fail('GITHUB_API_RESPONSE_INVALID'); }
  }
  const api = path => request('GET', path);

  async function verifyConnection() {
    const profile = await api('/user');
    if (!Number.isSafeInteger(profile?.id) || profile.id < 1 ||
        typeof profile.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(profile.login)) {
      fail('GITHUB_PROFILE_RESPONSE_INVALID');
    }
    const result = await api('/user/installations?per_page=100&page=1');
    const installations = Array.isArray(result?.installations) ? result.installations : [];
    return { accountId: String(profile.id), login: profile.login, installationCount: installations.length };
  }
  async function listAccessibleRepositories() {
    const installations = [];
    for (let page = 1; page <= 5; page += 1) {
      const result = await api('/user/installations?per_page=100&page=' + page);
      const batch = Array.isArray(result?.installations) ? result.installations : [];
      installations.push(...batch);
      if (batch.length < 100) break;
    }
    const repositories = new Map();
    for (const installation of installations) {
      if (!Number.isSafeInteger(installation?.id) || installation.id < 1) continue;
      for (let page = 1; page <= 5; page += 1) {
        const result = await api('/user/installations/' + installation.id +
          '/repositories?per_page=100&page=' + page);
        const batch = Array.isArray(result?.repositories) ? result.repositories : [];
        for (const repo of batch) {
          if (!validRepository(repo?.full_name)) continue;
          const grant = installationGrant(installation, repo.permissions);
          repositories.set(repo.full_name.toLowerCase(), {
            id: repo.id, fullName: repo.full_name, name: repo.name,
            owner: repo.owner?.login ?? repo.full_name.split('/')[0],
            defaultBranch: repo.default_branch ?? 'main',
            private: repo.private === true,
            permissions: { contents: grant.contents, metadata: grant.metadata }
          });
          if (repositories.size > MAX_REPOSITORIES) fail('GITHUB_REPOSITORY_LIMIT_EXCEEDED');
        }
        if (batch.length < 100) break;
      }
    }
    return [...repositories.values()].sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async function materializeSnapshot({ snapshot, writeFiles } = {}) {
    if (typeof writeFiles !== 'function' || !snapshot || typeof snapshot !== 'object') {
      fail('GITHUB_SNAPSHOT_MATERIALIZER_CONFIGURATION_INVALID');
    }
    const manifest = snapshot.manifest;
    if (!manifest || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
        manifest.provider !== 'github' || !validRepository(manifest.repository) ||
        !/^[a-f0-9]{40,64}$/i.test(manifest.resolvedCommitSha ?? '') ||
        !/^[a-f0-9]{40,64}$/i.test(manifest.upstreamTreeSha ?? '') ||
        !Array.isArray(manifest.files) || manifest.files.length > MAX_FILES ||
        manifest.complete !== true || !Array.isArray(manifest.unsupportedPaths) ||
        manifest.unsupportedPaths.length !== 0) {
      fail('GITHUB_SNAPSHOT_NOT_MATERIALIZABLE');
    }
    const expectedManifestDigest = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
    if (snapshot.manifestSha256 !== expectedManifestDigest) fail('GITHUB_SNAPSHOT_MANIFEST_DIGEST_MISMATCH');
    const workspacePreflight = assessRepositoryWorkspaceManifest(manifest);
    if (!workspacePreflight.ready) fail('GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED');
    if (manifest.files.some(file => !safePath(file?.path) ||
        !/^[a-f0-9]{40}$/i.test(file?.sha ?? '') ||
        !Number.isSafeInteger(file?.size) || file.size < 0 ||
        !['100644', '100755'].includes(file?.mode ?? '100644') ||
        isSensitivePath(file.path))) {
      fail('GITHUB_SNAPSHOT_FILE_MANIFEST_INVALID');
    }
    const totalBytes = manifest.files.reduce((sum, file) => sum + file.size, 0);
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_TOTAL_BYTES ||
        totalBytes > manifest.totalBytes || manifest.fileCount !== manifest.files.length) {
      fail('GITHUB_SNAPSHOT_SIZE_MISMATCH');
    }
    const [owner, name] = manifest.repository.split('/');
    const base = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name);
    const files = [];
    for (const entry of manifest.files) {
      const blob = await api(base + '/git/blobs/' + encodeURIComponent(entry.sha));
      const compact = typeof blob?.content === 'string' ? blob.content.replace(/\s+/g, '') : '';
      if (blob?.sha?.toLowerCase() !== entry.sha.toLowerCase() ||
          blob?.encoding !== 'base64' || blob?.size !== entry.size || typeof blob?.content !== 'string' ||
          compact.length > Math.ceil(entry.size / 3) * 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) {
        fail('GITHUB_SNAPSHOT_BLOB_RESPONSE_INVALID');
      }
      const bytes = Buffer.from(compact, 'base64');
      if (bytes.length !== entry.size || bytes.toString('base64') !== compact) {
        fail('GITHUB_SNAPSHOT_BLOB_SIZE_OR_ENCODING_MISMATCH');
      }
      const gitBlobSha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
      if (gitBlobSha !== entry.sha.toLowerCase()) fail('GITHUB_SNAPSHOT_BLOB_DIGEST_MISMATCH');
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (decoded.includes('\0')) fail('GITHUB_SNAPSHOT_FILE_NOT_TEXT');
      } catch (error) {
        if (error?.message === 'GITHUB_SNAPSHOT_FILE_NOT_TEXT') throw error;
        fail('GITHUB_SNAPSHOT_FILE_NOT_UTF8');
      }
      files.push(Object.freeze({
        path: entry.path, mode: entry.mode ?? '100644', size: bytes.length,
        gitBlobSha, sha256: createHash('sha256').update(bytes).digest('hex'),
        contentBase64: compact
      }));
    }
    const receipt = {
      schema: 'nyaninja/github-materialized-snapshot/v1',
      repository: manifest.repository,
      repositoryId: manifest.repositoryId,
      requestedRef: manifest.requestedRef,
      resolvedCommitSha: manifest.resolvedCommitSha,
      upstreamTreeSha: manifest.upstreamTreeSha,
      manifestSha256: expectedManifestDigest,
      fileCount: files.length,
      totalBytes,
      files: files.map(({ path, mode, size, gitBlobSha, sha256 }) =>
        ({ path, mode, size, gitBlobSha, sha256 }))
    };
    const receiptSha256 = createHash('sha256').update(canonicalJson(receipt)).digest('hex');
    const writeResult = await writeFiles(Object.freeze({
      repository: manifest.repository,
      commitSha: manifest.resolvedCommitSha,
      manifestSha256: expectedManifestDigest,
      files: Object.freeze(files),
      receipt: Object.freeze({ ...receipt, receiptSha256 })
    }));
    if (writeResult?.committed !== true || writeResult?.durable !== true) {
      fail('GITHUB_SNAPSHOT_WORKSPACE_COMMIT_UNCONFIRMED');
    }
    return Object.freeze({
      status: 'materialized',
      repository: manifest.repository,
      commitSha: manifest.resolvedCommitSha,
      manifestSha256: expectedManifestDigest,
      receiptSha256,
      fileCount: files.length,
      totalBytes
    });
  }

  async function readSnapshotFile({ snapshot, path } = {}) {
    const manifest = snapshot?.manifest;
    if (!manifest || manifest.schema !== 'nyaninja/github-repository-manifest/v1' ||
        manifest.provider !== 'github' || !validRepository(manifest.repository) ||
        !/^[a-f0-9]{40,64}$/i.test(manifest.resolvedCommitSha ?? '') ||
        !Array.isArray(manifest.unsupportedPaths) || !Array.isArray(manifest.files) ||
        manifest.files.length > (snapshot?.inspect === true ? MAX_TREE_ENTRIES : MAX_PINNED_FILES)) {
      fail('GITHUB_REPOSITORY_SNAPSHOT_INVALID');
    }
    const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
    if (snapshot.manifestSha256 !== manifestSha256 || manifest.fileCount !== manifest.files.length) {
      fail('GITHUB_REPOSITORY_SNAPSHOT_DIGEST_MISMATCH');
    }
    if (!safePath(path) || isSensitivePath(path)) fail('GITHUB_REPOSITORY_FILE_PATH_DENIED');
    const entry = manifest.files.find(file => file?.path === path);
    if (!entry || !/^[a-f0-9]{40}$/i.test(entry.sha ?? '') ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_INSPECT_FILE_BYTES) {
      fail('GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT');
    }
    const [owner, name] = manifest.repository.split('/');
    const blob = await api('/repos/' + encodeURIComponent(owner) + '/' +
      encodeURIComponent(name) + '/git/blobs/' + encodeURIComponent(entry.sha));
    // GitHub wraps blob base64 at 60 characters. Bound the decoded payload, not the wrapped text.
    const encoded = typeof blob?.content === 'string' ? blob.content.replace(/\s+/g, '') : '';
    if (blob?.sha?.toLowerCase() !== entry.sha.toLowerCase() || blob?.encoding !== 'base64' ||
        !Number.isSafeInteger(blob?.size) || blob.size !== entry.size ||
        typeof blob?.content !== 'string' || encoded.length > Math.ceil(entry.size / 3) * 4) {
      fail('GITHUB_REPOSITORY_FILE_BLOB_MISMATCH');
    }
    if (encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      fail('GITHUB_REPOSITORY_FILE_ENCODING_INVALID');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.byteLength !== entry.size || bytes.toString('base64') !== encoded) {
      fail('GITHUB_REPOSITORY_FILE_SIZE_MISMATCH');
    }
    const gitBlobSha = createHash('sha1')
      .update('blob ' + bytes.byteLength + '\0')
      .update(bytes)
      .digest('hex');
    if (gitBlobSha !== entry.sha.toLowerCase()) fail('GITHUB_REPOSITORY_FILE_CONTENT_MISMATCH');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { fail('GITHUB_REPOSITORY_FILE_NOT_UTF8'); }
    if (text.includes('\0')) fail('GITHUB_REPOSITORY_FILE_NOT_TEXT');
    return Object.freeze({
      repository: manifest.repository,
      commitSha: manifest.resolvedCommitSha,
      manifestSha256,
      path: entry.path, sha: entry.sha.toLowerCase(), size: bytes.byteLength,
      content: text, encoding: 'utf-8', verified: true
    });
  }

  async function createSnapshot({ repository, ref, inspect = false } = {}) {
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    if (ref !== undefined && !validRef(ref)) fail('GITHUB_REPOSITORY_REF_INVALID');
    let grant;
    if (publicAccess === true) {
      const [ownerHint, nameHint] = repository.split('/');
      const metadataProbe = await api('/repos/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(nameHint));
      if (metadataProbe?.private === true || metadataProbe?.visibility === 'private' ||
          metadataProbe?.visibility === 'internal' || !validRepository(metadataProbe?.full_name) ||
          !Number.isSafeInteger(metadataProbe?.id) || metadataProbe.id < 1) {
        fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
      }
      grant = {
        id: metadataProbe.id,
        fullName: metadataProbe.full_name,
        defaultBranch: metadataProbe.default_branch ?? 'main'
      };
    } else {
      const accessible = await listAccessibleRepositories();
      grant = accessible.find(item => item.fullName.toLowerCase() === repository.toLowerCase());
      if (!grant) fail('GITHUB_REPOSITORY_NOT_GRANTED');
    }

    const [owner, name] = grant.fullName.split('/');
    const base = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name);
    const metadata = publicAccess === true ? { default_branch: grant.defaultBranch, private: false } : await api(base);
    if (publicAccess === true && metadata.private === true) fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
    const requestedRef = ref ?? metadata.default_branch ?? grant.defaultBranch;
    const commit = await api(base + '/commits/' + encodeURIComponent(requestedRef));
    const commitSha = commit?.sha;
    const treeSha = commit?.commit?.tree?.sha;
    if (!/^[a-f0-9]{40,64}$/i.test(commitSha ?? '') || !/^[a-f0-9]{40,64}$/i.test(treeSha ?? '')) {
      fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    }
    const tree = await api(base + '/git/trees/' + encodeURIComponent(treeSha) + '?recursive=1');
    if (tree?.truncated === true) fail('GITHUB_REPOSITORY_TREE_TRUNCATED');
    if (!Array.isArray(tree?.tree) || tree.tree.length > MAX_TREE_ENTRIES) fail('GITHUB_REPOSITORY_TREE_INVALID');

    const files = [];
    const excludedPaths = [];
    const unsupportedPaths = [];
    let totalBytes = 0;
    for (const entry of tree.tree) {
      if (entry?.type === 'tree') continue;
      if (entry?.type !== 'blob' || entry?.mode === '120000' || !safePath(entry?.path)) {
        unsupportedPaths.push(typeof entry?.path === 'string' ? entry.path.slice(0, MAX_PATH_BYTES) : '[unknown]');
        continue;
      }
      if (!/^[a-f0-9]{40,64}$/i.test(entry.sha ?? '') ||
          !Number.isSafeInteger(entry.size) || entry.size < 0) fail('GITHUB_REPOSITORY_TREE_ENTRY_INVALID');
      totalBytes += entry.size;
      if (inspect !== true && totalBytes > MAX_TOTAL_BYTES) fail('GITHUB_REPOSITORY_SIZE_LIMIT_EXCEEDED');
      if (isSensitivePath(entry.path)) {
        excludedPaths.push(entry.path);
        continue;
      }
      files.push({ path: entry.path, sha: entry.sha, size: entry.size, mode: entry.mode ?? '100644' });
      if (inspect !== true && files.length > MAX_PINNED_FILES) fail('GITHUB_REPOSITORY_FILE_LIMIT_EXCEEDED');
      if (files.length > MAX_TREE_ENTRIES) fail('GITHUB_REPOSITORY_FILE_LIMIT_EXCEEDED');
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    excludedPaths.sort();
    unsupportedPaths.sort();
    const manifest = {
      schema: 'nyaninja/github-repository-manifest/v1',
      provider: 'github',
      repository: grant.fullName,
      repositoryId: grant.id,
      requestedRef,
      resolvedCommitSha: commitSha,
      upstreamTreeSha: treeSha,
      defaultBranch: metadata.default_branch ?? grant.defaultBranch,
      files,
      fileCount: files.length,
      totalBytes,
      excludedPaths,
      unsupportedPaths,
      complete: unsupportedPaths.length === 0,
      status: unsupportedPaths.length ? 'incomplete_unsupported_entries' :
        excludedPaths.length ? 'ready_with_protected_exclusions' : 'ready'
    };
    const manifestSha256 = createHash('sha256').update(canonicalJson(manifest)).digest('hex');
    return Object.freeze({
      manifest,
      manifestSha256,
      inspect: inspect === true,
      source: Object.freeze({
        provider: 'github', repository: grant.fullName,
        requestedRef, resolvedCommitSha: commitSha, upstreamTreeSha: treeSha
      })
    });
  }

  async function createInspectIndex({ repository, ref } = {}) {
    return createSnapshot({ repository, ref, inspect: true });
  }

  async function confirmPublicRepository({ repository } = {}) {
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    const [ownerHint, nameHint] = repository.split('/');
    const metadataProbe = await api('/repos/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(nameHint));
    if (metadataProbe?.private === true || metadataProbe?.visibility === 'private' ||
        metadataProbe?.visibility === 'internal' || !validRepository(metadataProbe?.full_name) ||
        !Number.isSafeInteger(metadataProbe?.id) || metadataProbe.id < 1) {
      fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
    }
    return Object.freeze({ repository: metadataProbe.full_name, private: false });
  }

  async function fetchPublicArchive({ repository, commitSha } = {}) {
    if (publicAccess !== true) fail('GITHUB_PUBLIC_PROBE_UNAVAILABLE');
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    if (typeof commitSha !== 'string' || !/^[a-f0-9]{40}$/i.test(commitSha)) fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    const probe = await probePublicRepository({ repository, ref: commitSha });
    if (probe.commitSha !== commitSha.toLowerCase()) fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    const [owner, name] = probe.repository.split('/');
    const headers = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': API_VERSION,
      'user-agent': GITHUB_API_USER_AGENT
    };
    const response = await fetchImpl(API + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) +
      '/tarball/' + encodeURIComponent(probe.commitSha), { method: 'GET', headers, redirect: 'follow' });
    if (response.status === 429) fail('GITHUB_RATE_LIMITED');
    if (response.status === 403) {
      if (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.get('retry-after') != null) fail('GITHUB_RATE_LIMITED');
      fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
    }
    if (response.status === 404) fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
    if (!response.ok) fail('GITHUB_API_REQUEST_FAILED');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength < 32 || bytes.byteLength > MAX_ARCHIVE_BYTES) fail('GITHUB_REPOSITORY_ARCHIVE_SIZE_INVALID');
    return Object.freeze({
      repository: probe.repository,
      commitSha: probe.commitSha,
      treeSha: probe.treeSha,
      bytes,
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      encoding: 'gzip',
      provenance: 'github-public-commit-tarball'
    });
  }

  async function probePublicRepository({ repository, ref } = {}) {
    if (publicAccess !== true) fail('GITHUB_PUBLIC_PROBE_UNAVAILABLE');
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    if (ref !== undefined && !validRef(ref)) fail('GITHUB_REPOSITORY_REF_INVALID');
    const [ownerHint, nameHint] = repository.split('/');
    const metadataProbe = await api('/repos/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(nameHint));
    if (metadataProbe?.private === true || metadataProbe?.visibility === 'private' ||
        metadataProbe?.visibility === 'internal' || !validRepository(metadataProbe?.full_name) ||
        !Number.isSafeInteger(metadataProbe?.id) || metadataProbe.id < 1) {
      fail('GITHUB_PUBLIC_REPOSITORY_UNAVAILABLE');
    }
    const [owner, name] = metadataProbe.full_name.split('/');
    const requestedRef = ref ?? metadataProbe.default_branch ?? 'main';
    const commit = await api('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name) +
      '/commits/' + encodeURIComponent(requestedRef));
    const commitSha = commit?.sha;
    const treeSha = commit?.commit?.tree?.sha;
    if (!/^[a-f0-9]{40,64}$/i.test(commitSha ?? '')) fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    if (!/^[a-f0-9]{40}$/i.test(treeSha ?? '')) fail('GITHUB_REPOSITORY_TREE_INVALID');
    return Object.freeze({
      repository: metadataProbe.full_name,
      defaultBranch: metadataProbe.default_branch ?? 'main',
      requestedRef,
      commitSha: commitSha.toLowerCase(),
      treeSha: treeSha.toLowerCase(),
      private: false
    });
  }

  function repositoryBase(repository) {
    if (!validRepository(repository)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    const [owner, name] = repository.split('/');
    return '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name);
  }

  async function findInstallation(repository) {
    const wanted = repository.toLowerCase();
    const owner = wanted.split('/')[0];
    for (let page = 1; page <= 5; page += 1) {
      const result = await api('/user/installations?per_page=100&page=' + page);
      const batch = Array.isArray(result?.installations) ? result.installations : [];
      for (const installation of batch) {
        if (!Number.isSafeInteger(installation?.id) || installation.id < 1 || installation.suspended_at) continue;
        const account = installation.account?.login;
        if (typeof account === 'string' && account.toLowerCase() !== owner) continue;
        for (let repoPage = 1; repoPage <= 5; repoPage += 1) {
          const listed = await api('/user/installations/' + installation.id + '/repositories?per_page=100&page=' + repoPage);
          const repos = Array.isArray(listed?.repositories) ? listed.repositories : [];
          if (repos.some(item => String(item?.full_name ?? '').toLowerCase() === wanted)) return installation;
          if (repos.length < 100) break;
        }
      }
      if (batch.length < 100) break;
    }
    return null;
  }

  async function readRepositoryGrant(repository) {
    const metadata = await api(repositoryBase(repository));
    if (!validRepository(metadata?.full_name)) fail('GITHUB_REPOSITORY_NAME_INVALID');
    const installation = await findInstallation(metadata.full_name);
    const { contents, pullRequests } = installation
      ? installationGrant(installation, metadata.permissions)
      : { contents: null, pullRequests: null };
    return Object.freeze({
      repository: metadata.full_name,
      private: metadata.private === true,
      defaultBranch: metadata.default_branch ?? 'main',
      permissions: Object.freeze({ contents, pullRequests }),
      contentsWrite: WRITE_LEVELS.has(contents),
      pullRequestWrite: WRITE_LEVELS.has(pullRequests)
    });
  }

  async function readCommit(repository, ref) {
    if (!validRef(ref)) fail('GITHUB_REPOSITORY_REF_INVALID');
    const commit = await api(repositoryBase(repository) + '/commits/' + encodeURIComponent(ref));
    const sha = commit?.sha;
    const treeSha = commit?.commit?.tree?.sha;
    if (!/^[a-f0-9]{40}$/i.test(sha ?? '') || !/^[a-f0-9]{40}$/i.test(treeSha ?? '')) {
      fail('GITHUB_REPOSITORY_COMMIT_INVALID');
    }
    return { sha: sha.toLowerCase(), treeSha: treeSha.toLowerCase() };
  }

  async function readTextFile(repository, path, ref) {
    if (!safePath(path) || isSensitivePath(path) || !validRef(ref)) fail('GITHUB_REPOSITORY_FILE_PATH_DENIED');
    const file = await request('GET', repositoryBase(repository) + '/contents/' + path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(ref), undefined, { allowNotFound: true });
    if (!file) return null;
    if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') {
      fail('GITHUB_REPOSITORY_FILE_INVALID');
    }
    const bytes = Buffer.from(file.content.replace(/\n/g, ''), 'base64');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  async function createGitBlob(repository, content) {
    const blob = await request('POST', repositoryBase(repository) + '/git/blobs', { content, encoding: 'utf-8' });
    if (!/^[a-f0-9]{40}$/i.test(blob?.sha ?? '')) fail('GITHUB_WRITE_REJECTED');
    return blob.sha.toLowerCase();
  }

  async function createGitTree(repository, baseTreeSha, entries) {
    const tree = await request('POST', repositoryBase(repository) + '/git/trees', { base_tree: baseTreeSha, tree: entries });
    if (!/^[a-f0-9]{40}$/i.test(tree?.sha ?? '')) fail('GITHUB_WRITE_REJECTED');
    return tree.sha.toLowerCase();
  }

  async function createGitCommit(repository, { message, treeSha, parentSha }) {
    const commit = await request('POST', repositoryBase(repository) + '/git/commits', {
      message, tree: treeSha, parents: [parentSha]
    });
    if (!/^[a-f0-9]{40}$/i.test(commit?.sha ?? '')) fail('GITHUB_WRITE_REJECTED');
    return commit.sha.toLowerCase();
  }

  async function readBranch(repository, branch) {
    if (!/^[A-Za-z0-9._/-]{1,120}$/.test(branch ?? '') || branch.includes('..')) fail('GITHUB_BRANCH_INVALID');
    const ref = await request('GET', repositoryBase(repository) + '/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'), undefined, { allowNotFound: true });
    const sha = ref?.object?.sha;
    return /^[a-f0-9]{40}$/i.test(sha ?? '') ? sha.toLowerCase() : null;
  }

  async function createBranch(repository, branch, sha) {
    const ref = await request('POST', repositoryBase(repository) + '/git/refs', { ref: 'refs/heads/' + branch, sha });
    if (ref?.object?.sha?.toLowerCase() !== sha) fail('GITHUB_WRITE_REJECTED');
    return sha;
  }

  async function listOpenPullRequests(repository, head) {
    const pulls = await api(repositoryBase(repository) + '/pulls?state=open&head=' + encodeURIComponent(head) + '&per_page=20');
    if (!Array.isArray(pulls)) fail('GITHUB_API_RESPONSE_INVALID');
    return pulls.map(item => ({
      number: item.number,
      url: item.html_url,
      headSha: item.head?.sha?.toLowerCase() ?? null,
      baseSha: item.base?.sha?.toLowerCase() ?? null
    })).filter(item => Number.isSafeInteger(item.number));
  }

  async function createPullRequest(repository, { title, body, head, base }) {
    const pull = await request('POST', repositoryBase(repository) + '/pulls', { title, body, head, base });
    if (!Number.isSafeInteger(pull?.number) || typeof pull.html_url !== 'string') fail('GITHUB_WRITE_REJECTED');
    return { number: pull.number, url: pull.html_url, headSha: pull.head?.sha?.toLowerCase() ?? null };
  }

  async function readChecks(repository, sha) {
    const result = await request('GET', repositoryBase(repository) + '/commits/' + encodeURIComponent(sha) + '/check-runs?per_page=20', undefined, { allowNotFound: true });
    const runs = Array.isArray(result?.check_runs) ? result.check_runs : [];
    if (!runs.length) return { status: 'not_run', count: 0 };
    if (runs.some(run => run.conclusion === 'failure' || run.conclusion === 'cancelled' || run.conclusion === 'timed_out')) {
      return { status: 'failed', count: runs.length };
    }
    if (runs.every(run => run.status === 'completed' && run.conclusion === 'success')) {
      return { status: 'passed', count: runs.length };
    }
    return { status: 'pending', count: runs.length };
  }

  if (publicAccess === true) {
    return Object.freeze({ probePublicRepository, createSnapshot, createInspectIndex, readSnapshotFile, fetchPublicArchive });
  }
  return Object.freeze({
    verifyConnection, listAccessibleRepositories, createSnapshot, createInspectIndex, readSnapshotFile, materializeSnapshot,
    confirmPublicRepository,
    readRepositoryGrant, readCommit, readTextFile, createGitBlob, createGitTree, createGitCommit,
    readBranch, createBranch, listOpenPullRequests, createPullRequest, readChecks
  });
}

/** Unauthenticated read of a confirmed-public GitHub repository. Never sends a token. */
export function createGitHubPublicRepositoryProvider({ fetchImpl = fetch } = {}) {
  return createGitHubRepositoryProvider({ fetchImpl, publicAccess: true });
}

async function tokenRequest({ clientId, clientSecret, body, fetchImpl = fetch } = {}) {
  if (typeof clientId !== 'string' || !clientId || typeof clientSecret !== 'string' || !clientSecret ||
      typeof fetchImpl !== 'function') fail('GITHUB_OAUTH_NOT_CONFIGURED');
  const response = await fetchImpl('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': GITHUB_API_USER_AGENT },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...body })
  });
  if (!response.ok) fail('GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED');
  let result;
  try { result = await response.json(); } catch { fail('GITHUB_OAUTH_RESPONSE_INVALID'); }
  if (result?.error || typeof result?.access_token !== 'string') fail('GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED');
  return {
    accessToken: result.access_token,
    ...(typeof result.refresh_token === 'string' ? { refreshToken: result.refresh_token } : {}),
    tokenType: typeof result.token_type === 'string' ? result.token_type : 'bearer',
    expiresAt: Number.isSafeInteger(result.expires_in) ? Date.now() + result.expires_in * 1000 : undefined,
    scopes: typeof result.scope === 'string' ? result.scope.split(/[ ,]+/).filter(Boolean) : []
  };
}

export function exchangeGitHubUserCode({ code, clientId, clientSecret, redirectUri, fetchImpl = fetch } = {}) {
  if (typeof code !== 'string' || code.length < 1 || code.length > 1024 ||
      typeof redirectUri !== 'string' || !redirectUri.startsWith('https://')) {
    fail('GITHUB_OAUTH_CALLBACK_INVALID');
  }
  return tokenRequest({ clientId, clientSecret, body: { code, redirect_uri: redirectUri }, fetchImpl });
}

export function refreshGitHubUserToken({ refreshToken, clientId, clientSecret, fetchImpl = fetch } = {}) {
  if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 16_384) {
    fail('GITHUB_TOKEN_REAUTH_REQUIRED');
  }
  return tokenRequest({ clientId, clientSecret, body: {
    grant_type: 'refresh_token', refresh_token: refreshToken
  }, fetchImpl });
}
