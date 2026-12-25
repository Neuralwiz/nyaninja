/**
 * Bounded read-only GitHub reconciliation for ambiguous repository projections.
 * Failure or missing credentials leave the projection unchanged and fail closed.
 */
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_READS = 8;

async function readJson(fetchImpl, url) {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'NyaNinja-Studio/1.0',
      'x-github-api-version': '2022-11-28'
    }
  });
  if (response?.status === 404) return { missing: true };
  if (!response?.ok) return null;
  try { return await response.json(); }
  catch { return null; }
}

export async function reconcileRepositoryProjectionFromGitHub({
  repository, projection, fetchImpl = fetch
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
  let reads = 0;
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
      if (reads >= MAX_READS) break;
      reads += 1;
      const body = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/branches/' + encodeURIComponent(name)
      );
      if (body?.missing === true) {
        branches[name] = { sha: null, deleted: true };
        continue;
      }
      const sha = typeof body?.commit?.sha === 'string' ? body.commit.sha.toLowerCase() : null;
      if (!sha) return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads };
      branches[name] = { sha, deleted: false };
    }
    const pullNumbers = [...new Set(ambiguities
      .filter(item => item.reason === 'PULL_REQUEST_ORDER_AMBIGUOUS')
      .map(item => item.entity)
      .filter(Boolean))];
    for (const number of pullNumbers.slice(0, 4)) {
      if (reads >= MAX_READS) break;
      reads += 1;
      const body = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/pulls/' + encodeURIComponent(number)
      );
      if (!body || !Number.isSafeInteger(body.number)) {
        return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads };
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
      if (reads >= MAX_READS) break;
      reads += 1;
      const body = await readJson(
        fetchImpl,
        'https://api.github.com/repos/' + repository + '/commits/' + encodeURIComponent(sha) + '/status'
      );
      const state = typeof body?.state === 'string' ? body.state : null;
      if (!state) return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads };
      checks[sha] = {
        status: state === 'pending' ? 'in_progress' : 'completed',
        conclusion: state === 'success' ? 'success' : state === 'pending' ? null : 'failure'
      };
    }
  } catch {
    return { available: false, reason: 'GITHUB_STATE_UNAVAILABLE', reads };
  }

  return { available: true, branches, pullRequests, checks, reads };
}
