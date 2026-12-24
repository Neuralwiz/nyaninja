import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import {
  answerDeterministicHealthObservation,
  isDeterministicHealthObservation,
  observeWorkerHealth
} from '../src/runner/deterministic-status-observation.mjs';

const blocked = 'Svara kort: vilken version.tag rapporterar GET /health på den här NyaNinja-tjänsten just nu? Använd inga GitHub-verktyg och ändra inga filer.';

test('bounded health-tag questions are deterministic observations', () => {
  assert.equal(isDeterministicHealthObservation(blocked), true);
  assert.equal(isDeterministicHealthObservation('Kan du läsa /health och säga vilken version.tag som är live?'), true);
  assert.equal(isDeterministicHealthObservation('Repair the failing health test in Neuralwiz/nyaninja'), false);
  assert.equal(isDeterministicHealthObservation('Inspect GET /health in Neuralwiz/nyaninja and report the production health tag currently served. Use github_inspect_public_source. Do not modify files.'), false);
  assert.equal(isDeterministicHealthObservation('Say hello in one word.'), false);
  assert.equal(isDeterministicHealthObservation('Read https://nyaninja.cryptchat.chat/health and report only the deployed version tag. Do not change any files, do not publish, and stop after the observation.'), true);
  assert.equal(isDeterministicHealthObservation('Using the same observation method, report whether GET /health still returns ok true. Do not change anything.'), false);
});

test('health observation reads Worker metadata and spends no model budget', async () => {
  const journal = new RunJournal({ runId: 'health-observe-1' });
  const env = {
    CF_VERSION_METADATA: {
      id: 'c3671192-915c-49ba-9c6d-b5580ebcf3c5',
      tag: 'b2d6ce492f11550b55f24cd4ed54811bca483c6b',
      timestamp: '2026-12-21T19:18:31.140368Z'
    }
  };
  assert.equal(observeWorkerHealth(env).version.tag, env.CF_VERSION_METADATA.tag);
  const result = await answerDeterministicHealthObservation({ journal, env });
  assert.equal(result.status, 'completed');
  assert.equal(result.progress.modelCalls, 0);
  assert.equal(result.progress.costUsd, 0);
  assert.match(result.answer, /b2d6ce492f11550b55f24cd4ed54811bca483c6b/);
  assert.equal(journal.entries[0].name, 'observe_worker_health');
  assert.equal(journal.entries[0].output.modelCalls, 0);
  assert.equal(await journal.verify(), true);
});

test('missing version metadata stays unbound instead of inventing a tag', async () => {
  const result = await answerDeterministicHealthObservation({ env: {} });
  assert.equal(result.status, 'completed_with_caveat');
  assert.equal(result.progress.modelCalls, 0);
  assert.doesNotMatch(result.answer, /[a-f0-9]{40}/);
});
