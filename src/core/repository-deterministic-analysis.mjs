/**
 * Deterministic repository findings from a disposable projection.
 * Branch age or file overlap alone is never treated as proof that work is obsolete.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { REPOSITORY_PROJECTION_SCHEMA } from './repository-projection.mjs';

export const REPOSITORY_FINDING_SCHEMA = 'nyaninja/repository-finding/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function finding(kind, fields) {
  const body = {
    schema: REPOSITORY_FINDING_SCHEMA,
    kind,
    ...fields
  };
  return Object.freeze({ ...body, findingId: digest(body) });
}

export function classifyCheckFailure(check) {
  if (!check || typeof check !== 'object') return 'unknown';
  if (check.conclusion === 'success' || check.status === 'passed') return 'passed';
  if (['failure', 'timed_out', 'cancelled', 'action_required'].includes(check.conclusion)) return 'failed';
  if (check.status === 'in_progress' || check.status === 'queued' || check.status === 'pending') return 'pending';
  return 'unknown';
}

export function changedFileOverlap(leftFiles, rightFiles) {
  const left = new Set((Array.isArray(leftFiles) ? leftFiles : []).filter(path => typeof path === 'string'));
  const right = new Set((Array.isArray(rightFiles) ? rightFiles : []).filter(path => typeof path === 'string'));
  const overlap = [...left].filter(path => right.has(path)).sort();
  return Object.freeze({
    overlap,
    overlapCount: overlap.length,
    obsolete: false,
    reason: 'FILE_OVERLAP_IS_NOT_OBSOLESCENCE'
  });
}

export function analyzeRepositoryProjection(projection, { changedFilesByPull = {} } = {}) {
  if (!projection || projection.schema !== REPOSITORY_PROJECTION_SCHEMA) {
    throw new Error('REPOSITORY_ANALYSIS_PROJECTION_INVALID');
  }
  const findings = [];
  const openPulls = Object.values(projection.pullRequests ?? {}).filter(item => item.state === 'open');
  const defaultBranch = projection.defaultBranch ?? 'main';
  const mainSha = projection.mainRevision;

  if (projection.needsReconciliation === true) {
    return Object.freeze({
      schema: 'nyaninja/repository-analysis/v1',
      repository: projection.repository,
      projectionDigest: projection.projectionDigest ?? null,
      findings: Object.freeze([]),
      findingCount: 0,
      reconciliationRequired: true
    });
  }

  if (mainSha && projection.checks[mainSha] && classifyCheckFailure(projection.checks[mainSha]) === 'failed') {
    findings.push(finding('main_check_failed', {
      repository: projection.repository,
      revision: mainSha,
      conclusion: projection.checks[mainSha].conclusion,
      problem: 'Default branch checks failed at ' + mainSha,
      actionable: true
    }));
  }

  for (const pull of openPulls) {
    if (pull.headSha && projection.checks[pull.headSha] &&
        classifyCheckFailure(projection.checks[pull.headSha]) === 'failed') {
      findings.push(finding('pull_request_check_failed', {
        repository: projection.repository,
        revision: pull.headSha,
        pullNumber: pull.number,
        conclusion: projection.checks[pull.headSha].conclusion,
        problem: 'Pull request #' + pull.number + ' checks failed at ' + pull.headSha,
        actionable: true
      }));
    }
    if (mainSha && pull.baseSha && pull.baseSha !== mainSha && pull.baseRef === defaultBranch) {
      findings.push(finding('pull_request_base_diverged', {
        repository: projection.repository,
        revision: pull.headSha,
        pullNumber: pull.number,
        baseSha: pull.baseSha,
        mainRevision: mainSha,
        problem: 'Pull request #' + pull.number + ' base is not the current default-branch revision',
        actionable: false
      }));
    }
  }

  for (let i = 0; i < openPulls.length; i++) {
    for (let j = i + 1; j < openPulls.length; j++) {
      const left = openPulls[i];
      const right = openPulls[j];
      const overlap = changedFileOverlap(
        changedFilesByPull[left.number] ?? [],
        changedFilesByPull[right.number] ?? []
      );
      if (overlap.overlapCount > 0) {
        findings.push(finding('overlapping_pull_requests', {
          repository: projection.repository,
          pullNumbers: [left.number, right.number].sort((a, b) => a - b),
          overlap: overlap.overlap,
          problem: 'Open pull requests #' + left.number + ' and #' + right.number + ' touch overlapping files',
          actionable: false,
          obsolete: false
        }));
      }
    }
  }

  const liveBranches = Object.entries(projection.branches ?? {})
    .filter(([, branch]) => branch && branch.deleted !== true && branch.sha);
  for (const [name, branch] of liveBranches) {
    if (name === defaultBranch || name.startsWith('nyaninja/')) continue;
    if (mainSha && branch.sha !== mainSha && branch.beforeSha && branch.beforeSha !== mainSha) {
      findings.push(finding('divergent_branch', {
        repository: projection.repository,
        branch: name,
        revision: branch.sha,
        mainRevision: mainSha,
        problem: 'Branch ' + name + ' is not at the current default-branch revision',
        actionable: false,
        obsolete: false
      }));
    }
  }

  return Object.freeze({
    schema: 'nyaninja/repository-analysis/v1',
    repository: projection.repository,
    projectionDigest: projection.projectionDigest ?? null,
    findings: Object.freeze(findings),
    findingCount: findings.length
  });
}

export function coalesceFindings(findings) {
  const groups = new Map();
  for (const item of Array.isArray(findings) ? findings : []) {
    const key = [item.kind, item.repository, item.revision ?? '', item.pullNumber ?? '', (item.pullNumbers ?? []).join(',')].join('|');
    if (!groups.has(key)) groups.set(key, item);
  }
  return Object.freeze([...groups.values()]);
}

export function findingStillPresent(finding, projection) {
  if (!finding || !projection) return false;
  if (finding.kind === 'main_check_failed') {
    return projection.mainRevision === finding.revision &&
      classifyCheckFailure(projection.checks[finding.revision]) === 'failed';
  }
  if (finding.kind === 'pull_request_check_failed') {
    const pull = projection.pullRequests[String(finding.pullNumber)];
    return pull?.state === 'open' && pull.headSha === finding.revision &&
      classifyCheckFailure(projection.checks[finding.revision]) === 'failed';
  }
  return true;
}
