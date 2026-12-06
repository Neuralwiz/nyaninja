import { sha256 } from './change-capsule.mjs';
import { isSensitiveProjectPath, normalizeProjectPath } from '../policy/write-scope.mjs';

const GENERATED_PATH = /(^|\/)(?:node_modules|\.git|\.wrangler|\.next|coverage|dist|build|\.cache)(?:\/|$)/i;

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
        file.path.includes(String.fromCharCode(92)) || normalizeProjectPath(file.path) !== file.path ||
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
  evaluatorModule,
  candidateContract = null,
  timeoutMs = 30_000,
  diagnosticAdapter = null,
  diagnose = null
} = {}) {
  if (!sandbox || typeof sandbox.evaluateCandidate !== 'function') {
    throw new Error('CLOUDFLARE_REPAIR_SANDBOX_REQUIRED');
  }
  if (typeof evaluatorId !== 'string' || !evaluatorId ||
      typeof evaluatorSource !== 'string' ||
      !/^[a-f0-9]{64}$/.test(evaluatorSha256 ?? '') ||
      sha256(evaluatorSource) !== evaluatorSha256 ||
      typeof evaluatorModule?.createCases !== 'function' ||
      typeof evaluatorModule?.verifyResults !== 'function' ||
      !evaluatorModule.candidateContract || typeof evaluatorModule.candidateContract !== 'object' ||
      (candidateContract != null && typeof candidateContract !== 'object')) {
    throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_NOT_PINNED');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
    throw new Error('CLOUDFLARE_REPAIR_TIMEOUT_INVALID');
  }
  if ((diagnosticAdapter == null) !== (diagnose == null) ||
      (diagnosticAdapter != null && (!diagnosticAdapter.id ||
        !/^[a-f0-9]{64}$/.test(diagnosticAdapter.sha256 ?? '') ||
        diagnosticAdapter.enforcesDeadline !== true || typeof diagnose !== 'function'))) {
    throw new Error('CLOUDFLARE_REPAIR_DIAGNOSTIC_ADAPTER_INVALID');
  }

  return Object.freeze({
    id: 'cloudflare-repair-sandbox-v1',
    ...(diagnosticAdapter ? {
      diagnosticAdapter: Object.freeze({ ...diagnosticAdapter }),
      diagnose
    } : {}),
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

      const contract = candidateContract ?? evaluatorModule.candidateContract;
      const projectTestsMode = contract.mode === 'project-tests';
      const validPath = value => typeof value === 'string' && normalizeProjectPath(value) === value &&
        !isSensitiveProjectPath(value) && !GENERATED_PATH.test(value);
      const testFiles = contract.testFiles ?? [];
      if ((!projectTestsMode && (!validPath(contract.file) ||
            typeof contract.exportName !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract.exportName) ||
            !candidateFiles.some(file => file.path === contract.file))) ||
          (projectTestsMode && (contract.file != null || contract.exportName != null || !Array.isArray(testFiles) || testFiles.length === 0)) ||
          !Array.isArray(testFiles) || testFiles.length > 100 ||
          new Set(testFiles).size !== testFiles.length || testFiles.some(path => !validPath(path)) ||
          (contract.frozenIntrinsics != null && typeof contract.frozenIntrinsics !== 'boolean') ||
          testFiles.some(path => !candidateFiles.some(file => file.path === path))) {
        throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_CONTRACT_INVALID');
      }
      const cases = await evaluatorModule.createCases();
      if (!Array.isArray(cases) || (!cases.length && !projectTestsMode) || cases.length > 2000 ||
          cases.some(item => !item || !Array.isArray(item.args))) {
        throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_CASES_INVALID');
      }
      const casesJson = JSON.stringify(cases);
      if (new TextEncoder().encode(casesJson).byteLength > 1024 * 1024) {
        throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_CASES_TOO_LARGE');
      }
      const execution = await sandbox.evaluateCandidate({
        candidateId,
        baseline: { digest: baselineDigest, files: baselineFiles },
        candidate: { files: candidateFiles },
        contract,
        cases,
        timeoutMs
      });
      if (execution?.status !== 'completed' || !Array.isArray(execution.results) ||
          execution.results.length !== cases.length) {
        return {
          status: execution?.status ?? 'unknown',
          exitCode: Number.isInteger(execution?.exitCode) ? execution.exitCode : null,
          testsPassed: false,
          evaluatorSha256,
          artifactDigest: execution?.artifactDigest ?? null,
          logsDigest: execution?.logsDigest ?? null,
          errorCode: execution?.errorCode ?? 'CLOUDFLARE_REPAIR_EXECUTION_INCOMPLETE',
          sandbox: execution?.sandbox ?? null
        };
      }
      const verification = await evaluatorModule.verifyResults(cases, execution.results);
      if (!verification || typeof verification.passed !== 'boolean') {
        throw new Error('CLOUDFLARE_REPAIR_EVALUATOR_RESULT_INVALID');
      }
      const projectTestsPassed = testFiles.length === 0 ||
        (execution.sandbox?.testSuite?.passed === true &&
         execution.sandbox?.testSuite?.exitCode === 0 &&
         execution.sandbox?.testSuite?.errorCode == null);
      const holdoutComplete = Number.isInteger(verification.passedCases) &&
        Number.isInteger(verification.totalCases) && verification.totalCases === cases.length &&
        verification.passedCases >= 0 && verification.passedCases <= verification.totalCases;
      const holdoutPassed = holdoutComplete && verification.passed === true &&
        verification.passedCases === verification.totalCases;
      const boundary = execution.sandbox?.boundaryProbe;
      const boundaryPassed = boundary?.hostHidden === true &&
        boundary?.workspaceReadOnly === true && boundary?.networkBlocked === true;
      const projectSuiteOnlyPassed = projectTestsMode && cases.length === 0 &&
        verification.passed === true && verification.totalCases === 0 &&
        verification.passedCases === 0 && testFiles.length > 0;
      const passed = (holdoutPassed || projectSuiteOnlyPassed) && projectTestsPassed && boundaryPassed;
      return {
        status: passed ? 'completed' : 'failed',
        exitCode: passed ? 0 : 1,
        testsPassed: passed,
        evaluatorSha256,
        artifactDigest: execution.artifactDigest ?? null,
        logsDigest: execution.logsDigest ?? null,
        errorCode: !boundaryPassed ? 'REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN'
          : !holdoutComplete ? 'HOLDOUT_EVIDENCE_INCOMPLETE'
          : !holdoutPassed ? (verification.reason ?? 'HIDDEN_HOLDOUT_FAILED')
          : !projectTestsPassed ? 'PROJECT_TEST_SUITE_FAILED' : null,
        sandbox: {
          ...execution.sandbox,
          ...(projectTestsMode
            ? { verificationMode: 'pinned-project-test-suite' }
            : {
                verificationMode: 'hidden-holdout',
                holdoutPassed: holdoutComplete ? verification.passedCases : null,
                holdoutTotal: holdoutComplete ? verification.totalCases : null
              }),
          holdoutFailures: verification.failures ?? []
        }
      };
    }
  });
}
