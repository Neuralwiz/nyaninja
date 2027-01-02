/** Execute validated, shell-free read-only diagnostics with bounded fan-out and stable result ordering. */
import { MAX_TERMINAL_BATCH_PARALLELISM, redactTerminalOutput } from './terminal-session.mjs';
export async function executeReadOnlyTerminalBatch({
  container, commands, readHeadTail, terminalText, maxOutputBytes, maxParallelism = MAX_TERMINAL_BATCH_PARALLELISM,
  signal = null, assertCurrent = async () => {}, terminateProcessGroup = async () => {}
} = {}) {
  if (typeof container?.exec !== 'function' || !Array.isArray(commands) ||
      typeof readHeadTail !== 'function' || typeof terminalText !== 'function' ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 ||
      !Number.isInteger(maxParallelism) || maxParallelism < 1 || maxParallelism > MAX_TERMINAL_BATCH_PARALLELISM) {
    throw new Error('TERMINAL_BATCH_EXECUTOR_INPUT_INVALID');
  }
  const batchStartedAt = performance.now();
  let activeCommands = 0;
  let peakConcurrency = 0;
  const results = new Array(commands.length);
  let nextIndex = 0;
  const runOne = async item => {
    const startedAt = performance.now();
    activeCommands++;
    peakConcurrency = Math.max(peakConcurrency, activeCommands);
    let process = null;
    try {
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      await assertCurrent();
      process = await container.exec([
        'setsid', '--wait', 'timeout', '--signal=TERM', '--kill-after=2', String(item.timeoutSeconds),
        item.executable, ...item.argv
      ], { cwd: item.cwd, ...(signal ? { signal } : {}) });
      const stopGroup = () => {
        try { process.kill(9); } catch {}
        void Promise.resolve().then(() => terminateProcessGroup(process.pid)).catch(() => {});
      };
      signal?.addEventListener('abort', stopGroup, { once: true });
      if (signal?.aborted) stopGroup();
      let stdoutCaptured, stderrCaptured, exitCode;
      try {
        [stdoutCaptured, stderrCaptured, exitCode] = await Promise.all([
          readHeadTail(process.stdout, maxOutputBytes, maxOutputBytes * 2),
          readHeadTail(process.stderr, maxOutputBytes, maxOutputBytes * 2),
          Promise.resolve(process.exitCode).then(code => Number.isInteger(code) && code >= 0 && code <= 255 ? code : null)
        ]);
      } finally { signal?.removeEventListener('abort', stopGroup); }
      await assertCurrent();
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode, success: exitCode === 0,
        ...(exitCode === null ? { errorCode: 'TERMINAL_EXIT_STATUS_UNKNOWN' } : {}),
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        stdout: redactTerminalOutput(terminalText(stdoutCaptured)), stderr: redactTerminalOutput(terminalText(stderrCaptured)),
        outputTruncated: stdoutCaptured.truncated || stderrCaptured.truncated,
        ...(exitCode === 124 ? { timedOut: true } : {})
      };
    } catch (error) {
      if (process) {
        try { process.kill(9); } catch {}
        try { await terminateProcessGroup(process.pid); } catch {}
      }
      const code = String(signal?.aborted ? 'MISSION_RUN_FENCE_REJECTED' : error?.message ?? error?.code ?? 'TERMINAL_BATCH_COMMAND_FAILED');
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode: null, success: false,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        errorCode: /^[A-Z0-9_:-]{1,120}$/.test(code) ? code : 'TERMINAL_BATCH_COMMAND_FAILED'
      };
    } finally {
      activeCommands--;
    }
  };
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= commands.length) return;
      results[index] = await runOne(commands[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxParallelism, commands.length) }, worker));
  return {
    status: results.every(item => item.success) ? 'completed' : 'partial',
    successfulCount: results.filter(item => item.success).length,
    failedCount: results.filter(item => !item.success).length,
    commandCount: results.length,
    telemetry: {
      wallTimeMs: Math.max(0, Math.round(performance.now() - batchStartedAt)),
      peakConcurrency,
      configuredParallelism: maxParallelism,
      totalCommandDurationMs: results.reduce(
        (sum, item) => sum + item.durationMs, 0
      ),
      timedOutCount: results.filter(item => item.timedOut === true).length,
      truncatedOutputCount: results.filter(
        item => item.outputTruncated === true
      ).length
    },
    commands: results
  };
}
