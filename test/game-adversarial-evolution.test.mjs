import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

import { runExperiment001 } from '../src/reality/experiment-001.mjs';
import { createWorld, runScenario } from '../src/reality/deterministic-world.mjs';
import { verifyExploitCapsule } from '../src/reality/exploit-capsule.mjs';
import {
  createCases,
  verifyResults,
  ATTACK_ACTIONS,
  EXPERIMENT_001_REPAIR_EVALUATOR_ID,
  REGRESSION_TEST_PATH,
  TARGET_SOURCE_PATH
} from '../src/reality/experiment-001-repair-evaluator.mjs';
import {
  runRepairFromExploitCapsule,
  verifyExploitRepairLink
} from '../src/reality/repair-from-exploit.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_COMMIT = '16f529bf5ad3f84d75c4856f9393b34aa807d40a';
const sha256 = value => createHash('sha256').update(value).digest('hex');

async function createFixtureProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-game-repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = [
    TARGET_SOURCE_PATH,
    'src/reality/experiment-001-repair-evaluator.mjs',
    REGRESSION_TEST_PATH
  ];
  for (const path of files) {
    const source = await readFile(join(REPO, path));
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, source);
  }
  return {
    root,
    source: await readFile(join(root, TARGET_SOURCE_PATH)),
    evaluator: await readFile(join(root, 'src/reality/experiment-001-repair-evaluator.mjs'))
  };
}

function createCapsule(source) {
  const result = runExperiment001({
    seed: 17,
    sourceCommitSha: BASELINE_COMMIT,
    sourceDigest: sha256(source)
  });
  assert.equal(result.overall, 'passed');
  assert.equal(result.adversarialLoop.exploitCapsuleVerified, true);
  assert.ok(result.exploitCapsule);
  return result.exploitCapsule;
}

function evaluateCandidateInTestExecutor(candidateId, evaluatorSha256) {
  return async ({ workspacePath, candidate, evaluator }) => {
    assert.equal(evaluator.id, EXPERIMENT_001_REPAIR_EVALUATOR_ID);
    assert.equal(evaluator.sha256, evaluatorSha256);

    const evaluatorModule = await import(
      pathToFileURL(join(REPO, 'src/reality/experiment-001-repair-evaluator.mjs')).href
    );
    const candidateUrl = pathToFileURL(join(workspacePath, TARGET_SOURCE_PATH)).href +
      '?candidate=' + encodeURIComponent(candidateId);
    const candidateModule = await import(candidateUrl);
    const cases = await evaluatorModule.createCases();
    const results = cases.map(item => {
      try {
        return { ok: true, value: candidateModule.runScenario(...item.args) };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    });
    const holdout = evaluatorModule.verifyResults(cases, results);
    const testRun = spawnSync(process.execPath, ['--test', join(workspacePath, REGRESSION_TEST_PATH)], {
      cwd: workspacePath,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }
    });
    const projectTestsPassed = testRun.status === 0 && !testRun.error;
    const passed = holdout.passed && projectTestsPassed;

    return {
      status: passed ? 'completed' : 'failed',
      exitCode: passed ? 0 : 1,
      testsPassed: passed,
      evaluatorSha256,
      artifactDigest: sha256(JSON.stringify(candidate.files)),
      logsDigest: sha256((testRun.stdout ?? '') + (testRun.stderr ?? '')),
      sandbox: {
        holdoutPassed: holdout.passedCases,
        holdoutTotal: holdout.totalCases,
        holdoutFailures: holdout.failures,
        testSuite: {
          passed: projectTestsPassed,
          exitCode: Number.isInteger(testRun.status) ? testRun.status : null,
          errorCode: testRun.error?.code ?? null,
          files: [REGRESSION_TEST_PATH],
          stdout: (testRun.stdout ?? '').slice(-3000),
          stderr: (testRun.stderr ?? '').slice(-3000)
        }
      }
    };
  };
}

test('Red evolves a deterministic attack and confirms the same exploit twice', () => {
  const result = runExperiment001({ seed: 17, sourceCommitSha: BASELINE_COMMIT });
  const capsule = result.exploitCapsule;

  assert.equal(result.overall, 'passed');
  assert.equal(result.baseline.exploitFound, true);
  assert.equal(result.baseline.reproducible, true);
  assert.equal(result.counterexample.minimality, 'one_minimal');
  assert.equal(result.adversarialLoop.exploitCapsuleVerified, true);
  assert.equal(verifyExploitCapsule(capsule), true);
  assert.equal(capsule.attack.seed, 17);
  assert.equal(capsule.attack.scenarioId, 'cooldown-reignite');
  assert.deepEqual(capsule.attack.actions, ATTACK_ACTIONS);
  assert.deepEqual(
    capsule.reproduction.traceDigests,
    [capsule.observation.traceDigest, capsule.observation.traceDigest]
  );
  assert.equal(Object.isFrozen(capsule), true);
  assert.equal(Object.isFrozen(capsule.attack.actions), true);

  const baseline = runScenario({
    initialState: createWorld({ seed: capsule.attack.seed, ignitionRule: 'edge-triggered' }),
    actions: capsule.attack.actions
  });
  assert.equal(baseline.finalState.outcome, 'boss_defeated');
  assert.equal(baseline.finalState.boss.health, 0);

  const tampered = structuredClone(capsule);
  tampered.attack.actions[0] = { type: 'wait' };
  assert.equal(verifyExploitCapsule(tampered), false);
});

test('the frozen evaluator rejects both an unfixed exploit and blanket input suppression', () => {
  const cases = createCases();
  const baseline = cases.map(item => {
    try {
      return { ok: true, value: runScenario(...item.args) };
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
  });
  assert.equal(cases.length, 2);
  const baselineVerdict = verifyResults(cases, baseline);
  assert.equal(baselineVerdict.passed, false);
  assert.ok(baselineVerdict.failures.some(failure => failure.caseId === 'capsule-cooldown-attack'));

  const blanketSuppression = [
    { ok: true, value: { finalState: { boss: { health: 12 }, outcome: 'running', events: [] } } },
    { ok: true, value: { finalState: { boss: { health: 12 }, outcome: 'running', events: [] } } }
  ];
  const verdict = verifyResults(cases, blanketSuppression);
  assert.equal(verdict.passed, false);
  assert.ok(verdict.failures.some(failure => failure.caseId === 'first-ignition-positive-control'));
});

test('Blue repair orchestration passes through an explicitly test-only injected executor', async t => {
  const project = await createFixtureProject(t);
  const capsule = createCapsule(project.source);
  const evaluatorSha256 = sha256(project.evaluator);
  const executor = {
    id: 'test-only-executed-candidate-verifier',
    environment: { network: 'test-process-only', filesystem: 'temporary-fixture' },
    evaluate: null
  };
  executor.evaluate = evaluateCandidateInTestExecutor('capsule-fix', evaluatorSha256);

  let modelReceivedCapsule = false;
  let modelReceivedOilHint = false;
  const result = await runRepairFromExploitCapsule({
    capsule,
    projectRoot: project.root,
    expectedCommitSha: BASELINE_COMMIT,
    executor,
    maxAttempts: 1,
    runId: 'game-adversarial-evolution-integration',
    model: {
      propose: async ({ files, goal }) => {
        modelReceivedCapsule = goal.includes(capsule.capsuleSha256) &&
          goal.includes(capsule.attack.actionDigest);
        modelReceivedOilHint = goal.includes('TWO coordinated source edits') && goal.includes('predicate-only change is insufficient') && goal.includes('oilConsumed stays false');
        const source = files.find(file => file.path === TARGET_SOURCE_PATH);
        assert.ok(source);
        return {
          candidates: [{
            id: 'capsule-fix',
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
  assert.equal(modelReceivedOilHint, true);
  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.equal(result.repair.selectedCandidateId, 'capsule-fix');
  assert.equal(result.repair.candidates[0].eligible, true);
  assert.equal(result.repair.candidates[0].evaluation.evaluatorTrusted, true);
  assert.equal(result.repair.candidates[0].evaluation.sandbox.holdoutPassed, 2);
  assert.equal(result.repair.candidates[0].evaluation.sandbox.testSuite.passed, true);
  assert.equal(result.link.verification.sameAttackPassed, true);
  const loopOutcome = result.repair.capsule.environment.repairLoop.attempts[0].candidateOutcomes[0];
  assert.equal(loopOutcome.projectTestSuitePassed, true);
  assert.equal(loopOutcome.projectTestSuiteExitCode, 0);
  assert.equal(verifyExploitRepairLink(result.link), true);
});

test('Blue cannot write the frozen regression test, even when the model proposes it', async t => {
  const project = await createFixtureProject(t);
  const capsule = createCapsule(project.source);
  const executor = {
    id: 'must-not-run-for-denied-write',
    evaluate: async () => { throw new Error('EXECUTOR_MUST_NOT_RUN'); }
  };

  const result = await runRepairFromExploitCapsule({
    capsule,
    projectRoot: project.root,
    expectedCommitSha: BASELINE_COMMIT,
    executor,
    maxAttempts: 1,
    model: {
      propose: async () => ({
        candidates: [{
          id: 'tamper-regression',
          hypothesis: 'Weaken the regression assertion.',
          edits: [{
            path: REGRESSION_TEST_PATH,
            expectedSha256: '0'.repeat(64),
            find: 'the exact capsule attack',
            replace: 'ignore the capsule attack'
          }]
        }]
      })
    }
  });

  assert.equal(result.status, 'repair_loop_exhausted');
  assert.equal(result.repair.selectedCandidateId, null);
  assert.equal(result.repair.candidates[0].eligible, false);
  assert.equal(result.repair.candidates[0].reason, 'WRITE_SCOPE_DENIED');
});
