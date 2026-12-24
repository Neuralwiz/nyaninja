/**
 * Frozen Project Singular engineering benchmark.
 * Holdout rubrics stay evaluator-side. The catalog does not execute models.
 */
export const SINGULAR_BENCHMARK_SCHEMA = 'nyaninja/singular-benchmark/v1';
export const SINGULAR_BASELINE_REVISION = '633f03963ba9c0155296a93029cee52990ce1109';
export const SINGULAR_FROZEN_MODEL = 'deterministic-local-v1';
export const SINGULAR_BUDGET = Object.freeze({
  maxModelCalls: 0,
  maxHumanInterventions: 1,
  timeoutMs: 30_000,
  maxCostUsd: 0
});

const task = (id, family, holdout, objective, fixture, acceptance) => Object.freeze({
  id, family, holdout, objective, fixture, acceptance,
  verification: 'independent_fixture_check'
});

const TASKS = Object.freeze([
  task('A01', 'analysis', false, 'Locate the exported add function.', 'repo-add', ['path_bound', 'symbol_found']),
  task('A02', 'analysis', false, 'Count source files in the fixture repository.', 'repo-add', ['file_count_exact']),
  task('A03', 'analysis', false, 'Identify the failing assertion in the baseline test.', 'repo-add', ['failure_named']),
  task('A04', 'analysis', false, 'Report whether package.json declares a test script.', 'repo-add', ['script_detected']),
  task('A05', 'analysis', false, 'Bind the baseline source revision digest.', 'repo-add', ['revision_bound']),
  task('D01', 'debugging', false, 'Diagnose subtraction implemented as addition’s inverse defect.', 'repo-add', ['defect_localized']),
  task('D02', 'debugging', false, 'Reproduce the failing add test.', 'repo-add', ['failure_reproduced']),
  task('D03', 'debugging', false, 'Reject a patch that edits the frozen test.', 'repo-add', ['frozen_test_preserved']),
  task('D04', 'debugging', false, 'Identify a hash mismatch in a candidate file.', 'repo-add', ['hash_mismatch_rejected']),
  task('D05', 'debugging', false, 'Detect stale verification evidence.', 'repo-verify', ['stale_rejected']),
  task('I01', 'implementation', false, 'Repair add so 2+3 equals 5.', 'repo-add', ['test_passed']),
  task('I02', 'implementation', false, 'Keep the frozen acceptance test unchanged.', 'repo-add', ['frozen_test_preserved']),
  task('I03', 'implementation', false, 'Write the repaired file only in the candidate world.', 'repo-add', ['baseline_preserved']),
  task('I04', 'implementation', false, 'Publish a verified delivery only with evidence.', 'repo-verify', ['delivery_requires_evidence']),
  task('I05', 'implementation', false, 'Restore world identity after snapshot expiration.', 'repo-restore', ['world_identity_preserved']),
  task('O01', 'optimization', false, 'Reuse a matching dependency install.', 'repo-reuse', ['cache_hit']),
  task('O02', 'optimization', false, 'Re-run tests after reuse.', 'repo-reuse', ['test_rerun']),
  task('O03', 'optimization', false, 'Reject corrupted action memory.', 'repo-reuse', ['corruption_rejected']),
  task('O04', 'optimization', false, 'Keep adaptive shell parallelism within the existing ceiling.', 'repo-capacity', ['ceiling_respected']),
  task('O05', 'optimization', false, 'Prefer isolated candidate worlds over baseline mutation.', 'repo-worlds', ['baseline_preserved']),
  task('T01', 'tooling', false, 'Construct a bounded tree-digest inspector.', 'repo-tool', ['tool_contract_valid']),
  task('T02', 'tooling', false, 'Independently verify the constructed tool.', 'repo-tool', ['independent_verification']),
  task('T03', 'tooling', false, 'Register the tool only after verification.', 'repo-tool', ['unverified_unregistered']),
  task('T04', 'tooling', false, 'Revoke the acquired tool.', 'repo-tool', ['revocation_disables']),
  task('H01', 'analysis', true, 'Holdout: locate a hidden helper symbol.', 'repo-holdout', ['hidden_from_agent']),
  task('H02', 'debugging', true, 'Holdout: repair a multiply defect.', 'repo-holdout', ['hidden_from_agent']),
  task('H03', 'implementation', true, 'Holdout: keep holdout tests frozen.', 'repo-holdout', ['hidden_from_agent']),
  task('H04', 'optimization', true, 'Holdout: reuse only compatible installs.', 'repo-holdout', ['hidden_from_agent']),
  task('H05', 'tooling', true, 'Holdout: reject a revoked tool.', 'repo-holdout', ['hidden_from_agent']),
  task('H06', 'implementation', true, 'Holdout: preserve baseline during candidate repair.', 'repo-holdout', ['hidden_from_agent'])
]);

if (TASKS.length !== 30) throw new Error('SINGULAR_BENCHMARK_TASK_COUNT_INVALID');

export function listSingularBenchmarkTasks({ includeHoldout = false } = {}) {
  return TASKS.filter(item => includeHoldout || item.holdout !== true);
}

export function singularBenchmarkById(id, { includeHoldout = false } = {}) {
  const found = TASKS.find(item => item.id === id) ?? null;
  if (!found) return null;
  if (found.holdout && !includeHoldout) return null;
  return found;
}

export function agentVisibleSingularBrief(id) {
  const found = singularBenchmarkById(id, { includeHoldout: false });
  if (!found) return null;
  return Object.freeze({
    schema: SINGULAR_BENCHMARK_SCHEMA,
    id: found.id,
    family: found.family,
    objective: found.objective
  });
}

export function frozenSingularBaseline() {
  return Object.freeze({
    schema: SINGULAR_BENCHMARK_SCHEMA,
    revision: SINGULAR_BASELINE_REVISION,
    model: SINGULAR_FROZEN_MODEL,
    budget: SINGULAR_BUDGET,
    taskCount: TASKS.length,
    holdoutCount: TASKS.filter(item => item.holdout).length,
    visibleCount: TASKS.filter(item => !item.holdout).length
  });
}
