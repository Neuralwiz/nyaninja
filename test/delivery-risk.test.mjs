import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyDeliveryRisk } from '../scripts/delivery-risk.mjs';

test('ordinary source changes may auto-merge after exact-head checks', () => {
  const risk = classifyDeliveryRisk(['src/core/agent-run-budget.mjs', 'test/agent-run-budget.test.mjs']);
  assert.equal(risk.risk, 'ordinary');
  assert.equal(risk.autoMergeEligible, true);
  assert.equal(risk.merge, 'exact_head_checks');
  assert.equal(risk.forcePush, false);
  assert.equal(risk.bypassProtection, false);
  assert.deepEqual(risk.requiredChecks, ['NyaNinja CI / fast', 'NyaNinja CI / verify']);
});

test('workflow, policy and release-gate changes stay needs_human', () => {
  for (const files of [
    ['.github/workflows/delivery-automerge.yml'],
    ['src/policy/write-scope.mjs'],
    ['scripts/await-github-ci.mjs'],
    ['AGENTS.md'],
    ['wrangler.jsonc']
  ]) {
    const risk = classifyDeliveryRisk(files);
    assert.equal(risk.autoMergeEligible, false, files.join(','));
    assert.equal(risk.merge, 'needs_human');
    assert.equal(risk.reasons.includes('HIGH_RISK_FILES') || risk.reasons.includes('NO_CHANGED_FILES'), true);
  }
});

test('pull requests that do not target main never auto-merge', () => {
  const risk = classifyDeliveryRisk(['src/core/journal.mjs'], { baseRef: 'development' });
  assert.equal(risk.autoMergeEligible, false);
  assert.equal(risk.reasons.includes('BASE_NOT_MAIN'), true);
});

test('delivery auto-merge workflow never force-pushes or uses admin bypass', async () => {
  const workflow = await readFile(new URL('../.github/workflows/delivery-automerge.yml', import.meta.url), 'utf8');
  assert.match(workflow, /--match-head-commit/);
  assert.doesNotMatch(workflow, /gh pr merge .*--admin/);
  assert.doesNotMatch(workflow, /--force/);
  assert.match(workflow, /origin\/main:scripts\/delivery-risk\.mjs/);
  assert.match(workflow, /match\.bucket !== "pass"/);
  assert.match(workflow, /item\.workflow === need/);
});

test('delivery receipt can record auto-merge eligibility without claiming deploy', async () => {
  const source = await readFile(new URL('../scripts/deliver-change.mjs', import.meta.url), 'utf8');
  assert.match(source, /classifyDeliveryRisk/);
  assert.match(source, /inspectGitHubDelivery/);
  assert.match(source, /--auto/);
  assert.match(source, /--match-head-commit/);
  assert.doesNotMatch(source, /--admin/);
  assert.match(source, /deploy: 'not_run'/);
});
