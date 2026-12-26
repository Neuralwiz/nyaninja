import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const { NyaNinjaRepairSandbox } = await import('../src/runner/repair-sandbox-agent.mjs');
const { composeEnvironmentGenome, dependencyPreparationIdentity, runtimeProfileFromComputerObservation } = await import('../src/core/environment-genome.mjs');
const { createActionIdentity } = await import('../src/core/action-memory.mjs');
const { createCandidateVerificationContract } = await import('../src/core/candidate-verification-contract.mjs');
const { createNinjaBuildPlan, runNinjaBuildPlan } = await import('../src/build/ninja-build-plan.mjs');
const { runComputationalContinuityExperiment } = await import('../src/core/computational-continuity-mission.mjs');
const { preserveRecoveryIntegrity, laboratoryReuseBenefit } = await import('../src/core/computational-continuity.mjs');
const { RunJournal } = await import('../src/core/journal.mjs');
const { createPatternEngine } = await import('../src/patterns/pattern-engine.mjs');
const { createCognitiveSkillEngine } = await import('../src/reality/cognitive-skill-engine.mjs');

const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;
const npmUsable = usable && spawnSync('npm', ['--version']).status === 0;
const bwrapUsable = usable && spawnSync('bwrap', ['--version']).status === 0;
const sha = value => createHash('sha256').update(value).digest('hex');
const missionOne = { projectId: 'a'.repeat(32), missionId: 'continuity-one', runId: 'run-one', attemptId: 'attempt-one', generation: 1 };
const missionTwo = { projectId: 'a'.repeat(32), missionId: 'continuity-two', runId: 'run-two', attemptId: 'attempt-two', generation: 1 };

async function readStdinText(stdin) {
  const reader = stdin.getReader();
  const chunks = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function nodeBindRoots(execPath) {
  if (execPath.startsWith('/exec-daemon/')) return ['/exec-daemon'];
  if (execPath.startsWith('/opt/hostedtoolcache/')) return ['/opt/hostedtoolcache'];
  const dir = path.dirname(execPath);
  if (dir.startsWith('/usr/') || dir === '/bin' || dir === '/usr/bin' || dir === '/usr/local/bin') return [];
  return [dir];
}

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-continuity-'));
  const workspace = path.join(root, 'workspace');
  const laboratory = path.join(root, 'lab');
  const worlds = path.join(root, 'worlds');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(laboratory, { recursive: true });
  mkdirSync(worlds, { recursive: true });
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
  delete env.npm_config_prefix;
  delete env.NPM_CONFIG_PREFIX;
  const mapPath = value => typeof value === 'string'
    ? value.replaceAll('/workspace', workspace).replaceAll('/opt/nyaninja-lab', laboratory).replaceAll('/opt/nyaninja-worlds', worlds)
    : value;
  const container = {
    running: true,
    async setInactivityTimeout() {},
    async snapshotContainer() { throw new Error('no snapshots locally'); },
    async stop() { container.running = false; },
    async start() { container.running = true; },
    async exec(argv, { cwd, stdin } = {}) {
      const mappedArgv = argv.map(mapPath);
      const mappedCwd = !cwd || cwd === '/workspace' ? workspace : mapPath(cwd);
      const child = spawn(mappedArgv[0], mappedArgv.slice(1), { cwd: mappedCwd, env });
      if (stdin) Readable.from([mapPath(await readStdinText(stdin))]).pipe(child.stdin); else child.stdin.end();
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
    put: async (key, value) => { rows.set(key, value); },
    delete: async key => { rows.delete(key); }
  } };
  agent.env = { REPAIR_COORDINATOR: { getByName: () => ({ assertMissionRunFence: async () => true }) } };
  agent.terminalQueue = Promise.resolve();
  return { agent, workspace, laboratory, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function localRepairComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-repair-continuity-'));
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const env = { ...process.env };
  delete env.npm_config_prefix;
  const container = {
    running: true,
    images: { base: 'local' },
    async setInactivityTimeout() {},
    async start() { container.running = true; },
    async exec(argv, { cwd, stdin } = {}) {
      const mappedArgv = argv.map(arg => {
        if (typeof arg !== 'string') return arg;
        if (arg === '/usr/local/bin/node') return process.execPath;
        return arg.replaceAll('/workspace', workspace);
      });
      const bwrapIndex = mappedArgv.indexOf('bwrap');
      if (bwrapIndex >= 0) {
        for (const bindRoot of nodeBindRoots(process.execPath).reverse()) {
          mappedArgv.splice(bwrapIndex + 1, 0, '--ro-bind-try', bindRoot, bindRoot);
        }
      }
      const mappedCwd = !cwd || cwd === '/workspace' ? workspace : cwd;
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
  rows.set('nyaninja:repair-sandbox:network-policy:v1', 'deny-public-egress-v1');
  const sandbox = Object.create(NyaNinjaRepairSandbox.prototype);
  sandbox.ctx = { container, storage: {
    get: async key => rows.get(key),
    put: async (key, value) => { rows.set(key, value); }
  } };
  sandbox.startPromise = null;
  return { sandbox, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function hashed(pathName, content) {
  return { path: pathName, content, sha256: sha(content) };
}

test('second compatible mission reuses verified work after container restore', { skip: !npmUsable || !bwrapUsable }, async () => {
  const computer = localComputer();
  const repair = localRepairComputer();
  const { agent, workspace, laboratory } = computer;
  try {
    const npmVersion = spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(path.join(workspace, 'src'), { recursive: true });
    mkdirSync(path.join(workspace, 'tests'), { recursive: true });
    const candidateSource = 'export function add(a, b) { return a + b; }\n';
    const testSource = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n';
    writeFileSync(path.join(workspace, 'src', 'add.mjs'), candidateSource);
    writeFileSync(path.join(workspace, 'tests', 'add.test.mjs'), testSource);
    writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({
      name: 'continuity-fixture', version: '1.0.0', type: 'module', packageManager: 'npm@' + npmVersion,
      dependencies: { ms: '2.1.3' },
      scripts: {
        build: 'node -e "const fs=require(\'fs\'); fs.mkdirSync(\'dist\',{recursive:true}); fs.writeFileSync(\'dist/add.mjs\', fs.readFileSync(\'src/add.mjs\'))"',
        test: 'node --test tests/add.test.mjs'
      }
    }));
    const snapshotFiles = () => ['package.json', 'src/add.mjs', 'tests/add.test.mjs'].map(file => hashed(file, readFileSync(path.join(workspace, file), 'utf8')));
    let snapshot = { schema: 'nyaninja/project-execution-snapshot/v1', revision: 1, files: snapshotFiles(), totalBytes: 0 };
    snapshot.totalBytes = snapshot.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
    const observe = await agent.observeComputer(missionOne);
    const runtimeProfile = runtimeProfileFromComputerObservation(observe);
    const plan = createNinjaBuildPlan({ files: snapshot.files, runtimeProfile });
    const genome = composeEnvironmentGenome({
      observation: observe, workspaceDigest: plan.workspaceDigest, securityProfile: 'execution_internet'
    });
    const sourceRevision = sha(snapshot.files.map(file => file.sha256).join(''));
    const policyDigest = sha('continuity-policy');
    const budget = { projectId: missionOne.projectId, remainingUsd: 4.25 };
    let evidenceDigest = null;
    let worldId = null;
    let installCommands = 0;
    const journal = new RunJournal({ runId: 'continuity-run', missionId: missionTwo.missionId, projectId: missionOne.projectId });
    const skillEngine = createCognitiveSkillEngine({ journal, patternEngine: createPatternEngine({ journal }) });

    const runBuild = async (fence, { corruptedCache = false } = {}) => {
      const started = Date.now();
      let cacheHits = 0;
      let testRan = false;
      const built = await runNinjaBuildPlan({
        files: snapshot.files, runtimeProfile, workspaceRevision: snapshot.revision,
        executeCommand: async input => {
          if (input.commandId === 'install') installCommands += 1;
          if (input.commandId === 'test') testRan = true;
          return agent.executeTerminalSerial({ command: input.command, cwd: '/workspace', timeoutSeconds: 90 }, snapshot, [], fence);
        },
        reuseDependencyInstall: async ({ lockfileDigest, runtimeProfileDigest, workspaceDigest }) => {
          const identity = dependencyPreparationIdentity({
            environmentDigest: genome.compatibilityDigest,
            lockfileDigest: lockfileDigest ?? workspaceDigest,
            runtimeProfileDigest,
            buildRoot: ''
          });
          const reused = await agent.inspectDependencyReuse({
            identity, buildRoot: '', workspaceSnapshot: snapshot, missionFence: fence
          });
          if (reused?.reused === true) cacheHits += 1;
          return reused;
        },
        recordDependencyInstall: async ({ lockfileDigest, runtimeProfileDigest, workspaceDigest }) => {
          const identity = dependencyPreparationIdentity({
            environmentDigest: genome.compatibilityDigest,
            lockfileDigest: lockfileDigest ?? workspaceDigest,
            runtimeProfileDigest,
            buildRoot: ''
          });
          await agent.recordDependencyInstall({ identity });
        },
        reuseAction: async ({ kind, command, workspaceDigest, runtimeProfileDigest }) => {
          const identity = createActionIdentity({
            kind, command, inputsDigest: workspaceDigest, environmentDigest: genome.compatibilityDigest,
            toolchainDigest: runtimeProfileDigest, policyDigest, projectId: fence.projectId
          });
          return agent.inspectActionMemory({
            identity, workspaceSnapshot: snapshot, missionFence: fence, corruptedCache
          });
        },
        recordAction: async ({ kind, command, workspaceDigest, runtimeProfileDigest, stdout, stderr }) => {
          const identity = createActionIdentity({
            kind, command, inputsDigest: workspaceDigest, environmentDigest: genome.compatibilityDigest,
            toolchainDigest: runtimeProfileDigest, policyDigest, projectId: fence.projectId
          });
          const logsDigest = sha(String(stdout ?? '') + '\n' + String(stderr ?? ''));
          await agent.recordActionMemory({ identity, logsDigest, artifacts: snapshot.files, missionId: fence.missionId });
        }
      });
      return {
        status: built.status === 'commands_passed' ? 'ok' : 'failed',
        reason: built.status,
        installationMs: Date.now() - started,
        cacheHits,
        testRan,
        built
      };
    };

    const verify = async () => {
      const contract = createCandidateVerificationContract({
        candidateId: 'continuity-add',
        candidateFiles: [hashed('src/add.mjs', candidateSource)],
        baselineFiles: [hashed('src/add.mjs', candidateSource)],
        acceptanceTests: [hashed('check.mjs', 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./src/add.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n')],
        environmentDigest: sha('repair-env'),
        artifactDigest: sha(candidateSource)
      });
      const evaluated = await repair.sandbox.evaluateLaboratoryCandidate({ contract, timeoutMs: 20_000 });
      evidenceDigest = evaluated.verification?.digest ?? sha(JSON.stringify(evaluated.verification ?? {}));
      return {
        status: evaluated.verification?.status === 'accepted' ? 'ok' : 'failed',
        correctness: evaluated.testPassed ? 'passed' : 'failed',
        evaluated
      };
    };

    const adapters = {
      async establishMissionOne() {
        const established = await agent.establishProjectWorld({
          projectId: missionOne.projectId, name: 'baseline', kind: 'baseline',
          sourceRevision, environmentGenomeDigest: genome.compatibilityDigest,
          acceptanceTests: [hashed('tests/add.test.mjs', testSource)],
          wakeRecipe: {
            permissionScope: ['laboratory.wake.observe'],
            services: [],
            sourceRevision,
            environmentGenomeDigest: genome.compatibilityDigest
          }
        }, missionOne);
        worldId = established.world.worldId;
        await agent.materializeLaboratoryRepository({
          projectId: missionOne.projectId, sourceRevision,
          files: [hashed('README.md', 'continuity\n')],
          missionFence: missionOne
        });
        return { status: established.status, worldId };
      },
      async runMissionOneBuild() { return runBuild(missionOne); },
      async independentlyVerify() { return verify(); },
      async shutdownExecutionContainer() { return agent.stopLaboratoryContainer(); },
      async restoreProjectWorld({ snapshotExpired } = {}) {
        if (snapshotExpired) {
          const expired = await agent.expireProjectWorldSnapshot({ name: 'baseline' });
          return { status: 'ok', worldIdentityPreserved: expired.worldIdentityPreserved, processesPreserved: false };
        }
        return agent.restoreProjectWorld({
          name: 'baseline', workspaceSnapshot: snapshot, laboratoryFiles: [hashed('README.md', 'continuity\n')], missionFence: missionTwo
        });
      },
      async wakeRequiredServices({ incompatibleEnvironment } = {}) {
        if (incompatibleEnvironment) {
          return agent.wakeAndReconcile({
            name: 'baseline', sourceRevision, environmentGenomeDigest: sha('other-genome'),
            permissionScope: ['laboratory.wake.observe'], services: [], missionFence: missionTwo,
            filesystemRematerialized: true
          });
        }
        const woken = await agent.wakeAndReconcile({
          name: 'baseline', sourceRevision, environmentGenomeDigest: genome.compatibilityDigest,
          permissionScope: ['laboratory.wake.observe'], services: [], missionFence: missionTwo,
          filesystemRematerialized: true
        });
        return { ...woken, processesPreserved: false };
      },
      async runMissionTwoReuse({ corruptedCache, staleLease, concurrent } = {}) {
        if (staleLease) {
          agent.env.REPAIR_COORDINATOR = { getByName: () => ({ assertMissionRunFence: async () => { throw new Error('MISSION_RUN_FENCE_REJECTED'); } }) };
          try {
            await agent.observeComputer(missionTwo);
            return { status: 'failed', accepted: true };
          } catch {
            agent.env.REPAIR_COORDINATOR = { getByName: () => ({ assertMissionRunFence: async () => true }) };
            return { status: 'ok', accepted: false };
          }
        }
        if (corruptedCache) {
          const identity = createActionIdentity({
            kind: 'install', command: 'npm install --no-save --package-lock=false --no-audit --no-fund',
            inputsDigest: plan.workspaceDigest, environmentDigest: genome.compatibilityDigest,
            toolchainDigest: runtimeProfile.digest, policyDigest, projectId: missionTwo.projectId
          });
          await agent.recordActionMemory({
            identity, logsDigest: sha('install-logs'), artifacts: snapshot.files, missionId: missionTwo.missionId
          });
          const inspected = await agent.inspectActionMemory({
            identity, workspaceSnapshot: snapshot, missionFence: missionTwo, corruptedCache: true
          });
          return { status: 'ok', reused: inspected.reused === true, cacheHits: 0 };
        }
        if (concurrent) {
          const identity = createActionIdentity({
            kind: 'install', command: 'npm install --no-save --package-lock=false --no-audit --no-fund',
            inputsDigest: plan.workspaceDigest, environmentDigest: genome.compatibilityDigest,
            toolchainDigest: runtimeProfile.digest, policyDigest, projectId: missionTwo.projectId
          });
          let sideEffects = 0;
          const [first, second] = await Promise.all([
            agent.runActionSingleFlight(identity.identity, async () => ({ sideEffect: ++sideEffects })),
            agent.runActionSingleFlight(identity.identity, async () => ({ sideEffect: ++sideEffects }))
          ]);
          return { status: 'ok', duplicatedSideEffects: first.sideEffect !== second.sideEffect, cacheHits: 1 };
        }
        return runBuild(missionTwo, { corruptedCache });
      },
      async runMissionTwoRetest() {
        const tested = await agent.executeTerminalSerial({ command: 'npm test', cwd: '/workspace', timeoutSeconds: 60 }, snapshot, [], missionTwo);
        return { status: tested.success === true && tested.exitCode === 0 ? 'ok' : 'failed', testRan: true, tested };
      },
      async recordContinuityEvidence({ metrics }) {
        const continuity = await agent.inspectComputationalContinuity({ projectId: missionOne.projectId });
        const laboratoryInspect = await agent.inspectLaboratoryRepository({
          workspaceDigest: plan.workspaceDigest, workspaceFileCount: snapshot.files.length
        });
        const recoveryIntegrity = preserveRecoveryIntegrity({
          before: { projectId: missionOne.projectId, missionId: missionOne.missionId, remainingUsd: budget.remainingUsd, evidenceDigest, worldId },
          after: { projectId: missionTwo.projectId, missionId: missionTwo.missionId, remainingUsd: budget.remainingUsd, evidenceDigest, worldId: continuity.worlds.find(world => world.name === 'baseline')?.worldId },
          processesPreserved: false
        });
        await journal.append({
          kind: 'tool', name: 'project_build', status: 'ok',
          input: { missionId: missionTwo.missionId }, output: { cacheHit: metrics.cacheHits > 0 }
        });
        const receipt = journal.entries.at(-1);
        const benefit = laboratoryReuseBenefit({
          coldMs: metrics.coldMs, warmMs: metrics.restoredMs, cacheHits: metrics.cacheHits,
          independentVerification: { status: 'passed', independent: true }
        });
        if (benefit.eligible) {
          await skillEngine.recordLaboratoryReuseExperience({
            experience: {
              cacheHits: metrics.cacheHits, measuredBenefit: true,
              coldMs: metrics.coldMs, warmMs: metrics.restoredMs, evidenceDigest,
              independentVerification: { status: 'passed', independent: true }
            },
            sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
          });
        }
        return {
          status: continuity.status === 'ok' && laboratoryInspect.status === 'ok' && existsSync(path.join(laboratory, 'README.md')) ? 'ok' : 'failed',
          recoveryIntegrity,
          continuity,
          skillRecorded: benefit.eligible
        };
      }
    };

    const cold = await runComputationalContinuityExperiment({ adapters });
    assert.equal(cold.status, 'passed', JSON.stringify(cold.receipts.map(row => ({ step: row.step, status: row.status, reason: row.output?.reason ?? row.reason }))));
    assert.equal(cold.secondMissionReused, true);
    assert.equal(cold.metrics.correctness, 'passed');
    assert.equal(cold.processesPreserved, false);
    assert.ok(cold.metrics.coldMs >= 0);
    assert.ok(cold.metrics.restoredMs >= 0);
    assert.equal(installCommands, 1);
    const retrieved = await skillEngine.retrieveSkills({ query: 'Reuse laboratory install after restore' });
    // Timing can make a restored run slower than the cold run. Reuse itself is
    // already asserted above; the experience record is required only when the
    // measured benefit gate actually passed.
    if (cold.metrics.cacheHits > 0 && cold.metrics.restoredMs <= cold.metrics.coldMs) {
      assert.equal(retrieved.some(item => item.schema === 'nyaninja/laboratory-reuse-experience/v1'), true);
    }

    const expired = await runComputationalContinuityExperiment({ adapters, inject: { snapshotExpiration: true } });
    assert.equal(expired.status, 'passed', JSON.stringify(expired.reason ?? expired.receipts.map(row => row.step)));
    const corrupted = await runComputationalContinuityExperiment({ adapters, inject: { corruptedCache: true } });
    assert.equal(corrupted.status, 'passed');
    const concurrent = await runComputationalContinuityExperiment({ adapters, inject: { concurrentRequests: true } });
    assert.equal(concurrent.status, 'passed');
    const stale = await runComputationalContinuityExperiment({ adapters, inject: { staleLease: true } });
    assert.equal(stale.status, 'passed');
    const incompatible = await runComputationalContinuityExperiment({ adapters, inject: { incompatibleEnvironment: true } });
    assert.equal(incompatible.status, 'failed');
    assert.equal(incompatible.incompatibleEnvironmentRejected, true);
  } finally {
    computer.cleanup();
    repair.cleanup();
  }
});
