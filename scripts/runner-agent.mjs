import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { runRunnerLoop } from '../src/runner/runner-agent.mjs';

const required = ['NYANINJA_RUNNER_API_URL', 'NYANINJA_PROJECT_ID', 'NYANINJA_RUNNER_ID', 'NYANINJA_RUNNER_CREDENTIAL'];
for (const key of required) {
  if (!process.env[key]) {
    process.stderr.write('Runner configuration missing: ' + key + '\n');
    process.exitCode = 2;
    process.exit();
  }
}
if (process.platform !== 'linux') {
  process.stderr.write('NyaNinja production runner requires Linux and Bubblewrap. No host fallback is permitted.\n');
  process.exitCode = 2;
  process.exit();
}

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
const executor = createBubblewrapRepairExecutor({
  evaluatorPath: process.env.NYANINJA_EVALUATOR_PATH || '/dev/null',
  timeoutMs: Number(process.env.NYANINJA_RUNNER_TIMEOUT_MS || 60_000),
  maxOutputBytes: 256 * 1024
});
const supportedKinds = (process.env.NYANINJA_RUNNER_SUPPORTED_KINDS || 'source-repair').split(',').map(value => value.trim()).filter(Boolean);
const once = process.argv.includes('--once') || process.env.NYANINJA_RUNNER_ONCE === '1';

const outcomes = await runRunnerLoop({
  config: {
    baseUrl: process.env.NYANINJA_RUNNER_API_URL,
    projectId: process.env.NYANINJA_PROJECT_ID,
    runnerId: process.env.NYANINJA_RUNNER_ID,
    credential: process.env.NYANINJA_RUNNER_CREDENTIAL,
    supportedKinds,
    timeoutMs: Number(process.env.NYANINJA_RUNNER_TIMEOUT_MS || 60_000),
    pollIntervalMs: Number(process.env.NYANINJA_RUNNER_POLL_MS || 2_000),
    parentDirectory: process.env.NYANINJA_RUNNER_WORKDIR || undefined
  },
  executeCommand: input => executor.executeCommand(input),
  signal: controller.signal,
  once,
  onOutcome: outcome => process.stdout.write(JSON.stringify(outcome) + '\n')
});
if (outcomes.some(outcome => outcome.status === 'error')) process.exitCode = 1;
