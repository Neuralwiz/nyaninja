const DATE = /^\d{4}-\d{2}-\d{2}$/;
const fail = () => { throw new Error('LEGAL_TEMPORAL_RESOLUTION_INVALID'); };
const validDate = value => typeof value === 'string' && DATE.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const DIGEST = /^[a-f0-9]{64}$/;

/**
 * Resolve metadata candidates for one exact legal instrument and date.
 * This is a temporal filter, not an opinion on legal hierarchy, scope or interpretation.
 * effectiveTo is treated as inclusive; callers must preserve the source's own date semantics.
 */
export function resolveLegalSourceVersion(input) {
  if (!isRecord(input) || !validDate(input.asOfDate) ||
      typeof input.documentId !== 'string' || !input.documentId.trim() ||
      typeof input.jurisdiction !== 'string' || !input.jurisdiction.trim() ||
      !Array.isArray(input.references) || input.references.length > 500) fail();

  const candidates = input.references.filter(ref => isRecord(ref) &&
    ref.documentId === input.documentId.trim() &&
    ref.jurisdiction === input.jurisdiction.trim().toUpperCase());

  if (candidates.some(ref => !DIGEST.test(ref.referenceDigest || '') ||
      !['statute', 'regulation', 'agency_rule', 'eu_law'].includes(ref.sourceType) ||
      (ref.effectiveFrom != null && !validDate(ref.effectiveFrom)) ||
      (ref.effectiveTo != null && !validDate(ref.effectiveTo)) ||
      (ref.effectiveFrom && ref.effectiveTo && ref.effectiveTo < ref.effectiveFrom))) fail();

  const base = {
    documentId: input.documentId.trim(),
    jurisdiction: input.jurisdiction.trim().toUpperCase(),
    asOfDate: input.asOfDate,
    candidateReferenceDigests: candidates.map(ref => ref.referenceDigest).sort()
  };

  if (candidates.length === 0) {
    return Object.freeze({ ...base, status: 'unresolved', reason: 'no_matching_source' });
  }

  if (candidates.some(ref => !ref.effectiveFrom)) {
    return Object.freeze({ ...base, status: 'unresolved', reason: 'incomplete_effective_dates' });
  }

  const applicable = candidates.filter(ref =>
    ref.effectiveFrom <= input.asOfDate &&
    (ref.effectiveTo == null || input.asOfDate <= ref.effectiveTo));

  if (applicable.length === 0) {
    return Object.freeze({ ...base, status: 'not_in_force', reason: 'no_version_covers_date' });
  }
  if (applicable.length > 1) {
    return Object.freeze({ ...base, status: 'ambiguous', reason: 'overlapping_versions' });
  }

  return Object.freeze({
    ...base,
    status: 'resolved',
    selectedReferenceDigest: applicable[0].referenceDigest,
    reason: 'exactly_one_version_covers_date'
  });
}
