import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { authorizeLaboratoryCheckoutWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const PATCH_PATH = /^self-repair\/[A-Za-z0-9._-]{1,80}\.patch$/;
const MAX_PATCH_BYTES = 262144;
const MAX_PATCH_FILES = 40;

function fail(code) { throw new Error(code); }

export function githubWritebackId({ projectId, missionId, repository, baseSha, patchSha256 }) {
  return createHash('sha256').update([projectId, missionId, repository, baseSha, patchSha256].join('\n')).digest('hex').slice(0, 32);
}

export function githubWritebackBranch(writebackId) {
  if (!/^[a-f0-9]{32}$/.test(writebackId ?? '')) fail('GITHUB_WRITEBACK_ID_INVALID');
  return 'nyaninja/' + writebackId.slice(0, 12);
}

export function githubWritebackAction({
  projectId, missionId, repository, baseSha, patchSha256, headBranch, title, body
} = {}) {
  if (!PROJECT_ID.test(projectId ?? '') || typeof missionId !== 'string' || !missionId ||
      typeof repository !== 'string' || !SHA1.test(baseSha ?? '') || !SHA256.test(patchSha256 ?? '') ||
      typeof headBranch !== 'string' || typeof title !== 'string' || typeof body !== 'string') {
    fail('GITHUB_WRITEBACK_ACTION_INVALID');
  }
  return {
    schema: 'nyaninja/github-writeback/v1',
    kind: 'github.writeback.publish',
    projectId, missionId, repository, baseSha, patchSha256, headBranch, title, body
  };
}

export function githubWritebackPermitId({ projectId, missionId, action }) {
  return 'gh_' + createHash('sha256').update(canonicalJson({
    projectId, missionId, ownerId: projectId, action
  })).digest('hex').slice(0, 48);
}

function actionDigest(action) {
  return createHash('sha256').update(canonicalJson(action)).digest('hex');
}

function assertWritablePath(path) {
  if (typeof path !== 'string' || path.split('/').some(part => part.startsWith('.'))) {
    fail('GITHUB_WRITEBACK_PATH_DENIED');
  }
  const decision = authorizeLaboratoryCheckoutWrite(path, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: [path] });
  if (!decision.allowed) fail('GITHUB_WRITEBACK_PATH_DENIED');
  return decision.path;
}

function splitFile(text) {
  if (text === '') return { lines: [], newline: true };
  const newline = text.endsWith('\n');
  const lines = text.split('\n');
  if (newline) lines.pop();
  return { lines, newline };
}

function joinFile(lines, newline) {
  if (!lines.length) return newline ? '' : '';
  return lines.join('\n') + (newline ? '\n' : '');
}

export function parseUnifiedPatch(patch) {
  if (typeof patch !== 'string' || !patch.trim()) fail('GITHUB_WRITEBACK_PATCH_INVALID');
  if (Buffer.byteLength(patch) > MAX_PATCH_BYTES) fail('GITHUB_WRITEBACK_PATCH_TOO_LARGE');
  if (/^GIT binary patch$/m.test(patch) || /^Binary files /m.test(patch) || /^rename from /m.test(patch)) {
    fail('GITHUB_WRITEBACK_PATCH_UNSUPPORTED');
  }
  const files = [];
  const chunks = patch.split(/^diff --git /m).slice(1);
  if (!chunks.length) fail('GITHUB_WRITEBACK_PATCH_INVALID');
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const header = /^a\/(.+) b\/(.+)$/.exec(lines[0] ?? '');
    if (!header) fail('GITHUB_WRITEBACK_PATCH_INVALID');
    const oldPath = header[1];
    const newPath = header[2];
    let kind = 'modify';
    if (lines.some(line => line === '--- /dev/null')) kind = 'create';
    if (lines.some(line => line === '+++ /dev/null')) kind = 'delete';
    const path = assertWritablePath(kind === 'delete' ? oldPath : newPath);
    if (kind !== 'delete') assertWritablePath(oldPath === newPath ? oldPath : newPath);
    const hunks = [];
    let current = null;
    for (const line of lines.slice(1)) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        current = {
          oldStart: Number(hunk[1]),
          lines: [],
          oldNoNewline: false,
          newNoNewline: false
        };
        hunks.push(current);
        continue;
      }
      if (!current) continue;
      if (line === '\\ No newline at end of file') {
        const previous = current.lines.at(-1) ?? '';
        if (previous.startsWith('+') || previous.startsWith(' ')) current.newNoNewline = true;
        if (previous.startsWith('-') || previous.startsWith(' ')) current.oldNoNewline = true;
        continue;
      }
      if (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line === '') {
        if (line === '' && current.lines.length) continue;
        current.lines.push(line === '' ? ' ' : line);
      }
    }
    if (!hunks.length) fail('GITHUB_WRITEBACK_PATCH_INVALID');
    files.push({ path, kind, hunks });
  }
  if (files.length > MAX_PATCH_FILES) fail('GITHUB_WRITEBACK_PATCH_TOO_LARGE');
  return files;
}

export function applyUnifiedPatch(original, file) {
  const source = splitFile(original ?? '');
  if (file.kind === 'create' && (original ?? '') !== '') fail('GITHUB_WRITEBACK_PATCH_CONFLICT');
  if (file.kind === 'delete') {
    if (original == null) fail('GITHUB_WRITEBACK_PATCH_CONFLICT');
    return null;
  }
  const output = [];
  let cursor = 0;
  for (const hunk of file.hunks) {
    const start = hunk.oldStart === 0 ? 0 : hunk.oldStart - 1;
    if (start < cursor || start > source.lines.length) fail('GITHUB_WRITEBACK_PATCH_CONFLICT');
    output.push(...source.lines.slice(cursor, start));
    cursor = start;
    for (const line of hunk.lines) {
      const text = line.slice(1);
      if (line.startsWith(' ') || line.startsWith('-')) {
        if (source.lines[cursor] !== text) fail('GITHUB_WRITEBACK_PATCH_CONFLICT');
        if (line.startsWith(' ')) output.push(text);
        cursor += 1;
      } else if (line.startsWith('+')) {
        output.push(text);
      } else {
        fail('GITHUB_WRITEBACK_PATCH_INVALID');
      }
    }
  }
  output.push(...source.lines.slice(cursor));
  const last = file.hunks.at(-1);
  const newline = last?.newNoNewline ? false : true;
  return joinFile(output, newline);
}

export function patchSha256(patch) {
  return createHash('sha256').update(patch).digest('hex');
}

async function loadPatch(readPatch, patchPath, expectedSha256) {
  if (!PATCH_PATH.test(patchPath ?? '')) fail('GITHUB_WRITEBACK_PATCH_PATH_INVALID');
  const patch = await readPatch(patchPath);
  if (typeof patch !== 'string' || !patch.trim()) fail('GITHUB_WRITEBACK_PATCH_MISSING');
  const digest = patchSha256(patch);
  if (expectedSha256 && digest !== expectedSha256) fail('GITHUB_WRITEBACK_PATCH_CHANGED');
  return { patch, patchSha256: digest, files: parseUnifiedPatch(patch) };
}

export async function prepareGitHubWriteback({
  provider, coordinator, projectId, missionId, repository, ref = null, patchPath, readPatch
} = {}) {
  if (typeof provider?.listAccessibleRepositories !== 'function' ||
      typeof provider?.readRepositoryGrant !== 'function' ||
      typeof provider?.readCommit !== 'function' ||
      typeof coordinator?.putGitHubWriteback !== 'function' ||
      typeof readPatch !== 'function') {
    fail('GITHUB_WRITEBACK_UNAVAILABLE');
  }
  const repositories = await provider.listAccessibleRepositories();
  const granted = (repositories ?? []).find(item =>
    String(item.fullName ?? '').toLowerCase() === String(repository ?? '').toLowerCase());
  if (!granted) fail('GITHUB_REPOSITORY_NOT_GRANTED');
  const grant = await provider.readRepositoryGrant(granted.fullName);
  const base = await provider.readCommit(granted.fullName, ref || grant.defaultBranch);
  const loaded = await loadPatch(readPatch, patchPath);
  const writebackId = githubWritebackId({
    projectId, missionId, repository: grant.repository, baseSha: base.sha, patchSha256: loaded.patchSha256
  });
  const headBranch = githubWritebackBranch(writebackId);
  const existing = await coordinator.getGitHubWriteback({ projectId, writebackId });
  const record = existing?.status === 'published' ? existing : await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository: grant.repository, baseSha: base.sha,
    defaultBranch: grant.defaultBranch, headBranch, patchPath, patchSha256: loaded.patchSha256,
    status: existing?.status === 'publishing' ? 'publishing' : 'prepared',
    commitSha: existing?.commitSha ?? null,
    pullRequestNumber: existing?.pullRequestNumber ?? null,
    pullRequestUrl: existing?.pullRequestUrl ?? null
  });
  return {
    status: grant.contentsWrite && grant.pullRequestWrite !== false ? record.status : 'write_unavailable',
    writebackId,
    repository: grant.repository,
    baseSha: base.sha,
    defaultBranch: grant.defaultBranch,
    headBranch,
    patchPath,
    patchSha256: loaded.patchSha256,
    fileCount: loaded.files.length,
    contentsWrite: grant.contentsWrite === true,
    private: grant.private === true,
    workspaceImport: 'unchanged_empty_workspace_required',
    pullRequest: record.pullRequestNumber ?? null,
    commitSha: record.commitSha ?? null
  };
}

async function reconcilePublished({ provider, record }) {
  const branchSha = await provider.readBranch(record.repository, record.headBranch);
  const owner = record.repository.split('/')[0];
  const pulls = await provider.listOpenPullRequests(record.repository, owner + ':' + record.headBranch);
  if (!record.commitSha || !SHA1.test(record.commitSha)) {
    return { branchSha, pull: null, reason: 'GITHUB_WRITEBACK_COMMIT_UNBOUND' };
  }
  const pull = pulls.find(item => item.headSha === record.commitSha) ?? null;
  if (pulls.length && !pull) {
    return { branchSha, pull: null, reason: 'GITHUB_WRITEBACK_PULL_MISMATCH' };
  }
  if (pull && branchSha && branchSha === record.commitSha && pull.headSha === record.commitSha) {
    const checks = await provider.readChecks(record.repository, pull.headSha ?? branchSha);
    return {
      status: 'published',
      replayed: true,
      repository: record.repository,
      baseSha: record.baseSha,
      headBranch: record.headBranch,
      commitSha: pull.headSha ?? branchSha,
      pullRequestNumber: pull.number,
      pullRequestUrl: pull.url,
      checks
    };
  }
  return { branchSha, pull };
}

export async function publishGitHubWriteback({
  provider, coordinator, projectId, missionId, repository, baseSha, patchPath, patchSha256,
  title, body, readPatch
} = {}) {
  if (typeof title !== 'string' || title.trim().length < 1 || title.length > 120 || /[\u0000-\u001f]/.test(title) ||
      typeof body !== 'string' || body.trim().length < 1 || body.length > 4000 || /[\u0000-\u0008]/.test(body)) {
    fail('GITHUB_WRITEBACK_TEXT_INVALID');
  }
  const loaded = await loadPatch(readPatch, patchPath, patchSha256);
  const grantPreview = await provider.readRepositoryGrant(repository);
  repository = grantPreview.repository;
  const writebackId = githubWritebackId({ projectId, missionId, repository, baseSha, patchSha256: loaded.patchSha256 });
  const headBranch = githubWritebackBranch(writebackId);
  const existing = await coordinator.getGitHubWriteback({ projectId, writebackId });
  if (existing?.status === 'published' && existing.pullRequestNumber) {
    const checks = await provider.readChecks(repository, existing.commitSha);
    return {
      status: 'published', replayed: true, repository, baseSha, headBranch,
      commitSha: existing.commitSha, pullRequestNumber: existing.pullRequestNumber,
      pullRequestUrl: existing.pullRequestUrl, checks, patchSha256: loaded.patchSha256
    };
  }
  if (existing?.status === 'publishing') {
    const reconciled = await reconcilePublished({ provider, record: existing });
    if (reconciled.status === 'published') {
      await coordinator.putGitHubWriteback({ ...existing, ...reconciled, status: 'published', patchPath, patchSha256: loaded.patchSha256, missionId, writebackId, projectId });
      return { ...reconciled, patchSha256: loaded.patchSha256, headBranch };
    }
    if (reconciled.reason === 'GITHUB_WRITEBACK_PULL_MISMATCH' || reconciled.reason === 'GITHUB_WRITEBACK_COMMIT_UNBOUND') {
      fail(reconciled.reason);
    }
    if (reconciled.branchSha && !reconciled.pull) {
      const grant = await provider.readRepositoryGrant(repository);
      const pull = await provider.createPullRequest(repository, {
        title, body, head: headBranch, base: grant.defaultBranch
      });
      const checks = await provider.readChecks(repository, reconciled.branchSha);
      const published = {
        status: 'published', replayed: true, repository, baseSha, headBranch,
        commitSha: reconciled.branchSha, pullRequestNumber: pull.number, pullRequestUrl: pull.url,
        checks, patchSha256: loaded.patchSha256
      };
      await coordinator.putGitHubWriteback({
        projectId, writebackId, missionId, repository, baseSha, defaultBranch: grant.defaultBranch,
        headBranch, patchPath, patchSha256: loaded.patchSha256, status: 'published',
        commitSha: reconciled.branchSha, pullRequestNumber: pull.number, pullRequestUrl: pull.url
      });
      return published;
    }
  }

  const grant = await provider.readRepositoryGrant(repository);
  if (grant.contentsWrite !== true) fail('GITHUB_CONTENTS_WRITE_UNAVAILABLE');
  if (grant.pullRequestWrite === false) {
    fail('GITHUB_PULL_REQUEST_WRITE_UNAVAILABLE');
  }
  const remoteBase = await provider.readCommit(repository, grant.defaultBranch);
  if (remoteBase.sha !== baseSha) fail('GITHUB_BASE_STALE');
  const pinned = await provider.readCommit(repository, baseSha);
  if (pinned.sha !== baseSha) fail('GITHUB_BASE_STALE');

  const branchSha = await provider.readBranch(repository, headBranch);
  if (branchSha && existing?.commitSha && branchSha !== existing.commitSha) fail('GITHUB_BRANCH_DIVERGED');
  if (branchSha && !existing?.commitSha) fail('GITHUB_BRANCH_DIVERGED');

  await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository, baseSha, defaultBranch: grant.defaultBranch,
    headBranch, patchPath, patchSha256: loaded.patchSha256, status: 'publishing',
    commitSha: existing?.commitSha ?? null, pullRequestNumber: null, pullRequestUrl: null
  });

  const entries = [];
  for (const file of loaded.files) {
    if (file.kind === 'delete') {
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }
    const original = file.kind === 'create' ? '' : await provider.readTextFile(repository, file.path, baseSha);
    if (file.kind === 'modify' && original == null) fail('GITHUB_WRITEBACK_PATCH_CONFLICT');
    const next = applyUnifiedPatch(original ?? '', file);
    const blobSha = await provider.createGitBlob(repository, next);
    entries.push({ path: file.path, mode: '100644', type: 'blob', sha: blobSha });
  }
  const treeSha = await provider.createGitTree(repository, pinned.treeSha, entries);
  const commitSha = existing?.commitSha ?? await provider.createGitCommit(repository, {
    message: title, treeSha, parentSha: baseSha
  });
  await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository, baseSha, defaultBranch: grant.defaultBranch,
    headBranch, patchPath, patchSha256: loaded.patchSha256, status: 'publishing',
    commitSha, pullRequestNumber: null, pullRequestUrl: null
  });

  const currentBranch = await provider.readBranch(repository, headBranch);
  if (!currentBranch) await provider.createBranch(repository, headBranch, commitSha);
  else if (currentBranch !== commitSha) fail('GITHUB_BRANCH_DIVERGED');

  const owner = repository.split('/')[0];
  const open = await provider.listOpenPullRequests(repository, owner + ':' + headBranch);
  const matchingPull = open.find(item => item.headSha === commitSha) ?? null;
  if (open.length && !matchingPull) fail('GITHUB_WRITEBACK_PULL_MISMATCH');
  const pull = matchingPull ?? await provider.createPullRequest(repository, {
    title, body, head: headBranch, base: grant.defaultBranch
  });
  if (pull.headSha && pull.headSha !== commitSha) fail('GITHUB_BRANCH_DIVERGED');
  const checks = await provider.readChecks(repository, commitSha);
  await coordinator.putGitHubWriteback({
    projectId, writebackId, missionId, repository, baseSha, defaultBranch: grant.defaultBranch,
    headBranch, patchPath, patchSha256: loaded.patchSha256, status: 'published',
    commitSha, pullRequestNumber: pull.number, pullRequestUrl: pull.url
  });
  return {
    status: 'published', replayed: false, repository, baseSha, headBranch, commitSha,
    pullRequestNumber: pull.number, pullRequestUrl: pull.url, checks, patchSha256: loaded.patchSha256,
    defaultBranchUpdated: false
  };
}

export async function verifyGitHubWriteback({ provider, coordinator, projectId, writebackId } = {}) {
  const record = await coordinator.getGitHubWriteback({ projectId, writebackId });
  if (!record) fail('GITHUB_WRITEBACK_NOT_FOUND');
  if (record.status !== 'published' || !SHA1.test(record.commitSha ?? '')) {
    return { status: record.status, commitSha: record.commitSha, checks: { status: 'not_run', count: 0 }, verified: false };
  }
  const branchSha = await provider.readBranch(record.repository, record.headBranch);
  const checks = await provider.readChecks(record.repository, record.commitSha);
  return {
    status: 'published',
    repository: record.repository,
    baseSha: record.baseSha,
    headBranch: record.headBranch,
    commitSha: record.commitSha,
    branchSha,
    branchMatches: branchSha === record.commitSha,
    pullRequestNumber: record.pullRequestNumber,
    pullRequestUrl: record.pullRequestUrl,
    checks,
    verified: branchSha === record.commitSha && checks.status === 'passed'
  };
}

export async function authorizeGitHubWriteback({ coordinator, projectId, missionId, arguments: args, readPatch, verifyPatch = null } = {}) {
  if (typeof missionId !== 'string' || !missionId ||
      typeof coordinator?.createOwnerPermit !== 'function' ||
      typeof coordinator?.getGitHubWriteback !== 'function' ||
      typeof readPatch !== 'function') {
    return { decision: { allowed: false, reason: 'GITHUB_WRITEBACK_APPROVAL_UNAVAILABLE' } };
  }
  let loaded;
  try { loaded = await loadPatch(readPatch, args?.patchPath, args?.patchSha256); }
  catch (error) {
    return { decision: { allowed: false, reason: String(error?.message ?? 'GITHUB_WRITEBACK_PATCH_INVALID') } };
  }
  const writebackId = githubWritebackId({
    projectId, missionId, repository: args.repository, baseSha: args.baseSha, patchSha256: loaded.patchSha256
  });
  const existing = await coordinator.getGitHubWriteback({ projectId, writebackId });
  if (existing?.status === 'published' || existing?.status === 'publishing') {
    return { decision: { allowed: true, replayed: true } };
  }
  const headBranch = githubWritebackBranch(writebackId);
  let action;
  try {
    action = githubWritebackAction({
      projectId, missionId, repository: args.repository, baseSha: args.baseSha,
      patchSha256: loaded.patchSha256, headBranch, title: args.title, body: args.body
    });
  } catch (error) {
    return { decision: { allowed: false, reason: String(error?.message ?? 'GITHUB_WRITEBACK_ACTION_INVALID') } };
  }
  let verification = null;
  if (typeof verifyPatch === 'function') {
    verification = await verifyPatch({ repository: args.repository, commitSha: args.baseSha, patchSha256: loaded.patchSha256 });
    if (verification !== null && (verification?.status !== 'passed' ||
        verification.commitSha !== args.baseSha || verification.patchSha256 !== loaded.patchSha256)) {
      return { decision: { allowed: false, reevaluate: true, reason: verification?.status === 'failed'
        ? 'GITHUB_WRITEBACK_VERIFICATION_FAILED' : 'GITHUB_WRITEBACK_VERIFICATION_REQUIRED' } };
    }
  }
  const permitId = githubWritebackPermitId({ projectId, missionId, action });
  const permit = await coordinator.createOwnerPermit({
    permitId, projectId, missionId, ownerId: projectId, action
  });
  if (permit.status === 'approved') return { decision: { allowed: true, approved: true, permitId } };
  if (permit.status === 'consumed') return { decision: { allowed: false, reason: 'GITHUB_WRITEBACK_PERMIT_CONSUMED' } };
  if (permit.status !== 'pending') {
    return { decision: { allowed: false, reason: 'GITHUB_WRITEBACK_PERMIT_' + String(permit.status).toUpperCase() } };
  }
  return {
    decision: { allowed: true, requiresApproval: true, reason: 'OWNER_APPROVAL_REQUIRED', permitId },
    approvalRequest: {
      taskId: 'github-writeback',
      permitId,
      actionDigest: permit.actionDigest,
      toolName: 'github_writeback_publish',
      expiresAt: permit.expiresAt,
      status: permit.status,
      summary: 'Publicera ' + args.repository + ' @ ' + String(args.baseSha).slice(0, 12) +
        ' till grenen ' + headBranch +
        (verification ? ' (oberoende verifierad patch ' + loaded.patchSha256.slice(0, 12) + ')' : '')
    }
  };
}

export async function consumeGitHubWritebackPermit({
  coordinator, projectId, missionId, repository, baseSha, patchSha256, title, body
} = {}) {
  if (typeof coordinator?.getOwnerPermit !== 'function' || typeof coordinator?.consumeOwnerPermit !== 'function') return null;
  const writebackId = githubWritebackId({ projectId, missionId, repository, baseSha, patchSha256 });
  const action = githubWritebackAction({
    projectId, missionId, repository, baseSha, patchSha256,
    headBranch: githubWritebackBranch(writebackId), title, body
  });
  const permitId = githubWritebackPermitId({ projectId, missionId, action });
  const permit = await coordinator.getOwnerPermit({ permitId, projectId, ownerId: projectId });
  if (permit?.status !== 'approved') return permit ?? null;
  return coordinator.consumeOwnerPermit({
    permitId, projectId, missionId, ownerId: projectId, action, actionDigest: actionDigest(action)
  });
}
