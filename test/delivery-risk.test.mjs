import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkMatchesRequired,
  classifyDeliveryRisk,
  classifyDeliveryRiskFromGit,
  requiredChecksPassed
} from '../scripts/delivery-risk.mjs';

test('ordinary source changes stay owner-authorized even after exact-head checks', () => {
  const risk = classifyDeliveryRisk(['src/core/agent-run-budget.mjs', 'test/agent-run-budget.test.mjs']);
  assert.equal(risk.risk, 'ordinary');
  assert.equal(risk.autoMergeEligible, false);
  assert.equal(risk.merge, 'needs_human');
  assert.equal(risk.forcePush, false);
  assert.equal(risk.bypassProtection, false);
  assert.deepEqual(risk.requiredChecks, ['NyaNinja CI / fast', 'NyaNinja CI / verify']);
});

test('workflow, policy and release-gate changes stay needs_human', () => {
  for (const files of [
    ['.github/workflows/ci.yml'],
    ['src/policy/write-scope.mjs'],
    ['scripts/await-github-ci.mjs'],
    ['scripts/release-evidence.mjs'],
    ['scripts/nyaninja-verify.mjs'],
    ['src/proof/inspect-bundle.mjs'],
    ['src/proof/sign-bundle.mjs'],
    ['AGENTS.md'],
    ['wrangler.jsonc']
  ]) {
    const risk = classifyDeliveryRisk(files);
    assert.equal(risk.autoMergeEligible, false, files.join(','));
    assert.equal(risk.merge, 'needs_human');
    assert.equal(risk.reasons.includes('HIGH_RISK_FILES') || risk.reasons.includes('NO_CHANGED_FILES'), true);
  }
});

test('pull requests that do not target main never become merge-eligible', () => {
  const risk = classifyDeliveryRisk(['src/core/journal.mjs'], { baseRef: 'development' });
  assert.equal(risk.autoMergeEligible, false);
  assert.equal(risk.merge, 'needs_human');
  assert.equal(risk.reasons.includes('BASE_NOT_MAIN'), true);
});

test('renaming a workflow or policy file keeps both paths high risk', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'delivery-risk-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'delivery@example.test');
  git('config', 'user.name', 'delivery');
  await mkdir(path.join(root, '.github/workflows'), { recursive: true });
  await mkdir(path.join(root, 'src/policy'), { recursive: true });
  await writeFile(path.join(root, '.github/workflows/ci.yml'), 'name: ci\n');
  await writeFile(path.join(root, 'src/policy/write-scope.mjs'), 'export const scope = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  await mkdir(path.join(root, 'docs'), { recursive: true });
  git('mv', '.github/workflows/ci.yml', 'docs/ci.yml');
  git('mv', 'src/policy/write-scope.mjs', 'src/write-scope.mjs');
  git('commit', '-qm', 'rename');
  const renamedOnly = git('diff', '--name-only', base, 'HEAD').trim().split('\n');
  assert.deepEqual(renamedOnly.sort(), ['docs/ci.yml', 'src/write-scope.mjs']);
  const risk = classifyDeliveryRiskFromGit({ base, head: 'HEAD', cwd: root });
  assert.deepEqual([...risk.changedFiles].sort(), [
    '.github/workflows/ci.yml',
    'docs/ci.yml',
    'src/policy/write-scope.mjs',
    'src/write-scope.mjs'
  ]);
  assert.equal(risk.autoMergeEligible, false);
  assert.equal(risk.highRiskFiles.some(item => item.file === '.github/workflows/ci.yml'), true);
  assert.equal(risk.highRiskFiles.some(item => item.file === 'src/policy/write-scope.mjs'), true);
});

test('required checks match exact workflow and job names', () => {
  assert.equal(checkMatchesRequired('NyaNinja CI / verify', { workflow: 'NyaNinja CI', name: 'verify' }), true);
  assert.equal(checkMatchesRequired('NyaNinja CI / verify', { workflow: 'NyaNinja CI', name: 'fast' }), false);
  assert.equal(checkMatchesRequired('Studio real-browser reliability proof', {
    workflow: 'Studio real-browser reliability proof',
    name: 'Studio · real Chromium · desktop and mobile'
  }), true);
  assert.equal(checkMatchesRequired('Studio real-browser reliability proof', {
    workflow: 'Other',
    name: 'Studio real-browser reliability proof'
  }), false);
  assert.equal(requiredChecksPassed(
    ['NyaNinja CI / verify'],
    [{ workflow: 'NyaNinja CI', name: 'verify', bucket: 'pass', headSha: 'abc' }],
    { headSha: 'abc' }
  ), true);
  assert.equal(requiredChecksPassed(
    ['NyaNinja CI / verify'],
    [{ workflow: 'NyaNinja CI', name: 'verify', bucket: 'pass', headSha: 'old' }],
    { headSha: 'abc' }
  ), false);
});
