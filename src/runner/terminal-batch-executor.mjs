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
  const batchStarted = performance.now();
  const results = new Array(commands.length);
  let nextIndex = 0;
  const runOne = async item => {
    const started = performance.now();
    let dispatchedAt = null;
    const timing = () => ({
      elapsedMs: Math.max(0, performance.now() - started),
      dispatchToSettlementMs: dispatchedAt === null ? null : Math.max(0, performance.now() - dispatchedAt),
      cpuTimeMs: null, peakMemoryBytes: null,
      semantics: 'host_monotonic_wall_time_not_cpu_time'
    });
    let process = null;
    let cleanup = null;
    const stopGroup = () => {
      if (!process) return Promise.resolve();
      if (!cleanup) {
        try { process.kill(9); } catch {}
        cleanup = Promise.resolve().then(() => terminateProcessGroup(process.pid)).catch(() => {});
      }
      return cleanup;
    };
    try {
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      await assertCurrent();
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      dispatchedAt = performance.now();
      process = await container.exec([
        'setsid', 'timeout', '--signal=TERM', '--kill-after=2', String(item.timeoutSeconds),
        item.executable, ...item.argv
      ], { cwd: item.cwd, ...(signal ? { signal } : {}) });
      signal?.addEventListener('abort', stopGroup, { once: true });
      if (signal?.aborted) stopGroup();
      let stdoutCaptured, stderrCaptured, exitCode;
      try {
        [stdoutCaptured, stderrCaptured, exitCode] = await Promise.all([
          readHeadTail(process.stdout, maxOutputBytes, maxOutputBytes * 2),
          readHeadTail(process.stderr, maxOutputBytes, maxOutputBytes * 2),
          process.exitCode
        ]);
      } finally { signal?.removeEventListener('abort', stopGroup); }
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      await assertCurrent();
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode, success: exitCode === 0, timing: timing(),
        stdout: redactTerminalOutput(terminalText(stdoutCaptured)), stderr: redactTerminalOutput(terminalText(stderrCaptured)),
        outputTruncated: stdoutCaptured.truncated || stderrCaptured.truncated,
        ...(exitCode === 124 ? { timedOut: true } : {})
      };
    } catch (error) {
      await stopGroup();
      const code = String(signal?.aborted ? 'MISSION_RUN_FENCE_REJECTED' : error?.message ?? error?.code ?? 'TERMINAL_BATCH_COMMAND_FAILED');
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode: null, success: false, timing: timing(),
        errorCode: /^[A-Z0-9_:-]{1,120}$/.test(code) ? code : 'TERMINAL_BATCH_COMMAND_FAILED'
      };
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
    timing: { elapsedMs: Math.max(0, performance.now() - batchStarted), parallelismLimit: maxParallelism, semantics: 'host_monotonic_wall_time_not_cpu_time' },
    commands: results
  };
}
