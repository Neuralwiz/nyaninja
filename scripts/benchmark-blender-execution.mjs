/**
 * Measure isolated headless Blender cold and warm execution.
 * Persistent sessions are timed only as a local experiment and are not enabled
 * for production, where Cloudflare snapshots do not preserve processes.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-blender-bench-'));
const runner = createLocalBlenderRunner({
  workspace,
  scriptPath: path.join(repoRoot, 'container/blender-bridge.py')
});

const observation = await runner.observe();
if (observation.blenderAvailable !== true) {
  console.log(JSON.stringify({ status: 'not_run', reason: 'BLENDER_UNAVAILABLE' }, null, 2));
  process.exit(0);
}

async function inspectOnce() {
  const started = Date.now();
  const ran = await runner.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [{ op: 'inspect', args: {} }]
  });
  return { status: ran.status, elapsedMs: Date.now() - started };
}

try {
  const cold = await inspectOnce();
  const warm = await inspectOnce();
  const receipt = {
    schema: 'nyaninja/blender-execution-benchmark/v1',
    isolated: {
      coldMs: cold.elapsedMs,
      warmMs: warm.elapsedMs,
      coldStatus: cold.status,
      warmStatus: warm.status
    },
    persistentSession: {
      status: 'not_run',
      reason: 'PRODUCTION_PROCESSES_NOT_PRESERVED',
      enabled: false
    },
    isolationPreserved: true
  };
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  await rm(workspace, { recursive: true, force: true });
}
