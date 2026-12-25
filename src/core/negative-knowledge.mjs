/**
 * Negative knowledge projected from the existing journal.
 * Records stay bound to applicability conditions. Infrastructure failures are
 * not treated as disproven strategies. This module writes no memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const NEGATIVE_KNOWLEDGE_SCHEMA = 'nyaninja/negative-knowledge/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const INFRA = /timeout|timed_out|unavailable|rate.?limit|econn|network|lease|abort/i;

function failureClass(entry) {
  const text = [entry?.status, entry?.output?.status, entry?.output?.reason, entry?.output?.error]
    .filter(value => typeof value === 'string').join(' ');
  if (entry?.status === 'unknown' || entry?.output?.status === 'unknown' || entry?.status === 'timed_out') return 'infrastructure';
  if (INFRA.test(text)) return 'infrastructure';
  if (entry?.output?.effectState === 'not_applied' || entry?.output?.recoveryReason === 'EFFECT_NOT_APPLIED') return null;
  if (entry?.output?.reason === 'NEGATIVE_STRATEGY_DISPROVEN') return null;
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
    environmentDigest: context.environmentDigest ?? null
  }));
}

export function projectNegativeKnowledge({ receipts = [], workspaceRevision = null, repository = null, commitSha = null, environmentDigest = null } = {}) {
  const context = { workspaceRevision, repository, commitSha, environmentDigest };
  const records = [];
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string') continue;
    const klass = failureClass(entry);
    if (!klass) continue;
    const recordedRevision = receiptRevision(entry, workspaceRevision);
    records.push(Object.freeze({
      tool: entry.name,
      receiptId: typeof entry.id === 'string' ? entry.id : null,
      failureClass: klass,
      disproven: klass === 'strategy',
      applicabilityDigest: applicability(entry, { ...context, workspaceRevision: recordedRevision }),
      workspaceRevision: recordedRevision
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

export function strategyBlockedByNegativeKnowledge(knowledge, { tool, workspaceRevision = null, repository = null, commitSha = null, environmentDigest = null, input = null } = {}) {
  if (!knowledge || knowledge.schema !== NEGATIVE_KNOWLEDGE_SCHEMA || typeof tool !== 'string') return false;
  const digest = sha256(canonicalJson({
    tool, input, workspaceRevision, repository, commitSha, environmentDigest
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
