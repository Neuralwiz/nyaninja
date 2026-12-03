import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

export const VOWROT_REFERENCE = Object.freeze({
  repository: 'Neuralwiz/vowrot',
  commit: '0b19795a14debd1e4a47ce83d4ee1ee480e5807a',
  godotVersion: '4.7.2'
});
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const number = value => Number(value);

function matchOne(output, expression, code) {
  const match = output.match(expression);
  if (!match) fail(code);
  return match;
}

/** Parse and independently assert the VOWROT harness output; printed expectations alone are not passes. */
export function verifyVowrotHarness(name, output) {
  if (typeof output !== 'string') fail('VOWROT_HARNESS_OUTPUT_INVALID');
  if (name === 'verify-gate') {
    const shut = matchOne(output, /shut:\s+reached x=(-?\d+(?:\.\d+)?) \((blocked|through)\)/, 'VOWROT_GATE_SHUT_RESULT_MISSING');
    const opened = matchOne(output, /acute (\d+), gate_open (true|false)/, 'VOWROT_GATE_OPEN_STATE_MISSING');
    const fed = matchOne(output, /fed:\s+reached x=(-?\d+(?:\.\d+)?) \((blocked|through)\)/, 'VOWROT_GATE_FED_RESULT_MISSING');
    if (shut[2] !== 'blocked' || opened[2] !== 'true' || fed[2] !== 'through') fail('VOWROT_GATE_BEHAVIOR_FAILED');
    return { status: 'passed', assertions: { initiallyBlocked: true, opensAtAcute: number(opened[1]), traversableAfterOpening: true } };
  }
  if (name === 'verify-boss') {
    const phase2 = matchOne(output, /after chipping to ([\d.]+): phase 2/, 'VOWROT_BOSS_PHASE2_NOT_REACHED');
    const phase3 = matchOne(output, /after chipping to ([\d.]+): phase 3, vacancy ([\d.]+)/, 'VOWROT_BOSS_PHASE3_NOT_REACHED');
    const acute = matchOne(output, /acute over 2\.2s of vacancy: (\d+) -> (\d+)/, 'VOWROT_BOSS_VACANCY_PRESSURE_MISSING');
    const lethal = matchOne(output, /lethal blow during vacancy: killed=(true|false) hp=([\d.]+)/, 'VOWROT_BOSS_VACANCY_LETHAL_RESULT_MISSING');
    if (number(phase2[1]) > 600 || number(phase3[1]) > 300 || number(acute[2]) <= number(acute[1]) ||
        lethal[1] !== 'false' || Math.abs(number(lethal[2]) - 1) > 0.01) fail('VOWROT_BOSS_FAIRNESS_FAILED');
    return { status: 'passed', assertions: { phase2Reached: true, phase3Reached: true, vacancyRaisesAcute: true, lethalBlowHeldAtOneHp: true } };
  }
  if (name === 'verify-mend') {
    const hurt = matchOne(output, /hurt to ([\d.]+)/, 'VOWROT_MEND_HURT_MISSING');
    const before = matchOne(output, /before delay elapses: ([\d.]+)/, 'VOWROT_MEND_DELAY_RESULT_MISSING');
    const after = matchOne(output, /after delay \+ 1\.8s:\s+([\d.]+)/, 'VOWROT_MEND_REGEN_RESULT_MISSING');
    const struck = matchOne(output, /1\.5s after a fresh hit: ([\d.]+) \(must equal ([\d.]+)\)/, 'VOWROT_MEND_RESET_RESULT_MISSING');
    if (Math.abs(number(before[1]) - number(hurt[1])) > 0.01 ||
        number(after[1]) <= number(hurt[1]) ||
        Math.abs(number(struck[1]) - number(struck[2])) > 0.01) fail('VOWROT_MEND_FAIRNESS_FAILED');
    return { status: 'passed', assertions: { healingWaitsForDelay: true, healingStartsAfterDelay: true, freshHitResetsHealing: true } };
  }
  if (name === 'verify-drift') {
    const before = matchOne(output, /slots before: (.+)/, 'VOWROT_DRIFT_BEFORE_MISSING');
    const after = matchOne(output, /slots after drift: (.+)/, 'VOWROT_DRIFT_AFTER_MISSING');
    if (before[1].trim() === after[1].trim()) fail('VOWROT_DRIFT_DID_NOT_CHANGE_SLOTS');
    return { status: 'passed', assertions: { announcedDriftChangedAbilitySlots: true } };
  }
  if (name === 'verify-hold') {
    matchOne(output, /holding '([^']+)' for three seconds/, 'VOWROT_HOLD_TEST_NOT_STARTED');
    return { status: 'observed_only', assertions: { heldInputScenarioExecuted: true }, note: 'The current VOWROT harness does not emit a machine-readable chain-count assertion for this scenario.' };
  }
  if (name === 'stress') {
    const samples = [...output.matchAll(/(\d+) kneelers\s+fps\s+([\d.]+)\s+process\s+([\d.]+) ms\s+physics\s+([\d.]+) ms\s+draws\s+(\d+)/g)];
    if (samples.length !== 4) fail('VOWROT_STRESS_MEASUREMENTS_INCOMPLETE');
    return { status: 'measured', samples: samples.map(m => ({ actors: number(m[1]), fps: number(m[2]), processMs: number(m[3]), physicsMs: number(m[4]), drawCalls: number(m[5]) })) };
  }
  fail('VOWROT_HARNESS_UNKNOWN:' + name);
}

export function inspectPng(bytes, expectedWidth = 1600, expectedHeight = 900) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1024 ||
      !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) fail('VOWROT_SCREENSHOT_PNG_INVALID');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (width !== expectedWidth || height !== expectedHeight) fail('VOWROT_SCREENSHOT_DIMENSIONS_INVALID');
  return { format: 'image/png', width, height, byteLength: bytes.length, sha256: sha256(bytes) };
}

function run(command, args, { cwd, timeoutMs = 30_000, maxOutputBytes = 512 * 1024, extraEnv = {} } = {}) {
  return new Promise((resolvePromise, reject) => {
    let stdout = '', stderr = '', settled = false, timer;
    const child = spawn(command, args, {
      cwd,
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: '/tmp',
        TMPDIR: '/tmp',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        XDG_RUNTIME_DIR: '/tmp',
        ...(extraEnv.LIBGL_ALWAYS_SOFTWARE === '1' ? { LIBGL_ALWAYS_SOFTWARE: '1' } : {})
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32'
    });
    const kill = () => {
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); return; } catch {}
      }
      try { child.kill('SIGKILL'); } catch {}
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolvePromise(value);
    };
    timer = setTimeout(() => { kill(); finish(new Error('VOWROT_PROCESS_TIMEOUT:' + basename(command))); }, timeoutMs);
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      if (Buffer.byteLength(stdout) > maxOutputBytes) { kill(); finish(new Error('VOWROT_STDOUT_LIMIT')); }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      if (Buffer.byteLength(stderr) > maxOutputBytes) { kill(); finish(new Error('VOWROT_STDERR_LIMIT')); }
    });
    child.on('error', error => finish(new Error('VOWROT_PROCESS_SPAWN_FAILED:' + String(error.code || error.message))));
    child.on('close', (code, signal) => {
      if (code !== 0) return finish(new Error('VOWROT_PROCESS_FAILED:' + basename(command) + ':' + code + ':' + String(signal || '') + ':' + stderr.slice(-1200)));
      finish(null, { stdout, stderr, exitCode: code });
    });
  });
}

async function sourceTreeDigest(projectDir) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: projectDir, encoding: 'buffer' })
    .toString('utf8').split('\0').filter(Boolean).sort();
  const hash = createHash('sha256');
  for (const path of files) {
    const bytes = await readFile(join(projectDir, path));
    hash.update(path).update('\0').update(sha256(bytes)).update('\n');
  }
  return { fileCount: files.length, sha256: hash.digest('hex') };
}

export async function runVowrotReferenceProof({
  projectDir = process.env.VOWROT_DIR,
  godotBin = process.env.GODOT_BIN,
  xvfbRun = process.env.XVFB_RUN || 'xvfb-run',
  outputDir = process.env.NYANINJA_ARTIFACT_DIR || resolve('artifacts/vowrot-reference'),
  expectedCommit = VOWROT_REFERENCE.commit
} = {}) {
  if (!projectDir || !godotBin) fail('VOWROT_PROOF_ENVIRONMENT_REQUIRED');
  projectDir = resolve(projectDir);
  outputDir = resolve(outputDir);
  const godotProject = join(projectDir, 'godot');
  const actualCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: projectDir, encoding: 'utf8' }).trim();
  if (actualCommit !== expectedCommit || dirty) fail('VOWROT_SOURCE_REVISION_MISMATCH');
  const tree = await sourceTreeDigest(projectDir);
  const version = (await run(godotBin, ['--version'], { cwd: projectDir })).stdout.trim();
  if (!version.startsWith(VOWROT_REFERENCE.godotVersion)) fail('VOWROT_GODOT_VERSION_MISMATCH:' + version);
  await mkdir(join(projectDir, 'tools/pipeline/out'), { recursive: true });
  await mkdir(outputDir, { recursive: true });

  const importResult = await run(godotBin, ['--headless', '--editor', '--path', godotProject, '--import'], { cwd: projectDir, timeoutMs: 120_000 });
  const harnesses = {};
  for (const name of ['verify-gate', 'verify-boss', 'verify-mend', 'verify-drift', 'verify-hold', 'stress']) {
    const result = await run(godotBin, ['--headless', '--audio-driver', 'Dummy', '--path', godotProject, '--', '--' + name], {
      cwd: projectDir, timeoutMs: name === 'stress' ? 60_000 : 30_000
    });
    harnesses[name] = { ...verifyVowrotHarness(name, result.stdout), outputSha256: sha256(result.stdout) };
  }

  const captures = {};
  for (const name of ['shot', 'boss-shot', 'map']) {
    const result = await run(xvfbRun, ['-a', '-s', '-screen 0 1920x1080x24', godotBin, '--rendering-method', 'gl_compatibility', '--audio-driver', 'Dummy', '--path', godotProject, '--', '--' + name], {
      cwd: projectDir, timeoutMs: 45_000, extraEnv: { LIBGL_ALWAYS_SOFTWARE: '1' }
    });
    const file = join(projectDir, 'tools/pipeline/out', name === 'shot' ? 'ingame.png' : name === 'boss-shot' ? 'boss.png' : 'zone.png');
    const bytes = await readFile(file);
    captures[name] = { ...inspectPng(bytes), artifactPath: file };
    await writeFile(join(outputDir, name + '.png'), bytes);
  }

  const proof = {
    schema: 'nyaninja/vowrot-reference-proof/v1',
    status: 'passed',
    source: { repository: VOWROT_REFERENCE.repository, commit: actualCommit, treeSha256: tree.sha256, trackedFileCount: tree.fileCount },
    runtime: { engine: 'Godot', version, import: { status: 'passed', outputSha256: sha256(importResult.stdout + importResult.stderr) } },
    harnesses,
    captures,
    limitations: {
      holdInput: 'observed_only; current harness does not assert chain count',
      stress: 'measured on this CI runner; not a universal 60 FPS guarantee',
      visualReview: 'not_run; screenshots are captured but no independent visual critic has reviewed them',
      audioReview: 'not_run; audio event implementation is inspected but not perceptually evaluated'
    }
  };
  const proofPath = join(outputDir, 'proof.json');
  await writeFile(proofPath, JSON.stringify(proof, null, 2) + '\n');
  return { proof, proofPath };
}
