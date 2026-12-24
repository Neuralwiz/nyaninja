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
const { composeEnvironmentGenome } = await import('../src/core/environment-genome.mjs');

const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0;
const sha = value => createHash('sha256').update(value).digest('hex');
const missionFence = { projectId: 'a'.repeat(32), missionId: 'singular-mission', runId: 'singular-run', attemptId: 'singular-attempt', generation: 1 };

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

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-singular-'));
  const workspace = path.join(root, 'workspace');
  const laboratory = path.join(root, 'lab');
  const worlds = path.join(root, 'worlds');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(laboratory, { recursive: true });
  mkdirSync(worlds, { recursive: true });
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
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
  return { agent, root, workspace, worlds, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function hashed(pathName, content) {
  return { path: pathName, content, sha256: sha(content) };
}

test('isolated candidate worlds leave the baseline workspace unchanged', { skip: !usable }, async () => {
  const { agent, workspace, worlds, cleanup } = localComputer();
  try {
    writeFileSync(path.join(workspace, 'src-math.mjs'), 'export function add(a, b) { return a - b; }\n');
    mkdirSync(path.join(workspace, 'src'), { recursive: true });
    writeFileSync(path.join(workspace, 'src', 'math.mjs'), 'export function add(a, b) { return a - b; }\n');
    const observation = await agent.observeComputer(missionFence);
    const genome = composeEnvironmentGenome({ observation, securityProfile: 'execution_internet' });
    const baseline = await agent.establishProjectWorld({
      projectId: 'a'.repeat(32),
      name: 'baseline',
      kind: 'baseline',
      sourceRevision: sha('singular-source'),
      environmentGenomeDigest: genome.compatibilityDigest
    }, missionFence);
    const candidateFiles = [
      hashed('src/math.mjs', 'export function add(a, b) { return a + b; }\n')
    ];
    const materialized = await agent.materializeCandidateWorld({
      projectId: 'a'.repeat(32),
      name: 'candidate.one',
      parentWorldId: baseline.world.worldId,
      sourceRevision: sha('singular-source'),
      environmentGenomeDigest: genome.compatibilityDigest,
      files: candidateFiles,
      missionFence
    });
    assert.equal(materialized.status, 'ok');
    assert.equal(materialized.baselineWorkspaceMutated, false);
    assert.equal(readFileSync(path.join(workspace, 'src', 'math.mjs'), 'utf8'), 'export function add(a, b) { return a - b; }\n');
    assert.equal(existsSync(path.join(worlds, 'candidate.one', 'src', 'math.mjs')), true);
    const inspected = await agent.inspectCandidateWorld({ name: 'candidate.one' });
    assert.equal(inspected.status, 'ok');
    assert.equal(inspected.files[0].content.includes('a + b'), true);
    const tree = await agent.inspectCandidateTree({ name: 'candidate.one' });
    assert.equal(tree.status, 'passed');
    const lie = await agent.inspectCandidateTree({ name: 'candidate.one', claimedDigest: sha('lie') });
    assert.equal(lie.status, 'failed');
    await agent.stopLaboratoryContainer();
    const restored = await agent.restoreProjectWorld({
      name: 'baseline',
      workspaceSnapshot: {
        schema: 'nyaninja/project-execution-snapshot/v1',
        files: [hashed('src/math.mjs', 'export function add(a, b) { return a - b; }\n')],
        totalBytes: 'export function add(a, b) { return a - b; }\n'.length
      },
      missionFence
    });
    assert.equal(restored.worldIdentityPreserved, true);
    assert.equal(restored.processesPreserved, false);
    const after = await agent.inspectCandidateWorld({ name: 'candidate.one' });
    assert.equal(after.status, 'ok');
    assert.equal(after.files[0].content.includes('a + b'), true);
  } finally { cleanup(); }
});
