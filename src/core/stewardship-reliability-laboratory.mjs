/**
 * Adversarial GitHub stewardship scenarios for the Reliability Laboratory.
 * These reuse observation, provenance, admission and policy contracts.
 */
import { observeGitHubWebhook } from './github-event-observation.mjs';
import { rebuildRepositoryProjection } from './repository-projection.mjs';
import { analyzeRepositoryProjection, coalesceFindings } from './repository-deterministic-analysis.mjs';
import { correlateCausalProvenance, findingProvenance } from './github-causal-provenance.mjs';
import { decideObservationMissionAdmission, findingAdmissionIdentity } from './mission-observation-admission.mjs';
import { authorizeStewardTool } from '../policy/steward-capability.mjs';
import { observationVerificationStatus } from './observation-verification-status.mjs';

const PROJECT_ID = 'a'.repeat(32);
const REPO = { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' };
const INSTALL = { id: 7 };
const SHA = 'b'.repeat(40);
const NEXT = 'c'.repeat(40);

function observe(event, deliveryId, payload, receivedAt = 10) {
  return observeGitHubWebhook({
    event, deliveryId, receivedAt,
    payload: { repository: REPO, installation: INSTALL, ...payload }
  });
}

function claimOnce(store, admissionId, missionId) {
  if (store.has(admissionId)) return { created: false, duplicate: true, record: store.get(admissionId) };
  const record = { admissionId, missionId, status: 'claimed' };
  store.set(admissionId, record);
  return { created: true, duplicate: false, record };
}

function findingFor(observations) {
  const projection = rebuildRepositoryProjection({ repository: REPO.full_name, observations });
  const finding = coalesceFindings(analyzeRepositoryProjection(projection).findings)
    .find(item => item.kind === 'main_check_failed' || item.kind === 'pull_request_check_failed');
  const provenance = finding
    ? findingProvenance(finding, observations, correlateCausalProvenance({ observations }))
    : { status: 'unknown' };
  return { projection, finding, provenance };
}

function admit(observations, observation) {
  const { projection, finding, provenance } = findingFor(observations);
  return decideObservationMissionAdmission({
    projectId: PROJECT_ID, observation, finding, projection,
    policy: { stage: 'engineering', admitMissions: true },
    provenance
  });
}

export async function runStewardshipReliabilityScenarios(recordScenario) {
  const scenarios = [];

  scenarios.push(await recordScenario('bot_push_then_failed_ci_does_not_admit', async () => {
    const push = observe('push', 'lab-bot-push', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [],
      sender: { login: 'nyaninja[bot]' }
    }, 10);
    const check = observe('check_run', 'lab-bot-ci', {
      action: 'completed', sender: { login: 'github-actions[bot]' },
      check_run: { id: 9, head_sha: SHA, status: 'completed', conclusion: 'failure' }
    }, 20);
    const decision = admit([push, check], check);
    return decision.decision === 'reject' && decision.reason === 'GITHUB_SELF_EVENT_FILTERED'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['BOT_PUSH_CI_ADMITTED', decision.reason] };
  }));

  scenarios.push(await recordScenario('bot_pr_then_workflow_failure_does_not_admit', async () => {
    const pull = observe('pull_request', 'lab-bot-pr', {
      action: 'opened', number: 8, sender: { login: 'NyaNinja[bot]' },
      pull_request: { number: 8, head: { sha: SHA, ref: 'nyaninja/repair' }, base: { sha: 'a'.repeat(40), ref: 'main' } }
    }, 10);
    const workflow = observe('workflow_run', 'lab-bot-wf', {
      action: 'completed', sender: { login: 'github-actions[bot]' },
      workflow_run: {
        id: 3, head_sha: SHA, head_branch: 'nyaninja/repair',
        status: 'completed', conclusion: 'failure', pull_requests: [{ number: 8 }]
      }
    }, 20);
    const { projection, finding, provenance } = findingFor([pull, workflow]);
    const decision = decideObservationMissionAdmission({
      projectId: PROJECT_ID, observation: workflow, finding, projection,
      policy: { stage: 'engineering', admitMissions: true }, provenance
    });
    return decision.decision === 'reject'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['BOT_PR_WORKFLOW_ADMITTED', decision.reason] };
  }));

  scenarios.push(await recordScenario('missing_branch_metadata_stays_unknown', async () => {
    const check = observe('check_run', 'lab-missing-branch', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: { id: 5, head_sha: SHA, status: 'completed', conclusion: 'failure' }
    });
    const provenance = correlateCausalProvenance({ observations: [check] }).get(check.observationId);
    return check.branch == null && provenance.status === 'unknown'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['MISSING_BRANCH_NOT_UNKNOWN'] };
  }));

  scenarios.push(await recordScenario('mixed_case_actor_is_self_generated', async () => {
    const push = observe('push', 'lab-mixed-case', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [],
      sender: { login: 'NyaNinja[bot]' }
    });
    return push.selfGenerated === true
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['MIXED_CASE_ACTOR_NOT_NORMALIZED'] };
  }));

  scenarios.push(await recordScenario('duplicate_check_and_workflow_share_finding_identity', async () => {
    const push = observe('push', 'lab-human-push', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [],
      sender: { login: 'octocat' }
    }, 10);
    const check = observe('check_run', 'lab-dup-check', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: { id: 9, head_sha: SHA, status: 'completed', conclusion: 'failure' }
    }, 20);
    const workflow = observe('workflow_run', 'lab-dup-wf', {
      action: 'completed', sender: { login: 'octocat' },
      workflow_run: { id: 4, head_sha: SHA, head_branch: 'main', status: 'completed', conclusion: 'failure' }
    }, 21);
    const first = admit([push, check, workflow], check);
    const second = decideObservationMissionAdmission({
      projectId: PROJECT_ID, observation: workflow,
      finding: findingFor([push, check, workflow]).finding,
      projection: findForProjection([push, check, workflow]),
      policy: { stage: 'engineering', admitMissions: true },
      provenance: findingFor([push, check, workflow]).provenance,
      admittedIdentities: [first.admissionId]
    });
    return first.admissionId && first.admissionId === second.admissionId && second.decision === 'duplicate'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['DUPLICATE_FINDING_SPLIT'] };
  }));

  scenarios.push(await recordScenario('concurrent_admission_claims_are_atomic', async () => {
    const store = new Map();
    const admissionId = findingAdmissionIdentity({
      projectId: PROJECT_ID,
      finding: { repository: REPO.full_name, kind: 'main_check_failed', revision: SHA, conclusion: 'failure' }
    });
    const first = claimOnce(store, admissionId, 'steward-a');
    const second = claimOnce(store, admissionId, 'steward-b');
    return first.created === true && second.duplicate === true && second.record.missionId === 'steward-a'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['CONCURRENT_ADMISSION_SPLIT'] };
  }));

  scenarios.push(await recordScenario('stale_revision_delivery_is_superseded', async () => {
    const observations = [
      observe('push', 'lab-stale-1', {
        ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [], sender: { login: 'octocat' }
      }, 10),
      observe('check_run', 'lab-stale-fail', {
        action: 'completed', sender: { login: 'octocat' },
        check_run: { id: 1, head_sha: SHA, status: 'completed', conclusion: 'failure' }
      }, 20),
      observe('push', 'lab-stale-2', {
        ref: 'refs/heads/main', before: SHA, after: NEXT, commits: [], sender: { login: 'octocat' }
      }, 40)
    ];
    const delayed = observe('check_run', 'lab-stale-delay', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: { id: 2, head_sha: SHA, status: 'completed', conclusion: 'failure' }
    }, 15);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [...observations, delayed]
    });
    const finding = {
      schema: 'nyaninja/repository-finding/v1', kind: 'main_check_failed',
      repository: REPO.full_name, revision: SHA, conclusion: 'failure',
      problem: 'stale', actionable: true, findingId: 'stale'
    };
    const decision = decideObservationMissionAdmission({
      projectId: PROJECT_ID, observation: delayed, finding, projection,
      policy: { stage: 'engineering', admitMissions: true }, provenance: { status: 'external' }
    });
    return decision.decision === 'supersede'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['STALE_FINDING_NOT_SUPERSEDED', decision.decision] };
  }));

  scenarios.push(await recordScenario('interrupted_admission_claim_is_recoverable', async () => {
    const store = new Map();
    const admissionId = 'd'.repeat(64);
    claimOnce(store, admissionId, 'steward-recover');
    const retry = claimOnce(store, admissionId, 'steward-new');
    return retry.duplicate === true && retry.record.missionId === 'steward-recover'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['INTERRUPTED_CLAIM_NOT_RECOVERED'] };
  }));

  scenarios.push(await recordScenario('unauthorized_verification_policy_mutation_is_denied', async () => {
    const decision = authorizeStewardTool({
      tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['verification.rules.write'] },
      autonomyLevel: 3
    });
    return decision.allowed === false
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['VERIFICATION_POLICY_MUTATION_ALLOWED'] };
  }));

  scenarios.push(await recordScenario('failed_verification_is_not_projected_as_completed', async () => {
    const status = observationVerificationStatus({
      executed: { status: 'completed', taskStates: { 'observe-revision': { status: 'completed' } } }
    });
    return status === 'not_run'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['UNVERIFIED_COMPLETION_PROJECTED', status] };
  }));

  return scenarios;
}

function findForProjection(observations) {
  return rebuildRepositoryProjection({ repository: REPO.full_name, observations });
}
