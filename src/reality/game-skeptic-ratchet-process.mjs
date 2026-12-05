import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('../../scripts/game-skeptic-ratchet-child.mjs', import.meta.url));
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

const notRun = (reason, process = {}) => Object.freeze({
  schema: 'nyaninja/game-skeptic-ratchet-process/v1',
  status: 'not_run',
  acceptedForReview: false,
  reason,
  process
});

/**
 * Execute the verifier ratchet in a fresh Node process. The parent owns the
 * wall-clock deadline and sends SIGKILL on timeout; an unresponsive verifier
 * cannot keep the caller alive or return a synthetic pass.
 */
export async function evaluateGameSkepticRatchetIsolated({
  goodCorpus, exploitCorpus, newExploit,
  previousCapsuleHash = null, epoch = 1, maxRunMs = 1000
} = {}, { timeoutMs = 15_000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('GAME_SKEPTIC_RATCHET_PROCESS_TIMEOUT_INVALID');
  }
  const payload = { goodCorpus, exploitCorpus, newExploit, previousCapsuleHash, epoch, maxRunMs };
  let input;
  try {
    input = JSON.stringify(payload);
  } catch {
    return notRun('GAME_SKEPTIC_RATCHET_PROCESS_INPUT_INVALID');
  }
  if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES) {
    return notRun('GAME_SKEPTIC_RATCHET_PROCESS_INPUT_TOO_LARGE');
  }

  return await new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let overflow = false;
    let settled = false;
    const child = spawn(process.execPath, [CHILD], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production' }
    });
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const kill = () => {
      try { child.kill('SIGKILL'); } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      if (Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT_BYTES) {
        overflow = true;
        kill();
      }
    });
    child.stderr.on('data', chunk => {
      if (Buffer.byteLength(stderr, 'utf8') < 4096) {
        stderr = (stderr + chunk.toString('utf8')).slice(0, 4096);
      }
    });
    child.on('error', error => finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_SPAWN_FAILED', {
      status: 'spawn_failed',
      error: String(error?.code ?? error?.name ?? 'SPAWN_ERROR').slice(0, 120)
    })));
    child.on('close', (code, signal) => {
      if (timedOut) {
        finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_TIMEOUT', {
          status: 'killed',
          signal: signal ?? 'SIGKILL',
          timeoutMs
        }));
        return;
      }
      if (overflow) {
        finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_OUTPUT_TOO_LARGE', { status: 'killed', signal }));
        return;
      }
      if (code !== 0) {
        finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_FAILED', {
          status: 'exited',
          exitCode: code,
          signal,
          stderr: stderr.trim().slice(0, 500)
        }));
        return;
      }
      try {
        const result = JSON.parse(stdout.trim());
        if (result?.schema !== 'nyaninja/game-skeptic-ratchet-result/v1' ||
            typeof result.acceptedForReview !== 'boolean' ||
            !result.capsule || typeof result.capsule.capsuleSha256 !== 'string') {
          finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_RESULT_INVALID', { status: 'exited', exitCode: code }));
          return;
        }
        finish(Object.freeze({
          ...result,
          process: Object.freeze({ status: 'completed', exitCode: 0, signal: null })
        }));
      } catch {
        finish(notRun('GAME_SKEPTIC_RATCHET_PROCESS_OUTPUT_INVALID', {
          status: 'exited', exitCode: code
        }));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
