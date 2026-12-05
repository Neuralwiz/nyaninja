import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { runExperiment001 } from '../src/reality/experiment-001.mjs';
import { EXPERIMENT_001_REPAIR_EVALUATOR_ID, REGRESSION_TEST_PATH, TARGET_SOURCE_PATH } from '../src/reality/experiment-001-repair-evaluator.mjs';
import { verifyExploitRepairLink } from '../src/reality/repair-from-exploit.mjs';
import { bridgeExperiment001ToChangeCapsule, verifyExperimentChangeBridge } from '../src/reality/experiment-change-bridge.mjs';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_COMMIT = '16f529bf5ad3f84d75c4856f9393b34aa807d40a';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const bwrapProbe = process.platform === 'linux'
  ? spawnSync('bwrap', ['--version'], { encoding: 'utf8', windowsHide: true })
  : null;
const BWRAP_AVAILABLE = Boolean(bwrapProbe && bwrapProbe.status === 0);

if (process.env.NYANINJA_REQUIRE_BWRAP === '1' && !BWRAP_AVAILABLE) {
  throw new Error('NYANINJA_REQUIRED_BUBBLEWRAP_UNAVAILABLE');
}

async function createFixtureProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-real-game-repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of [
    TARGET_SOURCE_PATH,
    'src/reality/experiment-001-repair-evaluator.mjs',
    REGRESSION_TEST_PATH
  ]) {
    const source = await readFile(join(REPO, path));
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, source);
  }
  return {
    root,
    source: await readFile(join(root, TARGET_SOURCE_PATH)),
    evaluator: await readFile(join(root, 'src/reality/experiment-001-repair-evaluator.mjs')),
    regression: await readFile(join(root, REGRESSION_TEST_PATH))
  };
}

test('real Red → Blue → independent Bubblewrap verification is stable and kills a regression mutant', {
  skip: !BWRAP_AVAILABLE && 'Bubblewrap integration requires Linux user namespaces'
}, async t => {
  const project = await createFixtureProject(t);
  const baselineDigest = sha256(project.source);
  const evaluatorDigest = sha256(project.evaluator);
  const red = runExperiment001({
    seed: 17,
    sourceCommitSha: BASELINE_COMMIT,
    sourceDigest: baselineDigest
  });

  assert.equal(red.overall, 'passed');
  assert.equal(red.baseline.exploitFound, true);
  assert.equal(red.counterexample.minimality, 'one_minimal');
  assert.equal(red.adversarialLoop.exploitCapsuleVerified, true);

  let modelReceivedCapsule = false;
  const blue = await bridgeExperiment001ToChangeCapsule({
    experiment: red,
    projectRoot: project.root,
    expectedCommitSha: BASELINE_COMMIT,
    maxAttempts: 1,
    runId: 'real-bubblewrap-adversarial-integration',
    model: {
      propose: async ({ files, goal }) => {
        modelReceivedCapsule = goal.includes(red.exploitCapsule.capsuleSha256) &&
          goal.includes(red.exploitCapsule.attack.actionDigest);
        const source = files.find(file => file.path === TARGET_SOURCE_PATH);
        assert.ok(source);
        return {
          candidates: [{
            id: 'real-bubblewrap-safe-fix',
            hypothesis: 'Consume the oil source after its first successful edge-triggered ignition.',
            edits: [
              {
                path: TARGET_SOURCE_PATH,
                expectedSha256: source.sha256,
                find: "state.config.ignitionRule === 'edge-triggered' && !fireActive",
                replace: "state.config.ignitionRule === 'edge-triggered' && !fireActive && !state.arena.oilConsumed"
              },
              {
                path: TARGET_SOURCE_PATH,
                expectedSha256: source.sha256,
                find: "if (state.config.ignitionRule === 'single-use') state.arena.oilConsumed = true;",
                replace: "if (state.config.ignitionRule === 'single-use' || state.config.ignitionRule === 'edge-triggered') state.arena.oilConsumed = true;"
              }
            ]
          }]
        };
      }
    }
  });

  assert.equal(modelReceivedCapsule, true);
  assert.equal(blue.status, 'passed_pending_human_review');
  assert.equal(verifyExperimentChangeBridge(blue), true);
  assert.equal(blue.decision, 'candidate_selected_pending_review');
  assert.equal(blue.experiment.exploitCapsuleSha256, red.exploitCapsule.capsuleSha256);
  assert.equal(blue.repair.capsule.capsuleSha256, blue.changeCapsule.capsuleSha256);
  assert.equal(blue.repair.selectedCandidateId, 'real-bubblewrap-safe-fix');
  assert.equal(blue.changeCapsule.schema, 'nyaninja/change-capsule/v2');
  assert.equal(blue.link.changeCapsuleSha256, blue.changeCapsule.capsuleSha256);
  const selected = blue.repair.candidates[0];
  const sandbox = selected.evaluation.sandbox;
  assert.equal(selected.eligible, true);
  assert.equal(selected.evaluation.status, 'completed');
  assert.equal(selected.evaluation.evaluatorTrusted, true);
  assert.equal(selected.evaluation.testsPassed, true);
  assert.equal(selected.evaluation.evaluatorSha256, evaluatorDigest);
  assert.equal(sandbox.boundaryProbe.hostHidden, true);
  assert.equal(sandbox.boundaryProbe.workspaceReadOnly, true);
  assert.equal(sandbox.boundaryProbe.networkBlocked, true);
  assert.equal(sandbox.holdoutPassed, 2);
  assert.equal(sandbox.holdoutTotal, 2);
  assert.equal(sandbox.testSuite.passed, true);
  assert.equal(sandbox.testSuite.exitCode, 0);
  assert.equal(sandbox.stability.status, 'passed');
  assert.equal(sandbox.stability.requiredRuns, 2);
  assert.equal(sandbox.stability.semanticDigests.length, 2);
  assert.equal(sandbox.stability.semanticDigests[0], sandbox.stability.semanticDigests[1]);
  assert.equal(blue.link.executorId.startsWith('stable-repeat-v1:bubblewrap-linux-userns-v1'), true);
  assert.equal(blue.link.verification.stabilityPassed, true);
  assert.equal(blue.link.verification.stabilityRuns, 2);
  assert.equal(blue.link.verification.sameAttackPassed, true);
  assert.equal(verifyExploitRepairLink(blue.link), true);

  // Omega-style mutation self-attack: restore the vulnerable source and prove
  // the exact same frozen evaluator plus project regression rejects the mutant.
  const mutantRoot = await mkdtemp(join(tmpdir(), 'nyaninja-regression-mutant-'));
  t.after(() => rm(mutantRoot, { recursive: true, force: true }));
  for (const [path, content] of [
    [TARGET_SOURCE_PATH, project.source],
    [REGRESSION_TEST_PATH, project.regression]
  ]) {
    const destination = join(mutantRoot, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
  const mutantExecutor = createBubblewrapRepairExecutor({
    evaluatorPath: join(project.root, 'src/reality/experiment-001-repair-evaluator.mjs')
  });
  const mutant = await mutantExecutor.evaluate({
    workspacePath: mutantRoot,
    evaluator: {
      id: EXPERIMENT_001_REPAIR_EVALUATOR_ID,
      sha256: evaluatorDigest
    },
    candidate: {
      files: [
        { path: TARGET_SOURCE_PATH, sha256: sha256(project.source) },
        { path: REGRESSION_TEST_PATH, sha256: sha256(project.regression) }
      ]
    }
  });
  assert.equal(mutant.status, 'failed');
  assert.equal(mutant.testsPassed, false);
  assert.ok(mutant.sandbox.holdoutFailures.length > 0);
  assert.equal(mutant.sandbox.testSuite.passed, false);
});
