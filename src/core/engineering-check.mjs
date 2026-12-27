// Only these exact, foreground invocations can use revision-scoped replay.
// Never infer a test from a substring, a shell pipeline or a log message.
const BARE_CHECK = /^(?:npm (?:test|run (?:test|typecheck|lint|check))|(?:python3? -m )?pytest|cargo test|go test \.\/\.\.\.)$/;
const NODE_TEST = /^node --test(?: --test-force-exit)?(?: [A-Za-z0-9_./-]+)*$/;
const TEST_FILE = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:test|spec)\.(?:mjs|js|cjs)$/;
const WORKSPACE_ROOT = '/workspace';
const PRODUCT_SOURCE_ROOT = '/opt/nyaninja-source';
const PRODUCT_SOURCE_MISSIONS_ROOT = '/opt/nyaninja-missions';

function confinedCwd(cwd, root) {
  return typeof cwd === 'string' && (cwd === root || cwd.startsWith(root + '/')) &&
    !cwd.split(/[\\/]+/).includes('..') && !cwd.includes('\\');
}

export function isProductSourceCheckCwd(cwd) {
  if (confinedCwd(cwd, PRODUCT_SOURCE_ROOT)) return true;
  if (typeof cwd !== 'string' || !cwd.startsWith(PRODUCT_SOURCE_MISSIONS_ROOT + '/')) return false;
  const rest = cwd.slice(PRODUCT_SOURCE_MISSIONS_ROOT.length + 1);
  const slash = rest.indexOf('/');
  if (slash < 1) return false;
  return confinedCwd(cwd, PRODUCT_SOURCE_MISSIONS_ROOT + '/' + rest.slice(0, slash) + '/source');
}

export function isWorkspaceCheckCwd(cwd) {
  return cwd == null || cwd === WORKSPACE_ROOT;
}

function safeNodeTestCommand(command) {
  if (command === 'node --test' || command === 'node --test --test-force-exit') return true;
  if (!NODE_TEST.test(command)) return false;
  const files = command.split(' ').slice(command.includes('--test-force-exit') ? 3 : 2);
  return files.length > 0 && files.every(file => TEST_FILE.test(file) && !file.split('/').includes('..'));
}

function allowedCheckCwd(cwd) {
  return isWorkspaceCheckCwd(cwd) || isProductSourceCheckCwd(cwd);
}

export function workspaceCheck(input) {
  const command = typeof input?.command === 'string' ? input.command : '';
  if (!command || !allowedCheckCwd(input?.cwd)) return null;
  if (command === 'node --test' || BARE_CHECK.test(command) || safeNodeTestCommand(command)) return command;
  return null;
}

export function isTestCommand(input) {
  const command = workspaceCheck(input);
  return Boolean(command && !['npm run typecheck', 'npm run lint', 'npm run check'].includes(command));
}
