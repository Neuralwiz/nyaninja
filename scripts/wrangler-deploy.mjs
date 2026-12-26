#!/usr/bin/env node
/**
 * Bounded Wrangler deploy with retries for transient registry and network
 * failures. Exact-commit CI remains the caller's responsibility.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const TRANSIENT = /timeout awaiting response headers|ECONNRESET|ETIMEDOUT|EAI_AGAIN|429 Too Many Requests|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout|Docker command exited with code/i;

export function isTransientDeployFailure(output) {
  return TRANSIENT.test(String(output ?? ''));
}

export function wranglerDeployArgs(argv = process.argv.slice(2)) {
  return ['--yes', 'wrangler@4.172.1', 'deploy', ...argv];
}

export async function deployWithRetries({
  argv = process.argv.slice(2),
  attempts = 3,
  spawn = spawnSync,
  sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms)),
  now = () => Date.now()
} = {}) {
  let last = { status: 1, stdout: '', stderr: '' };
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = now();
    const run = spawn('npx', wranglerDeployArgs(argv), {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024
    });
    const stdout = run.stdout ?? '';
    const stderr = run.stderr ?? '';
    last = { status: run.status ?? 1, stdout, stderr, signal: run.signal, error: run.error };
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    if (run.status === 0) return { ok: true, attempt, durationMs: now() - started };
    const combined = stdout + '\n' + stderr + '\n' + (run.error?.message ?? '');
    if (attempt === attempts || !isTransientDeployFailure(combined)) {
      return { ok: false, attempt, status: last.status, transient: isTransientDeployFailure(combined) };
    }
    await sleep(attempt * 15_000);
  }
  return { ok: false, attempt: attempts, status: last.status, transient: true };
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const result = await deployWithRetries();
  if (!result.ok) {
    process.stderr.write('wrangler-deploy: failed after ' + result.attempt + ' attempt(s)\n');
    process.exit(result.status || 1);
  }
}
