import { createHash } from 'node:crypto';

export const GAME_BUILD_CONTRACT_SCHEMA = 'nyaninja/game-build-contract/v1';
export const GAME_ARTIFACT_MANIFEST_SCHEMA = 'nyaninja/game-artifact-manifest/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const SNAPSHOT_ID = /^[a-f0-9]{32}$/;
const MAX_ARTIFACT_FILES = 10_000;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function canonicalBuildJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalBuildJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonicalBuildJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 512 ||
      value.startsWith('/') || value.includes('\\') || value.includes('\0') ||
      /^[A-Za-z]:/.test(value)) return false;
  const parts = value.split('/');
  return parts.every(part => part && part !== '.' && part !== '..' && !part.startsWith('.') &&
    !/[<>:"|?*\x00-\x1f]/.test(part));
}

function assertSnapshot(source) {
  if (!isRecord(source) || !SNAPSHOT_ID.test(source.snapshotId ?? '') ||
      !Number.isSafeInteger(source.revision) || source.revision < 0 ||
      !SHA256.test(source.manifestSha256 ?? '')) fail('GAME_BUILD_SOURCE_SNAPSHOT_INVALID');
  return Object.freeze({
    snapshotId: source.snapshotId,
    revision: source.revision,
    manifestSha256: source.manifestSha256
  });
}

const LOCKFILES = Object.freeze({
  npm: 'package-lock.json',
  pnpm: 'pnpm-lock.yaml',
  yarn: 'yarn.lock',
  bun: 'bun.lock'
});
const RENDERERS = new Set(['webgpu-preferred', 'webgl2', 'webgl1', 'canvas2d']);

export function createGameBuildContract({
  projectId, sourceSnapshot, profile = 'vite-web',
  packageManager = 'npm', lockfileSha256,
  outputDir = 'dist', entrypoint = 'index.html',
  installMode = 'preinstalled',
  rendering = { preferred: 'webgpu-preferred', fallback: 'webgl2', required: false },
  maxArtifactBytes = MAX_ARTIFACT_BYTES
} = {}) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(projectId)) {
    fail('GAME_BUILD_PROJECT_ID_INVALID');
  }
  if (!['static-web', 'vite-web', 'ninja-game'].includes(profile)) fail('GAME_BUILD_PROFILE_UNSUPPORTED');
  const source = assertSnapshot(sourceSnapshot);
  if (!Object.hasOwn(LOCKFILES, packageManager)) fail('GAME_BUILD_PACKAGE_MANAGER_UNSUPPORTED');
  if (!SHA256.test(lockfileSha256 ?? '')) fail('GAME_BUILD_LOCKFILE_DIGEST_INVALID');
  if (!safeRelativePath(outputDir) || !safeRelativePath(entrypoint)) fail('GAME_BUILD_PATH_INVALID');
  if (!['preinstalled', 'registry-allowlist'].includes(installMode)) fail('GAME_BUILD_INSTALL_MODE_INVALID');
  if (!isRecord(rendering) || !RENDERERS.has(rendering.preferred) ||
      !RENDERERS.has(rendering.fallback) || rendering.preferred === rendering.fallback ||
      typeof rendering.required !== 'boolean') fail('GAME_BUILD_RENDERER_POLICY_INVALID');
  if (!Number.isSafeInteger(maxArtifactBytes) || maxArtifactBytes < 1024 ||
      maxArtifactBytes > MAX_ARTIFACT_BYTES) fail('GAME_BUILD_ARTIFACT_BUDGET_INVALID');

  const body = {
    schema: GAME_BUILD_CONTRACT_SCHEMA,
    projectId,
    profile,
    source,
    dependencies: {
      packageManager,
      lockfile: LOCKFILES[packageManager],
      lockfileSha256,
      installMode,
      installArgv: packageManager === 'npm' ? ['npm', 'ci'] : null
    },
    build: {
      argv: profile === 'static-web' ? null : ['npm', 'run', 'build'],
      outputDir,
      cleanOutputBeforeBuild: true
    },
    runtime: { kind: 'browser', entrypoint: outputDir + '/' + entrypoint },
    rendering: Object.freeze({ ...rendering }),
    limits: { maxArtifactFiles: MAX_ARTIFACT_FILES, maxArtifactBytes }
  };
  return Object.freeze({ ...body, contractSha256: sha256(canonicalBuildJson(body)) });
}

export function verifyGameBuildContract(contract, { projectId, sourceSnapshot } = {}) {
  if (!isRecord(contract) || contract.schema !== GAME_BUILD_CONTRACT_SCHEMA ||
      !SHA256.test(contract.contractSha256 ?? '')) return false;
  const { contractSha256, ...body } = contract;
  if (sha256(canonicalBuildJson(body)) !== contractSha256) return false;
  if (projectId !== undefined && contract.projectId !== projectId) return false;
  if (sourceSnapshot !== undefined) {
    try {
      if (canonicalBuildJson(contract.source) !== canonicalBuildJson(assertSnapshot(sourceSnapshot))) return false;
    } catch { return false; }
  }
  return true;
}

/**
 * Create a manifest from files observed in the runner's output directory.
 * The runner supplies byte counts and hashes; this module never trusts a build
 * process's self-reported "success" as proof that an artifact exists.
 */
export function createGameArtifactManifest({ contract, files } = {}) {
  if (!verifyGameBuildContract(contract)) fail('GAME_ARTIFACT_CONTRACT_INVALID');
  if (!Array.isArray(files) || files.length < 1 ||
      files.length > contract.limits.maxArtifactFiles) fail('GAME_ARTIFACT_FILE_LIST_INVALID');

  let totalBytes = 0;
  const seen = new Set();
  const normalized = files.map(file => {
    if (!isRecord(file) || !safeRelativePath(file.path) ||
        !file.path.startsWith(contract.build.outputDir + '/') ||
        !SHA256.test(file.sha256 ?? '') ||
        !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
        !['entrypoint', 'asset', 'manifest', 'source-map'].includes(file.role)) {
      fail('GAME_ARTIFACT_FILE_INVALID');
    }
    const key = file.path.toLocaleLowerCase('en-US');
    if (seen.has(key)) fail('GAME_ARTIFACT_PATH_COLLISION');
    seen.add(key);
    if (typeof file.mediaType !== 'string' || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(file.mediaType)) {
      fail('GAME_ARTIFACT_MEDIA_TYPE_INVALID');
    }
    totalBytes += file.sizeBytes;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > contract.limits.maxArtifactBytes) {
      fail('GAME_ARTIFACT_BUDGET_EXCEEDED');
    }
    return Object.freeze({
      path: file.path, mediaType: file.mediaType.toLowerCase(),
      sizeBytes: file.sizeBytes, sha256: file.sha256, role: file.role
    });
  }).sort((a, b) => a.path.localeCompare(b.path));

  const entrypoint = contract.runtime.entrypoint;
  const entry = normalized.find(file => file.path === entrypoint && file.role === 'entrypoint');
  if (!entry || entry.sizeBytes === 0) fail('GAME_ARTIFACT_ENTRYPOINT_MISSING');
  if (normalized.filter(file => file.role === 'entrypoint').length !== 1) {
    fail('GAME_ARTIFACT_ENTRYPOINT_AMBIGUOUS');
  }
  const body = {
    schema: GAME_ARTIFACT_MANIFEST_SCHEMA,
    projectId: contract.projectId,
    sourceSnapshot: contract.source,
    contractSha256: contract.contractSha256,
    entrypoint,
    fileCount: normalized.length,
    totalBytes,
    files: normalized
  };
  return Object.freeze({ ...body, artifactSha256: sha256(canonicalBuildJson(body)) });
}

export function verifyGameArtifactManifest(manifest, { contract, expectedArtifactSha256 } = {}) {
  if (!isRecord(manifest) || manifest.schema !== GAME_ARTIFACT_MANIFEST_SCHEMA ||
      !verifyGameBuildContract(contract) ||
      manifest.projectId !== contract.projectId ||
      manifest.contractSha256 !== contract.contractSha256 ||
      canonicalBuildJson(manifest.sourceSnapshot) !== canonicalBuildJson(contract.source) ||
      manifest.entrypoint !== contract.runtime.entrypoint ||
      !Array.isArray(manifest.files) || manifest.fileCount !== manifest.files.length ||
      !SHA256.test(manifest.artifactSha256 ?? '') ||
      (expectedArtifactSha256 !== undefined && manifest.artifactSha256 !== expectedArtifactSha256)) return false;
  try {
    const rebuilt = createGameArtifactManifest({
      contract,
      files: manifest.files
    });
    return rebuilt.artifactSha256 === manifest.artifactSha256 &&
      rebuilt.totalBytes === manifest.totalBytes &&
      rebuilt.fileCount === manifest.fileCount;
  } catch { return false; }
}
