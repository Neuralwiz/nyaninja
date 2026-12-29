/**
 * Negative knowledge projected from the existing journal.
 * Records stay bound to applicability conditions. Infrastructure failures are
 * not treated as disproven strategies. This module writes no memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { classifyExecutionFailure } from './preview-failure-scope.mjs';
import { workspaceCheck, isProductSourceCheckCwd } from './engineering-check.mjs';
import { invokesTestRunner } from './failed-candidate-evidence.mjs';
import {
  compareEvidenceIdentity,
  receiptAppliesToCurrentContext,
  receiptCommitSha,
  receiptEnvironmentDigest,
  receiptRepository,
  receiptWorkspaceRevision
} from './receipt-applicability.mjs';

export const NEGATIVE_KNOWLEDGE_SCHEMA = 'nyaninja/negative-knowledge/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const INFRA = /timeout|timed_out|unavailable|rate.?limit|econn|network|lease|abort|temporar|econnreset|enotfound|50[234]|browser_session|session.?lost|container.?not/i;
const SHA256 = /^[a-f0-9]{64}$/;
const BROWSER_TOOLS = new Set(['browser_snapshot', 'browser_read', 'browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_upload']);
const WORKSPACE_MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);

function receiptEnvironment(entry) {
  const output = entry?.output && typeof entry.output === 'object' && !Array.isArray(entry.output) ? entry.output : {};
  if (entry?.name === 'computer_observe') {
    if (SHA256.test(output.capabilitySnapshot?.environmentDigest ?? '')) return { environmentDigest: output.capabilitySnapshot.environmentDigest };
    if (SHA256.test(output.digest ?? '')) return { environmentDigest: output.digest };
    if (SHA256.test(output.imageIdentity ?? '')) return { environmentDigest: output.imageIdentity };
  }
  if (BROWSER_TOOLS.has(entry?.name)) {
    const digest = output.observation?.digest ?? output.worldState?.digest ?? output.observationDigest ?? output.digest;
    const sessionGeneration = Number.isSafeInteger(output.sessionGeneration) ? output.sessionGeneration : 0;
    if (SHA256.test(digest ?? '') || sessionGeneration > 0) {
      return {
        browserDigest: sha256(canonicalJson({
          digest: SHA256.test(digest ?? '') ? digest : null,
          sessionGeneration,
          tabId: typeof output.tabId === 'string' ? output.tabId : null
        }))
      };
    }
  }
  return null;
}

/** Latest computer and browser identities visible in journal receipts. */
export function strategyEnvironmentFromReceipts(receipts = []) {
  let environmentDigest = null;
  let browserDigest = null;
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    const found = receiptEnvironment(entry);
    if (found?.environmentDigest) environmentDigest = found.environmentDigest;
    if (found?.browserDigest) browserDigest = found.browserDigest;
  }
  return Object.freeze({ environmentDigest, browserDigest });
}

function failureClass(entry) {
  const text = [entry?.status, entry?.output?.status, entry?.output?.reason, entry?.output?.error]
    .filter(value => typeof value === 'string').join(' ');
  if (entry?.status === 'timed_out' || /timeout|timed_out/i.test(text)) return 'infrastructure';
  if (entry?.status === 'unknown' || entry?.output?.status === 'unknown') {
    if (entry?.output?.effectState === 'unknown' || /SIDE_EFFECT|EFFECT_UNKNOWN/i.test(text)) return 'unknown_side_effect';
    return 'infrastructure';
  }
  if (INFRA.test(text)) return 'infrastructure';
  if (entry?.output?.effectState === 'not_applied' || entry?.output?.recoveryReason === 'EFFECT_NOT_APPLIED') return null;
  if (entry?.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN') return null;
  const classified = classifyExecutionFailure(entry);
  if (classified === 'authorization' || classified === 'unknown_side_effect') return classified;
  if (classified === 'infrastructure' || classified === 'resource_exhaustion') return 'infrastructure';
  // A failed checkout check is diagnostic evidence. The same command must be
  // allowed to run again after a product-source edit, which does not change
  // the Studio workspace revision.
  const checkCwd = entry?.input?.cwd ?? entry?.output?.session?.cwd ?? null;
  if (entry?.name === 'terminal_exec' && isProductSourceCheckCwd(checkCwd) &&
      (workspaceCheck(entry.input) || invokesTestRunner(entry.input?.command))) {
    return null;
  }
  if (classifyToolOutcome(entry) === 'failure') return 'strategy';
  return null;
}

function applicability(entry, context) {
  return sha256(canonicalJson({
    tool: entry.name,
    input: entry.input ?? null,
    workspaceRevision: context.workspaceRevision ?? null,
    repository: context.repository ?? null,
    commitSha: context.commitSha ?? null,
    environmentDigest: context.environmentDigest ?? null,
    browserDigest: context.browserDigest ?? null
  }));
}

export function projectNegativeKnowledge({ receipts = [], workspaceRevision = null, repository = null, commitSha = null, environmentDigest = null, browserDigest = null } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const records = [];
  const history = [];
  let seenEnvironmentDigest = null;
  let seenBrowserDigest = null;
  for (const entry of rows) {
    const found = receiptEnvironment(entry);
    if (found?.environmentDigest) seenEnvironmentDigest = found.environmentDigest;
    if (found?.browserDigest) seenBrowserDigest = found.browserDigest;
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string') continue;
    history.push(Object.freeze({
      receiptId: typeof entry.id === 'string' ? entry.id : null,
      tool: entry.name,
      status: entry.status ?? null,
      workspaceRevision: receiptWorkspaceRevision(entry),
      environmentDigest: receiptEnvironmentDigest(entry) ?? seenEnvironmentDigest
    }));
    const klass = failureClass(entry);
    if (!klass) continue;
    const recordedRevision = receiptWorkspaceRevision(entry);
    const recordedRepository = receiptRepository(entry);
    const recordedCommit = receiptCommitSha(entry);
    const recordedEnvironment = receiptEnvironmentDigest(entry) ?? seenEnvironmentDigest;
    const recordedBrowser = seenBrowserDigest;
    const identityComplete = workspaceRevision == null || recordedRevision != null;
    records.push(Object.freeze({
      tool: entry.name,
      receiptId: typeof entry.id === 'string' ? entry.id : null,
      failureClass: klass,
      disproven: klass === 'strategy' || klass === 'authorization',
      identityComplete,
      currentEvidence: identityComplete && receiptAppliesToCurrentContext(entry, {
        workspaceRevision, repository, commitSha, environmentDigest: null
      }),
      applicabilityDigest: applicability(entry, {
        workspaceRevision: recordedRevision,
        repository: recordedRepository,
        commitSha: recordedCommit,
        environmentDigest: recordedEnvironment,
        browserDigest: recordedBrowser
      }),
      workspaceRevision: recordedRevision,
      repository: recordedRepository,
      commitSha: recordedCommit,
      environmentDigest: recordedEnvironment,
      browserDigest: recordedBrowser,
      runId: typeof entry.runId === 'string' && entry.runId ? entry.runId : null
    }));
  }
  const body = {
    schema: NEGATIVE_KNOWLEDGE_SCHEMA,
    records: records.slice(-40),
    history: history.slice(-40),
    disprovenCount: records.filter(record => record.disproven).length,
    infrastructureCount: records.filter(record => record.failureClass === 'infrastructure').length
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

function requiredIdentitiesFor(record, context) {
  const require = [];
  if (record.workspaceRevision != null || context.workspaceRevision != null) require.push('workspaceRevision');
  if (record.repository || context.repository) require.push('repository');
  if (record.commitSha || context.commitSha) require.push('commitSha');
  if (record.environmentDigest || context.environmentDigest) require.push('environmentDigest');
  return require;
}

function interveningMutationState(receipts, receiptId) {
  if (!Array.isArray(receipts) || typeof receiptId !== 'string' || !receiptId) return 'unknown';
  const index = receipts.findIndex(row => row?.id === receiptId);
  if (index < 0) return 'unknown';
  let sawUnknown = false;
  for (const entry of receipts.slice(index + 1)) {
    if (entry?.kind !== 'tool' || !WORKSPACE_MUTATION_TOOLS.has(entry.name)) continue;
    if (entry.status === 'ok') return 'changed';
    if (entry.status === 'unknown') sawUnknown = true;
  }
  return sawUnknown ? 'unknown' : 'same';
}

/**
 * Shared absence of workspaceRevision is not sameness.
 * Unversioned reuse is allowed only when the same run is bound and the journal
 * records no intervening mutation. Otherwise the comparison stays unknown.
 */
function proveUnversionedSameness(record, context) {
  const recordedRun = typeof record.runId === 'string' && record.runId ? record.runId : null;
  const currentRun = typeof context.runId === 'string' && context.runId ? context.runId : null;
  if (recordedRun == null || currentRun == null) return 'unknown';
  if (recordedRun !== currentRun) return 'changed';
  return interveningMutationState(context.receipts, record.receiptId);
}

export function strategyApplicability(knowledge, { tool, workspaceRevision = null, repository = null, commitSha = null, environmentDigest = null, browserDigest = null, input = null, runId = null, receipts = null } = {}) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA || typeof tool !== 'string') {
    return Object.freeze({ state: 'unknown', blocked: false });
  }
  const context = { workspaceRevision, repository, commitSha, environmentDigest, browserDigest, runId, receipts };
  let sawUnknown = false;
  for (const record of knowledge.records) {
    if (record.disproven !== true || record.tool !== tool) continue;
    const expected = sha256(canonicalJson({
      tool,
      input,
      workspaceRevision: record.workspaceRevision ?? null,
      repository: record.repository ?? null,
      commitSha: record.commitSha ?? null,
      environmentDigest: record.environmentDigest ?? null,
      browserDigest: record.browserDigest ?? null
    }));
    if (record.applicabilityDigest !== expected) continue;
    const compared = compareEvidenceIdentity({
      workspaceRevision: record.workspaceRevision,
      repository: record.repository,
      commitSha: record.commitSha,
      environmentDigest: record.environmentDigest
    }, context, { require: requiredIdentitiesFor(record, context) });
    if (record.browserDigest || browserDigest) {
      if (record.browserDigest == null || browserDigest == null) {
        sawUnknown = true;
        continue;
      }
      if (record.browserDigest !== browserDigest) {
        return Object.freeze({ state: 'changed', blocked: false, receiptId: record.receiptId });
      }
    }
    if (compared.state === 'changed') {
      return Object.freeze({ state: 'changed', blocked: false, receiptId: record.receiptId });
    }
    if (compared.state === 'unknown') {
      sawUnknown = true;
      continue;
    }
    if (record.workspaceRevision == null && context.workspaceRevision == null) {
      const unversioned = proveUnversionedSameness(record, context);
      if (unversioned === 'same') {
        return Object.freeze({ state: 'same', blocked: true, receiptId: record.receiptId });
      }
      if (unversioned === 'changed') {
        return Object.freeze({ state: 'changed', blocked: false, receiptId: record.receiptId });
      }
      sawUnknown = true;
      continue;
    }
    if (compared.state === 'same') {
      return Object.freeze({ state: 'same', blocked: true, receiptId: record.receiptId });
    }
    sawUnknown = true;
  }
  return Object.freeze({ state: sawUnknown ? 'unknown' : 'changed', blocked: false });
}

export function strategyBlockedByNegativeKnowledge(knowledge, context = {}) {
  return strategyApplicability(knowledge, context).state === 'same';
}

export function formatNegativeKnowledge(knowledge) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA) return null;
  if (!knowledge.records.length) return 'NEGATIVE KNOWLEDGE: none recorded for the current journal window.';
  return 'NEGATIVE KNOWLEDGE (journal-derived; not permission): ' +
    knowledge.disprovenCount + ' disproven strateg' + (knowledge.disprovenCount === 1 ? 'y' : 'ies') +
    ', ' + knowledge.infrastructureCount + ' infrastructure failure' + (knowledge.infrastructureCount === 1 ? '' : 's') +
    '. Do not repeat a disproven strategy while its applicability conditions are unchanged. Infrastructure failure is not a disproof. A changed revision or environment reopens the strategy. Receipts without original identity are not current evidence. Shared absence of a workspace revision is unknown unless the same run is bound and no intervening mutation is recorded.';
}
