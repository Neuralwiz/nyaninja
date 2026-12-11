/** Execute validated, shell-free read-only terminal diagnostics concurrently. */
export async function executeReadOnlyTerminalBatch({
  container, commands, readHeadTail, terminalText, maxOutputBytes
} = {}) {
  if (typeof container?.exec !== 'function' || !Array.isArray(commands) ||
      typeof readHeadTail !== 'function' || typeof terminalText !== 'function' ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024) {
    throw new Error('TERMINAL_BATCH_EXECUTOR_INPUT_INVALID');
  }
  const results = await Promise.all(commands.map(async item => {
    try {
      const process = await container.exec([
        'timeout', '--signal=TERM', '--kill-after=2', String(item.timeoutSeconds),
        item.executable, ...item.argv
      ], { cwd: item.cwd });
      const [stdoutCaptured, stderrCaptured, exitCode] = await Promise.all([
        readHeadTail(process.stdout, maxOutputBytes, maxOutputBytes * 2),
        readHeadTail(process.stderr, maxOutputBytes, maxOutputBytes * 2),
        process.exitCode
      ]);
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode, success: exitCode === 0,
        stdout: terminalText(stdoutCaptured), stderr: terminalText(stderrCaptured),
        outputTruncated: stdoutCaptured.truncated || stderrCaptured.truncated,
        ...(exitCode === 124 ? { timedOut: true } : {})
      };
    } catch (error) {
      const code = String(error?.message ?? error?.code ?? 'TERMINAL_BATCH_COMMAND_FAILED');
      return {
        id: item.id, command: item.command, cwd: item.cwd,
        exitCode: null, success: false,
        errorCode: /^[A-Z0-9_:-]{1,120}$/.test(code) ? code : 'TERMINAL_BATCH_COMMAND_FAILED'
      };
    }
  }));
  return {
    status: results.every(item => item.success) ? 'completed' : 'partial',
    commandCount: results.length,
    commands: results
  };
}
