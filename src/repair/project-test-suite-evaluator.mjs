/**
 * Trusted evaluator adapter for projects with frozen Node.js test files.
 * This verifies only the pinned project suite, never hidden holdouts.
 */
export const PROJECT_TEST_EVALUATOR_ID = 'pinned-node-project-tests-v1';
export const PROJECT_TEST_EVALUATOR_SOURCE_ID = 'nyaninja/evaluator/pinned-node-project-tests/v1';
export const candidateContract = Object.freeze({ mode: 'project-tests', testFiles: Object.freeze([]) });
export function createCases() { return []; }
export function verifyResults(cases, results) {
  if (!Array.isArray(cases) || !Array.isArray(results) || cases.length !== 0 || results.length !== 0) {
    return { passed: false, reason: 'PROJECT_TEST_EVALUATOR_CASES_INVALID', passedCases: 0, totalCases: 0, failures: [] };
  }
  return { passed: true, reason: null, passedCases: 0, totalCases: 0, failures: [] };
}
