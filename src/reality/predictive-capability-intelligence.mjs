import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { classifyExecutionBlocker } from '../core/execution-recovery.mjs';

export const PREDICTIVE_CAPABILITY_SCHEMA = 'nyaninja/predictive-capability/v1';
const HASH = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const text = (value, max = 120) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function failureCode(entry) {
  const output = entry?.output;
  if (typeof output === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output)) return output;
  if (isRecord(output)) {
    for (const key of ['error', 'reason', 'code', 'diagnostic', 'errorCode']) {
      if (typeof output[key] === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output[key])) return output[key];
    }
  }
  return entry?.status === 'failed' || entry?.status === 'blocked' ? 'TOOL_EXECUTION_FAILED' : null;
}

function knownFailures(receipts) {
  const rows = [];
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool' || !['failed', 'blocked', 'unknown'].includes(entry.status)) continue;
    const code = failureCode(entry);
    if (!code) continue;
    rows.push({
      toolName: text(entry.name, 64),
      subject: text(entry.subject ?? entry.input?.repository ?? entry.input?.query, 160),
      code,
      status: entry.status,
      receiptId: text(entry.id, 160)
    });
  }
  return rows.slice(-24);
}

function diagnoseState(receipts) {
  const diagnose = [...(Array.isArray(receipts) ? receipts : [])].reverse()
    .find(entry => entry?.kind === 'tool' && entry.name === 'github_diagnose_source' && entry.status === 'ok');
  if (!diagnose || !isRecord(diagnose.output)) return null;
  return {
    visibility: text(diagnose.output.visibility, 24),
    connection: text(diagnose.output.connection, 24),
    publicError: text(diagnose.output.publicError, 80),
    publicRead: diagnose.output.publicRead === true,
    privateRead: diagnose.output.privateRead === true,
    commitSha: text(diagnose.output.commitSha, 64)
  };
}

/**
 * Predict likely capability blockers from journal receipts and cheap connection
 * state. This never grants authority, retries a tool, or treats a prediction as
 * an observed failure.
 */
export function predictCapabilityBlockers({
  receipts = [],
  availableTools = [],
  connection = null,
  remainingUsd = null
} = {}) {
  if (!Array.isArray(receipts) || receipts.length > 4000) fail('PREDICTIVE_CAPABILITY_RECEIPTS_INVALID');
  const tools = [...new Set((Array.isArray(availableTools) ? availableTools : [])
    .filter(name => typeof name === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(name)))].slice(0, 64);
  const failures = knownFailures(receipts);
  const diagnose = diagnoseState(receipts);
  const connectionState = text(connection, 24) ?? diagnose?.connection ?? 'unknown';
  const rateLimited = failures.find(item => item.code === 'GITHUB_RATE_LIMITED') ??
    (diagnose?.publicError === 'GITHUB_RATE_LIMITED' ? { toolName: 'github_diagnose_source', code: 'GITHUB_RATE_LIMITED' } : null);
  const missingConnection = connectionState === 'missing' ||
    failures.some(item => item.code === 'GITHUB_CONNECTION_NOT_FOUND');
  const authorizedIdentity = connectionState === 'connected' || diagnose?.privateRead === true;
  const successfulPublicRead = receipts.some(entry =>
    entry?.kind === 'tool' && entry.status === 'ok' &&
    entry.name === 'github_inspect_public_source' &&
    (entry.output?.commitSha || entry.output?.verified === true));

  const blockers = [];
  if (rateLimited) {
    blockers.push({
      id: 'github-rate-limit',
      code: 'GITHUB_RATE_LIMITED',
      likelihood: authorizedIdentity ? 0.35 : 0.9,
      consequence: 0.85,
      cheapestDiagnostic: authorizedIdentity ? 'github_inspect_public_source' : 'wait_or_authorized_identity',
      alternative: authorizedIdentity && tools.includes('github_inspect_public_source')
        ? 'github_inspect_public_source'
        : tools.includes('product_source_checkout') && authorizedIdentity ? 'product_source_checkout' : null,
      repeatForbidden: true
    });
  }
  if (missingConnection) {
    blockers.push({
      id: 'github-connection-missing',
      code: 'GITHUB_CONNECTION_NOT_FOUND',
      likelihood: 0.95,
      consequence: 0.4,
      cheapestDiagnostic: 'github_connection_check',
      alternative: tools.includes('github_inspect_public_source') ? 'github_inspect_public_source' : null,
      repeatForbidden: true,
      publicReadUnaffected: true
    });
  }

  let nextAction = 'observe';
  let cheapestDiagnostic = tools.includes('github_diagnose_source') && !diagnose
    ? 'github_diagnose_source' : null;
  if (rateLimited && !authorizedIdentity && !successfulPublicRead) {
    nextAction = 'report_known_blocker';
    cheapestDiagnostic = 'none_until_backoff_or_authorized_identity';
  } else if (rateLimited && authorizedIdentity) {
    nextAction = 'use_authorized_identity';
    cheapestDiagnostic = 'github_inspect_public_source';
  } else if (!diagnose && cheapestDiagnostic) {
    nextAction = 'diagnose';
  } else if (missingConnection && diagnose?.publicRead) {
    nextAction = 'inspect_public_source';
    cheapestDiagnostic = 'github_inspect_public_source';
  }

  const avoidedRepeats = failures.filter(item =>
    ['GITHUB_RATE_LIMITED', 'GITHUB_CONNECTION_NOT_FOUND'].includes(item.code)).length;
  const body = {
    schema: PREDICTIVE_CAPABILITY_SCHEMA,
    connection: connectionState,
    diagnose,
    knownFailures: failures,
    blockers,
    nextAction,
    cheapestDiagnostic,
    avoidedRepeats,
    remainingUsd: Number.isFinite(remainingUsd) ? remainingUsd : null,
    authorizedIdentity,
    caveat: 'Predicted blockers are calibrated from receipts and cheap connection state. They are not permission, not a retry, and not proof that a later call will fail.'
  };
  return Object.freeze({ ...body, predictionSha256: digest(body) });
}

export function verifyPredictiveCapability(prediction) {
  try {
    if (!isRecord(prediction) || prediction.schema !== PREDICTIVE_CAPABILITY_SCHEMA ||
        !HASH.test(prediction.predictionSha256 ?? '')) return false;
    const { predictionSha256, ...body } = prediction;
    return digest(body) === predictionSha256;
  } catch {
    return false;
  }
}

export function classifyKnownFailure(entry) {
  const code = failureCode(entry);
  if (!code) return null;
  return classifyExecutionBlocker({
    code, toolName: entry?.name ?? null, outcomeStatus: entry?.status ?? null, toolRisk: 'read'
  });
}
