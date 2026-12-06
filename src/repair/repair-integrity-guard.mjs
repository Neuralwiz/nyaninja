import { createHash } from 'node:crypto';

export const REPAIR_INTEGRITY_GUARD_SCHEMA = 'nyaninja/repair-integrity-guard/v1';
const TEST_PATH = /(?:^|\/)(?:test|tests|__tests__)(?:\/)|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const ASSERTION = /\b(?:assert\.(?:ok|equal|strictEqual|deepEqual|throws|rejects|match)|expect\s*\()/g;
const MAX_FILES = 12;
const MAX_DIFF_LINES = 400;
const lines = value => String(value ?? '').split(/\r?\n/).filter(Boolean);
const assertionStrength = value => [...String(value ?? '').matchAll(/\bassert\.(ok|equal|strictEqual|deepEqual|throws|rejects|match)\b|\bexpect\s*\(/g)]
  .reduce((sum, match) => sum + ({ ok: 1, equal: 3, strictEqual: 4, deepEqual: 4, throws: 3, rejects: 3, match: 3 }[match[1]] ?? 2), 0);

/** Conservative static review before sandbox execution; not a substitute for tests. */
export function inspectRepairPatchIntegrity(edits = []) {
  if (!Array.isArray(edits)) throw new Error('REPAIR_INTEGRITY_EDITS_INVALID');
  const findings = [], paths = new Set();
  let addedLines = 0, removedLines = 0, removedAssertions = 0, addedAssertions = 0;
  let removedAssertionStrength = 0, addedAssertionStrength = 0;
  for (const edit of edits) {
    const path = typeof edit?.path === 'string' ? edit.path.replace(/\\/g, '/') : '';
    if (!path) { findings.push({ code: 'PATCH_PATH_MISSING', path: null }); continue; }
    paths.add(path);
    const removed = lines(edit.find), added = lines(edit.replace), addedText = added.join('\n');
    removedLines += removed.length; addedLines += added.length;
    if (TEST_PATH.test(path)) {
      removedAssertions += (removed.join('\n').match(ASSERTION) ?? []).length;
      addedAssertions += (addedText.match(ASSERTION) ?? []).length;
      removedAssertionStrength += assertionStrength(removed.join('\n'));
      addedAssertionStrength += assertionStrength(addedText);
      if (/\b(?:test|it|describe)\.skip\s*\(/i.test(addedText)) findings.push({ code: 'TEST_SKIPPED_IN_PATCH', path });
    }
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(addedText)) findings.push({ code: 'EMPTY_CATCH_SWALLOWS_ERROR', path });
    if (/\bprocess\.exit\s*\(\s*0\s*\)/.test(addedText)) findings.push({ code: 'FORCED_ZERO_EXIT', path });
    if (/@(?:ts-ignore|ts-nocheck)\b|eslint-disable/i.test(addedText)) findings.push({ code: 'STATIC_CHECK_SUPPRESSED', path });
  }
  if (paths.size > MAX_FILES) findings.push({ code: 'MAX_FILES_EXCEEDED', count: paths.size, limit: MAX_FILES });
  const totalLines = addedLines + removedLines;
  if (totalLines > MAX_DIFF_LINES) findings.push({ code: 'MAX_DIFF_LINES_EXCEEDED', count: totalLines, limit: MAX_DIFF_LINES });
  if (removedAssertionStrength > addedAssertionStrength) findings.push({ code: 'TEST_ASSERTIONS_WEAKENED', removedAssertions, addedAssertions, removedAssertionStrength, addedAssertionStrength });
  const body = {
    schema: REPAIR_INTEGRITY_GUARD_SCHEMA,
    status: findings.length ? 'rejected' : 'passed',
    passed: findings.length === 0,
    findings,
    stats: { filesChanged: paths.size, addedLines, removedLines, totalLines, removedAssertions, addedAssertions, removedAssertionStrength, addedAssertionStrength }
  };
  return Object.freeze({ ...body, guardDigest: createHash('sha256').update(JSON.stringify(body)).digest('hex') });
}
