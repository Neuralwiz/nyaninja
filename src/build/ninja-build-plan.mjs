import { createHash } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const MAX_FILES = 300;
const MAX_PACKAGE_JSON_BYTES = 64 * 1024;

/**
 * Adapt the proven Ninja build discipline to NyaNinja's project snapshot.
 *
 * This is deliberately a planner, not a shell-command generator: the only
 * executable commands are fixed npm entry points. Project lifecycle scripts
 * still run as untrusted project code inside NyaNinja's isolated container.
 */
export function createNinjaBuildPlan({ files, includeTests = true } = {}) {
  if (!Array.isArray(files) || files.length > MAX_FILES) fail('BUILD_WORKSPACE_INVALID');
  const byPath = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.path !== 'string' || typeof file.content !== 'string' ||
        byPath.has(file.path)) fail('BUILD_WORKSPACE_FILE_INVALID');
    byPath.set(file.path, file.content);
  }

  const rawPackage = byPath.get('package.json');
  if (typeof rawPackage !== 'string') fail('BUILD_PACKAGE_MANIFEST_MISSING');
  if (Buffer.byteLength(rawPackage, 'utf8') > MAX_PACKAGE_JSON_BYTES) fail('BUILD_PACKAGE_MANIFEST_TOO_LARGE');

  let manifest;
  try { manifest = JSON.parse(rawPackage); }
  catch { fail('BUILD_PACKAGE_MANIFEST_INVALID'); }
  if (!isRecord(manifest) || (manifest.name != null &&
      (typeof manifest.name !== 'string' || manifest.name.length > 214))) {
    fail('BUILD_PACKAGE_MANIFEST_INVALID');
  }

  if (manifest.packageManager != null &&
      (typeof manifest.packageManager !== 'string' || !/^npm@\d+(?:\.\d+){0,2}(?:[-+][A-Za-z0-9.-]+)?$/.test(manifest.packageManager))) {
    fail('BUILD_PACKAGE_MANAGER_UNSUPPORTED');
  }
  if (byPath.has('pnpm-lock.yaml') || byPath.has('yarn.lock') ||
      byPath.has('bun.lock') || byPath.has('bun.lockb')) {
    fail('BUILD_PACKAGE_MANAGER_UNSUPPORTED');
  }

  const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
  for (const name of Object.keys(scripts)) {
    if (!/^[a-zA-Z0-9:_-]{1,80}$/.test(name) ||
        typeof scripts[name] !== 'string' || scripts[name].length > 1000) {
      fail('BUILD_PACKAGE_SCRIPT_INVALID');
    }
  }
  if (typeof scripts.build !== 'string' || !scripts.build.trim()) fail('BUILD_BUILD_SCRIPT_MISSING');

  const commands = [{ id: 'build', argv: ['npm', 'run', 'build'], required: true }];
  if (includeTests && typeof scripts.test === 'string' && scripts.test.trim()) {
    commands.push({ id: 'test', argv: ['npm', 'test'], required: false });
  }
  if (includeTests && typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) {
    commands.push({ id: 'typecheck', argv: ['npm', 'run', 'typecheck'], required: false });
  }

  const input = {
    schema: 'nyaninja/ninja-build-plan/v1',
    packageName: typeof manifest.name === 'string' ? manifest.name : null,
    packageManager: manifest.packageManager ?? 'npm (container default)',
    workspaceFileCount: files.length,
    commands
  };
  return Object.freeze({
    ...input,
    digest: sha256(JSON.stringify(input)),
    commands: Object.freeze(commands.map(command => Object.freeze({
      ...command, argv: Object.freeze([...command.argv])
    })))
  });
}

/** Convert only a validated fixed argv tuple into the terminal API's command string. */
export function ninjaBuildCommand(argv) {
  const commands = new Map([
    ['build', 'npm run build'],
    ['test', 'npm test'],
    ['typecheck', 'npm run typecheck']
  ]);
  if (!Array.isArray(argv) || argv.length < 2 || argv[0] !== 'npm') fail('BUILD_COMMAND_NOT_ALLOWLISTED');
  const key = argv.join(' ');
  const command = [...commands.values()].find(value => value === key);
  if (!command) fail('BUILD_COMMAND_NOT_ALLOWLISTED');
  return command;
}
