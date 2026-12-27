import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyVerificationScope, targetedTestsForFiles } from '../scripts/verification-scope.mjs';

test('a model budget change requires unit CI and skips Chromium and Docker', () => {
  const scope = classifyVerificationScope(['src/core/agent-run-budget.mjs', 'test/agent-run-budget.test.mjs']);
  assert.equal(scope.verify, true);
  assert.equal(scope.container, false);
  assert.equal(scope.wrangler, true);
  assert.equal(scope.studioReliability, false);
  assert.equal(scope.webAgent, false);
  assert.equal(scope.browserGame, false);
  assert.equal(scope.assetReadability, false);
  assert.deepEqual(scope.requiredChecks, ['NyaNinja CI / fast', 'NyaNinja CI / verify']);
  assert.equal(scope.repairAcceptance, false);
  assert.equal(scope.missionAcceptance, false);
  assert.ok(scope.skippedChecks.includes('Browser game exploit and repair proof'));
  assert.ok(scope.skippedChecks.includes('Laboratory Dockerfile build'));
});

test('documentation-only changes start no runtime verification', () => {
  const scope = classifyVerificationScope(['docs/architecture/branch-governance.md', 'AGENTS.md']);
  assert.equal(scope.documentationOnly, true);
  assert.equal(scope.verify, false);
  assert.deepEqual(scope.requiredChecks, []);
});

test('Studio file changes require Studio reliability and not the game proof', () => {
  const scope = classifyVerificationScope(['demo/studio/studio.js']);
  assert.equal(scope.studioReliability, true);
  assert.equal(scope.browserGame, false);
  assert.ok(scope.requiredChecks.includes('Studio real-browser reliability proof'));
});

test('game contract changes require the browser game proof', () => {
  const scope = classifyVerificationScope(['src/core/gameplay-contract.mjs']);
  assert.equal(scope.browserGame, true);
  assert.equal(scope.studioReliability, false);
});

test('container changes still require the Laboratory Dockerfile build', () => {
  const scope = classifyVerificationScope(['container/Dockerfile']);
  assert.equal(scope.container, true);
  assert.equal(scope.browserGame, false);
});

test('Worker API changes stay on unit and bundle checks', () => {
  const scope = classifyVerificationScope(['src/runner/worker-api.mjs']);
  assert.equal(scope.verify, true);
  assert.equal(scope.wrangler, true);
  assert.equal(scope.webAgent, false);
  assert.equal(scope.studioReliability, false);
  assert.equal(scope.browserGame, false);
  assert.equal(scope.assetReadability, false);
});

test('changed source files bind to existing unit tests for the fast check', () => {
  assert.deepEqual(
    targetedTestsForFiles(['scripts/verification-scope.mjs', 'test/await-github-ci.test.mjs']),
    ['test/await-github-ci.test.mjs', 'test/verification-scope.test.mjs']
  );
});

test('CI splits fast feedback from the verify release job', async () => {
  const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^  fast:$/m);
  assert.match(workflow, /^  verify:$/m);
  assert.match(workflow, /needs: fast/);
  assert.match(workflow, /node scripts\/run-fast-check\.mjs/);
});

test('delivery wait binds GitHub checks to the recorded pull request SHA', async () => {
  const source = await readFile(new URL('../scripts/deliver-change.mjs', import.meta.url), 'utf8');
  assert.match(source, /gh', \['pr', 'view', '--json', 'headRefOid,number'\]/);
  assert.match(source, /pull\.headRefOid !== head/);
  assert.match(source, /confirmedHead === head/);
  assert.doesNotMatch(source, /gh', \['pr', 'checks', '--watch'/);
});

test('Chromium workflows no longer start from unrelated Worker or package changes', async () => {
  const files = await Promise.all([
    'web-agent-proof.yml',
    'studio-reliability-proof.yml',
    'browser-game-proof.yml',
    'game-asset-readability.yml'
  ].map(name => readFile(new URL('../.github/workflows/' + name, import.meta.url), 'utf8')));
  for (const workflow of files) {
    assert.doesNotMatch(workflow, /src\/runner\/worker-api\.mjs/);
    assert.doesNotMatch(workflow, /src\/core\/agent-loop\.mjs/);
    assert.doesNotMatch(workflow, /^\s+- 'package\.json'$/m);
  }
  assert.doesNotMatch(files[2], /demo\/studio\/\*\*/);
});
