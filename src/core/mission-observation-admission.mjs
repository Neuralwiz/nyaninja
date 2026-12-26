/**
 * Observation-derived Mission admission decision.
 * An observation may propose work. It never grants execution authority.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { GITHUB_EVENT_OBSERVATION_SCHEMA } from './github-event-observation.mjs';
import { REPOSITORY_FINDING_SCHEMA, findingStillPresent } from './repository-deterministic-analysis.mjs';
import { parseStewardshipPolicy, stewardMayAdmitMissions } from '../policy/stewardship-policy.mjs';

export const OBSERVATION_ADMISSION_SCHEMA = 'nyaninja/observation-mission-admission/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const DERIVED_EVENTS = new Set(['check_run', 'check_suite', 'workflow_run']);

export function findingAdmissionIdentity({ projectId, finding }) {
  return digest({
    projectId,
    repository: finding.repository,
    kind: finding.kind,
    revision: finding.revision ?? null,
    pullNumber: finding.pullNumber ?? null,
    pullNumbers: Array.isArray(finding.pullNumbers) ? [...finding.pullNumbers].sort((a, b) => a - b) : null,
    branch: finding.branch ?? null,
    conclusion: finding.conclusion ?? null,
    baseSha: finding.baseSha ?? null
  });
}

export function observationAdmissionIdentity({ projectId, finding }) {
  return findingAdmissionIdentity({ projectId, finding });
}

function inferredProvenanceStatus(observation, provenance) {
  if (typeof provenance?.status === 'string') return provenance.status;
  if (observation.selfGenerated === true) return 'self';
  if (DERIVED_EVENTS.has(observation.event)) return 'unknown';
  if (observation.senderNormalized || observation.sender) return 'external';
  return 'unknown';
}

export function decideObservationMissionAdmission({
  projectId,
  observation,
  finding,
  projection,
  policy,
  admittedIdentities = [],
  budgetAvailable = true,
  provenance = null
} = {}) {
  const resolved = parseStewardshipPolicy(policy);
  const reject = (reason, extra = {}) => Object.freeze({
    schema: OBSERVATION_ADMISSION_SCHEMA,
    decision: 'reject',
    reason,
    stage: resolved.stage,
    grantsExecution: false,
    ...extra
  });

  if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) return reject('PROJECT_ID_INVALID');
  if (!isRecord(observation) || observation.schema !== GITHUB_EVENT_OBSERVATION_SCHEMA) {
    return reject('OBSERVATION_IDENTITY_UNVERIFIED');
  }
  if (!isRecord(finding) || finding.schema !== REPOSITORY_FINDING_SCHEMA) return reject('FINDING_INVALID');
  if (finding.repository !== observation.repository) return reject('REPOSITORY_SCOPE_MISMATCH');
  const provenanceStatus = inferredProvenanceStatus(observation, provenance);
  if (provenanceStatus === 'self' || observation.selfGenerated === true) return reject('GITHUB_SELF_EVENT_FILTERED');
  if (finding.actionable !== true) return reject('FINDING_NOT_ACTIONABLE');
  if (!findingStillPresent(finding, projection)) {
    return Object.freeze({
      schema: OBSERVATION_ADMISSION_SCHEMA,
      decision: 'supersede',
      reason: 'OBSERVED_PROBLEM_RESOLVED',
      stage: resolved.stage,
      grantsExecution: false
    });
  }
  if (projection?.needsReconciliation === true) return reject('GITHUB_RECONCILIATION_REQUIRED');
  if (!stewardMayAdmitMissions(resolved)) return reject('STEWARDSHIP_ADMISSION_DISABLED');
  if (provenanceStatus !== 'external') return reject('GITHUB_PROVENANCE_UNKNOWN');
  if (budgetAvailable !== true) return reject('BUDGET_RESERVATION_UNAVAILABLE');

  const admissionId = findingAdmissionIdentity({ projectId, finding });
  if (admittedIdentities.includes(admissionId)) {
    return Object.freeze({
      schema: OBSERVATION_ADMISSION_SCHEMA,
      decision: 'duplicate',
      reason: 'ADMISSION_IDENTITY_EXISTS',
      admissionId,
      stage: resolved.stage,
      grantsExecution: false
    });
  }

  const goal = [
    'Investigate and repair the verified repository finding.',
    finding.problem,
    'Repository: ' + finding.repository,
    'Revision: ' + (finding.revision ?? 'unknown'),
    'Finding: ' + finding.findingId
  ].join('\n');

  return Object.freeze({
    schema: OBSERVATION_ADMISSION_SCHEMA,
    decision: 'admit',
    reason: null,
    admissionId,
    stage: resolved.stage,
    grantsExecution: false,
    mission: Object.freeze({
      projectId,
      goal,
      actor: Object.freeze({ kind: 'system', id: 'repository-steward' }),
      correlationId: admissionId,
      causationId: finding.findingId,
      idempotencyKey: 'observation-admission:' + admissionId,
      payload: Object.freeze({
        goal,
        admission: Object.freeze({
          schema: OBSERVATION_ADMISSION_SCHEMA,
          admissionId,
          observationId: observation.observationId,
          findingId: finding.findingId,
          repository: finding.repository,
          revision: finding.revision ?? null,
          pullNumber: finding.pullNumber ?? null,
          riskClass: 'R1',
          verificationRequired: true,
          mutationAuthorized: false
        })
      })
    })
  });
}
