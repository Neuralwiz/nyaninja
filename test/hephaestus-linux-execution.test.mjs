import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import {
  createMissionEvolutionCycle, evaluateMissionEvolutionCycle
} from '../src/core/mission-evolution-cycle.mjs';
import { createMissionEvolutionTaskPlan } from '../src/core/mission-evolution-task-plan.mjs';
import {
  CAUSAL_EXPERIMENT_SCHEMA, causalExperimentDigest, evaluateCausalExperiment,
  findCausalLessons, recordCausalExperiment
} from '../src/reality/causal-learning.mjs';
import {
  HEPHAESTUS_METHODS, cheapBuildReuseEligible, independentVerification,
  paretoCandidates, causalArmFromMeasurement
} from '../src/core/hephaestus-linux-execution.mjs';
import {
  composeEnvironmentGenome, dependencyPreparationIdentity, runtimeProfileFromComputerObservation,
  verifiedBuildIdentity
} from '../src/core/environment-genome.mjs';
import { createNinjaBuildPlan, runNinjaBuildPlan } from '../src/build/ninja-build-plan.mjs';

await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');

const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;
const npmUsable = usable && spawnSync('npm', ['--version']).status === 0;
const sha = value => createHash('sha256').update(value).digest('hex');
const FROZEN_MIN_EFFECT_MS = 15;
const BASE_SHA = '5be8e353ad9339430c6768ab7c254f1357a91d69';

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-hephaestus-'));
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
  delete env.npm_config_prefix;
  delete env.NPM_CONFIG_PREFIX;
  const container = {
    running: true,
    async setInactivityTimeout() {},
    async snapshotContainer() { throw new Error('no snapshots locally'); },
    async exec(argv, { cwd, stdin } = {}) {
      const mappedArgv = argv.map(arg => typeof arg === 'string' ? arg.replaceAll('/workspace', workspace) : arg);
      const mappedCwd = !cwd || cwd === '/workspace' ? workspace : cwd.startsWith('/workspace/') ? workspace + cwd.slice('/workspace'.length) : cwd;
      const child = spawn(mappedArgv[0], mappedArgv.slice(1), { cwd: mappedCwd, env });
      if (stdin) Readable.fromWeb(stdin).pipe(child.stdin); else child.stdin.end();
      const exitCode = new Promise(resolve => child.on('close', code => resolve(code ?? 1)));
      const collect = stream => new Promise(resolve => { const parts = []; stream.on('data', part => parts.push(part)); stream.on('end', () => resolve(new Uint8Array(Buffer.concat(parts)))); });
      let streams = null;
      return {
        get stdout() { streams ??= 'web'; return Readable.toWeb(child.stdout); },
        get stderr() { return Readable.toWeb(child.stderr); },
        exitCode,
        async output() { const [stdout, stderr, code] = await Promise.all([collect(child.stdout), collect(child.stderr), exitCode]); return { stdout, stderr, exitCode: code }; }
      };
    }
  };
  const rows = new Map();
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  agent.ctx = { container, storage: {
    get: async key => rows.get(key),
    put: async (key, value) => {
      if (key && typeof key === 'object' && value === undefined) {
        for (const [entryKey, entryValue] of Object.entries(key)) rows.set(entryKey, entryValue);
        return;
      }
      rows.set(key, value);
    },
    delete: async key => { rows.delete(key); }
  } };
  agent.env = { REPAIR_COORDINATOR: { getByName: () => ({ assertMissionRunFence: async () => true }) } };
  agent.terminalQueue = Promise.resolve();
  return { agent, root, workspace, rows, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeFixture(workspace, token) {
  mkdirSync(path.join(workspace, 'vendor', 'reuse-dep'), { recursive: true });
  writeFileSync(path.join(workspace, 'vendor', 'reuse-dep', 'package.json'), JSON.stringify({ name: 'reuse-dep', version: '1.0.0', main: 'index.js' }));
  writeFileSync(path.join(workspace, 'vendor', 'reuse-dep', 'index.js'), 'exports.value = ' + JSON.stringify(token) + ';\n');
  const npmVersion = spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({
    name: 'hephaestus-fixture', version: '1.0.0', packageManager: 'npm@' + npmVersion,
    dependencies: { 'reuse-dep': 'file:vendor/reuse-dep' },
    scripts: {
      build: 'node -e "const fs=require(\'fs\'); fs.mkdirSync(\'dist\',{recursive:true}); fs.writeFileSync(\'dist/out.txt\', require(\'reuse-dep\').value)"',
      test: 'node -e "const fs=require(\'fs\'); if(fs.readFileSync(\'dist/out.txt\',\'utf8\')!==require(\'reuse-dep\').value) process.exit(1)"'
    }
  }));
  const snapshotFiles = ['package.json', 'vendor/reuse-dep/package.json', 'vendor/reuse-dep/index.js'].map(file => {
    const content = readFileSync(path.join(workspace, file), 'utf8');
    return { path: file, content, sha256: sha(content) };
  });
  return {
    token,
    snapshotFiles,
    snapshot: {
      schema: 'nyaninja/project-execution-snapshot/v1',
      revision: 1,
      files: snapshotFiles,
      totalBytes: snapshotFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0)
    }
  };
}

async function prepareComputer(computer, token, missionFence) {
  const fixture = writeFixture(computer.workspace, token);
  const observe = await computer.agent.observeComputer(missionFence);
  const runtimeProfile = runtimeProfileFromComputerObservation(observe);
  const plan = createNinjaBuildPlan({ files: fixture.snapshotFiles, runtimeProfile });
  const genome = composeEnvironmentGenome({
    observation: observe,
    lockfileDigest: plan.lockfileDigest,
    workspaceDigest: plan.workspaceDigest,
    securityProfile: 'execution_internet'
  });
  const installIdentity = dependencyPreparationIdentity({
    environmentDigest: genome.compatibilityDigest,
    lockfileDigest: plan.lockfileDigest ?? plan.workspaceDigest,
    runtimeProfileDigest: runtimeProfile.digest
  });
  const buildIdentity = verifiedBuildIdentity({
    environmentDigest: genome.compatibilityDigest,
    planDigest: plan.digest,
    workspaceDigest: plan.workspaceDigest,
    runtimeProfileDigest: runtimeProfile.digest
  });
  return { ...fixture, observe, runtimeProfile, plan, genome, installIdentity, buildIdentity, missionFence };
}

async function runMethod(computer, prepared, method) {
  const { agent } = computer;
  const started = Date.now();
  const before = await agent.observeComputer(prepared.missionFence);
  const executeCommand = input => agent.executeTerminalSerial({ command: input.command, cwd: '/workspace', timeoutSeconds: 120 }, prepared.snapshot, [], prepared.missionFence);
  let result;
  if (method.runTest !== true) {
    const install = method.reuseInstall
      ? await agent.inspectDependencyReuse({ identity: prepared.installIdentity, workspaceSnapshot: prepared.snapshot, binaryAssets: [], missionFence: prepared.missionFence })
      : { reused: false };
    if (install.reused !== true) {
      const installed = await executeCommand({ command: 'npm install --no-save --package-lock=false --no-audit --no-fund' });
      if (installed.success !== true) throw new Error('HEPHAESTUS_INSTALL_FAILED');
      await agent.recordDependencyInstall({ identity: prepared.installIdentity });
    }
    const reusedBuild = method.reuseBuild
      ? await agent.inspectVerifiedBuildReuse({ key: prepared.buildIdentity, workspaceSnapshot: prepared.snapshot, binaryAssets: [], missionFence: prepared.missionFence })
      : { reused: false };
    if (reusedBuild.reused !== true) {
      const built = await executeCommand({ command: 'npm run build' });
      if (built.success !== true) throw new Error('HEPHAESTUS_BUILD_FAILED');
    }
    result = {
      status: 'commands_passed',
      stages: [
        { id: 'install', status: 'passed', reused: install.reused === true },
        { id: 'build', status: 'passed', reused: reusedBuild.reused === true },
        { id: 'test', status: 'not_run', reused: false }
      ]
    };
  } else {
    result = await runNinjaBuildPlan({
      files: prepared.snapshotFiles,
      runtimeProfile: prepared.runtimeProfile,
      workspaceRevision: 1,
      executeCommand,
      reuseDependencyInstall: method.reuseInstall
        ? () => agent.inspectDependencyReuse({ identity: prepared.installIdentity, workspaceSnapshot: prepared.snapshot, binaryAssets: [], missionFence: prepared.missionFence })
        : null,
      recordDependencyInstall: () => agent.recordDependencyInstall({ identity: prepared.installIdentity }),
      reuseVerifiedBuild: method.reuseBuild
        ? () => agent.inspectVerifiedBuildReuse({ key: prepared.buildIdentity, workspaceSnapshot: prepared.snapshot, binaryAssets: [], missionFence: prepared.missionFence })
        : null
    });
  }
  const testRan = method.runTest === true && result.stages.some(stage => stage.id === 'test' && stage.status === 'passed');
  const latencyMs = Date.now() - started;
  const after = await agent.observeComputer(prepared.missionFence);
  let output = '';
  try { output = readFileSync(path.join(computer.workspace, 'dist', 'out.txt'), 'utf8'); } catch { output = ''; }
  return {
    methodId: method.id,
    result,
    latencyMs,
    testRan,
    testPassed: method.runTest === true && result.stages.find(stage => stage.id === 'test')?.status === 'passed',
    output,
    outputMatches: output === prepared.token,
    outputDigest: sha(output),
    identity: prepared.buildIdentity,
    diskFreeBytes: after.diskFreeBytes ?? before.diskFreeBytes ?? null,
    availableMemoryBytes: after.availableMemoryBytes ?? before.availableMemoryBytes ?? null,
    reusedBuild: result.stages.find(stage => stage.id === 'build')?.reused === true,
    reusedInstall: result.stages.find(stage => stage.id === 'install')?.reused === true
  };
}

async function independentlyVerify(computer, prepared, measurement) {
  const method = HEPHAESTUS_METHODS[measurement.methodId];
  const probe = await computer.agent.executeTerminalSerial({
    command: 'npm test', cwd: '/workspace', timeoutSeconds: 60
  }, prepared.snapshot, [], prepared.missionFence);
  let output = '';
  try { output = readFileSync(path.join(computer.workspace, 'dist', 'out.txt'), 'utf8'); } catch { output = ''; }
  return independentVerification({
    method,
    testRan: measurement.testRan,
    testPassed: probe.success === true && probe.exitCode === 0 && measurement.testPassed === true,
    outputMatches: output === prepared.token,
    identityMatch: measurement.identity === prepared.buildIdentity
  });
}

async function recordVerifiedBuild(computer, prepared) {
  const capture = await computer.agent.captureBuildArtifacts({ workspaceRevision: 1, planDigest: prepared.plan.digest });
  assert.equal(capture.status, 'captured', JSON.stringify(capture));
  await computer.agent.recordReusableProjectBuild({
    key: prepared.buildIdentity,
    artifactDigest: capture.manifest.artifactDigest,
    planDigest: prepared.plan.digest,
    environmentDigest: prepared.genome.compatibilityDigest
  });
  return capture.manifest.artifactDigest;
}

test('cheap reuse requires identity, dist, artifact and a later independent test', () => {
  assert.equal(cheapBuildReuseEligible({ identityMatch: true, distPresent: true, artifactPresent: true, hasIndependentTest: true }), true);
  assert.equal(cheapBuildReuseEligible({ identityMatch: true, distPresent: true, artifactPresent: true, hasIndependentTest: false }), false);
  assert.equal(independentVerification({
    method: 'reuse_all', testRan: false, testPassed: true, outputMatches: true, identityMatch: true
  }).status, 'failed');
  assert.deepEqual(paretoCandidates([
    { candidateId: 'fast-unverified', eligible: false, latencyMs: 10, verificationStrength: 0 },
    { candidateId: 'reuse-build-retest', eligible: true, latencyMs: 40, verificationStrength: 2 },
    { candidateId: 'install-reuse', eligible: true, latencyMs: 80, verificationStrength: 2 }
  ]), ['reuse-build-retest']);
});

test('a matching verified build skips rebuild only when a later test still runs', async () => {
  const snapshotFiles = [
    { path: 'package.json', content: JSON.stringify({
      name: 'reuse-build', packageManager: 'npm@11.6.2',
      dependencies: { leftpad: '1.0.0' },
      scripts: { build: 'node build.mjs', test: 'node test.mjs' }
    }) }
  ].map(file => ({ ...file, sha256: sha(file.content) }));
  const executed = [];
  const runtimeBody = {
    schema: 'nyaninja/runtime-capability-profile/v1', status: 'verified', source: 'isolated_execution_container',
    tools: {
      node: { status: 'available', version: '22.24.0' },
      npm: { status: 'available', version: '11.6.2' },
      python3: { status: 'available', version: '3.13.1' },
      git: { status: 'available', version: '2.47.0' }
    }
  };
  const runtimeProfile = { ...runtimeBody, digest: sha(JSON.stringify(runtimeBody)) };
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    runtimeProfile,
    reuseDependencyInstall: async () => ({
      reused: true, identity: 'a'.repeat(64), success: true, exitCode: 0, stdout: 'reused', stderr: '',
      workspaceExportComplete: true, workspaceFiles: snapshotFiles
    }),
    reuseVerifiedBuild: async () => ({
      reused: true, independentVerificationRequired: true, identity: 'b'.repeat(64),
      success: true, exitCode: 0, stdout: 'reused-build', stderr: '',
      workspaceExportComplete: true, workspaceFiles: snapshotFiles
    }),
    executeCommand: async input => {
      executed.push(input.command);
      return { success: true, exitCode: 0, stdout: 'ok', stderr: '', workspaceExportComplete: true, workspaceFiles: snapshotFiles };
    }
  });
  assert.deepEqual(executed, ['npm test']);
  assert.equal(result.stages.find(stage => stage.id === 'build')?.reused, true);
  assert.equal(result.stages.find(stage => stage.id === 'test')?.reused, false);
  assert.equal(result.status, 'commands_passed');
});

test('HEPHAESTUS measures isolated Linux build candidates and reuses a verified improvement', { skip: !npmUsable }, async () => {
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'hephaestus-mission', runId: 'hephaestus-run', attemptId: 'hephaestus-attempt', generation: 1 };
  const computers = {
    baseline: localComputer(),
    reuse_build_retest: localComputer(),
    reuse_all: localComputer()
  };
  try {
    const prepared = {};
    for (const [id, computer] of Object.entries(computers)) {
      prepared[id] = await prepareComputer(computer, 'warm', missionFence);
      const cold = await runMethod(computer, prepared[id], HEPHAESTUS_METHODS.baseline_install_reuse);
      assert.equal(cold.result.status, 'commands_passed', JSON.stringify(cold.result.stages));
      await recordVerifiedBuild(computer, prepared[id]);
    }

    const baseline = await runMethod(computers.baseline, prepared.baseline, HEPHAESTUS_METHODS.baseline_install_reuse);
    const candidateA = await runMethod(computers.reuse_build_retest, prepared.reuse_build_retest, HEPHAESTUS_METHODS.reuse_build_retest);
    const candidateB = await runMethod(computers.reuse_all, prepared.reuse_all, HEPHAESTUS_METHODS.reuse_all);

    const verifyA = await independentlyVerify(computers.reuse_build_retest, prepared.reuse_build_retest, candidateA);
    const verifyB = independentVerification({
      method: 'reuse_all', testRan: false, testPassed: true, outputMatches: candidateB.outputMatches, identityMatch: true
    });
    const verifyBaseline = await independentlyVerify(computers.baseline, prepared.baseline, baseline);

    assert.equal(baseline.result.status, 'commands_passed');
    assert.equal(baseline.reusedInstall, true);
    assert.equal(baseline.reusedBuild, false);
    assert.equal(candidateA.result.status, 'commands_passed');
    assert.equal(candidateA.reusedBuild, true);
    assert.equal(candidateA.testRan, true);
    assert.equal(verifyA.status, 'passed');
    assert.equal(verifyB.status, 'failed');
    assert.equal(verifyBaseline.status, 'passed');

    const cycle = createMissionEvolutionCycle({
      missionId: 'hephaestus-mission',
      projectId: 'hephaestus-project',
      cycleId: 'generation-1',
      parentInstanceId: 'operator-main',
      baseSha: BASE_SHA,
      objective: { metric: 'latency_ms', direction: 'minimize', minImprovement: FROZEN_MIN_EFFECT_MS },
      baseline: { latency_ms: baseline.latencyMs },
      acceptance: { requiredChecks: ['correctness', 'independent_test', 'identity_bound'] },
      budget: { maxCandidates: 2, maxParallelism: 2, maxCostUnits: 120000, maxWallMs: 120000 },
      candidates: [
        { candidateId: 'reuse-build-retest', instanceId: 'cand-a', hypothesis: 'Reuse a verified build output and retest.', variant: 'reuse-build-retest' },
        { candidateId: 'reuse-all', instanceId: 'cand-b', hypothesis: 'Reuse build output and skip the test.', variant: 'reuse-all' }
      ]
    });
    const taskPlan = createMissionEvolutionTaskPlan({
      cycle,
      candidateCapability: { id: 'evolution.candidate', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write' },
      candidatePermissions: ['workspace.write'],
      evaluatorCapability: { id: 'evolution.evaluate', version: '1.0.0', permissions: ['evidence.read'], maxRisk: 'read' },
      evaluatorPermissions: ['evidence.read']
    });
    assert.equal(taskPlan.plan.tasks.at(-1).id, 'evaluate_generation');

    const check = (id, status, evidence) => ({ id, status, evidenceDigest: sha(evidence) });
    const results = [
      {
        candidateId: 'reuse-build-retest', instanceId: 'cand-a', candidateSha: 'b'.repeat(40), baseSha: BASE_SHA,
        status: 'completed', metrics: { latency_ms: candidateA.latencyMs }, costUnits: candidateA.latencyMs, wallMs: candidateA.latencyMs,
        benchmarkDigest: sha('bench-a:' + candidateA.latencyMs), verificationDigest: sha('verify-a:' + verifyA.status),
        independentReviewerId: 'hephaestus-reviewer',
        checks: [
          check('correctness', candidateA.outputMatches ? 'passed' : 'failed', candidateA.outputDigest),
          check('independent_test', verifyA.status === 'passed' ? 'passed' : 'failed', verifyA.reason ?? 'passed'),
          check('identity_bound', 'passed', prepared.reuse_build_retest.buildIdentity)
        ]
      },
      {
        candidateId: 'reuse-all', instanceId: 'cand-b', candidateSha: 'c'.repeat(40), baseSha: BASE_SHA,
        status: 'completed', metrics: { latency_ms: candidateB.latencyMs }, costUnits: candidateB.latencyMs, wallMs: candidateB.latencyMs,
        benchmarkDigest: sha('bench-b:' + candidateB.latencyMs), verificationDigest: sha('verify-b:' + verifyB.status),
        independentReviewerId: 'hephaestus-reviewer',
        checks: [
          check('correctness', candidateB.outputMatches ? 'passed' : 'failed', candidateB.outputDigest),
          check('independent_test', 'failed', 'METHOD_SKIPPED_INDEPENDENT_TEST'),
          check('identity_bound', 'passed', prepared.reuse_all.buildIdentity)
        ]
      }
    ];
    const decision = evaluateMissionEvolutionCycle({ cycle, results });
    const frontier = paretoCandidates([
      { candidateId: 'reuse-build-retest', eligible: verifyA.status === 'passed', latencyMs: candidateA.latencyMs, verificationStrength: 2 },
      { candidateId: 'reuse-all', eligible: verifyB.status === 'passed', latencyMs: candidateB.latencyMs, verificationStrength: 0 }
    ]);
    assert.deepEqual(frontier, ['reuse-build-retest']);
    assert.equal(decision.selectedCandidateId, 'reuse-build-retest', JSON.stringify({
      baselineMs: baseline.latencyMs, candidateAMs: candidateA.latencyMs, candidateBMs: candidateB.latencyMs, decision
    }));

    const cases = [
      { caseId: 'discovery-1', token: 'alpha', split: 'discovery' },
      { caseId: 'discovery-2', token: 'bravo', split: 'discovery' },
      { caseId: 'discovery-3', token: 'charlie', split: 'discovery' },
      { caseId: 'holdout-1', token: 'delta', split: 'holdout' },
      { caseId: 'holdout-2', token: 'echo', split: 'holdout' }
    ];
    const discovery = [];
    const holdout = [];
    const conditions = {
      environmentDigest: prepared.baseline.genome.compatibilityDigest,
      evaluatorDigest: sha('hephaestus-independent-npm-test'),
      toolchainDigest: prepared.baseline.runtimeProfile.digest,
      randomizationDigest: sha('hephaestus-fixed-order'),
      controlSetDigest: sha('install-reuse-always-build-and-test')
    };
    const baselineSourceDigest = sha('baseline_install_reuse');
    const treatmentSourceDigest = sha('reuse_build_retest');
    for (const item of cases) {
      const computer = localComputer();
      try {
        const casePrepared = await prepareComputer(computer, item.token, missionFence);
        const cold = await runMethod(computer, casePrepared, HEPHAESTUS_METHODS.baseline_install_reuse);
        assert.equal(cold.result.status, 'commands_passed');
        await recordVerifiedBuild(computer, casePrepared);
        const baseMeasure = await runMethod(computer, casePrepared, HEPHAESTUS_METHODS.baseline_install_reuse);
        const treatMeasure = await runMethod(computer, casePrepared, HEPHAESTUS_METHODS.reuse_build_retest);
        const verified = await independentlyVerify(computer, casePrepared, treatMeasure);
        assert.equal(verified.status, 'passed');
        const pair = {
          caseId: item.caseId,
          inputDigest: sha('input:' + item.token),
          baseline: causalArmFromMeasurement({
            measurement: baseMeasure, sourceDigest: baselineSourceDigest,
            artifactDigest: sha('base-artifact:' + item.caseId + ':' + baseMeasure.outputDigest), conditions
          }),
          treatment: causalArmFromMeasurement({
            measurement: treatMeasure, sourceDigest: treatmentSourceDigest,
            artifactDigest: sha('treat-artifact:' + item.caseId + ':' + treatMeasure.outputDigest), conditions
          })
        };
        (item.split === 'discovery' ? discovery : holdout).push(pair);
      } finally { computer.cleanup(); }
    }

    const experiment = {
      schema: CAUSAL_EXPERIMENT_SCHEMA,
      projectId: 'hephaestus-project',
      runId: 'hephaestus-run',
      createdAt: '2026-12-24T20:00:00.000Z',
      hypothesis: {
        id: 'reuse-verified-build',
        statement: 'Reusing a verified build output and retesting reduces compatible project_build latency.',
        taskType: 'linux-project-build',
        failureSignature: 'repeated-compatible-rebuild',
        metricId: 'latency-ms',
        direction: 'lower',
        minEffect: FROZEN_MIN_EFFECT_MS
      },
      intervention: {
        id: 'reuse-build-retest',
        description: 'Skip rebuild only when environment, plan, workspace, dist and artifact identity match; always retest.',
        patchDigest: sha('reuse-build-retest-patch'),
        baselineSourceDigest,
        treatmentSourceDigest
      },
      conditions,
      discovery,
      holdout
    };
    experiment.verifier = {
      status: 'passed', independent: true, id: 'hephaestus-reviewer',
      experimentDigest: causalExperimentDigest(experiment),
      evidenceDigest: sha(canonicalEvidence(discovery, holdout)),
      verifiedAt: '2026-12-24T20:05:00.000Z'
    };
    const evaluated = evaluateCausalExperiment(experiment);
    const journal = new RunJournal({
      runId: 'hephaestus-run', projectId: 'hephaestus-project', missionId: 'hephaestus-mission', store: memoryJournalStore()
    });
    if (evaluated.status === 'admitted') {
      const recorded = await recordCausalExperiment({ journal, experiment });
      assert.equal(recorded.status, 'admitted');
      const lessons = await findCausalLessons({
        journal, projectId: 'hephaestus-project', taskType: 'linux-project-build',
        failureSignature: 'repeated-compatible-rebuild',
        environmentDigest: conditions.environmentDigest,
        evaluatorDigest: conditions.evaluatorDigest,
        toolchainDigest: conditions.toolchainDigest
      });
      assert.equal(lessons.length, 1);
    } else {
      assert.equal(evaluated.reason, 'EFFECT_DID_NOT_REPLICATE_ON_HOLDOUT');
    }

    const later = localComputer();
    try {
      const laterPrepared = await prepareComputer(later, 'warm', {
        ...missionFence, missionId: 'hephaestus-later-mission', runId: 'hephaestus-later-run', attemptId: 'hephaestus-later-attempt'
      });
      const laterCold = await runMethod(later, laterPrepared, HEPHAESTUS_METHODS.baseline_install_reuse);
      assert.equal(laterCold.result.status, 'commands_passed');
      await recordVerifiedBuild(later, laterPrepared);
      const laterWarm = await runMethod(later, laterPrepared, HEPHAESTUS_METHODS.reuse_build_retest);
      const laterVerify = await independentlyVerify(later, laterPrepared, laterWarm);
      assert.equal(laterWarm.reusedBuild, true);
      assert.equal(laterWarm.testRan, true);
      assert.equal(laterVerify.status, 'passed');
      const poisoned = await later.agent.inspectVerifiedBuildReuse({
        key: '0'.repeat(64), workspaceSnapshot: laterPrepared.snapshot, binaryAssets: [], missionFence
      });
      assert.equal(poisoned.reused, false);
    } finally { later.cleanup(); }

    process.stdout.write(JSON.stringify({
      schema: 'nyaninja/hephaestus-linux-execution-report/v1',
      baselineMs: baseline.latencyMs,
      reuseBuildRetestMs: candidateA.latencyMs,
      reuseAllMs: candidateB.latencyMs,
      selected: decision.selectedCandidateId,
      causalStatus: evaluated.status,
      causalReason: evaluated.reason,
      discoveryMedianEffect: evaluated.discovery?.medianEffect ?? null,
      holdoutMedianEffect: evaluated.holdout?.medianEffect ?? null
    }) + '\n');
  } finally {
    for (const computer of Object.values(computers)) computer.cleanup();
  }
});

function canonicalEvidence(discovery, holdout) {
  return JSON.stringify({ discovery: discovery.map(pair => pair.caseId), holdout: holdout.map(pair => pair.caseId) });
}
