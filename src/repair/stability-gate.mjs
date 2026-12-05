import { canonicalJson, sha256 } from './change-capsule.mjs';

function semanticReceipt(result) {
  const sandbox = result?.sandbox ?? {};
  const suite = sandbox.testSuite ?? null;
  const probe = sandbox.boundaryProbe ?? null;
  return {
    status: result?.status ?? null,
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
    testsPassed: result?.testsPassed === true,
    evaluatorSha256: result?.evaluatorSha256 ?? null,
    artifactDigest: result?.artifactDigest ?? null,
    errorCode: result?.errorCode ?? null,
    sandbox: {
      boundaryProbe: probe ? {
        hostHidden: probe.hostHidden === true,
        workspaceReadOnly: probe.workspaceReadOnly === true,
        networkBlocked: probe.networkBlocked === true
      } : null,
      holdoutPassed: Number.isInteger(sandbox.holdoutPassed) ? sandbox.holdoutPassed : null,
      holdoutTotal: Number.isInteger(sandbox.holdoutTotal) ? sandbox.holdoutTotal : null,
      holdoutFailures: Array.isArray(sandbox.holdoutFailures) ? sandbox.holdoutFailures : [],
      testSuite: suite ? {
        passed: suite.passed === true,
        exitCode: Number.isInteger(suite.exitCode) ? suite.exitCode : null,
        errorCode: suite.errorCode ?? null,
        files: Array.isArray(suite.files) ? suite.files : []
      } : null
    }
  };
}

/**
 * Require two independent executions of the same immutable candidate/evaluator.
 * Volatile logs and wall-clock durations are excluded; semantic verdicts, artifact
 * identity, holdouts, isolation probes and frozen test outcomes must be identical.
 * A timeout, exception, failed run or disagreement is never converted to success.
 */
export function createStableRepairExecutor(executor, { runs = 2 } = {}) {
  if (!executor || typeof executor.evaluate !== 'function' ||
      !Number.isInteger(runs) || runs !== 2) {
    throw new Error('REPAIR_STABILITY_EXECUTOR_INVALID');
  }

  return Object.freeze({
    id: 'stable-repeat-v1:' + String(executor.id ?? 'custom-executor'),
    environment: Object.freeze({
      delegate: executor.id ?? 'custom-executor',
      delegateEnvironment: executor.environment ?? null,
      stability: 'two sequential independent executions; semantic receipt equality required'
    }),
    async evaluate(input = {}) {
      const receipts = [];
      let first = null;

      for (let run = 1; run <= runs; run++) {
        let result;
        try {
          result = await executor.evaluate(input);
        } catch (error) {
          const stability = {
            status: 'failed',
            requiredRuns: runs,
            completedRuns: receipts.length,
            failedRun: run,
            semanticDigests: receipts.map(item => item.digest),
            reason: 'REPEAT_EXECUTION_ERROR'
          };
          return {
            ...(first ?? {}),
            status: 'failed',
            exitCode: 1,
            testsPassed: false,
            errorCode: 'REPAIR_STABILITY_EXECUTION_ERROR',
            sandbox: {
              ...(first?.sandbox ?? {}),
              stability,
              stabilityError: String(error?.code ?? error?.message ?? error?.name ?? 'EXECUTOR_ERROR').slice(0, 160)
            }
          };
        }

        const digest = sha256(canonicalJson(semanticReceipt(result)));
        receipts.push({ run, digest });

        const passed = result?.status === 'completed' &&
          result.exitCode === 0 && result.testsPassed === true;
        if (!passed) {
          return {
            ...result,
            sandbox: {
              ...(result?.sandbox ?? {}),
              stability: {
                status: 'not_passed',
                requiredRuns: runs,
                completedRuns: run,
                semanticDigests: receipts.map(item => item.digest),
                reason: 'UNDERLYING_VERIFICATION_NOT_PASSED'
              }
            }
          };
        }

        if (run === 1) {
          first = result;
          continue;
        }

        if (digest !== receipts[0].digest) {
          return {
            ...result,
            status: 'failed',
            exitCode: 1,
            testsPassed: false,
            errorCode: 'REPAIR_SANDBOX_NONDETERMINISTIC',
            sandbox: {
              ...(result?.sandbox ?? {}),
              stability: {
                status: 'failed',
                requiredRuns: runs,
                completedRuns: run,
                semanticDigests: receipts.map(item => item.digest),
                reason: 'SEMANTIC_RECEIPTS_DIVERGED'
              }
            }
          };
        }
      }

      return {
        ...first,
        sandbox: {
          ...(first.sandbox ?? {}),
          stability: {
            status: 'passed',
            requiredRuns: runs,
            completedRuns: runs,
            semanticSha256: receipts[0].digest,
            semanticDigests: receipts.map(item => item.digest)
          }
        }
      };
    }
  });
}
