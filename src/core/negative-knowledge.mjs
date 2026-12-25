/**
 * Negative knowledge projected from the existing journal.
 * Records stay bound to applicability conditions. Infrastructure failures are
 * not treated as disproven strategies. This module writes no memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { classifyExecutionFailure } from './preview-failure-scope.mjs';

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
  if (entry?.status === 'unknown' || entry?.output?.status === 'unknown' || entry?.status === 'timed_out') return 'infrastructure';
  if (INFRA.test(text)) return 'infrastructure';
  if (entry?.output?.effectState === 'not_applied' || entry?.output?.recoveryReason === 'EFFECT_NOT_APPLIED') return null;
  if (entry?.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN') return null;
  const classified = classifyExecutionFailure(entry);
  if (classified === 'authorization' || classified === 'unknown_side_effect') return classified;
  if (classified === 'infrastructure' || classified === 'resource_exhaustion') return 'infrastructure';
  if (classifyToolOutcome(entry) === 'failure') return 'strategy';
  return null;
}

function receiptRevision(entry, fallback) {
  if (Number.isSafeInteger(entry?.output?.workspaceRevision)) return entry.output.workspaceRevision;
  if (Number.isSafeInteger(entry?.input?.workspaceRevision)) return entry.input.workspaceRevision;
  return Number.isSafeInteger(fallback) ? fallback : null;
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
  const context = { workspaceRevision, repository, commitSha, environmentDigest, browserDigest };
  const records = [];
  for (const [index, entry] of rows.entries()) {
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string') continue;
    const klass = failureClass(entry);
    if (!klass) continue;
    const recordedRevision = receiptRevision(entry, workspaceRevision);
    const recordedEnvironment = strategyEnvironmentFromReceipts(rows.slice(0, index + 1));
    records.push(Object.freeze({
      tool: entry.name,
      receiptId: typeof entry.id === 'string' ? entry.id : null,
      failureClass: klass,
      disproven: klass === 'strategy' || klass === 'authorization' || klass === 'unknown_side_effect',
      applicabilityDigest: applicability(entry, {
        ...context,
        workspaceRevision: recordedRevision,
        environmentDigest: recordedEnvironment.environmentDigest ?? environmentDigest,
        browserDigest: recordedEnvironment.browserDigest ?? browserDigest
      }),
      workspaceRevision: recordedRevision,
      environmentDigest: recordedEnvironment.environmentDigest ?? environmentDigest ?? null,
      browserDigest: recordedEnvironment.browserDigest ?? browserDigest ?? null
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
  const digest = sha256(canonicalJson({
    tool, input, workspaceRevision, repository, commitSha, environmentDigest, browserDigest
  }));
  return knowledge.records.some(record => record.disproven === true && record.tool === tool && record.applicabilityDigest === digest);
}

export function formatNegativeKnowledge(knowledge) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA) return null;
  if (!knowledge.records.length) return 'NEGATIVE KNOWLEDGE: none recorded for the current journal window.';
  return 'NEGATIVE KNOWLEDGE (journal-derived; not permission): ' +
    knowledge.disprovenCount + ' disproven strateg' + (knowledge.disprovenCount === 1 ? 'y' : 'ies') +
    ', ' + knowledge.infrastructureCount + ' infrastructure failure' + (knowledge.infrastructureCount === 1 ? '' : 's') +
    '. Do not repeat a disproven strategy while its applicability conditions are unchanged. Infrastructure failure is not a disproof. A changed revision or environment reopens the strategy.';
}
