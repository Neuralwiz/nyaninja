/**
 * Bind observed tool outcomes to capability, argument fingerprint, revision,
 * repository and environment. A failed argument or transient environment error
 * does not disprove the tool. Unrelated success does not erase relevant failure
 * knowledge. This module writes no memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { currentJournalActions } from './cognitive-attention.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { classifyExecutionFailure } from './preview-failure-scope.mjs';
import {
  receiptAppliesToCurrentContext,
  receiptArgumentFingerprint,
  receiptCommitSha,
  receiptRepository,
  receiptWorkspaceRevision
} from './receipt-applicability.mjs';

export const CAPABILITY_EXPERIENCE_SCHEMA = 'nyaninja/capability-experience/v1';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const ARGUMENT_FAILURE = /TOOL_ARGUMENTS_INVALID|ARGUMENTS_MUST_BE_OBJECT|TYPE_MISMATCH|REQUIRED_PROPERTY_MISSING|ADDITIONAL_PROPERTY_NOT_ALLOWED|SCHEMA_INVALID|PATTERN_MISMATCH|ENUM_MISMATCH|STRING_TOO_|NUMBER_TOO_|ARRAY_TOO_|OBJECT_TOO_/i;
const ENVIRONMENT_FAILURE = /timeout|timed_out|unavailable|rate.?limit|econn|network|lease|abort|temporar|econnreset|enotfound|50[234]|browser_session|session.?lost|container.?not|TOOL_TIMEOUT|REVISION_TIMEOUT/i;
const TOOL_FAILURE = /TOOL_NOT_REGISTERED|TOOL_RUNTIME_UNAVAILABLE|CAPABILITY_NOT_ENABLED_FOR_RUN|SOURCE_INSPECT_TOOL_DENIED/i;

function receiptText(entry) {
  return [
    entry?.status,
    entry?.output?.status,
    entry?.output?.reason,
    entry?.output?.error,
    entry?.output?.failureCode,
    entry?.output?.violation?.code
  ].filter(value => typeof value === 'string').join(' ');
}

export function argumentFingerprint(input) {
  if (input == null) return sha256('null');
  try {
    return sha256(canonicalJson(input));
  } catch {
    return sha256(String(input));
  }
}

export function classifyCapabilityFailure(entry) {
  if (!entry || entry.kind !== 'tool') return null;
  const outcome = classifyToolOutcome(entry);
  if (outcome === 'success') return null;
  const text = receiptText(entry);
  if (entry?.status === 'timed_out' || ENVIRONMENT_FAILURE.test(text) || /timeout|timed_out/i.test(text)) return 'infrastructure';
  const classified = classifyExecutionFailure(entry);
  if (classified === 'authorization') return 'authorization';
  if (entry?.output?.effectState === 'unknown' || /SIDE_EFFECT|EFFECT_UNKNOWN/i.test(text)) return 'unknown_side_effect';
  if (ARGUMENT_FAILURE.test(text) || entry?.output?.reason === 'TOOL_ARGUMENTS_INVALID') return 'argument';
  if (TOOL_FAILURE.test(text)) return 'capability';
  if (entry?.status === 'unknown') return 'infrastructure';
  if (outcome === 'blocked' && ARGUMENT_FAILURE.test(text)) return 'argument';
  if (outcome === 'failure' || outcome === 'partial' || outcome === 'blocked') return 'strategy';
  return outcome === 'unknown' ? 'infrastructure' : null;
}

function increment(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function aggregateToolFailures(strategyFailures, capabilityFailures, authorizationFailures, unknownSideEffects) {
  const toolFailures = new Map();
  for (const source of [strategyFailures, capabilityFailures, authorizationFailures, unknownSideEffects]) {
    for (const [key, count] of source) {
      const tool = key.split(':')[0];
      toolFailures.set(tool, (toolFailures.get(tool) ?? 0) + count);
    }
  }
  return toolFailures;
}

export function projectCapabilityExperience({
  receipts = [],
  workspaceRevision = null,
  repository = null,
  sourceCommitSha = null
} = {}) {
  const argumentFailures = new Map();
  const environmentFailures = new Map();
  const strategyFailures = new Map();
  const capabilityFailures = new Map();
  const authorizationFailures = new Map();
  const unknownSideEffects = new Map();
  const verifiedSuccess = new Set();
  const records = [];
  const rows = Array.isArray(receipts) ? receipts : [];
  // The canonical action projection closes only the exact durable operation
  // with a provider-backed recovery receipt. Never use a later unrelated
  // success or matching arguments as evidence of reconciliation.
  const pendingEffects = new Set(currentJournalActions(rows).filter(item => item.pendingEffect).map(item => item.entry));
  for (const row of rows) {
    if (row?.kind !== 'tool' || typeof row.name !== 'string') continue;
    const observed = receiptWorkspaceRevision(row);
    const applies = receiptAppliesToCurrentContext(row, {
      workspaceRevision,
      repository,
      commitSha: sourceCommitSha
    });
    if (!applies) continue;
    const fingerprint = receiptArgumentFingerprint(row) ?? argumentFingerprint(row.input ?? null);
    const failureClass = classifyCapabilityFailure(row);
    const outcome = classifyToolOutcome(row);
    const record = Object.freeze({
      tool: row.name,
      argumentFingerprint: fingerprint,
      workspaceRevision: observed,
      repository: receiptRepository(row),
      sourceCommitSha: receiptCommitSha(row),
      outcome,
      failureClass,
      verifiedExperience: row.verifiedExperience === true,
      capabilities: Array.isArray(row.capabilities) ? row.capabilities.filter(value => typeof value === 'string') : [],
      identityComplete: observed != null || workspaceRevision == null
    });
    records.push(record);
    const key = row.name + ':' + fingerprint;
    if (outcome === 'success') {
      argumentFailures.delete(key);
      strategyFailures.delete(key);
      capabilityFailures.delete(key);
      if (row.verifiedExperience === true) verifiedSuccess.add(row.name);
      continue;
    }
    if (failureClass === 'argument') {
      increment(argumentFailures, key);
      continue;
    }
    if (failureClass === 'infrastructure') {
      increment(environmentFailures, row.name);
      continue;
    }
    if (failureClass === 'authorization') {
      increment(authorizationFailures, key);
      continue;
    }
    if (failureClass === 'unknown_side_effect') {
      const boundOperation = ['unknown', 'in_progress'].includes(row.status) &&
        row.output?.effectRisk !== 'read' &&
        typeof row.id === 'string' && /^[a-f0-9]{64}$/.test(row.hash ?? '') &&
        /^[a-f0-9]{64}$/.test(row.contractDigest ?? '') &&
        typeof row.output?.idempotencyKey === 'string' && row.output.idempotencyKey.length > 0;
      // Preserve the historical record but do not keep an already reconciled
      // effect in the active failure projection. Incomplete identities stay blocked.
      if (!boundOperation || pendingEffects.has(row)) increment(unknownSideEffects, key);
      continue;
    }
    if (failureClass === 'capability') {
      increment(capabilityFailures, key);
      verifiedSuccess.delete(row.name);
      continue;
    }
    if (failureClass === 'strategy') {
      increment(strategyFailures, key);
    }
  }
  const toolFailures = aggregateToolFailures(
    strategyFailures, capabilityFailures, authorizationFailures, unknownSideEffects
  );
  const capabilityExperience = new Map();
  for (const record of records) {
    const capability = Array.isArray(record.capabilities) && record.capabilities[0]
      ? record.capabilities[0]
      : record.tool;
    const current = capabilityExperience.get(capability) ?? {
      capability, verifiedSuccess: false, strategyFailures: 0, successes: 0
    };
    if (record.outcome === 'success') current.successes += 1;
    if (record.verifiedExperience === true && record.outcome === 'success') current.verifiedSuccess = true;
    if (record.failureClass === 'strategy') current.strategyFailures += 1;
    capabilityExperience.set(capability, current);
  }
  return Object.freeze({
    schema: CAPABILITY_EXPERIENCE_SCHEMA,
    toolFailures,
    argumentFailures,
    environmentFailures,
    strategyFailures,
    capabilityFailures,
    authorizationFailures,
    unknownSideEffects,
    verifiedSuccess,
    capabilityExperience,
    records: Object.freeze(records.slice(-48))
  });
}
