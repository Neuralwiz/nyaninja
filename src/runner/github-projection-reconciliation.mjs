/**
 * Bounded read-only GitHub reconciliation for ambiguous repository projections.
 * Failure or missing credentials leave the projection unchanged and fail closed.
 * A branch 404 is authoritative deletion only after repository access is verified.
 */
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_READS = 8;

function requestHeaders(authorization) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'NyaNinja-Studio/1.0',
    'x-github-api-version': '2022-11-28'
  };
  if (typeof authorization === 'string' && authorization.trim()) {
    headers.authorization = authorization.trim();
  }
  return headers;
}

async function readJson(fetchImpl, url, authorization) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: requestHeaders(authorization)
  });
  if (response?.status === 404) return { missing: true, status: 404 };
  if (!response?.ok) return null;
  try { return { missing: false, status: response.status, body: await response.json() }; }
  catch { return null; }
}

async function verifyRepositoryAccess({
  fetchImpl, repository, authorization, reads
} = {}) {
  if (reads.count >= MAX_READS) return false;
  reads.count += 1;
  const result = await readJson(
    fetchImpl,
    'https://api.github.com/repos/' + repository,
    authorization
  );
  const fullName = typeof result?.body?.full_name === 'string' ? result.body.full_name : null;
  return result?.missing !== true && Boolean(fullName) &&
    fullName.toLowerCase() === repository.toLowerCase();
}

export async function reconcileRepositoryProjectionFromGitHub({
  repository, projection, fetchImpl = fetch, authorization = null
} = {}) {
  if (typeof repository !== 'string' || !REPOSITORY.test(repository) || typeof fetchImpl !== 'function') {
    return { available: false, reason: 'GITHUB_RECONCILIATION_UNAVAILABLE' };
  }
  const ambiguities = Array.isArray(projection?.ambiguities) ? projection.ambiguities : [];
  if (!ambiguities.length && projection?.needsReconciliation !== true) {
    return { available: true, branches: {}, pullRequests: {}, reads: 0 };
  }

  const branches = {};
  const pullRequests = {};
  const checks = {};
  const reads = { count: 0 };
  let repositoryAccessVerified = false;
  const branchNames = [...new Set(ambiguities
    .filter(item => item.reason === 'BRANCH_ORDER_AMBIGUOUS')
    .map(item => item.entity)
    .filter(name => typeof name === 'string' && name))];
  if (projection?.defaultBranch && !branchNames.includes(projection.defaultBranch) &&
      projection.needsReconciliation === true) {
    branchNames.push(projection.defaultBranch);
  }

  try {
    for (const name of branchNames.slice(0, 4)) {
      if (reads.count >= MAX_READS) break;
      reads.count += 1;
      const result = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/branches/' + encodeURIComponent(name),
        authorization
      );
      if (result?.missing === true) {
        // Unauthenticated GitHub returns 404 for private repositories, and even
        // authenticated tokens can receive 404 without repository access. Treat
        // a branch miss as deletion only after the repository itself is readable.
        if (!repositoryAccessVerified) {
          repositoryAccessVerified = await verifyRepositoryAccess({
            fetchImpl, repository, authorization, reads
          });
        }
        if (repositoryAccessVerified !== true) {
          return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads: reads.count };
        }
        branches[name] = { sha: null, deleted: true };
        continue;
      }
      const sha = typeof result?.body?.commit?.sha === 'string' ? result.body.commit.sha.toLowerCase() : null;
      if (!sha) return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads: reads.count };
      branches[name] = { sha, deleted: false };
    }
    const pullNumbers = [...new Set(ambiguities
      .filter(item => item.reason === 'PULL_REQUEST_ORDER_AMBIGUOUS')
      .map(item => item.entity)
      .filter(Boolean))];
    for (const number of pullNumbers.slice(0, 4)) {
      if (reads.count >= MAX_READS) break;
      reads.count += 1;
      const result = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/pulls/' + encodeURIComponent(number),
        authorization
      );
      const body = result?.body;
      if (!body || !Number.isSafeInteger(body.number)) {
        return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads: reads.count };
      }
      pullRequests[String(body.number)] = {
        state: body.state === 'closed' ? 'closed' : 'open',
        merged: body.merged === true,
        headSha: typeof body.head?.sha === 'string' ? body.head.sha.toLowerCase() : null,
        baseSha: typeof body.base?.sha === 'string' ? body.base.sha.toLowerCase() : null
      };
    }
    const checkShas = [...new Set(ambiguities
      .filter(item => item.reason === 'CHECK_ORDER_AMBIGUOUS')
      .map(item => item.entity)
      .filter(sha => typeof sha === 'string' && sha))];
    for (const sha of checkShas.slice(0, 4)) {
      if (reads.count >= MAX_READS) break;
      reads.count += 1;
      const result = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/commits/' + encodeURIComponent(sha) + '/status',
        authorization
      );
      const state = typeof result?.body?.state === 'string' ? result.body.state : null;
      if (!state) return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads: reads.count };
      checks[sha] = {
        status: state === 'pending' ? 'in_progress' : 'completed',
        conclusion: state === 'success' ? 'success' : state === 'pending' ? null : 'failure'
      };
    }
  } catch {
    return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads: reads.count };
  }

  return { available: true, branches, pullRequests, checks, reads: reads.count };
}
