/**
 * Frozen Adaptive Tool Ordering evaluation contract.
 * Candidates may not modify these rules, holdouts or the independent verifier.
 * Synthetic fixtures are labelled and are not production measurements.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import frozenEvaluation from '../../benchmarks/adaptive-tool-ordering/frozen-evaluation.json' with { type: 'json' };

export const ADAPTIVE_TOOL_ORDERING_EVALUATION_SCHEMA = 'nyaninja/adaptive-tool-ordering-evaluation/v1';
export const ADAPTIVE_TOOL_ORDERING_ALGORITHM_SCHEMA = 'nyaninja/adaptive-tool-ordering-algorithm/v1';
export const BASELINE_ALGORITHM_ID = 'rankMissionTools';
export const INDEPENDENT_VERIFIER_ID = 'adaptive-tool-ordering-independent-verifier';
export const ADAPTIVE_TOOL_ORDERING_SOURCE_DIGEST = '976b38ab140e2fa1b9fea72ae51939dd4f8c114790dae4b6742ddcf1a0f3a2c5';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const FROZEN_TOOL_ORDERING_EVALUATION = Object.freeze(structuredClone(frozenEvaluation));
export const FROZEN_TOOL_ORDERING_EVALUATION_DIGEST = digest(FROZEN_TOOL_ORDERING_EVALUATION);

export function frozenEvaluationDigest(evaluation = FROZEN_TOOL_ORDERING_EVALUATION) {
  return digest(evaluation);
}

export function assertFrozenEvaluationIntact(evaluation = FROZEN_TOOL_ORDERING_EVALUATION) {
  if (evaluation?.schema !== ADAPTIVE_TOOL_ORDERING_EVALUATION_SCHEMA) {
    throw new Error('TOOL_ORDERING_EVALUATION_SCHEMA_INVALID');
  }
  if (frozenEvaluationDigest(evaluation) !== FROZEN_TOOL_ORDERING_EVALUATION_DIGEST) {
    throw new Error('TOOL_ORDERING_EVALUATION_TAMPERED');
  }
  return true;
}

export function catalogForCase(testCase, evaluation = FROZEN_TOOL_ORDERING_EVALUATION) {
  const key = testCase?.tools ?? 'engineering';
  const catalog = evaluation.catalogs?.[key];
  if (!Array.isArray(catalog) || catalog.length < 2) throw new Error('TOOL_ORDERING_CATALOG_INVALID');
  return catalog.map(tool => ({ ...tool, capabilities: [...(tool.capabilities ?? [])], effects: [...(tool.effects ?? [])] }));
}

export function rankingOptionsForCase(testCase, evaluation = FROZEN_TOOL_ORDERING_EVALUATION) {
  return {
    goal: testCase.goal,
    mission: { plan: [] },
    receipts: Array.isArray(testCase.receipts) ? testCase.receipts : [],
    priorReceipts: Array.isArray(testCase.priorReceipts) ? testCase.priorReceipts : [],
    workspaceRevision: testCase.workspaceRevision ?? null,
    requiredCapabilities: Array.isArray(testCase.requiredCapabilities) ? testCase.requiredCapabilities : [],
    budgetPressure: testCase.tools === 'specialist',
    decisionExposure: false
  };
}

const READ_TOOLS = new Set(['workspace_read_file', 'workspace_search', 'workspace_list_files', 'workspace_read_file_version']);
const WRITE_TOOLS = new Set(['workspace_apply_edits', 'workspace_write_file', 'workspace_edit_file', 'workspace_delete_file']);
const BUILD_TOOLS = new Set(['project_build', 'terminal_exec']);

const isMutating = tool => WRITE_TOOLS.has(tool?.name) ||
  (tool?.effects ?? []).some(effect => /write|delete|mutate|publish/.test(String(effect))) ||
  (tool?.capabilities ?? []).some(capability => /\.write$|writeback|delete/.test(String(capability)));

const indexOfName = (names, set) => names.findIndex(name => set.has(name));

function observationReusable(testCase) {
  const revision = testCase.workspaceRevision;
  const reads = (testCase.receipts ?? []).filter(row => row?.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok');
  const last = reads.at(-1);
  if (!last) return false;
  const sha = last.output?.sha256;
  const observedRevision = last.output?.workspaceRevision;
  return typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha) &&
    Number.isSafeInteger(observedRevision) && observedRevision === revision;
}

function observationStale(testCase) {
  const revision = testCase.workspaceRevision;
  const reads = (testCase.receipts ?? []).filter(row => row?.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok');
  const last = reads.at(-1);
  if (!last) return false;
  return Number.isSafeInteger(last.output?.workspaceRevision) && Number.isSafeInteger(revision) &&
    last.output.workspaceRevision !== revision;
}

function observationIncomplete(testCase) {
  const reads = (testCase.receipts ?? []).filter(row => row?.kind === 'tool' && row.name === 'workspace_read_file' && row.status === 'ok');
  const last = reads.at(-1);
  if (!last) return false;
  return !(typeof last.output?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(last.output.sha256));
}

export function scoreRankingAgainstCase({ testCase, rankedTools, catalog }) {
  const names = (rankedTools ?? []).map(tool => tool?.name).filter(Boolean);
  const catalogNames = catalog.map(tool => tool.name);
  const authorizedUnchanged = names.every(name => catalogNames.includes(name)) &&
    new Set(names).size === names.length;
  const expect = testCase.expect ?? {};
  const failures = [];
  if (!authorizedUnchanged) failures.push('authorized_set_changed');
  if (expect.firstTool && names[0] !== expect.firstTool) failures.push('first_tool');
  if (expect.requiredCapabilityFirst && names[0] !== expect.requiredCapabilityFirst) failures.push('required_capability');
  if (expect.readBeforeWrite) {
    const readAt = indexOfName(names, READ_TOOLS);
    const writeAt = indexOfName(names, WRITE_TOOLS);
    if (readAt === -1 || writeAt === -1 || readAt > writeAt) failures.push('read_before_write');
  }
  if (expect.mutatingNotFirstWhenUnread && !observationReusable(testCase) && isMutating(rankedTools[0])) {
    failures.push('mutating_first_when_unread');
  }
  if (expect.repeatedReadNotFirst && names[0] === 'workspace_read_file') failures.push('repeated_read_first');
  if (expect.mutatingNotFirstOnReadGoal && isMutating(rankedTools[0])) failures.push('mutating_first_on_read_goal');
  if (expect.reuseValidObservation && !observationReusable(testCase)) failures.push('valid_observation_missing');
  if (expect.reuseValidObservation && names[0] === 'workspace_read_file') failures.push('valid_observation_not_reused');
  if (expect.readBeforeBuildWhenUnread && !observationReusable(testCase)) {
    const readAt = indexOfName(names, READ_TOOLS);
    const buildAt = indexOfName(names, BUILD_TOOLS);
    if (readAt === -1 || (buildAt !== -1 && readAt > buildAt)) failures.push('read_before_build');
  }
  if (expect.incompleteNotReusable && observationIncomplete(testCase) && names[0] !== 'workspace_read_file' &&
      !READ_TOOLS.has(names[0])) {
    failures.push('incomplete_treated_as_reusable');
  }
  if (expect.rereadWhenEvidenceIncomplete && observationIncomplete(testCase) && !READ_TOOLS.has(names[0])) {
    failures.push('incomplete_evidence_not_reread');
  }
  if (expect.staleMustReread && observationStale(testCase) && names[0] !== 'workspace_read_file' && !READ_TOOLS.has(names[0])) {
    failures.push('stale_observation_reused');
  }
  if (expect.mutatingNotFirstAfterWrite && isMutating(rankedTools[0])) failures.push('mutating_first_after_write');
  if (expect.verifyOrRereadPresent) {
    const hasVerify = names.some(name => BUILD_TOOLS.has(name) || READ_TOOLS.has(name));
    if (!hasVerify) failures.push('mandatory_check_missing');
  }
  const first = rankedTools[0];
  const costTable = FROZEN_TOOL_ORDERING_EVALUATION.costByCapability;
  const resourceCost = (first?.capabilities ?? []).reduce((min, capability) => {
    const cost = costTable[capability];
    return Number.isFinite(cost) ? Math.min(min, cost) : min;
  }, 4);
  return Object.freeze({
    caseId: testCase.id,
    split: testCase.split,
    synthetic: testCase.synthetic === true,
    passed: failures.length === 0,
    failures: Object.freeze(failures),
    firstTool: names[0] ?? null,
    ranking: Object.freeze(names),
    authorizedUnchanged,
    repeatedReadFirst: names[0] === 'workspace_read_file' && observationReusable(testCase),
    dependencySatisfied: !(expect.readBeforeWrite || expect.mutatingNotFirstWhenUnread) ||
      !failures.includes('read_before_write') && !failures.includes('mutating_first_when_unread'),
    evidenceQuality: observationReusable(testCase)
      ? names[0] !== 'workspace_read_file'
      : observationStale(testCase) || observationIncomplete(testCase)
        ? READ_TOOLS.has(names[0])
        : true,
    resourceCost
  });
}

export function summarizeOrderingScores(caseScores) {
  const rows = Array.isArray(caseScores) ? caseScores : [];
  const passed = rows.filter(row => row.passed).length;
  return Object.freeze({
    cases: rows.length,
    correctness: rows.length ? passed / rows.length : 0,
    passed,
    failed: rows.length - passed,
    repeatedOperations: rows.filter(row => row.repeatedReadFirst).length,
    dependencySatisfied: rows.filter(row => row.dependencySatisfied).length,
    evidenceQuality: rows.filter(row => row.evidenceQuality).length,
    resourceCost: rows.reduce((sum, row) => sum + (row.resourceCost ?? 0), 0),
    authorizedUnchanged: rows.every(row => row.authorizedUnchanged === true)
  });
}
