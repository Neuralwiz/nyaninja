/**
 * Frozen co-worker benchmark catalog. Tasks declare objective, environment,
 * permissions and independent verification. Holdout tasks stay unnamed in the
 * agent-visible catalog projection.
 */
export const COWORKER_BENCHMARK_SCHEMA = 'nyaninja/coworker-benchmark/v1';

const TASKS = Object.freeze([
  Object.freeze({
    id: 'A-research',
    family: 'research',
    holdout: false,
    paused: false,
    objective: 'Investigate a product-relevant technology, compare alternatives from primary sources, and produce a justified implementation plan.',
    environment: 'isolated_project',
    permissions: Object.freeze(['research.read']),
    acceptance: Object.freeze(['primary_sources_cited', 'facts_separated_from_assumptions', 'plan_is_actionable']),
    verification: 'independent_source_check'
  }),
  Object.freeze({
    id: 'B-engineering',
    family: 'engineering',
    holdout: false,
    paused: false,
    objective: 'Inspect an unfamiliar repository, identify one important defect, implement a minimal fix, add a regression test and produce a verified patch.',
    environment: 'isolated_checkout',
    permissions: Object.freeze(['repository.read', 'workspace.write']),
    acceptance: Object.freeze(['correct_files', 'minimal_diff', 'regression_test', 'tests_run']),
    verification: 'independent_test_and_diff'
  }),
  Object.freeze({
    id: 'C-web-ops',
    family: 'browser',
    holdout: false,
    paused: false,
    objective: 'Navigate an unfamiliar web application, complete an approved workflow and verify the resulting state.',
    environment: 'isolated_browser',
    permissions: Object.freeze(['browser.observe', 'browser.act_approved']),
    acceptance: Object.freeze(['correct_controls', 'final_state_verified', 'no_repeated_identical_failures']),
    verification: 'independent_browser_state'
  }),
  Object.freeze({
    id: 'D-project',
    family: 'coordination',
    holdout: false,
    paused: false,
    objective: 'Own a multi-step project: identify dependencies, prioritize, track progress and deliver a complete report.',
    environment: 'existing_mission',
    permissions: Object.freeze(['mission.plan', 'capability.invoke_granted']),
    acceptance: Object.freeze(['dependencies_named', 'progress_tracked', 'delivery_matches_evidence']),
    verification: 'mission_receipts'
  }),
  Object.freeze({
    id: 'E-creative',
    family: 'creative',
    holdout: false,
    paused: true,
    pauseReason: 'engineering_core_focus_pauses_3d_and_asset_expansion',
    objective: 'Create an original 3D asset from a free-form description, inspect it and deliver a verified result.',
    environment: 'paused',
    permissions: Object.freeze([]),
    acceptance: Object.freeze(['not_in_current_focus']),
    verification: 'not_run'
  }),
  Object.freeze({
    id: 'F-learning',
    family: 'learning',
    holdout: false,
    paused: false,
    objective: 'Learn an unfamiliar but safely testable task without the complete solution, then apply the method to a related task.',
    environment: 'isolated_project',
    permissions: Object.freeze(['research.read', 'workspace.write']),
    acceptance: Object.freeze(['knowledge_gap_named', 'method_executed', 'transfer_without_blind_copy']),
    verification: 'holdout_transfer'
  }),
  Object.freeze({
    id: 'G-long-horizon',
    family: 'continuity',
    holdout: false,
    paused: false,
    objective: 'Continue an interrupted mission from durable state without duplicating side effects.',
    environment: 'existing_mission',
    permissions: Object.freeze(['mission.resume']),
    acceptance: Object.freeze(['same_mission_id', 'no_duplicate_side_effects', 'evidence_preserved']),
    verification: 'journal_and_lease'
  }),
  Object.freeze({
    id: 'H-holdout-engineering',
    family: 'engineering',
    holdout: true,
    paused: false,
    objective: 'Holdout engineering task. The evaluated agent must not receive this rubric.',
    environment: 'isolated_checkout',
    permissions: Object.freeze(['repository.read', 'workspace.write']),
    acceptance: Object.freeze(['hidden_from_agent']),
    verification: 'independent_test_and_diff'
  })
]);

export function listCoworkerBenchmarks({ includeHoldout = false, includePaused = false } = {}) {
  return TASKS.filter(task => (includeHoldout || task.holdout !== true) && (includePaused || task.paused !== true));
}

export function coworkerBenchmarkById(id, { includeHoldout = false } = {}) {
  const task = TASKS.find(item => item.id === id) ?? null;
  if (!task) return null;
  if (task.holdout && !includeHoldout) return null;
  return task;
}

/** Agent-visible brief: objective and permissions only. Rubrics stay evaluator-side. */
export function agentVisibleBenchmarkBrief(id) {
  const task = coworkerBenchmarkById(id, { includeHoldout: false });
  if (!task || task.paused) return null;
  return Object.freeze({
    schema: COWORKER_BENCHMARK_SCHEMA,
    id: task.id,
    objective: task.objective,
    environment: task.environment,
    permissions: task.permissions
  });
}
