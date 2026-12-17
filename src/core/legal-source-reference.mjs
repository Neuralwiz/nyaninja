import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const TYPES = new Set([
  'statute', 'regulation', 'agency_rule', 'case_law', 'preparatory_work',
  'authority_guidance', 'eu_law', 'contract_term', 'case_evidence', 'other'
]);
const BINDING_LEVELS = new Set([
  'binding', 'precedential', 'interpretive', 'informational', 'private_evidence', 'unknown'
]);
const DIGEST = /^[a-f0-9]{64}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boundedText = (value, max = 500) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const validHttpsUrl = value => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !!parsed.hostname && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
};
const isoInstant = value => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));

/**
 * Create a compact, immutable provenance record for a legal or case source.
 * This stores citation metadata and a digest, not sensitive source contents.
 * It deliberately does not decide whether a source is legally controlling.
 */
export function createLegalSourceReference(input) {
  if (!isRecord(input) || input.schema !== 'nyaninja/legal-source/v1' ||
      !TYPES.has(input.sourceType) || !BINDING_LEVELS.has(input.bindingLevel) ||
      !boundedText(input.title, 500) || !boundedText(input.issuingBody, 300) ||
      !boundedText(input.documentId, 200) || !boundedText(input.citation, 500) ||
      !boundedText(input.jurisdiction, 40) || !boundedText(input.version, 120) ||
      typeof input.uri !== 'string' || input.uri.length > 2048 ||
      !/^https:\/\//i.test(input.uri) || !DIGEST.test(input.contentDigest || '') ||
      !isoInstant(input.retrievedAt) ||
      (input.publishedAt != null && !isoDate(input.publishedAt)) ||
      (input.effectiveFrom != null && !isoDate(input.effectiveFrom)) ||
      (input.effectiveTo != null && !isoDate(input.effectiveTo)) ||
      (input.effectiveFrom && input.effectiveTo && input.effectiveTo < input.effectiveFrom) ||
      (input.locator != null && !boundedText(input.locator, 300))) {
    fail('LEGAL_SOURCE_REFERENCE_INVALID');
  }

  const record = {
    schema: input.schema,
    sourceType: input.sourceType,
    bindingLevel: input.bindingLevel,
    title: input.title.trim(),
    issuingBody: input.issuingBody.trim(),
    documentId: input.documentId.trim(),
    citation: input.citation.trim(),
    jurisdiction: input.jurisdiction.trim().toUpperCase(),
    version: input.version.trim(),
    uri: input.uri,
    locator: input.locator?.trim() || null,
    publishedAt: input.publishedAt || null,
    effectiveFrom: input.effectiveFrom || null,
    effectiveTo: input.effectiveTo || null,
    retrievedAt: input.retrievedAt,
    contentDigest: input.contentDigest
  };
  const canonical = canonicalJson(record);
  const referenceDigest = createHash('sha256').update(canonical).digest('hex');
  return Object.freeze({ ...record, referenceDigest });
}
