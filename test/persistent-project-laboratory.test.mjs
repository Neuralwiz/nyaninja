import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const { NyaNinjaRepairSandbox } = await import('../src/runner/repair-sandbox-agent.mjs');
const { composeEnvironmentGenome, runtimeProfileFromComputerObservation } = await import('../src/core/environment-genome.mjs');
const { createActionIdentity } = await import('../src/core/action-memory.mjs');
const { createCandidateVerificationContract } = await import('../src/core/candidate-verification-contract.mjs');
const { runLaboratoryAcceptanceMission } = await import('../src/core/laboratory-mission.mjs');
const { createNinjaBuildPlan, runNinjaBuildPlan } = await import('../src/build/ninja-build-plan.mjs');

const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;
const npmUsable = usable && spawnSync('npm', ['--version']).status === 0;
const bwrapUsable = usable && spawnSync('bwrap', ['--version']).status === 0;
const sha = value => createHash('sha256').update(value).digest('hex');
const missionFence = { projectId: 'a'.repeat(32), missionId: 'lab-mission', runId: 'lab-run', attemptId: 'lab-attempt', generation: 1 };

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
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-lab-'));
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
    getTcpPort: port => ({ fetch: (input, init) => fetch(new Request(String(input instanceof Request ? input.url : input).replace('//localhost:', '//127.0.0.1:'), input instanceof Request ? input : init)) }),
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
  return { agent, root, workspace, laboratory, worlds, rows, cleanup: () => { spawnSync('bash', ['-c', 'pkill -f "http.server" || true']); rmSync(root, { recursive: true, force: true }); } };
}

function localRepairComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-repair-lab-'));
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
        for (const root of nodeBindRoots(process.execPath).reverse()) {
          mappedArgv.splice(bwrapIndex + 1, 0, '--ro-bind-try', root, root);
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

const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

function hashed(pathName, content) {
  return { path: pathName, content, sha256: sha(content) };
}

test('persistent laboratory keeps a large repository on the Linux filesystem beyond Studio limits', { skip: !usable }, async () => {
  const { agent, laboratory, cleanup } = localComputer();
  try {
    const files = Array.from({ length: 301 }, (_, index) => hashed('src/file-' + String(index).padStart(3, '0') + '.txt', 'lab-' + index + '\n'));
    const sourceRevision = sha('large-repo');
    const materialized = await agent.materializeLaboratoryRepository({
      projectId: 'a'.repeat(32), sourceRevision, files, missionFence
    });
    assert.equal(materialized.status, 'ok');
    assert.equal(materialized.exceedsStudioLimits, true);
    assert.equal(materialized.laboratory.root, '/opt/nyaninja-lab');
    assert.equal(existsSync(path.join(laboratory, 'src', 'file-300.txt')), true);
    const inspected = await agent.inspectLaboratoryRepository({ workspaceDigest: sha('workspace'), workspaceFileCount: 4 });
    assert.equal(inspected.reconciliation.overwriteWorkspace, false);
    assert.equal(inspected.reconciliation.status, 'laboratory_authoritative');
  } finally { cleanup(); }
});

test('wake recipe restarts an authorized preview after process loss', { skip: !usable }, async () => {
  const { agent, workspace, cleanup } = localComputer();
  try {
    writeFileSync(path.join(workspace, 'index.html'), '<html><body>lab</body></html>');
    const observation = await agent.observeComputer(missionFence);
    const genome = composeEnvironmentGenome({ observation, securityProfile: 'execution_internet' });
    const sourceRevision = sha('wake-source');
    const port = await freePort();
    await agent.establishProjectWorld({
      projectId: 'a'.repeat(32),
      name: 'baseline',
      kind: 'baseline',
      sourceRevision,
      environmentGenomeDigest: genome.compatibilityDigest,
      wakeRecipe: {
        permissionScope: ['laboratory.wake.observe', 'laboratory.wake.preview'],
        sourceRevision,
        environmentGenomeDigest: genome.compatibilityDigest,
        services: [{ id: 'preview', kind: 'preview_http', required: true, port, command: 'python3 -m http.server ' + port + ' --bind 0.0.0.0' }]
      }
    }, missionFence);
    const started = await agent.manageJob({
      op: 'start', id: 'j' + 'ab'.repeat(4), command: 'python3 -m http.server ' + port + ' --bind 0.0.0.0', port, cwd: '/workspace'
    }, null, [], missionFence);
    assert.equal(started.status, 'ok');
    await agent.manageJob({ op: 'stop', id: started.job?.jobId ?? 'j' + 'ab'.repeat(4) }, null, [], missionFence);
    const woken = await agent.wakeAndReconcile({
      name: 'baseline',
      sourceRevision,
      environmentGenomeDigest: genome.compatibilityDigest,
      permissionScope: ['laboratory.wake.observe', 'laboratory.wake.preview'],
      services: [{ id: 'preview', kind: 'preview_http', required: true, port, command: 'python3 -m http.server ' + port + ' --bind 0.0.0.0' }],
      missionFence,
      filesystemRematerialized: true
    });
    assert.equal(woken.status, 'ok', JSON.stringify(woken));
    assert.equal(woken.processesPreserved, false);
    assert.equal(woken.previewAvailable, true);
  } finally { cleanup(); }
});

test('repair computer independently evaluates a laboratory candidate against frozen tests', { skip: !bwrapUsable }, async () => {
  const { sandbox, cleanup } = localRepairComputer();
  try {
    const candidateFiles = [hashed('src/add.mjs', 'export function add(a, b) { return a + b; }\n')];
    const baselineFiles = [hashed('src/add.mjs', 'export function add(a, b) { return a - b; }\n')];
    const acceptanceTests = [hashed('check.mjs', 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./src/add.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n')];
    const contract = createCandidateVerificationContract({
      candidateId: 'add-fix',
      candidateFiles,
      baselineFiles,
      acceptanceTests,
      environmentDigest: sha('repair-env'),
      artifactDigest: sha('artifact')
    });
    const evaluated = await sandbox.evaluateLaboratoryCandidate({ contract, timeoutMs: 20_000 });
    assert.equal(evaluated.status, 'completed', JSON.stringify(evaluated));
    assert.equal(evaluated.verification.status, 'accepted');
    assert.equal(evaluated.sandbox.boundaryProbe.networkBlocked, true);
  } finally { cleanup(); }
});

test('complete laboratory mission restores the world, reuses actions and rejects injected faults', { skip: !npmUsable || !bwrapUsable }, async () => {
  const computer = localComputer();
  const repair = bwrapUsable ? localRepairComputer() : null;
  const { agent, workspace } = computer;
  try {
    const npmVersion = spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim();
    mkdirSync(path.join(workspace, 'src'), { recursive: true });
    mkdirSync(path.join(workspace, 'tests'), { recursive: true });
    const baselineSource = 'export function add(a, b) { return a - b; }\n';
    const candidateSource = 'export function add(a, b) { return a + b; }\n';
    const testSource = 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n';
    writeFileSync(path.join(workspace, 'src', 'add.mjs'), baselineSource);
    writeFileSync(path.join(workspace, 'tests', 'add.test.mjs'), testSource);
    writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({
      name: 'lab-fixture', version: '1.0.0', type: 'module', packageManager: 'npm@' + npmVersion,
      scripts: {
        build: 'node -e "const fs=require(\'fs\'); fs.mkdirSync(\'dist\',{recursive:true}); fs.writeFileSync(\'dist/add.mjs\', fs.readFileSync(\'src/add.mjs\'))"',
        test: 'node --test tests/add.test.mjs'
      }
    }));
    const snapshotFiles = () => ['package.json', 'src/add.mjs', 'tests/add.test.mjs'].map(file => hashed(file, readFileSync(path.join(workspace, file), 'utf8')));
    let snapshot = { schema: 'nyaninja/project-execution-snapshot/v1', revision: 1, files: snapshotFiles(), totalBytes: 0 };
    snapshot.totalBytes = snapshot.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
    const observe = await agent.observeComputer(missionFence);
    const runtimeProfile = runtimeProfileFromComputerObservation(observe);
    const plan = createNinjaBuildPlan({ files: snapshot.files, runtimeProfile });
    const genome = composeEnvironmentGenome({
      observation: observe, workspaceDigest: plan.workspaceDigest, securityProfile: 'execution_internet'
    });
    const sourceRevision = sha(snapshot.files.map(file => file.sha256).join(''));
    const policyDigest = sha('lab-policy');
    let installCount = 0;
    let published = null;
    const adapters = {
      async establishBaselineWorld() {
        const established = await agent.establishProjectWorld({
          projectId: 'a'.repeat(32), name: 'baseline', kind: 'baseline',
          sourceRevision, environmentGenomeDigest: genome.compatibilityDigest,
          acceptanceTests: [hashed('tests/add.test.mjs', testSource)]
        }, missionFence);
        return { status: established.status, worldId: established.world.worldId };
      },
      async prepareVerifiedEnvironment() {
        const started = Date.now();
        const identity = createActionIdentity({
          kind: 'install', command: 'npm install --no-save --package-lock=false --no-audit --no-fund',
          inputsDigest: plan.workspaceDigest, environmentDigest: genome.compatibilityDigest,
          toolchainDigest: runtimeProfile.digest, policyDigest, projectId: missionFence.projectId
        });
        installCount += 1;
        return { status: 'ok', installationMs: Date.now() - started, identity: identity.identity };
      },
      async executeCandidateImprovement() {
        const started = Date.now();
        writeFileSync(path.join(workspace, 'src', 'add.mjs'), candidateSource);
        snapshot = { ...snapshot, revision: 2, files: snapshotFiles() };
        snapshot.totalBytes = snapshot.files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
        const built = await runNinjaBuildPlan({
          files: snapshot.files, runtimeProfile, workspaceRevision: 2,
          executeCommand: input => agent.executeTerminalSerial({ command: input.command, cwd: '/workspace', timeoutSeconds: 60 }, snapshot, [], missionFence),
          reuseAction: async ({ kind, command, workspaceDigest, runtimeProfileDigest }) => {
            const identity = createActionIdentity({
              kind, command, inputsDigest: workspaceDigest, environmentDigest: genome.compatibilityDigest,
              toolchainDigest: runtimeProfileDigest, policyDigest, projectId: missionFence.projectId
            });
            return agent.inspectActionMemory({ identity, workspaceSnapshot: snapshot, missionFence });
          },
          recordAction: async ({ kind, command, workspaceDigest, runtimeProfileDigest, stdout, stderr }) => {
            const identity = createActionIdentity({
              kind, command, inputsDigest: workspaceDigest, environmentDigest: genome.compatibilityDigest,
              toolchainDigest: runtimeProfileDigest, policyDigest, projectId: missionFence.projectId
            });
            const logsDigest = sha(String(stdout ?? '') + '\n' + String(stderr ?? ''));
            await agent.recordActionMemory({
              identity, logsDigest, artifacts: snapshot.files, missionId: missionFence.missionId
            });
          }
        });
        return {
          status: built.status === 'commands_passed' ? 'ok' : 'failed', reason: built.status, built,
          operation: 'candidate_build_test',
          benchmark: { operation: 'candidate_build_test', durationMs: Date.now() - started }
        };
      },
      async independentlyEvaluate({ forceFailure } = {}) {
        if (forceFailure) return { status: 'failed', reason: 'LABORATORY_VERIFICATION_FAILED' };
        const candidateFiles = [hashed('src/add.mjs', candidateSource)];
        const contract = createCandidateVerificationContract({
          candidateId: 'add-fix',
          candidateFiles,
          baselineFiles: [hashed('src/add.mjs', baselineSource)],
          acceptanceTests: [hashed('check.mjs', 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "./src/add.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n')],
          environmentDigest: sha('repair-env'),
          artifactDigest: sha(candidateSource)
        });
        if (!repair) {
          return { status: 'failed', reason: 'REPAIR_SANDBOX_LOCAL_UNAVAILABLE' };
        }
        const evaluated = await repair.sandbox.evaluateLaboratoryCandidate({ contract, timeoutMs: 20_000 });
        return {
          status: evaluated.verification?.status === 'accepted' ? 'ok' : 'failed',
          correctness: evaluated.testPassed ? 'passed' : 'failed',
          independent: evaluated.verification?.status === 'accepted',
          evidenceDigest: evaluated.verification?.evidence?.digest ?? sha('missing-eval'),
          evaluated
        };
      },
      async publishVerifiedArtifacts() {
        published = { digest: sha(readFileSync(path.join(workspace, 'dist', 'add.mjs'), 'utf8')) };
        await agent.establishProjectWorld({
          projectId: 'a'.repeat(32), name: 'delivery', kind: 'verified_delivery',
          sourceRevision: sha(candidateSource), environmentGenomeDigest: genome.compatibilityDigest,
          parentWorldId: (await agent.inspectProjectWorld({ name: 'baseline' })).world.worldId,
          artifacts: [{ kind: 'build', digest: published.digest }],
          verificationEvidenceDigest: sha('verified')
        }, missionFence);
        return { status: 'ok', artifact: published, artifactDigest: published.digest };
      },
      async shutdownExecutionContainer() {
        return agent.stopLaboratoryContainer();
      },
      async restoreProjectWorld({ snapshotExpired } = {}) {
        if (snapshotExpired) {
          const expired = await agent.expireProjectWorldSnapshot({ name: 'baseline' });
          return {
            status: 'ok', worldIdentityPreserved: expired.worldIdentityPreserved,
            processesPreserved: false, filesystemRestored: true
          };
        }
        return agent.restoreProjectWorld({
          name: 'baseline', workspaceSnapshot: snapshot, laboratoryFiles: null, missionFence
        });
      },
      async restartRequiredServices() {
        const observation = await agent.observeComputer(missionFence);
        return { status: 'ok', authorizedRestart: true, processesPreserved: false, observation };
      },
      async reuseEligibleComputations({ corruptedCache } = {}) {
        const candidatePlan = createNinjaBuildPlan({ files: snapshot.files, runtimeProfile });
        const identity = createActionIdentity({
          kind: 'typecheck', command: 'npm run typecheck', inputsDigest: candidatePlan.workspaceDigest,
          environmentDigest: genome.compatibilityDigest, toolchainDigest: runtimeProfile.digest, policyDigest,
          projectId: missionFence.projectId
        });
        const inspected = await agent.inspectActionMemory({
          identity, workspaceSnapshot: snapshot, missionFence, corruptedCache: corruptedCache === true
        });
        if (corruptedCache) return { status: 'ok', reused: inspected.reused === true, rejected: inspected.reused !== true, cacheHits: 0 };
        return {
          status: 'ok', reused: inspected.reused === true, cacheHits: inspected.reused === true ? 1 : 0,
          operation: 'candidate_build_test'
        };
      },
      async continueSameMission({ concurrent, staleLease } = {}) {
        if (staleLease) {
          agent.env.REPAIR_COORDINATOR = { getByName: () => ({ assertMissionRunFence: async () => { throw new Error('MISSION_RUN_FENCE_REJECTED'); } }) };
          try {
            await agent.observeComputer(missionFence);
            return { status: 'failed', accepted: true };
          } catch {
            agent.env.REPAIR_COORDINATOR = { getByName: () => ({ assertMissionRunFence: async () => true }) };
            return { status: 'ok', accepted: false, duplicatedSideEffects: false, sameMission: true };
          }
        }
        if (concurrent) {
          const candidatePlan = createNinjaBuildPlan({ files: snapshot.files, runtimeProfile });
          const identity = createActionIdentity({
            kind: 'build', command: 'npm run build', inputsDigest: candidatePlan.workspaceDigest,
            environmentDigest: genome.compatibilityDigest, toolchainDigest: runtimeProfile.digest, policyDigest,
            projectId: missionFence.projectId
          });
          const [first, second] = await Promise.all([
            agent.runActionSingleFlight(identity.identity, async () => ({ sideEffect: ++installCount })),
            agent.runActionSingleFlight(identity.identity, async () => ({ sideEffect: ++installCount }))
          ]);
          return {
            status: 'ok', duplicatedSideEffects: first.sideEffect !== second.sideEffect,
            deduplicated: first.sideEffect === second.sideEffect, installCount
          };
        }
        const continued = await agent.inspectProjectWorld({ name: 'delivery' });
        return {
          status: continued.status === 'ok' ? 'ok' : 'failed', duplicatedSideEffects: false,
          sameMission: true, world: continued.world
        };
      }
    };

    const cold = await runLaboratoryAcceptanceMission({ adapters });
    assert.equal(cold.status, 'passed', JSON.stringify(cold.receipts.map(row => ({ step: row.step, status: row.status, reason: row.output?.reason }))));
    assert.equal(cold.metrics.correctness, 'passed');
    assert.ok(cold.metrics.coldMs >= 0);
    assert.ok(cold.metrics.warmMs >= 0);

    const expired = await runLaboratoryAcceptanceMission({ adapters, inject: { snapshotExpiration: true } });
    assert.equal(expired.status, 'passed', JSON.stringify(expired));
    const corrupted = await runLaboratoryAcceptanceMission({ adapters, inject: { corruptedCache: true } });
    assert.equal(corrupted.status, 'passed');
    const concurrent = await runLaboratoryAcceptanceMission({ adapters, inject: { concurrentRequests: true } });
    assert.equal(concurrent.status, 'passed');
    const stale = await runLaboratoryAcceptanceMission({ adapters, inject: { staleLease: true } });
    assert.equal(stale.status, 'passed');
    const verification = await runLaboratoryAcceptanceMission({ adapters, inject: { verificationFailure: true } });
    assert.equal(verification.status, 'failed');
    assert.equal(verification.verificationRejected, true);
  } finally {
    computer.cleanup();
    repair?.cleanup();
  }
});
