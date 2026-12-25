import test from 'node:test';
import assert from 'node:assert/strict';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import { rebuildRepositoryProjection } from '../src/core/repository-projection.mjs';
import { analyzeRepositoryProjection } from '../src/core/repository-deterministic-analysis.mjs';
import { decideObservationMissionAdmission } from '../src/core/mission-observation-admission.mjs';

const projectId = 'a'.repeat(32);

function fixtures() {
  const push = observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-main-1', receivedAt: 10,
    payload: {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), commits: [],
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: 'octocat' }
    }
  });
  const check = observeGitHubWebhook({
    event: 'check_run', deliveryId: 'delivery-check-1', receivedAt: 20,
    payload: {
      action: 'completed',
      check_run: { id: 9, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'failure' },
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: 'octocat' }
    }
  });
  const projection = rebuildRepositoryProjection({ repository: 'Neuralwiz/nyaninja', observations: [push, check] });
  const finding = analyzeRepositoryProjection(projection).findings.find(item => item.kind === 'main_check_failed');
  return { observation: check, projection, finding };
}

test('default stewardship policy never admits observation-derived Missions', () => {
  const { observation, projection, finding } = fixtures();
  const decision = decideObservationMissionAdmission({
    projectId, observation, finding, projection, policy: { stage: 'observation' }
  });
  assert.equal(decision.decision, 'reject');
  assert.equal(decision.reason, 'STEWARDSHIP_ADMISSION_DISABLED');
  assert.equal(decision.grantsExecution, false);
});

test('self-generated observations never reach Mission admission', () => {
  const { projection, finding } = fixtures();
  const observation = observeGitHubWebhook({
    event: 'check_run', deliveryId: 'delivery-self-1', receivedAt: 20,
    payload: {
      action: 'completed',
      check_run: { id: 9, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'failure' },
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: 'nyaninja[bot]' }
    }
  });
  assert.equal(observation.selfGenerated, true);
  const decision = decideObservationMissionAdmission({
    projectId, observation, finding, projection,
    policy: { stage: 'engineering', admitMissions: true }
  });
  assert.equal(decision.decision, 'reject');
  assert.equal(decision.reason, 'GITHUB_SELF_EVENT_FILTERED');
  assert.equal(decision.grantsExecution, false);
});

test('engineering admission creates an ordinary Mission proposal without execution authority', () => {
  const { observation, projection, finding } = fixtures();
  const decision = decideObservationMissionAdmission({
    projectId, observation, finding, projection,
    policy: { stage: 'engineering', admitMissions: true }
  });
  assert.equal(decision.decision, 'admit');
  assert.equal(decision.grantsExecution, false);
  assert.equal(decision.mission.actor.id, 'repository-steward');
  assert.equal(decision.mission.payload.admission.mutationAuthorized, false);
  const duplicate = decideObservationMissionAdmission({
    projectId, observation, finding, projection,
    policy: { stage: 'engineering', admitMissions: true },
    admittedIdentities: [decision.admissionId]
  });
  assert.equal(duplicate.decision, 'duplicate');
});

test('resolved findings supersede admission instead of mutating', () => {
  const { observation, finding } = fixtures();
  const recovered = rebuildRepositoryProjection({
    repository: 'Neuralwiz/nyaninja',
    observations: [
      observation,
      observeGitHubWebhook({
        event: 'check_run', deliveryId: 'delivery-check-2', receivedAt: 30,
        payload: {
          action: 'completed',
          check_run: { id: 10, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success' },
          repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
          installation: { id: 7 }, sender: { login: 'octocat' }
        }
      })
    ]
  });
  const decision = decideObservationMissionAdmission({
    projectId, observation, finding, projection: recovered,
    policy: { stage: 'engineering', admitMissions: true }
  });
  assert.equal(decision.decision, 'supersede');
  assert.equal(decision.grantsExecution, false);
});
