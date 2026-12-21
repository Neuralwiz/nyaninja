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
  'terminal_exec', 'terminal_job', 'terminal_batch',
  'browser_snapshot', 'browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_find', 'browser_tabs'
]);
const isRepairGoal = goal =>
  /\b(?:repair|fix|implement|build|debug|reparera|implementera|bygg|verifiera|verify|workspace|preview)\b/i.test(String(goal ?? ''));
const isGameCreationGoal = goal =>
  /\b(?:skapa|bygg(?:a)?|gör|create|build|make|design|utveckla|develop)\b/i.test(String(goal ?? '')) &&
  /\b(?:spel|game|gameplay|projekt|project)\b/i.test(String(goal ?? ''));
const EDIT_KEEP = new Set([
  'workspace_write_file', 'workspace_edit_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_read_file', 'workspace_search', 'workspace_list_files', 'project_build',
  'game_inspect_project', 'game_register_requirements', 'update_plan', 'terminal_exec'
]);

// Presentation order only. The caller already applied capability and suppression gates.
// Never use free-form tool output to create a recommendation or change permissions.
export function focusMissionTools(tools, { goal, mission, receipts = [], budgetPressure = false } = {}) {
  if (tools.length < 2) return tools;
  const active = mission?.plan?.find(step => step.status === 'in_progress');
  const focus = terms([active?.title, mission?.nextStep].join(' '));
  const intent = terms(goal);
  const wantsCurrentFacts = [...intent].some(word => CURRENT_FACT_TERMS.has(word));
  const wantsCodebase = [...intent].some(word => CODEBASE_TERMS.has(word));
  const recent = receipts.slice(-24);
  const last = recent.findLast(row => row.kind === 'tool' || row.name === 'adaptive.strategy_decision');
  const alternative = last?.kind === 'strategy' && last.status === 'ok' ? last.output?.selected?.toolName : null;
  const failures = new Map();
  for (const row of recent) {
    if (row.kind !== 'tool') continue;
    if (row.status === 'ok') failures.delete(row.name);
    else if (['unknown', 'failed', 'blocked'].includes(row.status))
      failures.set(row.name, (failures.get(row.name) ?? 0) + 1);
  }
  const counts = new Map();
  const candidates = tools.map((tool, index) => {
    const names = terms(tool.name);
    const matches = [...terms([tool.name, ...(tool.capabilities ?? []), tool.description].join(' '))]
      .filter(word => focus.has(word) || intent.has(word));
    for (const word of matches) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { tool, names, matches, index };
  });
  for (const item of candidates) {
    const { tool, names, matches } = item;
    const relevance = matches.reduce((sum, word) => sum +
      (focus.has(word) ? 3 : 1) * (names.has(word) ? 2 : 1) * Math.log(tools.length / counts.get(word)), 0)
      + (wantsCurrentFacts && isWebSearchTool(tool) ? 6 : 0)
      + (wantsCodebase && isPublicSourceTool(tool) ? 6 : 0);
    item.score = relevance / (1 + relevance) - Math.min(1, (failures.get(tool.name) ?? 0) * 0.6)
      + (tool.name === alternative ? 2 : 0);
  }
  const ranked = candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  if (!budgetPressure) return ranked.map(item => item.tool);
  const repair = isRepairGoal(goal);
  const gameCreate = isGameCreationGoal(goal);
  const kept = ranked.filter((item, index) =>
    // Generic terms often match the entire catalog. Keep a bounded ranked
    // prefix plus the tools needed to plan, inspect, edit and verify.
    // Game-creation turns must never lose workspace_apply_edits under budget pressure —
    // that absence was reported as "edit tools blocked" while the loop re-read game.js.
    item.tool.name === alternative || item.tool.name === 'update_plan' ||
    ['workspace_write_file', 'workspace_edit_file', 'workspace_apply_edits', 'terminal_exec', 'project_build', 'web_read'].includes(item.tool.name) ||
    ['github_diagnose_source', 'github_inspect_public_source', 'workspace_read_file', 'workspace_search'].includes(item.tool.name) ||
    (gameCreate && EDIT_KEEP.has(item.tool.name)) ||
    (repair ? REPAIR_KEEP.has(item.tool.name) : index < 8)
  );
  return (kept.length ? kept : ranked.slice(0, 8)).map(item => item.tool);
}
