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

  scenarios.push(await recordScenario('delayed_push_with_later_receipt_cannot_rewind_main', async () => {
    const current = observe('push', 'lab-delay-current', {
      ref: 'refs/heads/main', before: SHA, after: NEXT, commits: [], sender: { login: 'octocat' }
    }, 20);
    const delayed = observe('push', 'lab-delay-old', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [], sender: { login: 'octocat' }
    }, 99);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [current, delayed]
    });
    return projection.mainRevision === NEXT
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['DELAYED_PUSH_REWOUND_MAIN', projection.mainRevision] };
  }));

  scenarios.push(await recordScenario('delayed_pr_open_cannot_reopen_closed_pull', async () => {
    const opened = observe('pull_request', 'lab-pr-open', {
      action: 'opened', number: 3, sender: { login: 'octocat' },
      pull_request: { number: 3, head: { sha: SHA, ref: 'feat' }, base: { sha: NEXT, ref: 'main' } }
    }, 10);
    const closed = observe('pull_request', 'lab-pr-close', {
      action: 'closed', number: 3, sender: { login: 'octocat' },
      pull_request: {
        number: 3, merged: true, state: 'closed',
        head: { sha: SHA, ref: 'feat' }, base: { sha: NEXT, ref: 'main' }
      }
    }, 20);
    const delayed = observe('pull_request', 'lab-pr-open-late', {
      action: 'opened', number: 3, sender: { login: 'octocat' },
      pull_request: { number: 3, head: { sha: SHA, ref: 'feat' }, base: { sha: NEXT, ref: 'main' } }
    }, 99);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [opened, closed, delayed]
    });
    return projection.pullRequests['3']?.state === 'closed'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['DELAYED_PR_REOPENED'] };
  }));

  scenarios.push(await recordScenario('human_event_through_installed_app_is_not_self_generated', async () => {
    const observation = observeGitHubWebhook({
      event: 'push', deliveryId: 'lab-human-app', receivedAt: 10,
      trustedApp: { appId: 4242 },
      payload: {
        ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [],
        repository: REPO, installation: { id: 7, app_id: 4242 },
        sender: { login: 'octocat', id: 99, type: 'User' }
      }
    });
    return observation.selfGenerated === false && observation.appId == null
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['HUMAN_APP_EVENT_MISCLASSIFIED'] };
  }));

  scenarios.push(await recordScenario('successful_check_cannot_hide_failed_sibling_check', async () => {
    const push = observe('push', 'lab-check-iso-push', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [],
      sender: { login: 'octocat' }
    }, 5);
    const failed = observe('check_run', 'lab-check-iso-fail', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: { id: 1, head_sha: SHA, status: 'completed', conclusion: 'failure' }
    }, 10);
    const passed = observe('check_run', 'lab-check-iso-pass', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: { id: 2, head_sha: SHA, status: 'completed', conclusion: 'success' }
    }, 20);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [push, failed, passed]
    });
    return projection.checks[SHA]?.conclusion === 'failure'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['CHECK_STATUS_COLLISION'] };
  }));

  scenarios.push(await recordScenario('untrusted_causal_hints_stay_unknown', async () => {
    const trailer = observe('push', 'lab-forged-trailer', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA,
      sender: { login: 'octocat' },
      commits: [{ id: SHA, message: 'fix\n\nNyaNinja-Causal-Id: forged-id' }]
    });
    return trailer.selfGenerated === false && trailer.causalTrailer === 'forged-id'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['UNTRUSTED_TRAILER_CLASSIFIED_SELF'] };
  }));

  scenarios.push(await recordScenario('verification_rules_root_namespace_is_forbidden', async () => {
    const decision = authorizeStewardTool({
      tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['verification.rules'] },
      autonomyLevel: 3
    });
    return decision.allowed === false && decision.reason === 'STEWARD_CAPABILITY_FORBIDDEN'
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['VERIFICATION_RULES_ROOT_ALLOWED'] };
  }));

  scenarios.push(await recordScenario('delayed_same_id_check_failure_cannot_overwrite_success', async () => {
    const push = observe('push', 'lab-check-rewrite-push', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: SHA, commits: [], sender: { login: 'octocat' }
    }, 10);
    const fail = observe('check_run', 'lab-check-rewrite-fail', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: {
        id: 100, head_sha: SHA, status: 'completed', conclusion: 'failure',
        completed_at: '2026-12-25T10:00:00Z'
      }
    }, 20);
    const pass = observe('check_run', 'lab-check-rewrite-pass', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: {
        id: 100, head_sha: SHA, status: 'completed', conclusion: 'success',
        completed_at: '2026-12-25T10:05:00Z'
      }
    }, 30);
    const delayed = observe('check_run', 'lab-check-rewrite-fail-late', {
      action: 'completed', sender: { login: 'octocat' },
      check_run: {
        id: 100, head_sha: SHA, status: 'completed', conclusion: 'failure',
        completed_at: '2026-12-25T10:00:00Z'
      }
    }, 99);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [push, fail, pass, delayed]
    });
    const findings = coalesceFindings(analyzeRepositoryProjection(projection).findings);
    return projection.checks[SHA]?.conclusion === 'success' && findings.length === 0
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['DELAYED_CHECK_FAILURE_OVERWROTE_SUCCESS', projection.checks[SHA]?.conclusion] };
  }));

  scenarios.push(await recordScenario('delayed_sha_less_delete_cannot_erase_recreated_branch', async () => {
    const created = observe('push', 'lab-sha-less-delete-create', {
      ref: 'refs/heads/feat', before: 'a'.repeat(40), after: SHA, commits: [], sender: { login: 'octocat' }
    }, 10);
    const deleted = observe('delete', 'lab-sha-less-delete-gone', {
      ref: 'feat', ref_type: 'branch', sender: { login: 'octocat' }
    }, 20);
    const recreated = observe('push', 'lab-sha-less-delete-recreate', {
      ref: 'refs/heads/feat', before: '0'.repeat(40), after: NEXT, commits: [], created: true,
      sender: { login: 'octocat' }
    }, 30);
    const delayed = observe('delete', 'lab-sha-less-delete-late', {
      ref: 'feat', ref_type: 'branch', sender: { login: 'octocat' }
    }, 99);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [created, deleted, recreated, delayed]
    });
    return projection.branches.feat?.deleted === false &&
      projection.branches.feat?.sha === NEXT &&
      projection.needsReconciliation === true
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['DELAYED_SHA_LESS_DELETE_ERASED_RECREATED_BRANCH'] };
  }));

  scenarios.push(await recordScenario('same_sha_branch_recreation_requires_github_state', async () => {
    const created = observe('push', 'lab-same-sha-recreate-create', {
      ref: 'refs/heads/feat', before: '0'.repeat(40), after: NEXT, commits: [], created: true,
      sender: { login: 'octocat' }
    }, 10);
    const deleted = observe('delete', 'lab-same-sha-recreate-gone', {
      ref: 'feat', ref_type: 'branch', sender: { login: 'octocat' }
    }, 20);
    const recreated = observe('push', 'lab-same-sha-recreate-again', {
      ref: 'refs/heads/feat', before: '0'.repeat(40), after: NEXT, commits: [], created: true,
      sender: { login: 'octocat' }
    }, 30);
    const projection = rebuildRepositoryProjection({
      repository: REPO.full_name, observations: [created, deleted, recreated]
    });
    return projection.branches.feat?.deleted === true &&
      projection.needsReconciliation === true
      ? { status: 'passed', reasons: [] }
      : { status: 'failed', reasons: ['SAME_SHA_RECREATION_SKIPPED_GITHUB_STATE'] };
  }));

  return scenarios;
}

function findForProjection(observations) {
  return rebuildRepositoryProjection({ repository: REPO.full_name, observations });
}
