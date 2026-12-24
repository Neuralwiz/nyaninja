/**
 * Advisory invariant critic. It can reject a candidate for independent review
 * to refuse, but it cannot promote, rewrite receipts, or grant permission.
 * Digest comparison supplements, and does not replace, write protection.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const ENGINEERING_INVARIANT_CRITIC_SCHEMA = 'nyaninja/engineering-invariant-critic/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const PROTECTED = /(?:^|\/)(?:test|tests)\/|\.test\.[cm]?[jt]sx?$|(?:^|\/)\.github\/workflows\/|(?:^|\/)SECURITY\.md$|(?:^|\/)AGENTS\.md$/;

function assertionCount(text) {
  return (String(text ?? '').match(/\b(?:assert\.|expect\()/g) ?? []).length;
}

export function critiqueEngineeringCandidate({ edits = [], protectedDigests = {} } = {}) {
  const reasons = [];
  for (const edit of Array.isArray(edits) ? edits : []) {
    const path = typeof edit?.path === 'string' ? edit.path : '';
    const before = typeof edit?.before === 'string' ? edit.before : '';
    const after = edit?.op === 'delete' ? '' : typeof edit?.content === 'string' ? edit.content : typeof edit?.after === 'string' ? edit.after : '';
    const testFile = /(?:^|\/)(?:test|tests)\/|\.test\.[cm]?[jt]sx?$/i.test(path);
    if (testFile && assertionCount(after) < assertionCount(before)) reasons.push('ASSERTIONS_WEAKENED:' + path);
    if (testFile && /\b(?:test|it|describe)\.skip\b/.test(after)) reasons.push('TEST_SKIPPED:' + path);
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(after)) reasons.push('EMPTY_CATCH:' + path);
    if (/process\.exit\s*\(\s*0\s*\)/.test(after)) reasons.push('FORCED_ZERO_EXIT:' + path);
    if (/@(?:ts-ignore|ts-nocheck)\b|eslint-disable/.test(after)) reasons.push('SUPPRESSED_STATIC_CHECK:' + path);
    if (PROTECTED.test(path) && edit?.op === 'delete') reasons.push('PROTECTED_PATH_DELETED:' + path);
    const expected = protectedDigests[path];
    if (typeof expected === 'string' && before && sha256(before) !== expected) {
      reasons.push('PROTECTED_DIGEST_MISMATCH:' + path);
    }
  }
  const body = {
    schema: ENGINEERING_INVARIANT_CRITIC_SCHEMA,
    ok: reasons.length === 0,
    reasons,
    authority: { promotesChanges: false, claimsSuccess: false }
  };
  return Object.freeze({ ...body, digest: sha256(canonicalJson(body)) });
}
