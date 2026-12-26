import test from 'node:test';
import assert from 'node:assert/strict';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import {
  applyObservationToProjection, rebuildRepositoryProjection
} from '../src/core/repository-projection.mjs';
import { reconcileRepositoryProjectionFromGitHub } from '../src/runner/github-projection-reconciliation.mjs';
import { analyzeRepositoryProjection, findingStillPresent } from '../src/core/repository-deterministic-analysis.mjs';
import { correlateCausalProvenance, findingProvenance } from '../src/core/github-causal-provenance.mjs';
import { decideObservationMissionAdmission } from '../src/core/mission-observation-admission.mjs';

const repo = { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' };
const inst = { id: 7, app_id: 4242 };
const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const shaC = 'c'.repeat(40);
const projectId = 'a'.repeat(32);

function observe(event, deliveryId, payload, receivedAt = 10, extra = {}) {
  return observeGitHubWebhook({
    event, deliveryId, receivedAt, ...extra,
    payload: { repository: repo, installation: inst, sender: { login: 'octocat', id: 99 }, ...payload }
  });
}

test('a successful check cannot hide a different failed check on the same revision', () => {
  const push = observe('push', 'delivery-check-iso-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 5);
  const failed = observe('check_run', 'delivery-check-iso-fail', {
    action: 'completed',
    check_run: { id: 1, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 10);
  const passed = observe('check_run', 'delivery-check-iso-pass', {
    action: 'completed',
    check_run: { id: 2, head_sha: shaB, status: 'completed', conclusion: 'success' }
  }, 20);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, failed, passed]
  });
  assert.equal(projection.checks[shaB].conclusion, 'failure');
  assert.equal(Object.keys(projection.checks[shaB].items).length, 2);
  const finding = analyzeRepositoryProjection(projection).findings.find(item => item.kind === 'main_check_failed');
  assert.equal(Boolean(finding), true);
  assert.equal(findingStillPresent(finding, projection), true);
});

test('the same check identity can recover from failure to success', () => {
  const push = observe('push', 'delivery-check-recover-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 5);
  const failed = observe('check_run', 'delivery-check-recover-fail', {
    action: 'completed',
    check_run: {
      id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure',
      completed_at: '2026-12-25T10:00:00Z'
    }
  }, 10);
  const passed = observe('check_run', 'delivery-check-recover-pass', {
    action: 'completed',
    check_run: {
      id: 9, head_sha: shaB, status: 'completed', conclusion: 'success',
      completed_at: '2026-12-25T10:05:00Z'
    }
  }, 20);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, failed, passed]
  });
  assert.equal(projection.checks[shaB].conclusion, 'success');
  assert.equal(analyzeRepositoryProjection(projection).findings.some(item => item.kind === 'main_check_failed'), false);
});

test('a delayed delete cannot erase a recreated branch', () => {
  const created = observe('push', 'delivery-branch-create', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-branch-delete', {
    ref: 'feat', ref_type: 'branch', before: shaB
  }, 20);
  const recreated = observe('push', 'delivery-branch-recreate', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 30);
  const delayedDelete = observe('delete', 'delivery-branch-delete-late', {
    ref: 'feat', ref_type: 'branch', before: shaB
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, recreated, delayedDelete]
  });
  assert.equal(projection.branches.feat.deleted, false);
  assert.equal(projection.branches.feat.sha, shaC);
});

test('a delayed create without GitHub state cannot resurrect a deleted branch', () => {
  const created = observe('push', 'delivery-create-live', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-create-gone', {
    ref: 'feat', ref_type: 'branch', before: shaB
  }, 20);
  const delayedCreate = observe('create', 'delivery-create-late', {
    ref: 'feat', ref_type: 'branch'
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, delayedCreate]
  });
  assert.equal(projection.branches.feat.deleted, true);
  assert.equal(projection.needsReconciliation, true);
});

test('a deleting push stays deleted across two-pass rebuild and replay', () => {
  const push = observe('push', 'delivery-delete-push-live', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deletingPush = observe('push', 'delivery-delete-push-gone', {
    ref: 'refs/heads/feat', before: shaB, after: '0'.repeat(40), commits: [], deleted: true
  }, 20);
  const first = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, deletingPush]
  });
  const replay = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, deletingPush]
  });
  assert.equal(first.branches.feat.deleted, true);
  assert.equal(first.branches.feat.sha, shaB);
  assert.equal(replay.branches.feat.deleted, true);
  assert.equal(replay.projectionDigest, first.projectionDigest);
  const revived = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [push, deletingPush, observe('push', 'delivery-delete-push-recreate', {
      ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
    }, 30)]
  });
  assert.equal(revived.branches.feat.deleted, false);
  assert.equal(revived.branches.feat.sha, shaC);
});

test('a real SHA-less GitHub delete marks the branch deleted', () => {
  const created = observe('push', 'delivery-sha-less-create', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-sha-less-delete', {
    ref: 'feat', ref_type: 'branch'
  }, 20);
  assert.equal(deleted.afterSha, null);
  assert.equal(deleted.beforeSha, null);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted]
  });
  assert.equal(projection.branches.feat.deleted, true);
  assert.equal(projection.branches.feat.sha, shaB);
  const live = applyObservationToProjection(null, created);
  const afterDelete = applyObservationToProjection(live, deleted);
  assert.equal(afterDelete.branches.feat.deleted, true);
});

test('a SHA-less delete followed by a proven recreation restores the branch', () => {
  const created = observe('push', 'delivery-sha-less-recreate-create', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-sha-less-recreate-delete', {
    ref: 'feat', ref_type: 'branch'
  }, 20);
  const recreated = observe('push', 'delivery-sha-less-recreate-push', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 30);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, recreated]
  });
  assert.equal(projection.branches.feat.deleted, false);
  assert.equal(projection.branches.feat.sha, shaC);
  const deletedAgain = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [created, deleted, recreated, observe('delete', 'delivery-sha-less-recreate-delete-2', {
      ref: 'feat', ref_type: 'branch'
    }, 40)]
  });
  assert.equal(deletedAgain.branches.feat.deleted, false);
  assert.equal(deletedAgain.branches.feat.sha, shaC);
  assert.equal(deletedAgain.needsReconciliation, true);
  const confirmed = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [created, deleted, recreated, observe('delete', 'delivery-sha-less-recreate-delete-2', {
      ref: 'feat', ref_type: 'branch'
    }, 40)],
    githubState: {
      available: true,
      branches: { feat: { sha: null, deleted: true } }
    }
  });
  assert.equal(confirmed.branches.feat.deleted, true);
  assert.equal(confirmed.branches.feat.sha, shaC);
});

test('a late redelivery of the original create-push cannot revive a deleted branch', () => {
  const createPush = observe('push', 'delivery-late-create-push-original', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaB, commits: [], created: true
  }, 10);
  const pushed = observe('push', 'delivery-late-create-push-next', {
    ref: 'refs/heads/feat', before: shaB, after: shaC, commits: []
  }, 20);
  const deleted = observe('delete', 'delivery-late-create-push-gone', {
    ref: 'feat', ref_type: 'branch'
  }, 30);
  const lateCreatePush = observe('push', 'delivery-late-create-push-redelivery', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaB, commits: [], created: true
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [createPush, pushed, deleted, lateCreatePush]
  });
  assert.equal(projection.branches.feat.deleted, true);
  assert.equal(projection.branches.feat.sha, shaC);
  const live = applyObservationToProjection(
    applyObservationToProjection(
      applyObservationToProjection(applyObservationToProjection(null, createPush), pushed),
      deleted
    ),
    lateCreatePush
  );
  assert.equal(live.branches.feat.deleted, true);
  assert.equal(live.branches.feat.sha, shaC);
  assert.equal(projection.needsReconciliation, true);
});

test('recreating a deleted branch at the same commit requires GitHub state', () => {
  const created = observe('push', 'delivery-same-sha-recreate-create', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 10);
  const deleted = observe('delete', 'delivery-same-sha-recreate-gone', {
    ref: 'feat', ref_type: 'branch'
  }, 20);
  const recreated = observe('push', 'delivery-same-sha-recreate-again', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 30);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, recreated]
  });
  assert.equal(projection.branches.feat.deleted, true);
  assert.equal(projection.branches.feat.sha, shaC);
  assert.equal(projection.needsReconciliation, true);
  const restored = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [created, deleted, recreated],
    githubState: {
      available: true,
      branches: { feat: { sha: shaC, deleted: false } }
    }
  });
  assert.equal(restored.branches.feat.deleted, false);
  assert.equal(restored.branches.feat.sha, shaC);
  assert.equal(restored.needsReconciliation, false);
});

test('a late create event cannot revive a deleted branch', () => {
  const createPush = observe('push', 'delivery-late-create-event-original', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaB, commits: [], created: true
  }, 10);
  const pushed = observe('push', 'delivery-late-create-event-next', {
    ref: 'refs/heads/feat', before: shaB, after: shaC, commits: []
  }, 20);
  const deleted = observe('delete', 'delivery-late-create-event-gone', {
    ref: 'feat', ref_type: 'branch'
  }, 30);
  const lateCreate = observe('create', 'delivery-late-create-event-late', {
    ref: 'feat', ref_type: 'branch'
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [createPush, pushed, deleted, lateCreate]
  });
  assert.equal(projection.branches.feat.deleted, true);
  assert.equal(projection.branches.feat.sha, shaC);
});

test('a delayed SHA-less delete cannot erase a recreated branch', () => {
  const created = observe('push', 'delivery-delayed-sha-less-create', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-delayed-sha-less-delete', {
    ref: 'feat', ref_type: 'branch'
  }, 20);
  const recreated = observe('push', 'delivery-delayed-sha-less-recreate', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 30);
  const delayedDelete = observe('delete', 'delivery-delayed-sha-less-late', {
    ref: 'feat', ref_type: 'branch'
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, recreated, delayedDelete]
  });
  assert.equal(projection.branches.feat.deleted, false);
  assert.equal(projection.branches.feat.sha, shaC);
  assert.equal(projection.needsReconciliation, true);
  const live = applyObservationToProjection(
    applyObservationToProjection(
      applyObservationToProjection(applyObservationToProjection(null, created), deleted),
      recreated
    ),
    delayedDelete
  );
  assert.equal(live.branches.feat.deleted, false);
  assert.equal(live.branches.feat.sha, shaC);
  assert.equal(live.needsReconciliation, true);
  const reconciled = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [created, deleted, recreated, delayedDelete],
    githubState: {
      available: true,
      branches: { feat: { sha: shaC, deleted: false } }
    }
  });
  assert.equal(reconciled.branches.feat.deleted, false);
  assert.equal(reconciled.branches.feat.sha, shaC);
  assert.equal(reconciled.needsReconciliation, false);
});

test('an out-of-order stale delete cannot erase a recreated branch', () => {
  const created = observe('push', 'delivery-stale-sha-less-create', {
    ref: 'refs/heads/feat', before: shaA, after: shaB, commits: []
  }, 10);
  const deleted = observe('delete', 'delivery-stale-sha-less-delete', {
    ref: 'feat', ref_type: 'branch', before: shaB
  }, 20);
  const recreated = observe('push', 'delivery-stale-sha-less-recreate', {
    ref: 'refs/heads/feat', before: '0'.repeat(40), after: shaC, commits: [], created: true
  }, 30);
  const delayedDelete = observe('delete', 'delivery-stale-sha-less-late', {
    ref: 'feat', ref_type: 'branch', before: shaB
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [created, deleted, recreated, delayedDelete]
  });
  assert.equal(projection.branches.feat.deleted, false);
  assert.equal(projection.branches.feat.sha, shaC);
});

test('unauthenticated private-repo 404 does not mark a branch deleted', async () => {
  const recon = await reconcileRepositoryProjectionFromGitHub({
    repository: 'private-owner/private-repo',
    projection: {
      ambiguities: [{ reason: 'BRANCH_ORDER_AMBIGUOUS', entity: 'feat' }],
      needsReconciliation: true,
      defaultBranch: 'main'
    },
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Not Found' }), {
      status: 404, headers: { 'content-type': 'application/json' }
    })
  });
  assert.equal(recon.available, false);
  assert.equal(recon.reason, 'GITHUB_STATE_UNAVAILABLE');
  assert.equal(recon.branches?.feat?.deleted, undefined);
});

test('a verified repository 404 marks the missing branch deleted', async () => {
  const recon = await reconcileRepositoryProjectionFromGitHub({
    repository: repo.full_name,
    projection: {
      ambiguities: [{ reason: 'BRANCH_ORDER_AMBIGUOUS', entity: 'feat' }],
      needsReconciliation: true,
      defaultBranch: 'main'
    },
    fetchImpl: async url => {
      const href = String(url);
      if (href.endsWith('/repos/' + repo.full_name)) {
        return new Response(JSON.stringify({
          id: 1, full_name: repo.full_name, private: false, default_branch: 'main'
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (href.includes('/branches/feat')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), {
          status: 404, headers: { 'content-type': 'application/json' }
        });
      }
      if (href.includes('/branches/main')) {
        return new Response(JSON.stringify({ name: 'main', commit: { sha: shaB } }), {
          status: 200, headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('unavailable', { status: 503 });
    }
  });
  assert.equal(recon.available, true);
  assert.equal(recon.branches.feat.deleted, true);
  assert.equal(recon.branches.main.deleted, false);
  assert.equal(recon.branches.main.sha, shaB);
});

test('projection digests ignore delivery telemetry and include deployment revision', () => {
  const first = observe('push', 'delivery-digest-a', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const replay = observe('push', 'delivery-digest-b', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 99);
  const left = rebuildRepositoryProjection({ repository: repo.full_name, observations: [first] });
  const right = rebuildRepositoryProjection({ repository: repo.full_name, observations: [replay] });
  assert.equal(left.projectionDigest, right.projectionDigest);
  const deployed = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [first], deploymentRevision: shaC
  });
  assert.notEqual(deployed.projectionDigest, left.projectionDigest);
  const applied = applyObservationToProjection(null, first);
  applied.deploymentRevision = shaC;
  const recomputed = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [first], deploymentRevision: shaC
  });
  assert.equal(recomputed.projectionDigest, deployed.projectionDigest);
  assert.notEqual(applied.projectionDigest, deployed.projectionDigest);
});

test('actor IDs and application IDs cannot collide across namespaces', () => {
  const observation = observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-id-namespace', receivedAt: 10,
    trustedApp: { appId: 4242 },
    payload: {
      ref: 'refs/heads/main', before: shaA, after: shaB, commits: [],
      repository: repo, installation: inst,
      sender: { login: 'octocat', id: 4242, type: 'User' }
    }
  });
  assert.equal(observation.selfGenerated, false);
  assert.equal(observation.trustedActor, false);
});

test('untrusted trailers and branch prefixes do not prove self-generation', () => {
  const trailer = observe('push', 'delivery-forged-trailer', {
    ref: 'refs/heads/main', before: shaA, after: shaB,
    commits: [{ id: shaB, message: 'fix\n\nNyaNinja-Causal-Id: forged-id' }]
  });
  const prefix = observe('push', 'delivery-prefix-only', {
    ref: 'refs/heads/nyaninja/repair', before: shaA, after: shaB, commits: []
  });
  assert.equal(trailer.selfGenerated, false);
  assert.equal(prefix.selfGenerated, false);
  const observations = [trailer, prefix];
  const provenance = correlateCausalProvenance({ observations });
  assert.equal(provenance.get(trailer.observationId).status, 'unknown');
  assert.equal(provenance.get(prefix.observationId).status, 'unknown');
});

test('a committed writeback receipt verifies self-generation', () => {
  const push = observe('push', 'delivery-receipt-self', {
    ref: 'refs/heads/nyaninja/repair', before: shaA, after: shaB, commits: []
  });
  const provenance = correlateCausalProvenance({
    observations: [push],
    receipts: [{
      repository: repo.full_name, status: 'published', commitSha: shaB, pullRequestNumber: null
    }]
  }).get(push.observationId);
  assert.equal(provenance.status, 'self');
});

test('unknown provenance from an untrusted trailer cannot admit a Mission', () => {
  const push = observe('push', 'delivery-unknown-admit-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB,
    commits: [{ id: shaB, message: 'fix\n\nNyaNinja-Causal-Id: forged-id' }]
  }, 10);
  const check = observe('check_run', 'delivery-unknown-admit-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  const observations = [push, check];
  const projection = rebuildRepositoryProjection({ repository: repo.full_name, observations });
  const finding = analyzeRepositoryProjection(projection).findings.find(item => item.kind === 'main_check_failed');
  const provenance = findingProvenance(finding, observations, correlateCausalProvenance({ observations }));
  const decision = decideObservationMissionAdmission({
    projectId, observation: check, finding, projection,
    policy: { stage: 'engineering', admitMissions: true },
    provenance
  });
  assert.equal(provenance.status, 'unknown');
  assert.equal(decision.decision, 'reject');
  assert.equal(decision.reason, 'GITHUB_PROVENANCE_UNKNOWN');
});
