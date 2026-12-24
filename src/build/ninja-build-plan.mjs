import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isAllowedPreviewCdnUrl } from './preview-cdn.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const MAX_FILES = 300;
const MAX_PACKAGE_JSON_BYTES = 64 * 1024;
const MAX_PACKAGE_LOCK_BYTES = 2 * 1024 * 1024;

const MAX_BUILD_ARTIFACT_FILES = 100;
const MAX_BUILD_ARTIFACT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BUILD_ARTIFACT_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_STANDALONE_HTML_BYTES = 256 * 1024;

// Same-project files referenced by a relative path (e.g. <script src="nyaninja-kit.js">) are part
// of the snapshot and served from the same artifact, so they are not external. Everything else
// (schemes, protocol-relative or root-absolute URLs, files that do not exist) still is.
function sameProjectReference(value, existingPaths) {
  if (!existingPaths || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(value) || value.includes('..')) return false;
  const path = value.replace(/^\.\//, '').replace(/[?#].*$/, '');
  return path.length > 0 && existingPaths.has(path);
}
function allowedStandaloneResource(value, existingPaths) {
  return sameProjectReference(value, existingPaths) || isAllowedPreviewCdnUrl(value);
}
function cssUrlsAreLocalOrAllowedCdn(html) {
  const imports = [...html.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s]+)\1/gi)];
  const urls = [...html.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)];
  return [...imports, ...urls].every(match => {
    const value = match[2];
    return /^(?:data:|blob:|#)/i.test(value) || isAllowedPreviewCdnUrl(value) ||
      (!/^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(value) && !value.includes('..'));
  });
}
function validateStandaloneHtml(html, existingPaths = null) {
  if (typeof html !== 'string' || new TextEncoder().encode(html).byteLength > MAX_STANDALONE_HTML_BYTES ||
      !/<html\b/i.test(html) || !/<body\b/i.test(html) || !/<\/html\s*>/i.test(html)) {
    fail('BUILD_STANDALONE_HTML_INVALID');
  }
  const tagResources = /<(?:script|img|audio|video|source|iframe|link)\b[^>]*\b(?:src|href)\s*=\s*(["'])((?!data:|blob:|#)[^"']*)\1/gi;
  const external = [...html.matchAll(tagResources)].some(match => !allowedStandaloneResource(match[2], existingPaths));
  if (external || !cssUrlsAreLocalOrAllowedCdn(html) ||
      /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/i.test(html) ||
      /\bimport\s*(?:\(|["'{*])/i.test(html)) {
    fail('BUILD_STANDALONE_HTML_EXTERNAL_DEPENDENCY');
  }
}

/** True when the workspace has a declared npm package, standalone page or Godot project. */
export function workspaceHasBuildTarget(files) {
  return (Array.isArray(files) ? files : []).some(file => {
    const path = typeof file === 'string' ? file : file?.path;
    return typeof path === 'string' && /(?:^|\/)(?:package\.json|index\.html|project\.godot)$/.test(path);
  });
}
const BUILD_OUTPUT_PATH = /^(?:dist|build)\/[A-Za-z0-9_@+.-][A-Za-z0-9_@+./-]*$/;

const mediaTypeForBuildArtifact = path => ({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm'
})[path.slice(path.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream';

// Static web files a standalone page may load; tests are not served.
const STANDALONE_ARTIFACT_PATH = /^(?!(?:tests?|__tests__|e2e)\/)(?:[A-Za-z0-9_@+-][A-Za-z0-9_@+.-]*\/)*[A-Za-z0-9_@+-][A-Za-z0-9_@+.-]*\.(?:html|css|js|mjs|json|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|mp3|ogg|wav|glb)$/i;
const STANDALONE_EXCLUDED = new Set(['package.json', 'game.json']);

/** A standalone HTML project needs no build: its static files are served as-is from dist/. */
export function standaloneArtifactBundle({ files = [], binaryAssets = [] } = {}) {
  const out = [];
  const add = (path, bytes) => out.push({ path: 'dist/' + path, sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength, contentBase64: Buffer.from(bytes).toString('base64') });
  for (const file of files) {
    if (typeof file?.path === 'string' && typeof file.content === 'string' && STANDALONE_ARTIFACT_PATH.test(file.path) &&
        !STANDALONE_EXCLUDED.has(file.path) && !/\.(?:test|spec)\.[cm]?js$/i.test(file.path)) add(file.path, Buffer.from(file.content, 'utf8'));
  }
  for (const asset of binaryAssets) {
    if (typeof asset?.path === 'string' && typeof asset.contentBase64 === 'string' && STANDALONE_ARTIFACT_PATH.test(asset.path)) add(asset.path, Buffer.from(asset.contentBase64, 'base64'));
  }
  return { complete: true, files: out };
}

/** Validate a bounded build-output export before any bytes enter durable storage. */
export function validateNinjaBuildArtifactBundle(bundle) {
  if (!isRecord(bundle) || typeof bundle.complete !== 'boolean' ||
      !Array.isArray(bundle.files) || bundle.files.length > MAX_BUILD_ARTIFACT_FILES) {
    fail('BUILD_ARTIFACT_BUNDLE_INVALID');
  }
  if (!bundle.complete) return { status: 'inconclusive', reason: 'BUILD_ARTIFACT_EXPORT_INCOMPLETE' };
  if (bundle.files.length === 0) return { status: 'not_captured', reason: 'BUILD_OUTPUT_NOT_FOUND' };

  let totalBytes = 0;
  const seen = new Set();
  const files = bundle.files.map(file => {
    if (!isRecord(file) || typeof file.path !== 'string' || !BUILD_OUTPUT_PATH.test(file.path) ||
        file.path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
        seen.has(file.path) || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
        typeof file.contentBase64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.contentBase64) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_BUILD_ARTIFACT_FILE_BYTES) {
      fail('BUILD_ARTIFACT_FILE_INVALID');
    }
    seen.add(file.path);
    const bytes = Buffer.from(file.contentBase64, 'base64');
    if (bytes.length !== file.size || bytes.toString('base64') !== file.contentBase64 ||
        sha256(bytes) !== file.sha256) fail('BUILD_ARTIFACT_HASH_MISMATCH');
    totalBytes += bytes.length;
    if (totalBytes > MAX_BUILD_ARTIFACT_TOTAL_BYTES) fail('BUILD_ARTIFACT_BUNDLE_TOO_LARGE');
    return {
      path: file.path,
      sha256: file.sha256,
      size: bytes.length,
      mediaType: mediaTypeForBuildArtifact(file.path),
      bytes: new Uint8Array(bytes)
    };
  }).sort((left, right) => left.path.localeCompare(right.path));

  return { status: 'captured', totalBytes, files };
}

/**
 * Adapt the proven Ninja build discipline to NyaNinja's project snapshot.
 *
 * This is deliberately a planner, not a shell-command generator: the only
 * executable commands are fixed npm entry points. Project lifecycle scripts
 * still run as untrusted project code inside NyaNinja's isolated container.
 */
export function createNinjaBuildPlan({ files, includeTests = true, runtimeProfile = null } = {}) {
  if (!Array.isArray(files) || files.length > MAX_FILES) fail('BUILD_WORKSPACE_INVALID');
  const byPath = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.path !== 'string' || typeof file.content !== 'string' ||
        byPath.has(file.path)) fail('BUILD_WORKSPACE_FILE_INVALID');
    byPath.set(file.path, file.content);
  }

  const rawPackage = byPath.get('package.json');
  if (typeof rawPackage !== 'string') {
    const standaloneHtml = byPath.get('index.html');
    if (typeof standaloneHtml !== 'string') fail('BUILD_PACKAGE_MANIFEST_MISSING');
    validateStandaloneHtml(standaloneHtml, new Set(byPath.keys()));
    const workspaceDigest = sha256(JSON.stringify(
      [...byPath.entries()].sort(([left], [right]) => left.localeCompare(right))
        .map(([path, content]) => ({ path, sha256: sha256(content) }))
    ));
    const input = {
      schema: 'nyaninja/ninja-build-plan/v1',
      mode: 'standalone_html',
      packageName: null,
      packageManager: 'standalone_html',
      workspaceFileCount: files.length,
      workspaceDigest,
      dependencyInstallMode: 'not_required',
      commands: []
    };
    return Object.freeze({
      ...input,
      digest: sha256(JSON.stringify(input)),
      commands: Object.freeze([])
    });
  }
  if (new TextEncoder().encode(rawPackage).byteLength > MAX_PACKAGE_JSON_BYTES) fail('BUILD_PACKAGE_MANIFEST_TOO_LARGE');

  let manifest;
  try { manifest = JSON.parse(rawPackage); }
  catch { fail('BUILD_PACKAGE_MANIFEST_INVALID'); }
  if (!isRecord(manifest) || (manifest.name != null &&
      (typeof manifest.name !== 'string' || manifest.name.length > 214))) {
    fail('BUILD_PACKAGE_MANIFEST_INVALID');
  }

  if (typeof manifest.packageManager !== 'string') fail('BUILD_PACKAGE_MANAGER_UNDECLARED');
  if (!/^npm@\d+(?:\.\d+){0,2}(?:[-+][A-Za-z0-9.-]+)?$/.test(manifest.packageManager)) {
    fail('BUILD_PACKAGE_MANAGER_UNSUPPORTED');
  }
  if (runtimeProfile != null) {
    if (!isRecord(runtimeProfile) || runtimeProfile.schema !== 'nyaninja/runtime-capability-profile/v1' ||
        runtimeProfile.status !== 'verified' || !isRecord(runtimeProfile.tools) ||
        typeof runtimeProfile.digest !== 'string' || !/^[a-f0-9]{64}$/.test(runtimeProfile.digest)) {
      fail('BUILD_RUNTIME_PROFILE_INVALID');
    }
    const { digest, ...profileBody } = runtimeProfile;
    if (sha256(JSON.stringify(profileBody)) !== digest) fail('BUILD_RUNTIME_PROFILE_DIGEST_MISMATCH');
    const node = runtimeProfile.tools.node, npm = runtimeProfile.tools.npm;
    if (!isRecord(node) || node.status !== 'available' || !/^v?\d+\.\d+\.\d+$/.test(node.version ?? '') ||
        !isRecord(npm) || npm.status !== 'available' || !/^\d+\.\d+\.\d+$/.test(npm.version ?? '')) {
      fail('BUILD_RUNTIME_REQUIRED_TOOL_MISSING');
    }
    const declaredNpmVersion = manifest.packageManager.match(/^npm@(\d+(?:\.\d+){0,2})/i)?.[1];
    const declaredParts = declaredNpmVersion?.split('.') ?? [];
    const installedParts = npm.version.split('.');
    if (declaredParts.some((part, index) => installedParts[index] !== part)) {
      fail('BUILD_RUNTIME_PACKAGE_MANAGER_MISMATCH');
    }
  }
  if (byPath.has('pnpm-lock.yaml') || byPath.has('yarn.lock') ||
      byPath.has('bun.lock') || byPath.has('bun.lockb')) {
    fail('BUILD_PACKAGE_MANAGER_UNSUPPORTED');
  }
  const rawPackageLock = byPath.get('package-lock.json');
  let packageLock = null;
  if (rawPackageLock != null) {
    if (new TextEncoder().encode(rawPackageLock).byteLength > MAX_PACKAGE_LOCK_BYTES) fail('BUILD_PACKAGE_LOCK_TOO_LARGE');
    try { packageLock = JSON.parse(rawPackageLock); } catch { fail('BUILD_PACKAGE_LOCK_INVALID'); }
    if (!isRecord(packageLock) || ![1, 2, 3].includes(packageLock.lockfileVersion) ||
        packageLock.packages != null && !isRecord(packageLock.packages)) fail('BUILD_PACKAGE_LOCK_INVALID');
    const root = packageLock.packages?.[''];
    if (root && (root.name != null && manifest.name != null && root.name !== manifest.name ||
        root.version != null && manifest.version != null && root.version !== manifest.version)) {
      fail('BUILD_PACKAGE_LOCK_MANIFEST_MISMATCH');
    }
  }

  const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
  for (const name of Object.keys(scripts)) {
    if (!/^[a-zA-Z0-9:_-]{1,80}$/.test(name) ||
        typeof scripts[name] !== 'string' || scripts[name].length > 1000) {
      fail('BUILD_PACKAGE_SCRIPT_INVALID');
    }
  }
  if (typeof scripts.build !== 'string' || !scripts.build.trim()) fail('BUILD_BUILD_SCRIPT_MISSING');

  const hasDependencies = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
    .some(name => isRecord(manifest[name]) && Object.keys(manifest[name]).length > 0);
  // Prefer npm ci when a verified lockfile is present. Legacy projects without a lockfile
  // remain buildable, but are explicitly marked as non-reproducible.
  const dependencyInstall = hasDependencies ? {
    id: 'install',
    argv: packageLock
      ? ['npm', 'ci', '--no-audit', '--no-fund']
      : ['npm', 'install', '--no-save', '--package-lock=false', '--no-audit', '--no-fund'],
    required: true
  } : null;
  const commands = [
    ...(dependencyInstall ? [dependencyInstall] : []),
    { id: 'build', argv: ['npm', 'run', 'build'], required: true }
  ];
  if (includeTests && typeof scripts.test === 'string' && scripts.test.trim()) {
    commands.push({ id: 'test', argv: ['npm', 'test'], required: false });
  }
  if (includeTests && typeof scripts.typecheck === 'string' && scripts.typecheck.trim()) {
    commands.push({ id: 'typecheck', argv: ['npm', 'run', 'typecheck'], required: false });
  }

  const workspaceDigest = sha256(JSON.stringify(
    [...byPath.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([path, content]) => ({ path, sha256: sha256(content) }))
  ));
  const input = {
    schema: 'nyaninja/ninja-build-plan/v1',
    mode: 'npm',
    packageName: typeof manifest.name === 'string' ? manifest.name : null,
    packageManager: manifest.packageManager,
    workspaceFileCount: files.length,
    workspaceDigest,
    dependencyInstallMode: packageLock && hasDependencies ? 'lockfile_pinned' : hasDependencies ? 'manifest_only' : 'not_required',
    lockfileDigest: packageLock ? sha256(rawPackageLock) : null,
    runtimeProfileDigest: runtimeProfile?.digest ?? null,
    reproducibility: packageLock && hasDependencies ? 'lockfile_pinned' : hasDependencies ? 'manifest_only' : 'not_applicable',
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
    ['install-manifest', 'npm install --no-save --package-lock=false --no-audit --no-fund'],
    ['install-lockfile', 'npm ci --no-audit --no-fund'],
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


/** Classify common build failures without guessing at a root cause. */
export function classifyNinjaBuildFailure({ stdout = '', stderr = '', exitCode = null } = {}) {
  const output = (String(stderr) + '\n' + String(stdout)).slice(-12000);
  const rules = [
    ['dependency_missing', /Cannot find module|ERR_MODULE_NOT_FOUND|Module not found|Could not resolve|command not found/i,
      'Dependency resolution or an executable is unavailable. Inspect the install-stage output and declared package versions; keep installation project-local and inside the isolated runner.'],
    ['type_error', /TS\d{4}:|Type error:|typecheck failed|TypeScript error/i,
      'A type-check or TypeScript diagnostic was reported. Fix the cited source location and rerun the same checks.'],
    ['syntax_error', /SyntaxError:|Unexpected token|Unexpected end of input|ParseError/i,
      'The build encountered a syntax or parse error. Inspect the first source location in the diagnostic.'],
    ['test_failure', /AssertionError|\bnot ok \d+|Tests? failed|FAIL(?:ED)?\s+.*(?:test|spec)/i,
      'A test failed. Preserve the failing assertion and repair the smallest responsible behavior.'],
    ['configuration_error', /Invalid config|configuration file|ConfigError|No matching export/i,
      'A build configuration or module-export contract appears invalid. Verify the referenced config and actual exports.']
  ];
  for (const [category, pattern, guidance] of rules) {
    if (pattern.test(output)) return { category, guidance };
  }
  return {
    category: Number.isInteger(exitCode) && exitCode !== 0 ? 'command_failed' : 'unknown',
    guidance: 'Inspect the bounded command output and gather more evidence before changing source files.'
  };
}

const BUILD_ROOT = /^[A-Za-z0-9._-]{1,80}$/;

/** Files under one build root, with that prefix removed so the plan sees a normal package. */
export function filesForBuildRoot(files, buildRoot = '') {
  if (!buildRoot) return files;
  if (!BUILD_ROOT.test(buildRoot)) fail('BUILD_ROOT_INVALID');
  const prefix = buildRoot + '/';
  return (Array.isArray(files) ? files : [])
    .filter(file => typeof file?.path === 'string' && file.path.startsWith(prefix))
    .map(file => ({ ...file, path: file.path.slice(prefix.length) }));
}

function rootMentioned(root, taskText) {
  const text = String(taskText ?? '').toLowerCase();
  const name = root.toLowerCase();
  const short = name.replace(/-app$/, '');
  return text.includes(name) || (short.length >= 3 && text.includes(short));
}

/**
 * A product turn must not rebuild a leftover root game when the requested app
 * lives in one nested package. Game turns keep the workspace root.
 */
export function selectBuildRoot(files, { productTask = false, taskText = '' } = {}) {
  if (!productTask) return '';
  const paths = (Array.isArray(files) ? files : []).map(file => file?.path).filter(path => typeof path === 'string');
  const nested = [...new Set(paths
    .filter(path => /^[A-Za-z0-9._-]+\/package\.json$/.test(path))
    .map(path => path.split('/')[0]))];
  const mentioned = nested.filter(root => rootMentioned(root, taskText));
  if (mentioned.length === 1) return mentioned[0];
  if (!paths.includes('package.json') && nested.length === 1) return nested[0];
  return '';
}

/** Execute a compiled plan through an injected isolated command adapter. */
export async function runNinjaBuildPlan({
  files, buildRoot = '', includeTests = true, runtimeProfile = null, workspaceRevision = null, executeCommand, emit = null,
  reuseDependencyInstall = null, recordDependencyInstall = null, reuseVerifiedBuild = null,
  reuseAction = null, recordAction = null
} = {}) {
  const plan = createNinjaBuildPlan({ files: filesForBuildRoot(files, buildRoot), includeTests, runtimeProfile });
  if (plan.mode !== 'standalone_html' && typeof executeCommand !== 'function') fail('BUILD_EXECUTOR_REQUIRED');
  const baseline = new Map();
  for (const file of files) {
    if (typeof file?.path !== 'string' || typeof file.content !== 'string' ||
        !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') || sha256(file.content) !== file.sha256 ||
        baseline.has(file.path)) fail('BUILD_WORKSPACE_HASH_MISMATCH');
    baseline.set(file.path, file.sha256);
  }
  const stages = [];
  const notify = event => { try { emit?.(event); } catch {} };
  notify({ type: 'build.plan_ready', planDigest: plan.digest, revision: workspaceRevision,
    dependencyInstallMode: plan.dependencyInstallMode,
    commands: plan.mode === 'standalone_html' ? ['standalone_html'] : plan.commands.map(command => command.id) });

  if (plan.mode === 'standalone_html') {
    notify({ type: 'build.command_started', command: 'standalone_html', revision: workspaceRevision });
    const hashesValid = files.every(file => typeof file.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(file.sha256) && sha256(file.content) === file.sha256);
    const stage = {
      id: 'standalone_html',
      status: hashesValid ? 'passed' : 'inconclusive',
      commandStatus: 'not_required',
      workspaceIntegrityStatus: hashesValid ? 'verified' : 'unknown',
      failure: null,
      exitCode: hashesValid ? 0 : null,
      stdout: hashesValid ? 'Self-contained HTML validated; no package installation or shell build required.' : '',
      stderr: hashesValid ? '' : 'Workspace file hashes are incomplete or inconsistent.',
      outputTruncated: false,
      workspaceExportComplete: hashesValid,
      sourceMutations: []
    };
    stages.push(stage);
    notify({ type: 'build.command_completed', command: 'standalone_html', status: stage.status,
      exitCode: stage.exitCode, sourceMutationCount: 0 });
    return {
      schema: 'nyaninja/project-build-result/v1',
      mode: plan.mode,
      planDigest: plan.digest,
      workspaceRevision,
      workspaceIntegrityStatus: stage.workspaceIntegrityStatus,
      packageName: null,
      status: hashesValid ? 'commands_passed' : 'inconclusive',
      buildCommandStatus: hashesValid ? 'passed' : 'unknown',
      stages,
      artifactStatus: 'not_captured',
      browserStatus: 'not_run',
      gameplayStatus: 'not_run',
      note: 'Standalone HTML was validated without npm. Artifact, browser and gameplay checks remain separate.'
    };
  }

  for (const command of plan.commands) {
    notify({ type: 'build.command_started', command: command.id, revision: workspaceRevision });
    let result;
    let reused = false;
    if (command.id === 'install' && typeof reuseDependencyInstall === 'function') {
      const reusedInstall = await reuseDependencyInstall({
        lockfileDigest: plan.lockfileDigest,
        runtimeProfileDigest: plan.runtimeProfileDigest,
        workspaceDigest: plan.workspaceDigest
      });
      if (reusedInstall?.reused === true) {
        reused = true;
        result = reusedInstall;
        notify({ type: 'build.dependency_install_reused', revision: workspaceRevision,
          identity: reusedInstall.identity ?? null });
      }
    }
    // Skip a rebuild only when a later independent test still runs. Cached
    // command success is not treated as proof, and a missing test keeps the rebuild.
    if (!reused && command.id === 'build' && typeof reuseVerifiedBuild === 'function' &&
        plan.commands.some(item => item.id === 'test')) {
      const reusedBuild = await reuseVerifiedBuild({
        planDigest: plan.digest,
        workspaceDigest: plan.workspaceDigest,
        runtimeProfileDigest: plan.runtimeProfileDigest
      });
      if (reusedBuild?.reused === true && reusedBuild?.independentVerificationRequired === true) {
        reused = true;
        result = reusedBuild;
        notify({ type: 'build.verified_build_reused', revision: workspaceRevision,
          identity: reusedBuild.identity ?? null });
      }
    }
    // Typecheck may reuse a matching action identity. Tests always re-run:
    // cached command success is not independent verification.
    if (!reused && command.id === 'typecheck' && typeof reuseAction === 'function') {
      const reusedAction = await reuseAction({
        kind: command.id,
        command: ninjaBuildCommand(command.argv),
        planDigest: plan.digest,
        workspaceDigest: plan.workspaceDigest,
        runtimeProfileDigest: plan.runtimeProfileDigest
      });
      if (reusedAction?.reused === true) {
        reused = true;
        result = reusedAction;
        notify({ type: 'build.action_reused', command: command.id, revision: workspaceRevision,
          identity: reusedAction.identity ?? null });
      }
    }
    if (!reused) {
      result = await executeCommand({
        command: ninjaBuildCommand(command.argv),
        commandId: command.id,
        argv: [...command.argv]
      });
      if (command.id === 'install' && result?.success === true && result?.exitCode === 0 &&
          typeof recordDependencyInstall === 'function') {
        await recordDependencyInstall({
          lockfileDigest: plan.lockfileDigest,
          runtimeProfileDigest: plan.runtimeProfileDigest,
          workspaceDigest: plan.workspaceDigest
        });
      }
      if (result?.success === true && result?.exitCode === 0 && typeof recordAction === 'function' &&
          ['install', 'build', 'typecheck', 'test'].includes(command.id)) {
        await recordAction({
          kind: command.id,
          command: ninjaBuildCommand(command.argv),
          planDigest: plan.digest,
          workspaceDigest: plan.workspaceDigest,
          runtimeProfileDigest: plan.runtimeProfileDigest,
          stdout: result.stdout ?? '',
          stderr: result.stderr ?? ''
        });
      }
    }
    const exported = new Map((Array.isArray(result?.workspaceFiles) ? result.workspaceFiles : [])
      .map(file => [file.path, file.sha256]));
    const sourceMutations = [...new Set([
      ...[...baseline.keys()].filter(path => exported.get(path) !== baseline.get(path)),
      ...[...exported.keys()].filter(path => !baseline.has(path))
    ])].sort();
    const stdout = String(result?.stdout ?? '').slice(-6000);
    const stderr = String(result?.stderr ?? '').slice(-6000);
    const exitCode = Number.isInteger(result?.exitCode) ? result.exitCode : null;
    const workspaceExportComplete = result?.workspaceExportComplete === true;
    const commandStatus = result?.success === false || Number.isInteger(exitCode) && exitCode !== 0 ? 'failed'
      : result?.success === true && exitCode === 0 ? 'passed' : 'unknown';
    const workspaceIntegrityStatus = !workspaceExportComplete ? 'unknown'
      : sourceMutations.length > 0 ? 'failed' : 'verified';
    const failure = commandStatus === 'failed'
      ? classifyNinjaBuildFailure({ stdout, stderr, exitCode }) : null;
    const stage = {
      id: command.id,
      status: commandStatus === 'failed' ? 'failed'
        : commandStatus === 'passed' && workspaceIntegrityStatus === 'verified' ? 'passed'
        : 'inconclusive',
      commandStatus,
      workspaceIntegrityStatus,
      failure,
      exitCode,
      stdout,
      stderr,
      outputTruncated: result?.outputTruncated === true,
      workspaceExportComplete,
      sourceMutations,
      reused
    };
    stages.push(stage);
    notify({
      type: 'build.command_completed',
      command: command.id,
      status: stage.status,
      exitCode: stage.exitCode,
      sourceMutationCount: sourceMutations.length
    });
    if (stage.status !== 'passed') break;
  }

  const requiredBuild = stages.find(stage => stage.id === 'build');
  const allChecksPassed = stages.length === plan.commands.length &&
    stages.every(stage => stage.status === 'passed');
  const workspaceIntegrityStatus = stages.length > 0 && stages.every(stage =>
    stage.workspaceIntegrityStatus === 'verified'
  ) ? 'verified' : stages.some(stage => stage.workspaceIntegrityStatus === 'failed') ? 'failed' : 'unknown';
  return {
    schema: 'nyaninja/project-build-result/v1',
    mode: plan.mode,
    planDigest: plan.digest,
    workspaceRevision,
    workspaceIntegrityStatus,
    packageName: plan.packageName,
    status: allChecksPassed ? 'commands_passed'
      : stages.some(stage => stage.status === 'failed') ? 'failed' : 'inconclusive',
    // A successful command with an incomplete workspace export is not a known build pass.
    // Keep the stage inconclusive while exposing the command evidence as unknown.
    buildCommandStatus: !requiredBuild ? 'not_run'
      : requiredBuild.workspaceIntegrityStatus === 'unknown' ? 'unknown'
      : requiredBuild.status,
    stages,
    artifactStatus: 'not_captured',
    browserStatus: 'not_run',
    gameplayStatus: 'not_run',
    note: 'Command success is not an artifact, browser, gameplay or release proof.'
  };
}
