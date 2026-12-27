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
  receiptAppliesToCurrentContext,
  receiptCommitSha,
  receiptRepository,
  receiptWorkspaceRevision
} from './receipt-applicability.mjs';

export const NEGATIVE_KNOWLEDGE_SCHEMA = 'nyaninja/negative-knowledge/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const INFRA = /timeout|timed_out|unavailable|rate.?limit|econn|network|lease|abort|temporar|econnreset|enotfound|50[234]|browser_session|session.?lost|container.?not/i;
const SHA256 = /^[a-f0-9]{64}$/;
const BROWSER_TOOLS = new Set(['browser_snapshot', 'browser_read', 'browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_upload']);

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
  let seenEnvironmentDigest = null;
  let seenBrowserDigest = null;
  for (const entry of rows) {
    const found = receiptEnvironment(entry);
    if (found?.environmentDigest) seenEnvironmentDigest = found.environmentDigest;
    if (found?.browserDigest) seenBrowserDigest = found.browserDigest;
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string') continue;
    const klass = failureClass(entry);
    if (!klass) continue;
    const recordedRevision = receiptWorkspaceRevision(entry);
    const recordedRepository = receiptRepository(entry);
    const recordedCommit = receiptCommitSha(entry);
    const recordedEnvironment = seenEnvironmentDigest;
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
      browserDigest: recordedBrowser
    }));
  }
  const body = {
    schema: NEGATIVE_KNOWLEDGE_SCHEMA,
    records: records.slice(-40),
    disprovenCount: records.filter(record => record.disproven).length,
    infrastructureCount: records.filter(record => record.failureClass === 'infrastructure').length
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}

export function strategyBlockedByNegativeKnowledge(knowledge, { tool, workspaceRevision = null, repository = null, commitSha = null, environmentDigest = null, browserDigest = null, input = null } = {}) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA || typeof tool !== 'string') return false;
  return knowledge.records.some(record => {
    if (record.disproven !== true || record.identityComplete !== true || record.tool !== tool) return false;
    if ((workspaceRevision ?? null) !== (record.workspaceRevision ?? null) && workspaceRevision != null) return false;
    if (workspaceRevision == null && record.workspaceRevision != null) return false;
    if (record.repository && repository && record.repository !== repository) return false;
    if (record.commitSha && commitSha && record.commitSha !== commitSha) return false;
    if (record.environmentDigest && environmentDigest && record.environmentDigest !== environmentDigest) return false;
    if (record.browserDigest && browserDigest && record.browserDigest !== browserDigest) return false;
    const expected = sha256(canonicalJson({
      tool,
      input,
      workspaceRevision: record.workspaceRevision ?? null,
      repository: record.repository ?? null,
      commitSha: record.commitSha ?? null,
      environmentDigest: record.environmentDigest ?? null,
      browserDigest: record.browserDigest ?? null
    }));
    return record.applicabilityDigest === expected;
  });
}

export function formatNegativeKnowledge(knowledge) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA) return null;
  if (!knowledge.records.length) return 'NEGATIVE KNOWLEDGE: none recorded for the current journal window.';
  return 'NEGATIVE KNOWLEDGE (journal-derived; not permission): ' +
    knowledge.disprovenCount + ' disproven strateg' + (knowledge.disprovenCount === 1 ? 'y' : 'ies') +
    ', ' + knowledge.infrastructureCount + ' infrastructure failure' + (knowledge.infrastructureCount === 1 ? '' : 's') +
    '. Do not repeat a disproven strategy while its applicability conditions are unchanged. Infrastructure failure is not a disproof. A changed revision or environment reopens the strategy. Receipts without original identity are not current evidence.';
}
