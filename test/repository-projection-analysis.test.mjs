import test from 'node:test';
import assert from 'node:assert/strict';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import {
  applyObservationToProjection, rebuildRepositoryProjection, invalidateProjectionAssumptions
} from '../src/core/repository-projection.mjs';
import {
  analyzeRepositoryProjection, changedFileOverlap, findingStillPresent
} from '../src/core/repository-deterministic-analysis.mjs';

function observation(event, deliveryId, receivedAt, extra) {
  return observeGitHubWebhook({
    event, deliveryId, receivedAt,
    payload: {
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 },
      sender: { login: 'octocat' },
      ...extra
    }
  });
}

test('projection rebuilds from out-of-order events using Git ancestry, not receipt time', () => {
  const later = observation('push', 'delivery-later', 30, {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'c'.repeat(40), commits: []
  });
  const earlier = observation('push', 'delivery-earlier', 10, {
    ref: 'refs/heads/main', before: '0'.repeat(40), after: 'a'.repeat(40), commits: []
  });
  const projection = rebuildRepositoryProjection({
    repository: 'Neuralwiz/nyaninja',
    observations: [later, earlier]
  });
  assert.equal(projection.mainRevision, 'c'.repeat(40));
});

test('failed default-branch checks become actionable findings; overlap is not obsolescence', () => {
  const push = observation('push', 'delivery-main', 10, {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), commits: []
  });
  const check = observation('check_run', 'delivery-check', 20, {
    action: 'completed',
    check_run: { id: 5, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'failure' }
  });
  const pr1 = observation('pull_request', 'delivery-pr1', 21, {
    action: 'opened',
    number: 1,
    pull_request: { number: 1, head: { sha: 'd'.repeat(40), ref: 'feat-a' }, base: { sha: 'b'.repeat(40), ref: 'main' } }
  });
  const pr2 = observation('pull_request', 'delivery-pr2', 22, {
    action: 'opened',
    number: 2,
    pull_request: { number: 2, head: { sha: 'e'.repeat(40), ref: 'feat-b' }, base: { sha: 'b'.repeat(40), ref: 'main' } }
  });
  const projection = rebuildRepositoryProjection({
    repository: 'Neuralwiz/nyaninja', observations: [push, check, pr1, pr2]
  });
  const analysis = analyzeRepositoryProjection(projection, {
    changedFilesByPull: { 1: ['src/a.mjs'], 2: ['src/a.mjs', 'src/b.mjs'] }
  });
  assert.equal(analysis.findings.some(item => item.kind === 'main_check_failed' && item.actionable), true);
  const overlap = analysis.findings.find(item => item.kind === 'overlapping_pull_requests');
  assert.equal(overlap.obsolete, false);
  assert.equal(changedFileOverlap(['a'], ['a']).obsolete, false);
  assert.equal(findingStillPresent(analysis.findings.find(item => item.kind === 'main_check_failed'), projection), true);
});

test('a delayed older default-branch push cannot rewind the projected main revision', () => {
  const later = observation('push', 'delivery-later-main', 40, {
    ref: 'refs/heads/main', before: 'b'.repeat(40), after: 'c'.repeat(40), commits: []
  });
  const delayed = observation('push', 'delivery-delayed-main', 99, {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), commits: []
  });
  const current = applyObservationToProjection(null, later);
  const afterDelay = applyObservationToProjection(current, delayed);
  assert.equal(afterDelay.mainRevision, 'c'.repeat(40));
  assert.equal(afterDelay.branches.main.sha, 'c'.repeat(40));
  assert.equal(afterDelay.lastReceivedAt, 99);
});

test('a later main revision invalidates prior projection assumptions', () => {
  const projection = rebuildRepositoryProjection({
    repository: 'Neuralwiz/nyaninja',
    observations: [observation('push', 'delivery-main', 10, {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), commits: []
    })]
  });
  const stale = invalidateProjectionAssumptions(projection, { mainRevision: 'c'.repeat(40) });
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.reasons, ['main_revision_changed']);
});
