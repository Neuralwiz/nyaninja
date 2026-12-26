/**
 * Correlate GitHub observations into causal provenance.
 * Unresolved or contradictory provenance stays unknown and cannot admit work.
 */
import { normalizeGitHubActor } from './github-event-observation.mjs';

export const GITHUB_CAUSAL_PROVENANCE_SCHEMA = 'nyaninja/github-causal-provenance/v1';

const ORIGIN_EVENTS = new Set(['push', 'pull_request', 'create']);
const DERIVED_EVENTS = new Set(['check_run', 'check_suite', 'workflow_run']);

function receiptMatches(observation, receipt) {
  if (!receipt || receipt.repository !== observation.repository) return false;
  if (receipt.status && receipt.status !== 'published') return false;
  if (observation.afterSha && receipt.commitSha && observation.afterSha === receipt.commitSha) return true;
  if (observation.pullNumber && receipt.pullRequestNumber === observation.pullNumber &&
      (!receipt.commitSha || !observation.afterSha || receipt.commitSha === observation.afterSha)) {
    return true;
  }
  if (Array.isArray(observation.pullNumbers) && receipt.pullRequestNumber &&
      observation.pullNumbers.includes(receipt.pullRequestNumber) &&
      (!receipt.commitSha || !observation.afterSha || receipt.commitSha === observation.afterSha)) {
    return true;
  }
  return false;
}

function untrustedSelfHint(observation) {
  return observation?.writebackBranch === true ||
    (typeof observation?.causalTrailer === 'string' && observation.causalTrailer) ||
    (typeof observation?.causalId === 'string' && observation.causalId);
}

function localStatus(observation, receipts) {
  if (!observation) return 'unknown';
  if ((Array.isArray(receipts) ? receipts : []).some(receipt => receiptMatches(observation, receipt))) {
    return 'self';
  }
  if (observation.trustedActor === true || observation.selfGenerated === true) return 'self';
  if (untrustedSelfHint(observation)) return 'unknown';
  if (ORIGIN_EVENTS.has(observation.event) && observation.senderNormalized) return 'external';
  if (ORIGIN_EVENTS.has(observation.event) && observation.sender) return 'external';
  return 'unknown';
}

function correlatedOrigins(observation, observations) {
  return observations.filter(candidate => {
    if (candidate.observationId === observation.observationId) return false;
    if (candidate.repository !== observation.repository) return false;
    if (!ORIGIN_EVENTS.has(candidate.event)) return false;
    if (observation.afterSha && candidate.afterSha === observation.afterSha) return true;
    if (observation.pullNumber && candidate.pullNumber === observation.pullNumber &&
        observation.afterSha && candidate.afterSha === observation.afterSha) {
      return true;
    }
    return false;
  });
}

function combine(statuses) {
  const unique = [...new Set(statuses.filter(Boolean))];
  if (unique.includes('self') && unique.includes('external')) return 'unknown';
  if (unique.includes('self')) return 'self';
  if (unique.length === 1 && unique[0] === 'external') return 'external';
  if (unique.includes('external') && !unique.includes('unknown')) return 'external';
  return 'unknown';
}

export function resolveObservationProvenance(observation, {
  observations = [], receipts = []
} = {}) {
  const local = localStatus(observation, receipts);
  const origins = DERIVED_EVENTS.has(observation.event)
    ? correlatedOrigins(observation, observations)
    : [];
  const inherited = origins.map(origin => localStatus(origin, receipts));
  const status = DERIVED_EVENTS.has(observation.event)
    ? combine([local === 'self' ? 'self' : null, ...inherited, origins.length ? null : (local === 'self' ? 'self' : 'unknown')])
    : local;
  const resolved = status === 'unknown' && local === 'self' ? 'self' : status;
  return Object.freeze({
    schema: GITHUB_CAUSAL_PROVENANCE_SCHEMA,
    observationId: observation.observationId,
    status: resolved,
    selfGenerated: resolved === 'self',
    unknown: resolved === 'unknown',
    originObservationIds: Object.freeze(origins.map(item => item.observationId)),
    actor: observation.senderNormalized ?? normalizeGitHubActor(observation.sender)
  });
}

export function correlateCausalProvenance({ observations = [], receipts = [] } = {}) {
  const rows = Array.isArray(observations) ? observations : [];
  const byId = new Map();
  for (const observation of rows) {
    byId.set(observation.observationId, resolveObservationProvenance(observation, {
      observations: rows, receipts
    }));
  }
  return byId;
}

export function findingProvenance(finding, observations, provenanceById) {
  const related = (Array.isArray(observations) ? observations : []).filter(observation => {
    if (observation.repository !== finding.repository) return false;
    if (finding.revision && observation.afterSha === finding.revision) return true;
    if (finding.pullNumber && observation.pullNumber === finding.pullNumber &&
        finding.revision && observation.afterSha === finding.revision) {
      return true;
    }
    return false;
  });
  const statuses = related.map(observation => provenanceById.get(observation.observationId)?.status ?? 'unknown');
  const hasSelf = statuses.includes('self');
  const hasExternal = statuses.includes('external');
  const status = hasSelf && hasExternal ? 'unknown' : hasSelf ? 'self' : hasExternal ? 'external' : 'unknown';
  return Object.freeze({
    schema: GITHUB_CAUSAL_PROVENANCE_SCHEMA,
    status,
    selfGenerated: status === 'self',
    unknown: status === 'unknown',
    observationIds: Object.freeze(related.map(item => item.observationId))
  });
}
