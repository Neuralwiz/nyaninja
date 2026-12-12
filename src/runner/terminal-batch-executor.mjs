/** Execute validated, shell-free read-only diagnostics with bounded fan-out and stable result ordering. */
import { MAX_TERMINAL_BATCH_PARALLELISM } from './terminal-session.mjs';
const redact = value => String(value ?? '')
  .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
  .replace(/(?:xai-|sk-)[A-Za-z0-9_-]{12,}/gi, '[redacted]')
  .replace(/([?&](?:token|key|secret|signature)=)[^&\s]+/gi, '$1[redacted]')
  .replace(/((?:api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]');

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
  const results = new Array(commands.length);
  let nextIndex = 0;
  const runOne = async item => {
    try {
      if (signal?.aborted) throw new Error('MISSION_RUN_FENCE_REJECTED');
      await assertCurrent();
      const process = await container.exec([
        'setsid', 'timeout', '--signal=TERM', '--kill-after=2', String(item.timeoutSeconds),
        item.executable, ...item.argv
      ], { cwd: item.cwd, ...(signal ? { signal } : {}) });
      const stopGroup = () => {
        try { process.kill(9); } catch {}
        void terminateProcessGroup(process.pid);
      };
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
      await assertCurrent();
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode, success: exitCode === 0,
        stdout: redact(terminalText(stdoutCaptured)), stderr: redact(terminalText(stderrCaptured)),
        outputTruncated: stdoutCaptured.truncated || stderrCaptured.truncated,
        ...(exitCode === 124 ? { timedOut: true } : {})
      };
    } catch (error) {
      const code = String(signal?.aborted ? 'MISSION_RUN_FENCE_REJECTED' : error?.message ?? error?.code ?? 'TERMINAL_BATCH_COMMAND_FAILED');
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode: null, success: false,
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
    commandCount: results.length,
    commands: results
  };
}
