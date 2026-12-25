import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { composeMissionIntelligence } from './closed-loop-decision.mjs';
import { projectNegativeKnowledge, strategyEnvironmentFromReceipts } from './negative-knowledge.mjs';
import { projectToolCapabilities } from './capability-projection.mjs';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'your', 'that', 'this', 'what', 'when', 'then', 'than',
  'into', 'about', 'after', 'before', 'have', 'has', 'had', 'was', 'were', 'are', 'been',
  'will', 'would', 'could', 'should', 'can', 'may', 'not', 'but', 'you', 'our', 'its',
  'any', 'all', 'each', 'one', 'use', 'used', 'using', 'who', 'why', 'how', 'does', 'did',
  'vad', 'den', 'det', 'och', 'för', 'med', 'från', 'som', 'att', 'ett', 'är', 'på', 'av',
  'till', 'om', 'hur', 'när', 'jag', 'du', 'vi', 'inte', 'kan', 'ska', 'vill', 'gör'
]);
const CURRENT_FACT_TERMS = new Set([
  'news', 'nyheter', 'latest', 'senaste', 'search', 'sök', 'söka', 'webben'
]);

const terms = value => new Set(
  (String(value ?? '').toLowerCase().slice(0, 3000).match(/[\p{L}\d]{3,}/gu) ?? [])
    .filter(word => !STOPWORDS.has(word))
);

const isWebSearchTool = tool =>
  (tool.capabilities ?? []).includes('web.search') || ['search_web', 'web_read', 'x_search'].includes(tool.name);
const CODEBASE_TERMS = new Set(['codebase', 'kodbas', 'kodbasen', 'repository', 'källkod']);
const isPublicSourceTool = tool => ['github_diagnose_source', 'github_inspect_public_source', 'github_inspect_source', 'product_source_checkout', 'product_source_save_patch', 'github_writeback_prepare', 'github_writeback_publish', 'github_writeback_verify'].includes(tool.name);
const REPAIR_KEEP = new Set([
  'update_plan', 'mission_requirement_status', 'project_build', 'repository_repair',
  'workspace_list_files', 'workspace_read_file', 'workspace_search', 'workspace_analyze_project',
  'workspace_analyze_product_experience', 'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'terminal_exec', 'terminal_job', 'terminal_batch', 'computer_observe',
  'laboratory_world', 'laboratory_wake', 'laboratory_verify', 'laboratory_repository',
  'browser_snapshot', 'browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_find', 'browser_tabs'
]);
const isRepairGoal = goal =>
  /\b(?:repair|fix|implement|build|debug|reparera|implementera|bygg|verifiera|verify|workspace|preview)\b/i.test(String(goal ?? ''));
const isConstructionGoal = goal => {
  const value = String(goal ?? '');
  if (/\b(?:3d|glb|gltf|mesh|rigg\w*|creature)\b/i.test(value)) return true;
  return /\b(?:skapa|bygg|konstruera|modellera|create|construct|build|render\w*)\b/i.test(value) &&
    /\b(?:modell\w*|model\w*|animation\w*|preview)\b/i.test(value) &&
    !/\b(?:repair|fix|reparera|productfel|produktfel|website|webbplats)\b/i.test(value);
};
const CONSTRUCTION_KEEP = new Set([
  'update_plan', 'mission_requirement_status', 'computer_observe', 'engine_runtime_probe', 'terminal_exec',
  'workspace_list_files', 'workspace_read_file',
  'chat_asset_compile_graph', 'chat_asset_revise_graph', 'chat_asset_repair_draft', 'chat_asset_read_graph',
  'chat_asset_inspect', 'chat_asset_render_preview', 'chat_asset_render_evidence', 'chat_asset_import_render',
  'chat_asset_import_chunks', 'chat_asset_measure_revisions', 'chat_asset_compare_revisions',
  'chat_asset_strategy_review', 'chat_asset_revision_brief'
]);
const isGameCreationGoal = goal =>
  /\b(?:skapa|bygg(?:a)?|gör|create|build|make|design|utveckla|develop)\b/i.test(String(goal ?? '')) &&
  /\b(?:spel|game|gameplay|projekt|project)\b/i.test(String(goal ?? ''));
const EDIT_KEEP = new Set([
  'workspace_write_file', 'workspace_edit_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_read_file', 'workspace_search', 'workspace_list_files', 'project_build',
  'game_inspect_project', 'game_register_requirements', 'update_plan', 'terminal_exec'
]);
const ACTION_BOOST = Object.freeze({
  diagnose: new Set([
    'github_diagnose_source', 'github_inspect_public_source', 'github_inspect_source',
    'workspace_search', 'workspace_read_file', 'workspace_list_files', 'product_source_checkout',
    'secrets_list', 'ops_http', 'cloudflare_ops'
  ]),
  verify: new Set(['project_build', 'terminal_exec', 'github_writeback_verify', 'mission_requirement_status', 'ops_http', 'cloudflare_ops']),
  observe: new Set([
    'workspace_read_file', 'workspace_search', 'workspace_list_files',
    'github_inspect_public_source', 'github_inspect_source', 'product_source_checkout',
    'computer_observe', 'laboratory_world', 'laboratory_wake'
  ]),
  reuse_observations: new Set(['update_plan', 'workspace_search', 'github_inspect_public_source']),
  change_strategy: new Set(['workspace_search', 'github_inspect_public_source', 'update_plan', 'product_source_checkout']),
  advance_plan: new Set(['update_plan']),
  reconcile: new Set([
    'workspace_read_file', 'workspace_search', 'workspace_list_files', 'terminal_batch',
    'github_inspect_public_source', 'github_inspect_source'
  ])
});
const GAP_BOOST = Object.freeze({
  source_not_read: ACTION_BOOST.diagnose,
  source_contradicted: ACTION_BOOST.diagnose,
  check_failed: new Set(['workspace_search', 'workspace_read_file', 'terminal_exec', 'project_build']),
  terminal_command_failed: new Set(['workspace_search', 'workspace_read_file', 'terminal_exec', 'workspace_list_files']),
  check_missing_after_write: ACTION_BOOST.verify,
  stale_observations_need_reread: ACTION_BOOST.observe,
  checkout_missing_for_large_repository: new Set(['product_source_checkout', 'github_diagnose_source']),
  ops_http_status_mismatch: new Set(['ops_http', 'cloudflare_ops', 'secrets_list']),
  ops_mutation_unverified: new Set(['ops_http', 'cloudflare_ops']),
  browser_tab_lost: new Set(['browser_snapshot', 'browser_tabs']),
  browser_auth_blocked: new Set(['secrets_list', 'browser_handoff', 'browser_snapshot']),
  browser_auth_loop: new Set(['browser_snapshot', 'browser_handoff']),
  browser_handoff_still_blocked: new Set(['browser_snapshot', 'browser_handoff']),
  browser_handoff_waiting: new Set(['browser_handoff', 'browser_snapshot']),
  browser_observation_stale_after_act: new Set(['browser_snapshot']),
  browser_page_changed: new Set(['browser_snapshot']),
  browser_prediction_mismatch: new Set(['browser_snapshot', 'browser_devtools']),
  browser_action_failed: new Set(['browser_snapshot', 'browser_find']),
  browser_action_loop: new Set(['browser_snapshot', 'update_plan']),
  linux_observation_stale: new Set(['computer_observe']),
  linux_job_lost: new Set(['computer_observe', 'terminal_job', 'laboratory_wake']),
  product_candidate_uninspected: new Set(['chat_asset_inspect']),
  product_raster_missing: new Set(['chat_asset_render_preview', 'chat_asset_import_render', 'chat_asset_inspect']),
  product_visual_inputs_missing: new Set(['chat_asset_render_evidence', 'chat_asset_inspect']),
  product_structure_failed: new Set(['chat_asset_read_graph', 'chat_asset_revise_graph', 'chat_asset_repair_draft', 'chat_asset_inspect'])
});

function intelligenceFocus(receipts, mission, workspaceRevision, repository, sourceCommitSha, priorVerifiedLessons, priorReceipts) {
  return composeMissionIntelligence({
    receipts,
    openPlanSteps: Array.isArray(mission?.plan) ? mission.plan.filter(step => step?.status === 'pending' || step?.status === 'in_progress') : [],
    workspaceRevision,
    repository,
    sourceCommitSha,
    priorVerifiedLessons,
    priorReceipts
  });
}

// Presentation order only. The caller already applied capability and suppression gates.
// Never use free-form tool output to create a recommendation or change permissions.
const DECISION_CATALOG_LIMIT = 16;

export function focusMissionTools(tools, {
  goal, mission, receipts = [], budgetPressure = false, decisionExposure = false,
  workspaceRevision = null, repository = null, sourceCommitSha = null, priorVerifiedLessons = [],
  requiredCapabilities = [], evidenceToolHints = [], priorReceipts = [],
  previousFailureClass = null,
  skillToolHints = []
} = {}) {
  if (tools.length < 2) return tools;
  const active = mission?.plan?.find(step => step.status === 'in_progress');
  const focus = terms([active?.title, mission?.nextStep].join(' '));
  const intent = terms(goal);
  const wantsCurrentFacts = [...intent].some(word => CURRENT_FACT_TERMS.has(word));
  const wantsCodebase = [...intent].some(word => CODEBASE_TERMS.has(word));
  const recent = receipts.slice(-24);
  const last = recent.findLast(row => row.kind === 'tool' || row.name === 'adaptive.strategy_decision');
  const lastTool = [...recent].reverse().find(row => row.kind === 'tool') ?? null;
  const alternative = last?.kind === 'strategy' && last.status === 'ok' ? last.output?.selected?.toolName : null;
  const intelligence = intelligenceFocus(receipts, mission, workspaceRevision, repository, sourceCommitSha, priorVerifiedLessons, priorReceipts);
  const observedAction = intelligence.execute.nextAction;
  // A previous turn that repeated identical failed actions must change ranking,
  // not only the prompt. Reconciliation still wins over a strategy change.
  const nextAction = previousFailureClass === 'strategy_stagnation' &&
    !['reconcile', 'report_known_blocker'].includes(observedAction)
    ? 'change_strategy' : observedAction;
  const evidenceBound = receipts.some(row => row?.kind === 'tool') ||
    (Array.isArray(priorReceipts) && priorReceipts.some(row => row?.kind === 'tool')) ||
    intelligence.plan.openCount > 0 ||
    intelligence.observations.knowledgeGaps.length > 0 ||
    intelligence.understand?.unknownWrite === true ||
    previousFailureClass === 'strategy_stagnation';
  const actionable = nextAction === 'diagnose' || nextAction === 'reuse_observations' ||
    nextAction === 'change_strategy' || nextAction === 'reconcile' ||
    intelligence.observations.knowledgeGaps.length > 0 ||
    (intelligence.hypotheses?.refutedIds?.length ?? 0) > 0;
  const boosted = new Set(evidenceBound && actionable ? (ACTION_BOOST[nextAction] ?? []) : []);
  for (const gap of intelligence.observations.knowledgeGaps) {
    for (const name of GAP_BOOST[gap] ?? []) boosted.add(name);
  }
  // Precomputed lexical features come from the derived projection. Ranking stays
  // advisory; ToolRegistry and the authorizer still decide access.
  const projection = projectToolCapabilities(tools);
  if (intelligence.hypotheses?.nextProbe === 'workspace_search' ||
      intelligence.hypotheses?.refutedIds?.some(id => id.startsWith('cause_at:') || id === 'last_change_fixes_failure')) {
    boosted.add('workspace_search');
    boosted.add('github_inspect_public_source');
  }
  if (intelligence.hypotheses?.nextProbe === 'workspace_read_file') boosted.add('workspace_read_file');
  if (intelligence.hypotheses?.nextProbe === 'run_tests' || intelligence.hypotheses?.nextProbe === 'verify') {
    boosted.add('run_tests');
    boosted.add('project_build');
    boosted.add('terminal_exec');
  }
  // Prefer the existing atomic edit tool once the current hypothesis calls for a patch.
  // Ranking is advisory; the original capability and revision gates remain authoritative.
  if (intelligence.hypotheses?.nextProbe === 'workspace_apply_edits' ||
      intelligence.hypotheses?.nextProbe === 'workspace_write_file') {
    boosted.add('workspace_apply_edits');
  }
  const failures = new Map();
  const verifiedSuccess = new Set();
  const revisionOf = row => Number.isSafeInteger(row?.workspaceRevision) ? row.workspaceRevision
    : Number.isSafeInteger(row?.output?.workspaceRevision) ? row.output.workspaceRevision : null;
  const currentFailures = [...(Array.isArray(priorReceipts) ? priorReceipts : []), ...recent]
    .filter(row => {
      const observed = revisionOf(row);
      return observed == null || workspaceRevision == null || observed === workspaceRevision;
    });
  for (const row of currentFailures) {
    if (row.kind !== 'tool') continue;
    const outcome = classifyToolOutcome(row);
    if (outcome === 'success') {
      failures.delete(row.name);
      if (row.verifiedExperience === true) verifiedSuccess.add(row.name);
    } else if (outcome !== 'success') {
      failures.set(row.name, (failures.get(row.name) ?? 0) + 1);
      verifiedSuccess.delete(row.name);
    }
  }
  const repeatedFailure = [...failures.values()].some(count => count >= 2);
  // Requirements are supplied by the caller, never inferred from untrusted tool output.
  // Current knowledge gaps and the fail-closed next action may still name the
  // capability that can produce the missing observation.
  const required = new Set(Array.isArray(requiredCapabilities) ? requiredCapabilities.filter(value => typeof value === 'string') : []);
  if (evidenceBound && (nextAction === 'reconcile' ||
      intelligence.observations.knowledgeGaps.some(gap => /source_|stale_|check_/.test(gap)))) {
    required.add('workspace.read');
  }
  if (evidenceBound && intelligence.observations.knowledgeGaps.some(gap => String(gap).startsWith('browser_'))) {
    required.add('browser.inspect');
  }
  const coversRequirement = tool => (tool.capabilities ?? []).some(capability => required.has(capability));
  const mutating = tool => (tool.effects ?? []).some(effect => /write|delete|mutate|publish/.test(String(effect))) ||
    (tool.capabilities ?? []).some(capability => /\.write$|writeback|delete/.test(String(capability)));
  const evidenceHints = new Set([
    ...(Array.isArray(evidenceToolHints) ? evidenceToolHints : []),
    ...(Array.isArray(skillToolHints) ? skillToolHints : [])
  ].filter(name => typeof name === 'string').slice(0, 24));
  const strategyEnvironment = strategyEnvironmentFromReceipts([
    ...(Array.isArray(priorReceipts) ? priorReceipts : []),
    ...recent
  ]);
  const negativeKnowledge = projectNegativeKnowledge({
    receipts: [...(Array.isArray(priorReceipts) ? priorReceipts : []), ...recent],
    workspaceRevision,
    repository,
    commitSha: sourceCommitSha,
    environmentDigest: strategyEnvironment.environmentDigest,
    browserDigest: strategyEnvironment.browserDigest
  });
  const disprovenTools = new Set(negativeKnowledge.records.filter(record => {
    if (record.disproven !== true) return false;
    if (workspaceRevision != null && record.workspaceRevision != null && record.workspaceRevision !== workspaceRevision) return false;
    if (strategyEnvironment.environmentDigest && record.environmentDigest &&
        record.environmentDigest !== strategyEnvironment.environmentDigest) return false;
    if (strategyEnvironment.browserDigest && record.browserDigest &&
        record.browserDigest !== strategyEnvironment.browserDigest) return false;
    return true;
  }).map(record => record.tool));
  const counts = new Map();
  const candidates = tools.map((tool, index) => {
    const names = terms(tool.name);
    const descriptor = projection.byName.get(tool.name);
    const features = descriptor?.lexicalFeatures ?? [...terms([tool.name, ...(tool.capabilities ?? []), tool.description].join(' '))];
    const matches = features.filter(word => focus.has(word) || intent.has(word));
    for (const word of matches) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { tool, names, matches, index };
  });
  for (const item of candidates) {
    const { tool, names, matches } = item;
    const relevance = matches.reduce((sum, word) => sum +
      (focus.has(word) ? 3 : 1) * (names.has(word) ? 2 : 1) * Math.log(tools.length / counts.get(word)), 0)
      + (wantsCurrentFacts && isWebSearchTool(tool) ? 6 : 0)
      + (wantsCodebase && isPublicSourceTool(tool) ? 6 : 0);
    const repeatedRead = intelligence.observations.radar.repeatedIdenticalReads > 0 &&
      lastTool?.name === tool.name &&
      ['workspace_read_file', 'mission_workspace_read', 'workspace_search',
        'github_inspect_public_source', 'github_inspect_source', 'terminal_exec'].includes(tool.name);
    const stalledRepeat = (nextAction === 'change_strategy' || nextAction === 'reuse_observations') &&
      lastTool?.name === tool.name;
    const refutedPathRepeat = (intelligence.hypotheses?.refutedIds ?? []).some(id => id.startsWith('cause_at:')) &&
      lastTool?.name === tool.name &&
      ['workspace_read_file', 'mission_workspace_read', 'github_inspect_public_source', 'github_inspect_source'].includes(tool.name);
    item.score = relevance / (1 + relevance) - Math.min(1, (failures.get(tool.name) ?? 0) * 0.6)
      + (tool.name === alternative ? 2 : 0)
      + (boosted.has(tool.name) ? 3 : 0)
      + (coversRequirement(tool) ? 4 : 0)
      + (evidenceHints.has(tool.name) && !repeatedRead && !stalledRepeat && !refutedPathRepeat ? 2 : 0)
      + (verifiedSuccess.has(tool.name) ? 1.5 : 0)
      + (repeatedFailure && ACTION_BOOST.change_strategy.has(tool.name) && tool.name !== lastTool?.name ? 2 : 0)
      - ((failures.get(tool.name) ?? 0) >= 2 ? 1.5 : 0)
      - (repeatedRead || stalledRepeat || refutedPathRepeat ? 2.5 : 0)
      - (disprovenTools.has(tool.name) && (failures.get(tool.name) ?? 0) > 0 ? 2.2 : 0)
      - (nextAction === 'reconcile' && mutating(tool) ? 3 : 0);
  }
  const ranked = candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const receiptNames = new Set([...(Array.isArray(priorReceipts) ? priorReceipts : []), ...recent]
    .filter(row => row?.kind === 'tool' && typeof row.name === 'string')
    .map(row => row.name));
  const operatingChain = new Set([
    'update_plan', 'capability_acquire', 'workspace_list_files', 'workspace_read_file', 'workspace_search',
    'workspace_apply_edits', 'workspace_edit_file', 'workspace_write_file', 'terminal_exec', 'project_build',
    'computer_observe'
  ]);
  const decisionSeed = ranked.filter((item, index) =>
    item.tool.name === alternative || operatingChain.has(item.tool.name) ||
    boosted.has(item.tool.name) || coversRequirement(item.tool) || evidenceHints.has(item.tool.name) ||
    receiptNames.has(item.tool.name) || index < 8
  );
  const assetFamily = ranked.some(item => String(item.tool.name).startsWith('chat_asset_'));
  const decisionSet = assetFamily
    ? ranked.filter(item => decisionSeed.includes(item) || String(item.tool.name).startsWith('chat_asset_'))
    : decisionSeed;
  const exposed = decisionExposure && ranked.length > DECISION_CATALOG_LIMIT
    ? (decisionSet.length ? decisionSet : ranked.slice(0, 8))
    : ranked;
  if (!budgetPressure) return exposed.map(item => item.tool);
  const rankedForPressure = exposed;
  const repair = isRepairGoal(goal);
  const gameCreate = isGameCreationGoal(goal);
  const construction = isConstructionGoal(goal);
  if (construction) {
    const kept = rankedForPressure.filter(item =>
      item.tool.name === alternative || CONSTRUCTION_KEEP.has(item.tool.name) || evidenceHints.has(item.tool.name)
    );
    return (kept.length ? kept : rankedForPressure.slice(0, 8)).map(item => item.tool);
  }
  const kept = rankedForPressure.filter((item, index) =>
    // Generic terms often match the entire catalog. Keep a bounded ranked
    // prefix plus the tools needed to plan, inspect, edit and verify.
    // Game-creation turns must never lose workspace_apply_edits under budget pressure —
    // that absence was reported as "edit tools blocked" while the loop re-read game.js.
    item.tool.name === alternative || item.tool.name === 'update_plan' ||
    ['workspace_write_file', 'workspace_edit_file', 'workspace_apply_edits', 'terminal_exec', 'project_build', 'web_read'].includes(item.tool.name) ||
    ['github_diagnose_source', 'github_inspect_public_source', 'workspace_read_file', 'workspace_search'].includes(item.tool.name) ||
    (gameCreate && EDIT_KEEP.has(item.tool.name)) ||
    boosted.has(item.tool.name) || coversRequirement(item.tool) || evidenceHints.has(item.tool.name) ||
    (index < 8 && (!repair || item.score > 0)) || (repair && REPAIR_KEEP.has(item.tool.name))
  );
  return (kept.length ? kept : rankedForPressure.slice(0, 8)).map(item => item.tool);
}
