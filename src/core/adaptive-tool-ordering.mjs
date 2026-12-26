/**
 * Adaptive Tool Ordering candidates over the existing rankMissionTools baseline.
 * Ranking stays advisory. Authorization, catalog membership and policy remain
 * with ToolRegistry. Production ranking is unchanged unless an isolated
 * admitted algorithm is explicitly activated.
 */
import { composeObservationBatch, observationBatchEligibleForReuse } from './observation-batch.mjs';
import { BASELINE_ALGORITHM_ID } from './adaptive-tool-ordering-contract.mjs';

export const TOOL_ORDERING_CANDIDATES = Object.freeze([
  Object.freeze({
    identity: 'adaptive-tool-ordering.validity',
    version: '1.0.0',
    parent: BASELINE_ALGORITHM_ID,
    hypothesis: 'Reuse revision-pinned observations and reread stale or incomplete evidence.'
  }),
  Object.freeze({
    identity: 'adaptive-tool-ordering.dependency',
    version: '1.0.0',
    parent: BASELINE_ALGORITHM_ID,
    hypothesis: 'Rank unmet read prerequisites ahead of writes and builds.'
  }),
  Object.freeze({
    identity: 'adaptive-tool-ordering.value-cost',
    version: '1.0.0',
    parent: BASELINE_ALGORITHM_ID,
    hypothesis: 'Prefer cheap discriminating observations, then reuse valid evidence.'
  })
]);

const READ_TOOLS = new Set([
  'workspace_read_file', 'workspace_search', 'workspace_list_files', 'workspace_read_file_version',
  'github_inspect_public_source', 'github_inspect_source', 'github_diagnose_source'
]);
const WRITE_TOOLS = new Set([
  'workspace_apply_edits', 'workspace_write_file', 'workspace_edit_file', 'workspace_delete_file'
]);
const BUILD_TOOLS = new Set(['project_build', 'terminal_exec', 'mission_requirement_status']);
const PLAN_TOOLS = new Set(['update_plan']);

const COST = Object.freeze({
  'workspace.read': 1,
  'web.search': 1,
  'github.repositories.read': 2,
  'workspace.build': 3,
  'process.execute': 3,
  'workspace.write': 4,
  'mission.plan.commit': 1
});

const isReadGoal = goal =>
  /\b(?:läs|read|inspect|inspektera|granska|observe|undersök)\b/i.test(String(goal ?? '')) &&
  !/\b(?:repair|reparera|fix|implement|write|skriv|ändra)\b/i.test(String(goal ?? ''));
const isNewsGoal = goal =>
  /\b(?:latest|senaste|news|nyheter)\b/i.test(String(goal ?? ''));
const isMutating = tool => WRITE_TOOLS.has(tool?.name) ||
  (tool?.effects ?? []).some(effect => /write|delete|mutate|publish/.test(String(effect))) ||
  (tool?.capabilities ?? []).some(capability => /\.write$|writeback|delete/.test(String(capability)));

function toolCost(tool) {
  const caps = tool?.capabilities ?? [];
  let cost = tool?.risk === 'write' ? 4 : 2;
  for (const capability of caps) {
    if (Number.isFinite(COST[capability])) cost = Math.min(cost, COST[capability]);
  }
  return cost;
}

export function observeOrderingState({
  receipts = [], priorReceipts = [], workspaceRevision = null, repository = null, sourceCommitSha = null
} = {}) {
  const rows = [...(Array.isArray(priorReceipts) ? priorReceipts : []), ...(Array.isArray(receipts) ? receipts : [])];
  const batch = composeObservationBatch({
    receipts: rows, repository, commitSha: sourceCommitSha
  });
  const reuse = observationBatchEligibleForReuse(batch);
  const workspaceReads = rows.filter(row => row?.kind === 'tool' && row.name === 'workspace_read_file');
  const lastRead = [...workspaceReads].reverse().find(row => row.status === 'ok') ?? null;
  const lastWrite = [...rows].reverse().find(row =>
    row?.kind === 'tool' && WRITE_TOOLS.has(row.name) && row.status === 'ok') ?? null;
  const digestOk = typeof lastRead?.output?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(lastRead.output.sha256);
  const revisionMatch = Number.isSafeInteger(workspaceRevision) &&
    lastRead?.output?.workspaceRevision === workspaceRevision;
  const valid = Boolean(lastRead && digestOk && revisionMatch && reuse.eligible === true);
  const stale = Boolean(lastRead && Number.isSafeInteger(lastRead.output?.workspaceRevision) &&
    Number.isSafeInteger(workspaceRevision) && lastRead.output.workspaceRevision !== workspaceRevision);
  const incomplete = Boolean(lastRead && !digestOk);
  const unread = !valid;
  return Object.freeze({
    batchDigest: batch?.batchDigest ?? null,
    reuseEligible: reuse.eligible === true,
    reuseReason: reuse.reason ?? null,
    validObservation: valid,
    staleObservation: stale,
    incompleteObservation: incomplete,
    unread,
    wroteAfterObservation: Boolean(lastWrite && lastRead && (lastWrite.seq ?? 0) >= (lastRead.seq ?? 0) && !revisionMatch),
    lastReadPath: lastRead?.output?.path ?? lastRead?.input?.path ?? null
  });
}

export function algorithmApplicable({ algorithm, goal = '', requiredCapabilities = [] } = {}) {
  if (!algorithm || algorithm.schema !== 'nyaninja/adaptive-tool-ordering-algorithm/v1') {
    return Object.freeze({ applicable: false, reason: 'ALGORITHM_MISSING' });
  }
  if (algorithm.revoked === true || algorithm.lifecycle === 'revoked' || algorithm.lifecycle === 'superseded') {
    return Object.freeze({ applicable: false, reason: 'ALGORITHM_INACTIVE' });
  }
  const conditions = algorithm.applicability ?? {};
  if (conditions.newsExcluded !== false && isNewsGoal(goal)) {
    return Object.freeze({ applicable: false, reason: 'NEWS_GOAL_EXCLUDED' });
  }
  if (Array.isArray(conditions.requiredCapabilitiesAny) && conditions.requiredCapabilitiesAny.length &&
      !(requiredCapabilities ?? []).some(item => conditions.requiredCapabilitiesAny.includes(item))) {
    return Object.freeze({ applicable: false, reason: 'REQUIRED_CAPABILITY_ABSENT' });
  }
  if (conditions.engineeringGoal !== false) {
    const engineering = /\b(?:läs|read|repair|reparera|inspect|inspektera|src\/|workspace|verifiera|verify|debug|kod|file|fil)\b/i
      .test(String(goal ?? '')) || (requiredCapabilities ?? []).includes('workspace.read');
    if (!engineering) return Object.freeze({ applicable: false, reason: 'PRECONDITION_MISMATCH' });
  }
  return Object.freeze({ applicable: true, reason: null });
}

function reorder(baseline, scored) {
  const byName = new Map((baseline.tools ?? []).map(tool => [tool.name, tool]));
  const visible = new Set((baseline.tools ?? []).map(tool => tool.name));
  const ordered = scored
    .filter(item => visible.has(item.name))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const tools = ordered.map(item => byName.get(item.name)).filter(Boolean);
  const ranking = (baseline.ranking ?? []).map(item => {
    const next = ordered.find(row => row.name === item.name);
    return next ? { ...item, score: next.score, reasons: [...(item.reasons ?? []), ...next.reasons] } : item;
  }).sort((left, right) => {
    const li = ordered.findIndex(row => row.name === left.name);
    const ri = ordered.findIndex(row => row.name === right.name);
    if (li === -1 && ri === -1) return 0;
    if (li === -1) return 1;
    if (ri === -1) return -1;
    return li - ri;
  });
  return {
    ...baseline,
    tools: tools.length ? tools : baseline.tools,
    ranking
  };
}

function scoreVisible(baseline, bonusFor) {
  return (baseline.tools ?? []).map((tool, index) => {
    const base = baseline.ranking?.find(item => item.name === tool.name)?.score ?? 0;
    const bonus = bonusFor(tool, index);
    return { name: tool.name, index, score: base + bonus.score, reasons: bonus.reasons };
  });
}

function applyValidity(baseline, context) {
  const state = observeOrderingState(context);
  return reorder(baseline, scoreVisible(baseline, tool => {
    const reasons = [];
    let score = 0;
    if (state.validObservation && READ_TOOLS.has(tool.name) && tool.name === 'workspace_read_file') {
      score -= 6; reasons.push('reuse_valid_observation');
    }
    if (state.validObservation && PLAN_TOOLS.has(tool.name)) {
      score += 3; reasons.push('advance_after_valid_observation');
    }
    if ((state.staleObservation || state.incompleteObservation) && tool.name === 'workspace_read_file') {
      score += 6; reasons.push('reread_invalid_observation');
    }
    if ((state.staleObservation || state.incompleteObservation || state.unread) && isMutating(tool)) {
      score -= 5; reasons.push('write_blocked_until_observation');
    }
    if (isReadGoal(context.goal) && isMutating(tool)) {
      score -= 4; reasons.push('read_goal_defers_mutation');
    }
    return { score, reasons };
  }));
}

function applyDependency(baseline, context) {
  const state = observeOrderingState(context);
  return reorder(baseline, scoreVisible(baseline, tool => {
    const reasons = [];
    let score = 0;
    if (state.unread && READ_TOOLS.has(tool.name)) {
      score += 5; reasons.push('unmet_read_prerequisite');
    }
    if (state.unread && (isMutating(tool) || BUILD_TOOLS.has(tool.name))) {
      score -= 5; reasons.push('dependent_waits_for_read');
    }
    if (!state.unread && isMutating(tool) && !isReadGoal(context.goal)) {
      score += 2; reasons.push('prerequisite_observation_present');
    }
    if (state.staleObservation && tool.name === 'workspace_read_file') {
      score += 5; reasons.push('stale_dependency_reread');
    }
    return { score, reasons };
  }));
}

function applyValueCost(baseline, context) {
  const state = observeOrderingState(context);
  return reorder(baseline, scoreVisible(baseline, tool => {
    const reasons = [];
    let value = 0;
    if (state.unread && READ_TOOLS.has(tool.name)) value += 4;
    if ((state.staleObservation || state.incompleteObservation) && tool.name === 'workspace_read_file') value += 5;
    if (state.validObservation && PLAN_TOOLS.has(tool.name)) value += 3;
    if (state.validObservation && isMutating(tool) && !isReadGoal(context.goal)) value += 2;
    if (!state.unread && BUILD_TOOLS.has(tool.name) && /\b(?:verify|verifiera|test)\b/i.test(String(context.goal ?? ''))) {
      value += 3;
    }
    if (state.validObservation && tool.name === 'workspace_read_file') value -= 4;
    if ((state.unread || state.staleObservation) && isMutating(tool)) value -= 4;
    if (isReadGoal(context.goal) && isMutating(tool)) value -= 3;
    const cost = state.validObservation && READ_TOOLS.has(tool.name) ? 0 : toolCost(tool);
    const score = (value / (1 + cost));
    if (score !== 0) reasons.push('information_value_per_cost');
    return { score, reasons };
  }));
}

const APPLIERS = Object.freeze({
  'adaptive-tool-ordering.validity': applyValidity,
  'adaptive-tool-ordering.dependency': applyDependency,
  'adaptive-tool-ordering.value-cost': applyValueCost
});

export function applyAdmittedToolOrdering(baseline, context = {}, algorithm = null) {
  if (!baseline || !Array.isArray(baseline.tools)) return baseline;
  const applicability = algorithmApplicable({
    algorithm, goal: context.goal, requiredCapabilities: context.requiredCapabilities
  });
  if (!applicability.applicable) {
    return { ...baseline, algorithmApplied: false, algorithmReason: applicability.reason };
  }
  const apply = APPLIERS[algorithm.identity];
  if (typeof apply !== 'function') {
    return { ...baseline, algorithmApplied: false, algorithmReason: 'ALGORITHM_IDENTITY_UNKNOWN' };
  }
  const ranked = apply(baseline, context);
  const required = new Set(Array.isArray(context.requiredCapabilities) ? context.requiredCapabilities : []);
  if (required.size) {
    const pinned = ranked.tools.filter(tool => (tool.capabilities ?? []).some(capability => required.has(capability)));
    const rest = ranked.tools.filter(tool => !pinned.includes(tool));
    if (pinned.length) ranked.tools = [...pinned, ...rest];
  }
  return {
    ...ranked,
    algorithmApplied: true,
    algorithmIdentity: algorithm.identity,
    algorithmVersion: algorithm.version,
    algorithmReason: null
  };
}

export function candidateAlgorithmRecord(candidate, extras = {}) {
  return Object.freeze({
    schema: 'nyaninja/adaptive-tool-ordering-algorithm/v1',
    identity: candidate.identity,
    version: candidate.version,
    parentLineage: Object.freeze([candidate.parent, BASELINE_ALGORITHM_ID].filter(Boolean)),
    applicability: Object.freeze({
      engineeringGoal: true,
      newsExcluded: true,
      isolatedActivationRequired: true
    }),
    limitations: Object.freeze([
      'Advisory ranking only',
      'Cannot grant tools or skip authorization',
      'Requires isolated candidate activation',
      'Stale or incomplete observations are not reusable'
    ]),
    recoveryPath: 'retire_or_revoke_then_rankMissionTools_baseline',
    ...extras
  });
}
