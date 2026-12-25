/**
 * Bind observed tool outcomes to capability, argument fingerprint, revision,
 * repository and environment. A failed argument or transient environment error
 * does not disprove the tool. This module writes no memory store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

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
  if (ARGUMENT_FAILURE.test(text) || entry?.output?.reason === 'TOOL_ARGUMENTS_INVALID') return 'argument';
  if (TOOL_FAILURE.test(text)) return 'tool';
  if (entry?.status === 'unknown' || entry?.status === 'timed_out' || ENVIRONMENT_FAILURE.test(text)) return 'environment';
  if (outcome === 'blocked' && ARGUMENT_FAILURE.test(text)) return 'argument';
  if (outcome === 'failure' || outcome === 'partial' || outcome === 'blocked') return 'strategy';
  return outcome === 'unknown' ? 'environment' : null;
}

function receiptRevision(entry) {
  if (Number.isSafeInteger(entry?.workspaceRevision)) return entry.workspaceRevision;
  if (Number.isSafeInteger(entry?.output?.workspaceRevision)) return entry.output.workspaceRevision;
  if (Number.isSafeInteger(entry?.input?.workspaceRevision)) return entry.input.workspaceRevision;
  return null;
}

export function projectCapabilityExperience({
  receipts = [],
  workspaceRevision = null,
  repository = null,
  sourceCommitSha = null
} = {}) {
  const toolFailures = new Map();
  const argumentFailures = new Map();
  const environmentFailures = new Map();
  const verifiedSuccess = new Set();
  const records = [];
  for (const row of Array.isArray(receipts) ? receipts : []) {
    if (row?.kind !== 'tool' || typeof row.name !== 'string') continue;
    const observed = receiptRevision(row);
    if (observed != null && workspaceRevision != null && observed !== workspaceRevision) continue;
    const fingerprint = argumentFingerprint(row.input ?? null);
    const failureClass = classifyCapabilityFailure(row);
    const outcome = classifyToolOutcome(row);
    const record = Object.freeze({
      tool: row.name,
      argumentFingerprint: fingerprint,
      workspaceRevision: observed,
      repository: typeof repository === 'string' ? repository : null,
      sourceCommitSha: typeof sourceCommitSha === 'string' ? sourceCommitSha : null,
      outcome,
      failureClass,
      verifiedExperience: row.verifiedExperience === true
    });
    records.push(record);
    if (outcome === 'success') {
      toolFailures.delete(row.name);
      argumentFailures.delete(row.name + ':' + fingerprint);
      if (row.verifiedExperience === true) verifiedSuccess.add(row.name);
      continue;
    }
    if (failureClass === 'argument') {
      argumentFailures.set(row.name + ':' + fingerprint, (argumentFailures.get(row.name + ':' + fingerprint) ?? 0) + 1);
      continue;
    }
    if (failureClass === 'environment') {
      environmentFailures.set(row.name, (environmentFailures.get(row.name) ?? 0) + 1);
      continue;
    }
    if (failureClass === 'tool' || failureClass === 'strategy') {
      toolFailures.set(row.name, (toolFailures.get(row.name) ?? 0) + 1);
      verifiedSuccess.delete(row.name);
    }
  }
  return Object.freeze({
    schema: CAPABILITY_EXPERIENCE_SCHEMA,
    toolFailures,
    argumentFailures,
    environmentFailures,
    verifiedSuccess,
    records: Object.freeze(records.slice(-48))
  });
}
