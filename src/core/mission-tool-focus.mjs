import { extractNamedFilePaths } from './source-inspection-intent.mjs';
import { composeMissionIntelligence } from './closed-loop-decision.mjs';
import { projectNegativeKnowledge, strategyEnvironmentFromReceipts } from './negative-knowledge.mjs';
import { projectToolCapabilities } from './capability-projection.mjs';
import { projectCapabilityExperience } from './capability-experience.mjs';
import { catalogUncertainty } from './tool-schema-exposure.mjs';
import { applyAdmittedToolOrdering } from './adaptive-tool-ordering.mjs';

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
const CODEBASE_TERMS = new Set(['codebase', 'kodbas', 'kodbasen', 'repository', 'källkod', 'nyaninja']);
const isPublicSourceTool = tool =>
  (tool.capabilities ?? []).includes('github.repositories.read') ||
  ['github_diagnose_source', 'github_inspect_public_source', 'github_inspect_source', 'product_source_checkout', 'product_source_save_patch', 'github_writeback_prepare', 'github_writeback_publish', 'github_writeback_verify'].includes(tool.name);

// Capability/effect needs for the current next action. Name lists remain a
// compatibility baseline for tools that have not declared capabilities yet.
const ACTION_CAPABILITY_NEEDS = Object.freeze({
  diagnose: Object.freeze({ capabilities: ['workspace.read', 'github.repositories.read'], effects: ['workspace.read', 'github.read'] }),
  verify: Object.freeze({ capabilities: ['workspace.build', 'process.execute', 'verification.independent', 'verification.run'], effects: ['workspace.build', 'verification.run'] }),
  observe: Object.freeze({ capabilities: ['workspace.read', 'github.repositories.read', 'browser.inspect', 'computer.observe'], effects: ['workspace.read', 'browser.inspect'] }),
  reuse_observations: Object.freeze({ capabilities: ['mission.plan.commit', 'workspace.read', 'github.repositories.read'], effects: [] }),
  change_strategy: Object.freeze({ capabilities: ['workspace.read', 'github.repositories.read', 'mission.plan.commit'], effects: [] }),
  advance_plan: Object.freeze({ capabilities: ['mission.plan.commit'], effects: [] }),
  reconcile: Object.freeze({ capabilities: ['workspace.read', 'github.repositories.read'], effects: ['workspace.read'] })
});
const GAP_CAPABILITY_NEEDS = Object.freeze({
  source_not_read: ACTION_CAPABILITY_NEEDS.diagnose,
  source_contradicted: ACTION_CAPABILITY_NEEDS.diagnose,
  check_failed: Object.freeze({ capabilities: ['workspace.read', 'workspace.build', 'process.execute', 'verification.independent'], effects: ['verification.run'] }),
  terminal_command_failed: Object.freeze({ capabilities: ['workspace.read', 'process.execute'], effects: ['workspace.read'] }),
  check_missing_after_write: ACTION_CAPABILITY_NEEDS.verify,
  stale_observations_need_reread: ACTION_CAPABILITY_NEEDS.observe,
  checkout_missing_for_large_repository: Object.freeze({ capabilities: ['github.repositories.read'], effects: ['github.read'] }),
  ops_http_status_mismatch: Object.freeze({ capabilities: ['ops.http', 'cloudflare.ops'], effects: [] }),
  ops_mutation_unverified: Object.freeze({ capabilities: ['ops.http', 'cloudflare.ops', 'verification.independent'], effects: ['verification.run'] }),
  browser_tab_lost: Object.freeze({ capabilities: ['browser.inspect'], effects: ['browser.inspect'] }),
  browser_auth_blocked: Object.freeze({ capabilities: ['browser.inspect', 'browser.handoff'], effects: [] }),
  browser_auth_loop: Object.freeze({ capabilities: ['browser.inspect', 'browser.handoff'], effects: [] }),
  browser_handoff_still_blocked: Object.freeze({ capabilities: ['browser.inspect', 'browser.handoff'], effects: [] }),
  browser_handoff_waiting: Object.freeze({ capabilities: ['browser.handoff', 'browser.inspect'], effects: [] }),
  browser_observation_stale_after_act: Object.freeze({ capabilities: ['browser.inspect'], effects: ['browser.inspect'] }),
  browser_page_changed: Object.freeze({ capabilities: ['browser.inspect'], effects: ['browser.inspect'] }),
  browser_prediction_mismatch: Object.freeze({ capabilities: ['browser.inspect'], effects: ['browser.inspect'] }),
  browser_action_failed: Object.freeze({ capabilities: ['browser.inspect'], effects: ['browser.inspect'] }),
  browser_action_loop: Object.freeze({ capabilities: ['browser.inspect', 'mission.plan.commit'], effects: [] }),
  linux_observation_stale: Object.freeze({ capabilities: ['computer.observe'], effects: [] }),
  linux_job_lost: Object.freeze({ capabilities: ['computer.observe'], effects: [] }),
  product_candidate_uninspected: Object.freeze({ capabilities: ['asset.inspect', 'workspace.read'], effects: [] }),
  product_raster_missing: Object.freeze({ capabilities: ['asset.inspect', 'asset.generate'], effects: [] }),
  product_visual_inputs_missing: Object.freeze({ capabilities: ['asset.inspect'], effects: [] }),
  product_structure_failed: Object.freeze({ capabilities: ['asset.inspect', 'workspace.write'], effects: [] })
});
const CAPABILITY_COST = Object.freeze({
  'workspace.read': 1,
  'web.search': 1,
  'github.repositories.read': 2,
  'browser.inspect': 2,
  'verification.independent': 2,
  'workspace.build': 3,
  'process.execute': 3,
  'workspace.write': 4,
  'mission.plan.commit': 1
});
const PROBE_CAPABILITY_NEEDS = Object.freeze({
  workspace_search: Object.freeze({ capabilities: ['workspace.read'], effects: ['workspace.read'] }),
  workspace_read_file: Object.freeze({ capabilities: ['workspace.read'], effects: ['workspace.read'] }),
  run_tests: Object.freeze({ capabilities: ['workspace.build', 'process.execute', 'verification.independent'], effects: ['verification.run'] }),
  verify: Object.freeze({ capabilities: ['workspace.build', 'verification.independent'], effects: ['verification.run'] }),
  workspace_apply_edits: Object.freeze({ capabilities: ['workspace.write'], effects: ['workspace.write'] }),
  workspace_write_file: Object.freeze({ capabilities: ['workspace.write'], effects: ['workspace.write'] })
});

function declaredValues(tool, key) {
  return Array.isArray(tool?.[key]) ? tool[key].filter(value => typeof value === 'string') : [];
}

function matchesCapabilityNeed(tool, need) {
  if (!need) return false;
  const capabilities = declaredValues(tool, 'capabilities');
  const effects = declaredValues(tool, 'effects');
  return (need.capabilities ?? []).some(capability => capabilities.includes(capability)) ||
    (need.effects ?? []).some(effect => effects.includes(effect));
}

function toolDeclaresCost(tool) {
  const capabilities = declaredValues(tool, 'capabilities');
  if (!capabilities.length) return 2;
  return Math.min(...capabilities.map(capability => CAPABILITY_COST[capability] ?? 2));
}

function unmetDeclaredPreconditions(tool, receipts) {
  const needed = declaredValues(tool, 'preconditions');
  if (!needed.length) return false;
  const observed = new Set();
  for (const row of Array.isArray(receipts) ? receipts : []) {
    if (typeof row?.name === 'string') observed.add(row.name);
    for (const capability of declaredValues(row, 'capabilities')) observed.add(capability);
    if (typeof row?.output?.status === 'string') observed.add(row.output.status);
    if (row?.status === 'ok') observed.add('prior_success');
  }
  return needed.some(item => !observed.has(item));
}

export function formatMissionDecisionView(rankingResult, { exposed = [] } = {}) {
  const ranking = Array.isArray(rankingResult?.ranking) ? rankingResult.ranking.slice(0, 8) : [];
  const lines = ranking.map((item, index) =>
    (index + 1) + '. ' + item.name +
    ' score=' + (Number.isFinite(item.score) ? item.score.toFixed(2) : '0') +
    (Array.isArray(item.reasons) && item.reasons.length ? ' (' + item.reasons.slice(0, 4).join(', ') + ')' : '')
  );
  return [
    'CURRENT DECISION VIEW (advisory ranking; not permission):',
    'Next action: ' + (rankingResult?.nextAction ?? 'observe') + '.',
    'Uncertainty: ' + (rankingResult?.uncertainty ?? 'medium') + '.',
    'Schema order is cache-stable. Use this view for current priority after new observations.',
    lines.length ? lines.join('\n') : '(no ranked tools)',
    Array.isArray(exposed) && exposed.length ? 'Exposed tools: ' + exposed.slice(0, 16).join(', ') + '.' : null,
    'This view grants no authority and does not hide authorized tools.'
  ].filter(Boolean).join('\n');
}
const ACTION_BOOST = Object.freeze({
  diagnose: new Set([
    'github_diagnose_source', 'github_inspect_public_source', 'github_inspect_source',
    'workspace_search', 'workspace_read_file', 'workspace_list_files', 'mission_read_diagnostics', 'product_source_checkout',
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

function intelligenceFocus(receipts, mission, workspaceRevision, repository, sourceCommitSha, priorVerifiedLessons, priorReceipts, goal) {
  return composeMissionIntelligence({
    receipts,
    openPlanSteps: Array.isArray(mission?.plan) ? mission.plan.filter(step => step?.status === 'pending' || step?.status === 'in_progress') : [],
    workspaceRevision,
    repository,
    sourceCommitSha,
    priorVerifiedLessons,
    priorReceipts,
    goal
  });
}

// Presentation order only. The caller already applied capability and suppression gates.
// Never use free-form tool output to create a recommendation or change permissions.
const DECISION_CATALOG_LIMIT = 16;

function catalogLimitFor(uncertainty) {
  if (uncertainty === 'high') return 24;
  if (uncertainty === 'low') return 12;
  return DECISION_CATALOG_LIMIT;
}

function rankMissionToolsBaseline(tools, {
  goal, mission, receipts = [], budgetPressure = false, decisionExposure = false,
  workspaceRevision = null, repository = null, sourceCommitSha = null, priorVerifiedLessons = [],
  requiredCapabilities = [], evidenceToolHints = [], priorReceipts = [],
  previousFailureClass = null,
  skillToolHints = [],
  capabilityProjection = null,
  intelligence: providedIntelligence = null
} = {}) {
  if (tools.length < 2) {
    return {
      tools,
      ranking: tools.map((tool, index) => ({ name: tool.name, score: 0, reasons: ['catalog_too_small'], index })),
      uncertainty: 'medium',
      nextAction: null,
      catalogLimit: DECISION_CATALOG_LIMIT
    };
  }
  const active = mission?.plan?.find(step => step.status === 'in_progress');
  const focus = terms([active?.title, mission?.nextStep].join(' '));
  const intent = terms(goal);
  const wantsCurrentFacts = [...intent].some(word => CURRENT_FACT_TERMS.has(word));
  const wantsCodebase = [...intent].some(word => CODEBASE_TERMS.has(word));
  const recent = receipts.slice(-24);
  const last = recent.findLast(row => row.kind === 'tool' || row.name === 'adaptive.strategy_decision');
  const lastTool = [...recent].reverse().find(row => row.kind === 'tool') ?? null;
  const alternative = last?.kind === 'strategy' && last.status === 'ok' ? last.output?.selected?.toolName : null;
  const intelligence = providedIntelligence ?? intelligenceFocus(receipts, mission, workspaceRevision, repository, sourceCommitSha, priorVerifiedLessons, priorReceipts, goal);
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
  const capabilityNeeds = [];
  if (evidenceBound && actionable) capabilityNeeds.push(ACTION_CAPABILITY_NEEDS[nextAction]);
  for (const gap of intelligence.observations.knowledgeGaps) {
    if (GAP_CAPABILITY_NEEDS[gap]) capabilityNeeds.push(GAP_CAPABILITY_NEEDS[gap]);
  }
  // Precomputed lexical features come from the derived projection. Ranking stays
  // advisory; ToolRegistry and the authorizer still decide access.
  const projection = capabilityProjection ?? projectToolCapabilities(tools);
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
  if (PROBE_CAPABILITY_NEEDS[intelligence.hypotheses?.nextProbe]) {
    capabilityNeeds.push(PROBE_CAPABILITY_NEEDS[intelligence.hypotheses.nextProbe]);
  }
  const experience = projectCapabilityExperience({
    receipts: [...(Array.isArray(priorReceipts) ? priorReceipts : []), ...recent],
    workspaceRevision,
    repository,
    sourceCommitSha
  });
  const failures = experience.toolFailures;
  const verifiedSuccess = experience.verifiedSuccess;
  // Project once; avoid scanning every argument-failure fingerprint for every
  // tool in the outbound catalog on each model step.
  const argumentFailedTools = new Set([...experience.argumentFailures.keys()]
    .map(key => key.slice(0, key.indexOf(':'))));
  const repeatedFailure = [...failures.values()].some(count => count >= 2);
  // Requirements are supplied by the caller, never inferred from untrusted tool output.
  // Current knowledge gaps and the fail-closed next action may still name the
  // capability that can produce the missing observation.
  const callerRequired = new Set(Array.isArray(requiredCapabilities) ? requiredCapabilities.filter(value => typeof value === 'string') : []);
  const required = new Set(callerRequired);
  if (evidenceBound && (nextAction === 'reconcile' ||
      intelligence.observations.knowledgeGaps.some(gap => /source_|stale_/.test(gap)))) {
    required.add('workspace.read');
  }
  if (evidenceBound && intelligence.observations.knowledgeGaps.some(gap =>
      gap === 'check_missing_after_write' || gap === 'check_failed' || gap === 'ops_mutation_unverified')) {
    required.add('verification.independent');
    required.add('workspace.build');
  }
  if (evidenceBound && intelligence.observations.knowledgeGaps.some(gap => String(gap).startsWith('browser_'))) {
    required.add('browser.inspect');
  }
  const coversRequirement = tool => (tool.capabilities ?? []).some(capability => required.has(capability));
  const mutating = tool => (tool.effects ?? []).some(effect => /write|delete|mutate|publish/.test(String(effect))) ||
    (tool.capabilities ?? []).some(capability => /\.write$|writeback|delete/.test(String(capability)));
  const availableToolNames = new Set(tools.map(tool => tool.name));
  // Spend the hint budget on distinct tools in the authorized catalog.
  const evidenceHints = new Set([...new Set([
    ...(Array.isArray(evidenceToolHints) ? evidenceToolHints : []),
    ...(Array.isArray(skillToolHints) ? skillToolHints : [])
  ].filter(name => typeof name === 'string' && availableToolNames.has(name)))].slice(0, 24));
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
    if (record.environmentDigest || strategyEnvironment.environmentDigest) {
      if (!record.environmentDigest || !strategyEnvironment.environmentDigest) return false;
      if (record.environmentDigest !== strategyEnvironment.environmentDigest) return false;
    }
    if (record.browserDigest || strategyEnvironment.browserDigest) {
      if (!record.browserDigest || !strategyEnvironment.browserDigest) return false;
      if (record.browserDigest !== strategyEnvironment.browserDigest) return false;
    }
    if (record.identityComplete !== true || record.currentEvidence !== true) return false;
    return true;
  }).map(record => record.tool));
  const counts = new Map();
  const retrieved = projection.retrieve({
    goal: [goal, ...focus].join(' '),
    requiredCapabilities: [...required],
    knowledgeGaps: intelligence.observations.knowledgeGaps,
    evidenceHints: [...evidenceHints],
    limit: 64
  });
  const retrievedByName = new Map(retrieved.map(item => [item.name, item]));
  const candidates = tools.map((tool, index) => {
    const descriptor = projection.byName.get(tool.name);
    const names = new Set(descriptor?.nameTerms ?? terms(tool.name));
    const features = descriptor?.lexicalFeatures ?? [...terms([tool.name, ...(tool.capabilities ?? []), tool.description].join(' '))];
    const matches = features.filter(word => focus.has(word) || intent.has(word));
    for (const word of matches) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { tool, names, matches, index, retrieved: retrievedByName.get(tool.name) };
  });
  for (const item of candidates) {
    const { tool, names, matches } = item;
    const reasons = [];
    const relevance = matches.reduce((sum, word) => sum +
      (focus.has(word) ? 3 : 1) * (names.has(word) ? 2 : 1) * Math.log(tools.length / counts.get(word)), 0)
      + (wantsCurrentFacts && isWebSearchTool(tool) ? 6 : 0)
      + (wantsCodebase && isPublicSourceTool(tool) ? 6 : 0);
    if (relevance > 0) reasons.push('lexical_or_capability_match');
    if (item.retrieved?.score > 0 && (tool.capabilities ?? []).some(capability => required.has(capability))) {
      reasons.push('required_capability_match');
    }
    const repeatedRead = intelligence.observations.radar.repeatedIdenticalReads > 0 &&
      lastTool?.name === tool.name &&
      (matchesCapabilityNeed(tool, { capabilities: ['workspace.read', 'github.repositories.read', 'process.execute'], effects: ['workspace.read'] }) ||
        ['workspace_read_file', 'mission_workspace_read', 'workspace_search',
          'github_inspect_public_source', 'github_inspect_source', 'terminal_exec'].includes(tool.name));
    const stalledRepeat = (nextAction === 'change_strategy' || nextAction === 'reuse_observations') &&
      lastTool?.name === tool.name;
    const refutedPathRepeat = (intelligence.hypotheses?.refutedIds ?? []).some(id => id.startsWith('cause_at:')) &&
      lastTool?.name === tool.name &&
      ['workspace_read_file', 'mission_workspace_read', 'github_inspect_public_source', 'github_inspect_source'].includes(tool.name);
    const toolFailureCount = failures.get(tool.name) ?? 0;
    const capabilityMatch = capabilityNeeds.some(need => matchesCapabilityNeed(tool, need));
    const unmetPreconditions = unmetDeclaredPreconditions(tool, [...(Array.isArray(priorReceipts) ? priorReceipts : []), ...recent]);
    item.score = relevance / (1 + relevance) - Math.min(1, toolFailureCount * 0.6)
      + (tool.name === alternative ? 2 : 0)
      + (boosted.has(tool.name) ? 3 : 0)
      + (capabilityMatch ? 3 : 0)
      + (coversRequirement(tool) ? 4 : 0)
      + (evidenceHints.has(tool.name) && !repeatedRead && !stalledRepeat && !refutedPathRepeat ? 2 : 0)
      + (verifiedSuccess.has(tool.name) ? 1.5 : 0)
      + (repeatedFailure && (ACTION_BOOST.change_strategy.has(tool.name) || matchesCapabilityNeed(tool, ACTION_CAPABILITY_NEEDS.change_strategy)) && tool.name !== lastTool?.name ? 2 : 0)
      - (toolFailureCount >= 2 ? 1.5 : 0)
      - (repeatedRead || stalledRepeat || refutedPathRepeat ? 2.5 : 0)
      - (disprovenTools.has(tool.name) && toolFailureCount > 0 ? 2.2 : 0)
      - (nextAction === 'reconcile' && mutating(tool) ? 3 : 0)
      - (unmetPreconditions ? 2 : 0)
      - (capabilityMatch || boosted.has(tool.name) || coversRequirement(tool) ? toolDeclaresCost(tool) * 0.05 : 0);
    if (tool.name === alternative) reasons.push('strategy_alternative');
    if (boosted.has(tool.name)) reasons.push('action_or_gap_boost');
    if (capabilityMatch) reasons.push('capability_or_effect_match');
    if (coversRequirement(tool)) reasons.push('required_capability');
    if (unmetPreconditions) reasons.push('unmet_preconditions');
    if (evidenceHints.has(tool.name)) reasons.push('evidence_hint');
    if (verifiedSuccess.has(tool.name)) reasons.push('verified_experience');
    if (toolFailureCount > 0) reasons.push('strategy_or_tool_failure');
    if (argumentFailedTools.has(tool.name)) {
      reasons.push('argument_failure_kept_tool_available');
    }
    if ((experience.environmentFailures.get(tool.name) ?? 0) > 0) reasons.push('environment_failure_not_disproven');
    item.reasons = reasons;
  }
  const ranked = candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  ranked.sort((a, b) => {
    const aFailed = (failures.get(a.tool.name) ?? 0) >= 2 ? 1 : 0;
    const bFailed = (failures.get(b.tool.name) ?? 0) >= 2 ? 1 : 0;
    return aFailed - bFailed;
  });
  const uncertainty = catalogUncertainty({
    knowledgeGaps: intelligence.observations.knowledgeGaps,
    nextAction,
    previousFailureClass,
    catalogSize: ranked.length
  });
  const catalogLimit = catalogLimitFor(uncertainty);
  // Ranking may reorder the authorized catalog for presentation and cache
  // stability. decisionExposure, engineering/construction keep-sets and budget
  // pressure must never remove a tool the caller already authorized.
  const ranking = ranked.map(item => ({
    name: item.tool.name,
    score: item.score,
    reasons: item.reasons,
    exposed: true
  }));
  return { tools: ranked.map(item => item.tool), ranking, uncertainty, nextAction, catalogLimit };
}

function retainAuthorizedCatalog(ranked, authorized) {
  const source = Array.isArray(authorized) ? authorized : [];
  const ordered = Array.isArray(ranked?.tools) ? ranked.tools : [];
  const seen = new Set();
  const tools = [];
  for (const tool of ordered) {
    if (!tool?.name || seen.has(tool.name)) continue;
    const original = source.find(item => item.name === tool.name);
    if (!original) continue;
    seen.add(tool.name);
    tools.push(original);
  }
  for (const tool of source) {
    if (!tool?.name || seen.has(tool.name)) continue;
    seen.add(tool.name);
    tools.push(tool);
  }
  return { ...ranked, tools };
}

export function rankMissionTools(tools, options = {}) {
  const baseline = retainAuthorizedCatalog(rankMissionToolsBaseline(tools, options), tools);
  if (options?.isolatedCandidate !== true || !options?.admittedAlgorithm) {
    return { ...baseline, algorithmApplied: false };
  }
  // The admitted ranker uses the last successful read. A revision alone does
  // not identify a file, and one receipt cannot cover a multi-file request.
  const paths = extractNamedFilePaths(options.goal);
  if (paths.exact.length || paths.basenames.length) {
    const read = [...(Array.isArray(options.priorReceipts) ? options.priorReceipts : []), ...(Array.isArray(options.receipts) ? options.receipts : [])].findLast(row =>
      row?.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok');
    const path = read?.output?.path ?? read?.input?.path;
    if (read && (paths.exact.length !== 1 || paths.basenames.length ||
        paths.exact[0] !== path || (read.input?.path != null && read.input.path !== path))) {
      return { ...baseline, algorithmApplied: false };
    }
  }
  return retainAuthorizedCatalog(applyAdmittedToolOrdering(baseline, {
    goal: options.goal,
    receipts: options.receipts,
    priorReceipts: options.priorReceipts,
    workspaceRevision: options.workspaceRevision,
    repository: options.repository,
    sourceCommitSha: options.sourceCommitSha,
    requiredCapabilities: options.requiredCapabilities
  }, options.admittedAlgorithm), tools);
}

export function focusMissionTools(tools, options = {}) {
  return rankMissionTools(tools, options).tools;
}
