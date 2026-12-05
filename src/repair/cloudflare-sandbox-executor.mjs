import { sha256 } from './change-capsule.mjs';
import { isSensitiveProjectPath, normalizeProjectPath } from '../policy/write-scope.mjs';

const GENERATED_PATH = /(^|\\/)(?:node_modules|\\.git|\\.wrangler|\\.next|coverage|dist|build|\\.cache)(?:\\/|$)/i;

const MAX_FILES = 500;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;

function validateFiles(files, label) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) {
    throw new Error('CLOUDFLARE_REPAIR_' + label + '_FILES_INVALID');
  }
  const seen = new Set();
  let total = 0;
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || file.path.startsWith('/') ||
        file.path.includes('\\\\') || normalizeProjectPath(file.path) !== file.path ||
        isSensitiveProjectPath(file.path) || GENERATED_PATH.test(file.path) ||
        typeof file.content !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) {
      throw new Error('CLOUDFLARE_REPAIR_' + label + '_FILE_INVALID');
    }
    if (seen.has(file.path)) throw new Error('CLOUDFLARE_REPAIR_DUPLICATE_PATH');
    seen.add(file.path);
    const bytes = new TextEncoder().encode(file.content);
    if (bytes.byteLength > MAX_FILE_BYTES || bytes.includes(0)) {
      throw new Error('CLOUDFLARE_REPAIR_' + label + '_FILE_SIZE_OR_TYPE_INVALID');
    }
    if (sha256(bytes) !== file.sha256) throw new Error('CLOUDFLARE_REPAIR_' + label + '_HASH_MISMATCH');
    total += bytes.byteLength;
    if (total > MAX_TOTAL_BYTES) throw new Error('CLOUDFLARE_REPAIR_WORKSPACE_TOO_LARGE');
  }
  return files.map(({ path, content, sha256: digest }) => ({ path, content, sha256: digest }));
}

/**
 * Adapter for the existing RepairAgent. It intentionally has no local
 * filesystem path and accepts only hash-verified source snapshots. The
 * evaluator source is captured by trusted Worker configuration, never by
 * model output or a project workspace file.
 */
export function createCloudflareRepairExecutor({
  sandbox,
  evaluatorId,
  evaluatorSha256,
  evaluatorSource,
  timeoutMs = 30_000
} = {}) {
  if (!sandbox || typeof sandbox.evaluateCandidate !== 'function') {
    throw new Error('CLOUDFLARE_REPAIR_SANDBOX_REQUIRED');
  }
  if (typeof evaluatorId !== 'string' || !evaluatorId ||
      typeof evaluatorSource !== 'string' ||
      !/^[a-f0-9]{64}$/.test(evaluatorSha256 ?? '') ||
      sha256(evaluatorSource) !== evaluatorSha256) {
    throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_NOT_PINNED');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
    throw new Error('CLOUDFLARE_REPAIR_TIMEOUT_INVALID');
  }

  return Object.freeze({
    id: 'cloudflare-repair-sandbox-v1',
    requiresLocalWorkspace: false,
    environment: Object.freeze({
      kind: 'cloudflare-container-bubblewrap-v1',
      network: 'cloudflare-container-egress-disabled plus unshared candidate network namespace',
      filesystem: 'fresh candidate directory mounted read-only; no interactive workspace mount',
      credentials: 'candidate receives no Worker bindings, environment secrets or credentials',
      evaluator: 'Worker-pinned evaluator source; digest checked by adapter and sandbox'
    }),
    async evaluate({ candidateId, evaluator, baseline, candidate, signal } = {}) {
      if (signal?.aborted) return {
        status: 'not_run', exitCode: null, testsPassed: false,
        evaluatorSha256: null, errorCode: 'REPAIR_AGENT_ABORTED'
      };
      if (evaluator?.id !== evaluatorId || evaluator?.sha256 !== evaluatorSha256) {
        throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_BINDING_MISMATCH');
      }
      if (!baseline || !/^[a-f0-9]{64}$/.test(baseline.digest ?? '') ||
          !Array.isArray(baseline.files)) {
        throw new Error('CLOUDFLARE_REPAIR_BASELINE_INVALID');
      }
      const baselineFiles = validateFiles(baseline.files, 'BASELINE');
      const candidateFiles = validateFiles(candidate?.files, 'CANDIDATE');
      const baselineDigest = sha256(JSON.stringify(
        baselineFiles.map(({ path, sha256: digest }) => ({ path, sha256: digest }))
      ));
      if (baselineDigest !== baseline.digest) throw new Error('CLOUDFLARE_REPAIR_BASELINE_DIGEST_MISMATCH');

      return await sandbox.evaluateCandidate({
        candidateId,
        baseline: {
          digest: baselineDigest,
          files: baselineFiles
        },
        candidate: { files: candidateFiles },
        evaluator: {
          id: evaluatorId,
          sha256: evaluatorSha256,
          source: evaluatorSource
        },
        timeoutMs
      });
    }
  });
}
