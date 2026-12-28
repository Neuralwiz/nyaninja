import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { failureOf } from './progress-ledger.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ADAPTIVE_STRATEGY_SCHEMA = 'nyaninja/adaptive-strategy-decision/v1';
const CAUSAL_LESSON_SCHEMA = 'nyaninja/causal-lesson/v1';
const DIGEST = /^[a-f0-9]{64}$/;
const RISK_LEVEL = Object.freeze({ read: 0, write: 1, external: 2, unknown: 3 });
const safeText = (value, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const safeList = value => Array.isArray(value) ? [...new Set(value.filter(item =>
  typeof item === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(item)))].sort() : [];
const hash = value => createHash('sha256').update(value).digest('hex');
const EVALUATOR_CONTRACT = Object.freeze({
  schema: ADAPTIVE_STRATEGY_SCHEMA,
  version: 9,
  ranking: 'capability-required-effect-overlap-plus-bounded-tool-history-plus-exact-scope-admitted-causal-lessons',
  evidence: 'tool-operation-receipts-are-not-goal-proof'
});

function allowedForRun(tool, enabled) {
  return tool?.availability === true && (!enabled ||
    (tool.capabilities?.length > 0 && tool.capabilities.every(capability => enabled.has(capability))));
}

/** Snapshot only facts exposed by the trusted runtime registry. Missing adapters stay unknown. */
export function observeAdaptiveEnvironment({ registry, toolCapabilities = null, suppressedToolNames = [] } = {}) {
  if (typeof registry?.names !== 'function' || typeof registry?.get !== 'function') throw new Error('ADAPTIVE_ENVIRONMENT_REGISTRY_REQUIRED');
  const enabled = Array.isArray(toolCapabilities) ? new Set(safeList(toolCapabilities)) : null;
  const suppressed = new Set(safeList(suppressedToolNames));
  const names = registry.names();
  // Unavailable and suppressed adapters cannot crowd out usable alternatives.
  // Keep the original stable ordering when no truncation is needed.
  const ordered = names.slice().sort();
  if (ordered.length > 128) {
    const eligible = new Set(ordered.filter(name => allowedForRun(registry.get(name), enabled) && !suppressed.has(name)));
    ordered.sort((a, b) => Number(eligible.has(b)) - Number(eligible.has(a)));
  }
  const tools = ordered.slice(0, 128).map(name => {
    const tool = registry.get(name);
    if (!tool) return null;
    return {
      name: safeText(tool.name, 64) ?? name,
      version: safeText(tool.version, 64) ?? 'unknown',
      risk: ['read', 'write', 'external'].includes(tool.risk) ? tool.risk : 'unknown',
      capabilities: safeList(tool.capabilities),
      effects: safeList(tool.effects),
      approvalPolicy: safeText(tool.approvalPolicy, 24) ?? 'policy',
      idempotency: safeText(tool.idempotency, 24) ?? 'unknown',
      availability: tool.availability === true,
      eligible: allowedForRun(tool, enabled) && !suppressed.has(name),
      unavailableReason: tool.availability === true ? null : safeText(tool.availabilityReason, 120)
    };
  }).filter(Boolean);
  const snapshot = {
    schema: 'nyaninja/adaptive-environment/v1',
    capabilityFilter: enabled === null ? 'none_supplied' : 'explicit_allowlist',
    enabledCapabilities: enabled === null ? null : [...enabled].sort(),
    ...(suppressed.size ? { suppressedToolNames: [...suppressed].sort() } : {}),
    registeredToolCount: names.length,
    truncated: names.length > 128,
    tools
  };
  return Object.freeze({ ...snapshot, digest: hash(canonicalJson(snapshot)) });
}

/** Exact project/task/failure/environment/evaluator/toolchain scope for causal-learning lookup. */
export function adaptiveStrategyLearningScope({ environment, failedToolName, failureSignature, projectId } = {}) {
  if (!environment || environment.schema !== 'nyaninja/adaptive-environment/v1' ||
      !DIGEST.test(environment.digest ?? '') ||
      typeof projectId !== 'string' || !projectId.trim() || projectId.length > 120 ||
      typeof failedToolName !== 'string' || failedToolName.length > 56 ||
      !/^[a-z][a-z0-9_]{1,63}$/.test(failedToolName) ||
      typeof failureSignature !== 'string' || !/^[A-Z0-9_:-]{1,120}$/.test(failureSignature)) return null;
  const toolchain = environment.tools.map(tool => ({
    name: tool.name, version: tool.version, risk: tool.risk,
    capabilities: tool.capabilities, effects: tool.effects
  }));
  return Object.freeze({
    projectId,
    taskType: 'adaptive-tool-recovery:' + failedToolName,
    failureSignature,
    environmentDigest: environment.digest,
    evaluatorDigest: hash(canonicalJson(EVALUATOR_CONTRACT)),
    toolchainDigest: hash(canonicalJson(toolchain))
  });
}

function admittedLessonsForCandidate(lessons, learningScope, toolName) {
  if (!learningScope || !Array.isArray(lessons)) return [];
  return lessons.filter(lesson =>
    lesson?.schema === CAUSAL_LESSON_SCHEMA &&
    /^cl_[a-f0-9]{40}$/.test(lesson.lessonId ?? '') &&
    lesson.claim === 'causal_under_declared_conditions' &&
    lesson.scope?.projectId === learningScope.projectId &&
    lesson.scope?.taskType === learningScope.taskType &&
    lesson.scope?.failureSignature === learningScope.failureSignature &&
    lesson.scope?.environmentDigest === learningScope.environmentDigest &&
    lesson.scope?.evaluatorDigest === learningScope.evaluatorDigest &&
    lesson.scope?.toolchainDigest === learningScope.toolchainDigest &&
    lesson.intervention?.id === toolName &&
    lesson.results?.discovery?.thresholdPassed === true &&
    lesson.results?.holdout?.thresholdPassed === true &&
    typeof lesson.provenance?.verifierId === 'string' && lesson.provenance.verifierId.trim() &&
    DIGEST.test(lesson.provenance?.experimentDigest ?? '') &&
    DIGEST.test(lesson.provenance?.verifierEvidenceDigest ?? '') &&
    Number.isFinite(Date.parse(lesson.provenance?.verifiedAt ?? ''))
  ).slice(0, 20);
}

function receiptHistory(receipts, toolName) {
  const relevant = (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.name === toolName &&
    ['ok', 'failed', 'unknown', 'blocked', 'duplicate'].includes(receipt.status)).slice(-12)
    .map(item => {
      if (item.status !== 'ok') return item;
      const outcome = classifyToolOutcome(item);
      if (outcome === 'unknown' || outcome === 'partial') return { ...item, status: 'unknown' };
      if (outcome === 'blocked') return { ...item, status: 'blocked' };
      if (outcome === 'failure' || failureOf(item)) return { ...item, status: 'failed' };
      return item;
    });
  return {
    count: relevant.length,
    lastStatus: relevant.at(-1)?.status ?? null,
    ok: relevant.filter(item => item.status === 'ok').length,
    failed: relevant.filter(item => item.status === 'failed').length,
    unknown: relevant.filter(item => item.status === 'unknown').length,
    blocked: relevant.filter(item => item.status === 'blocked').length,
    receiptRefs: relevant.slice(-4).map(item => item.id).filter(id => typeof id === 'string')
  };
}

/** Rank alternatives from actual capabilities, scoped admitted lessons and bounded operation history. */
export function rankAdaptiveStrategies({
  environment, registry, failedToolName, diagnosis, failedStatus = 'failed', failureSignature = null, projectId = null,
  receipts = [], admittedLessons = [], learningScope = null, learningLookupStatus = 'completed'
} = {}) {
  if (!environment || environment.schema !== 'nyaninja/adaptive-environment/v1' ||
      !DIGEST.test(environment.digest ?? '') || !registry || typeof registry.get !== 'function' ||
      typeof registry.names !== 'function' || typeof failedToolName !== 'string') throw new Error('ADAPTIVE_STRATEGY_INPUT_INVALID');
  const failedTool = registry.get(failedToolName);
  const exactLearningScope = learningScope &&
    learningScope.environmentDigest === environment.digest &&
    learningScope.taskType === 'adaptive-tool-recovery:' + failedToolName &&
    learningScope.failureSignature === failureSignature && learningScope.projectId === projectId &&
    DIGEST.test(learningScope.evaluatorDigest ?? '') && DIGEST.test(learningScope.toolchainDigest ?? '') &&
    typeof learningScope.projectId === 'string' && typeof learningScope.failureSignature === 'string'
      ? learningScope : null;
  const base = {
    schema: ADAPTIVE_STRATEGY_SCHEMA,
    environmentDigest: environment.digest,
    failedTool: failedToolName,
    failureCategory: safeText(diagnosis?.category, 64) ?? 'unclassified_failure',
    failedStatus,
    evidenceSemantics: 'tool_receipts_describe_tool_operations_not_goal_success',
    learningScope: exactLearningScope,
    learningStatus: !exactLearningScope ? 'scope_unavailable'
      : learningLookupStatus === 'failed' ? 'lookup_failed'
      : learningLookupStatus === 'reader_unavailable' ? 'reader_unavailable'
      : learningLookupStatus === 'completed'
        ? (Array.isArray(admittedLessons) && admittedLessons.length ? 'exact_scope_lessons_loaded' : 'exact_scope_lookup_empty')
        : 'lookup_not_attempted'
  };
  const suppressed = new Set(safeList(environment.suppressedToolNames));
  // Rank only tools represented by the evidence-bound environment.
  const observedTools = new Map(environment.tools.map(tool => [tool.name, tool]));
  const matchesObservation = (name, tool) => {
    const observed = observedTools.get(name);
    return observed?.eligible === true && tool?.availability === true &&
      observed.version === (safeText(tool.version, 64) ?? 'unknown') &&
      observed.risk === tool.risk &&
      canonicalJson(observed.capabilities) === canonicalJson(safeList(tool.capabilities)) &&
      canonicalJson(observed.effects) === canonicalJson(safeList(tool.effects)) &&
      observed.approvalPolicy === (safeText(tool.approvalPolicy, 24) ?? 'policy') &&
      observed.idempotency === (safeText(tool.idempotency, 24) ?? 'unknown');
  };
  const stopReason = diagnosis?.stopCurrentPath ? 'owner_or_integration_handoff_required'
    : diagnosis?.category === 'invalid_arguments' ? 'correct_arguments_before_changing_strategy'
    : failedStatus !== 'blocked' && failedTool?.risk !== 'read' ? 'non_read_effect_requires_reconciliation'
    : !failedTool ? 'failed_tool_metadata_unavailable' : null;
  if (stopReason) {
    // Inspection candidates are not equivalent actions and never authorize a replay.
    const inspectionCandidates = [];
    if (stopReason === 'non_read_effect_requires_reconciliation' && failedTool) {
      const enabled = environment.capabilityFilter === 'explicit_allowlist' ? new Set(environment.enabledCapabilities ?? []) : null;
      const related = new Set(safeList(failedTool.capabilities));
      for (const name of registry.names()) {
        const tool = registry.get(name);
        if (name === failedToolName || suppressed.has(name) || !allowedForRun(tool, enabled) || !matchesObservation(name, tool) || tool.risk !== 'read') continue;
        const matchingCapabilities = safeList(tool.capabilities).filter(value => related.has(value));
        if (!matchingCapabilities.length) continue;
        inspectionCandidates.push({ toolName: name, matchingCapabilities });
      }
      inspectionCandidates.sort((a,b) => b.matchingCapabilities.length-a.matchingCapabilities.length || a.toolName.localeCompare(b.toolName));
    }
    // A private connector failure does not establish whether the target has public evidence.
    // These are discovery candidates only: never equivalent operations or permission grants.
    if (stopReason === 'owner_or_integration_handoff_required' && failedTool?.risk === 'read' &&
        ['authentication_required', 'authorization_required'].includes(diagnosis?.category)) {
      const enabled = environment.capabilityFilter === 'explicit_allowlist' ? new Set(environment.enabledCapabilities ?? []) : null;
      for (const name of registry.names()) {
        const tool = registry.get(name);
        if (name === failedToolName || suppressed.has(name) || !allowedForRun(tool, enabled) || !matchesObservation(name, tool) || tool.risk !== 'read' || tool.approvalPolicy === 'always') continue;
        const matchingCapabilities = safeList(tool.capabilities).filter(value => value === 'web.read' || value === 'web.search');
        if (matchingCapabilities.length) inspectionCandidates.push({ toolName: name, matchingCapabilities });
      }
      inspectionCandidates.sort((a,b) => a.toolName.localeCompare(b.toolName));
    }
    const payload = { ...base, status: 'no_safe_alternative', reason: stopReason, selected: null, alternatives: [],
      ...(inspectionCandidates.length ? { inspectionCandidates: inspectionCandidates.slice(0,5) } : {}) };
    return Object.freeze({ ...payload, decisionDigest: hash(canonicalJson(payload)) });
  }
  const failedCapabilities = new Set(safeList(failedTool.capabilities));
  const failedEffects = new Set(safeList(failedTool.effects));
  const enabled = environment.capabilityFilter === 'explicit_allowlist' ? new Set(environment.enabledCapabilities ?? []) : null;
  const candidates = [];
  for (const name of registry.names()) {
    if (name === failedToolName || suppressed.has(name)) continue;
    const tool = registry.get(name);
    if (!allowedForRun(tool, enabled) || !matchesObservation(name, tool)) continue;
    if ((RISK_LEVEL[tool.risk] ?? RISK_LEVEL.unknown) > (RISK_LEVEL[failedTool.risk] ?? RISK_LEVEL.unknown)) continue;
    const capabilities = safeList(tool.capabilities), effects = safeList(tool.effects);
    const matchingCapabilities = capabilities.filter(value => failedCapabilities.has(value));
    const matchingEffects = effects.filter(value => failedEffects.has(value));
    // Generic effects (such as network.read) do not establish equivalent capabilities.
    if (!matchingCapabilities.length) continue;
    const history = receiptHistory(receipts, name);
    if (history.lastStatus === 'unknown' && tool.risk !== 'read') continue;
    const learnedLessons = admittedLessonsForCandidate(admittedLessons, exactLearningScope, name);
    const requiresOwnerApproval = tool.risk === 'external' || tool.approvalPolicy === 'always';
    const completeCapabilityMatch = matchingCapabilities.length === failedCapabilities.size;
    const missingCapabilities = [...failedCapabilities].filter(value => !matchingCapabilities.includes(value));
    const missingEffects = [...failedEffects].filter(value => !matchingEffects.includes(value));
    candidates.push({
      toolName: name, matchingCapabilities, matchingEffects, completeCapabilityMatch, missingCapabilities, missingEffects, substitutionVerified: false, risk: tool.risk, requiresOwnerApproval,
      learnedLessonCount: learnedLessons.length, learnedLessonIds: learnedLessons.map(lesson => lesson.lessonId),
      learningEvidence: learnedLessons.length ? 'admitted_exact_scope_causal_lesson' : 'none',
      history: { ...history, interpretation: 'operational_observation_not_goal_success_proof' }
    });
  }
  candidates.sort((a, b) =>
    Number(b.completeCapabilityMatch) - Number(a.completeCapabilityMatch) ||
    b.matchingCapabilities.length - a.matchingCapabilities.length ||
    b.matchingEffects.length - a.matchingEffects.length ||
    b.learnedLessonCount - a.learnedLessonCount ||
    Number(a.history.lastStatus === 'blocked') - Number(b.history.lastStatus === 'blocked') ||
    b.history.ok - a.history.ok ||
    a.history.failed - b.history.failed ||
    a.history.unknown - b.history.unknown ||
    (RISK_LEVEL[a.risk] ?? RISK_LEVEL.unknown) - (RISK_LEVEL[b.risk] ?? RISK_LEVEL.unknown) ||
    Number(a.requiresOwnerApproval) - Number(b.requiresOwnerApproval) ||
    a.toolName.localeCompare(b.toolName)
  );
  const alternatives = candidates.slice(0, 5).map((item, index) => ({ ...item, rank: index + 1 }));
  const payload = {
    ...base,
    status: alternatives.length ? 'alternative_available' : 'no_safe_alternative',
    reason: alternatives.length ? 'ranked_by_capability_effect_overlap_and_observed_tool_history' : 'no_registered_authorized_equivalent',
    selected: alternatives[0] ?? null,
    alternatives,
    learningBoundary: 'causal_lessons_are_admitted_and_exact_scope_matched_not_guessed'
  };
  return Object.freeze({ ...payload, decisionDigest: hash(canonicalJson(payload)) });
}

export function formatAdaptiveStrategyInstruction(decision) {
  if (!decision || decision.schema !== ADAPTIVE_STRATEGY_SCHEMA) throw new Error('ADAPTIVE_STRATEGY_DECISION_INVALID');
  if (decision.selected) {
    const selected = decision.selected;
    return [
      'ADAPTIVE STRATEGY ENGINE (runtime-derived recommendation; not permission):',
      'The previous method failed or was unavailable. A registered capability match is "' + selected.toolName + '". The model still chooses the next authorized tool.',
      'Missing capabilities: ' + (selected.missingCapabilities ?? []).join(', ') + '; missing effects: ' + (selected.missingEffects ?? []).join(', ') + '. A match is not proof of equivalent behavior; inspect prerequisites and compose authorized tools if needed.',
      'Why: ' + selected.matchingCapabilities.join(', ') + (selected.matchingEffects.length ? '; effects: ' + selected.matchingEffects.join(', ') : ''),
      selected.requiresOwnerApproval ? 'This route requires owner approval under its registered risk policy; do not bypass or pre-empt that gate.' : 'The normal trusted authorization gate still applies.',
      decision.learningStatus === 'lookup_failed' || decision.learningStatus === 'reader_unavailable'
        ? 'Cross-run causal lesson retrieval was unavailable; no claim is made that no applicable lesson exists.'
        : selected.learnedLessonCount > 0
          ? 'This route also has ' + selected.learnedLessonCount + ' independently admitted causal lesson(s) matching the exact project, task, failure, environment, evaluator and toolchain scope. This is scoped historical evidence, not a guarantee; verify the current result.'
          : 'No exact-scope admitted causal lesson was found. Tool-history signals remain operational observations, not causal lessons or proof of task success.',
      ...(selected.completeCapabilityMatch === false ? ['This is a partial capability match, not a full replacement. Identify the missing capabilities and use it only for a bounded subtask; do not claim the original operation is complete.'] : []),
      'Use this alternative only if it safely advances the same objective. Re-inspect its result; a successful tool call is not proof of goal completion.'
    ].join('\n');
  }
  return [
    'ADAPTIVE STRATEGY ENGINE:',
    'No safe equivalent strategy was selected (' + String(decision.reason || 'unknown') + ').',
    ...(decision.learningStatus === 'lookup_failed' || decision.learningStatus === 'reader_unavailable'
      ? ['Cross-run causal lesson retrieval was unavailable; do not infer that no relevant lesson exists.'] : []),
    ...(decision.inspectionCandidates?.length ? [
      'Potential read-only inspection tools (capability overlap only, not proof of reconciliation): ' +
        decision.inspectionCandidates.map(item => item.toolName).join(', ') +
        '. Use only if the tool can observe the exact affected resource and operation; normal authorization applies.'
    ] : []),
    decision.reason === 'non_read_effect_requires_reconciliation'
      ? 'First reconcile the exact prior operation using read-only evidence. Do not repeat or route around an effect whose outcome is unknown.'
      : decision.reason === 'owner_or_integration_handoff_required'
        ? 'Stop the protected path. If the task can be satisfied by public evidence, inspect the exact target through an offered read-only discovery candidate first. Never bypass private access controls. Request owner or integration handoff only for the remaining protected operation.'
        : decision.reason === 'correct_arguments_before_changing_strategy'
          ? 'Correct the existing tool arguments against its trusted schema; changing tools is not the right recovery.'
          : 'Inspect available evidence and explain the missing capability. Do not invent tools or retry the failed method blindly.'
  ].join('\n');
}
