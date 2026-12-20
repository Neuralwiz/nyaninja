import { createHash } from 'node:crypto';
import { canonicalJson } from '../../core/journal.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

/**
 * Recall only independently verified browser strategies from the existing journal.
 * Unverified notes, model prose and mismatched evidence never become reusable strategy.
 */
export function recallVerifiedBrowserStrategy(entries, { signature } = {}) {
  if (!Array.isArray(entries) || typeof signature !== 'string' || !signature.trim()) {
    return { status: 'not_run', reason: 'STRATEGY_QUERY_INVALID', strategy: null };
  }
  const wanted = signature.trim().slice(0, 160);
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    const record = entry?.input?.strategy ?? entry?.strategy ?? null;
    if (entry?.kind !== 'browser_strategy' && entry?.name !== 'browser.strategy_verified') continue;
    if (record?.signature !== wanted) continue;
    if (record?.status !== 'verified') continue;
    if (typeof record.evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(record.evidenceDigest)) continue;
    if (record.digest && record.digest !== digest({ schema: record.schema, signature: record.signature, steps: record.steps, evidenceDigest: record.evidenceDigest, status: record.status })) {
      continue;
    }
    return { status: 'ok', reason: null, strategy: record, receiptId: entry.id ?? null };
  }
  return { status: 'not_run', reason: 'NO_VERIFIED_STRATEGY', strategy: null };
}

export function verifiedBrowserStrategyRecord({ signature, steps, evidenceDigest }) {
  if (typeof signature !== 'string' || !signature.trim() || !Array.isArray(steps) || !steps.length) {
    throw new Error('BROWSER_STRATEGY_INVALID');
  }
  if (typeof evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(evidenceDigest)) {
    throw new Error('BROWSER_STRATEGY_EVIDENCE_REQUIRED');
  }
  const record = {
    schema: 'nyaninja/browser-strategy/v1',
    signature: signature.trim().slice(0, 160),
    steps: steps.slice(0, 12).map(step => String(step).slice(0, 200)),
    evidenceDigest,
    status: 'verified'
  };
  return { ...record, digest: digest(record) };
}
