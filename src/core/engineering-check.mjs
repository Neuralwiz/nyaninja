// Only these exact, foreground invocations can use revision-scoped replay.
// Never infer a test from a substring, a shell pipeline or a log message.
const CHECK = /^(?:node --test|npm (?:test|run (?:test|typecheck|lint|check))|(?:python3? -m )?pytest|cargo test|go test \.\/\.\.\.)$/;

export function workspaceCheck(input) {
  return typeof input?.command === 'string' && CHECK.test(input.command) &&
    (input.cwd == null || input.cwd === '/workspace') ? input.command : null;
}

export function isTestCommand(input) {
  const command = workspaceCheck(input);
  return Boolean(command && !['npm run typecheck', 'npm run lint', 'npm run check'].includes(command));
}
