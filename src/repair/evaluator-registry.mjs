import { sha256 } from './change-capsule.mjs';
import * as projectTestEvaluator from './project-test-suite-evaluator.mjs';

const TEST_PATH = /^(?:test|tests|__tests__)\/.+\.(?:test|spec)\.(?:mjs|cjs|js)$/i;
const GENERATED_PATH = /(^|\/)(?:node_modules|\.git|\.wrangler|\.next|coverage|dist|build|\.cache)(\/|$)/i;

/** Select only code-owned evaluator logic and test paths from the immutable baseline. */
export function resolveTrustedRepairEvaluator({ snapshotFiles } = {}) {
  if (!Array.isArray(snapshotFiles)) return { status: 'unavailable', reason: 'REPAIR_EVALUATOR_SNAPSHOT_REQUIRED' };
  const byPath = new Map(snapshotFiles.map(file => [file?.path, file]));
  const testFiles = [...byPath.keys()]
    .filter(path => typeof path === 'string' && TEST_PATH.test(path) && !GENERATED_PATH.test(path))
    .sort();
  if (!testFiles.length) return { status: 'unavailable', reason: 'NO_FROZEN_NODE_TEST_FILES' };
  if (testFiles.length > 40) return { status: 'unavailable', reason: 'FROZEN_TEST_SUITE_TOO_LARGE' };
  if (testFiles.some(path => typeof byPath.get(path)?.content !== 'string' ||
      typeof byPath.get(path)?.sha256 !== 'string')) {
    return { status: 'unavailable', reason: 'FROZEN_TEST_SNAPSHOT_INCOMPLETE' };
  }
  const source = projectTestEvaluator.PROJECT_TEST_EVALUATOR_SOURCE_ID;
  return Object.freeze({
    status: 'available',
    id: projectTestEvaluator.PROJECT_TEST_EVALUATOR_ID,
    sha256: sha256(source),
    source,
    module: projectTestEvaluator,
    contract: Object.freeze({ ...projectTestEvaluator.candidateContract, testFiles: Object.freeze(testFiles) }),
    verification: 'pinned-project-tests-only',
    testFiles
  });
}
