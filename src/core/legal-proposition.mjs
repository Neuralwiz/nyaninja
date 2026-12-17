import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const fail = () => { throw new Error('LEGAL_PROPOSITION_INVALID'); };
const text = (value, max = 1000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const list = (value, max = 30) => Array.isArray(value) && value.length <= max &&
  value.every(item => text(item, 1000));
const uniqueDigests = value => Array.isArray(value) && value.length > 0 &&
  value.length <= 30 && value.every(item => typeof item === 'string' && DIGEST.test(item)) &&
  new Set(value).size === value.length;

/**
 * A traceable legal proposition, not a legal conclusion or advice.
 * Every proposition must identify its supporting sources and case facts.
 */
export function createLegalProposition(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      input.schema !== 'nyaninja/legal-proposition/v1' ||
      !text(input.proposition, 2000) ||
      !['right', 'duty', 'eligibility', 'procedure', 'remedy', 'risk', 'other'].includes(input.kind) ||
      !uniqueDigests(input.sourceReferenceDigests) ||
      !list(input.supportingFactIds) || input.supportingFactIds.length === 0 ||
      !list(input.applicabilityConditions) ||
      !list(input.exceptions) ||
      !list(input.counterarguments) ||
      !['low', 'medium', 'high', 'unassessed'].includes(input.confidence) ||
      !list(input.unknowns) ||
      !['supported', 'conditional', 'contested', 'unresolved'].includes(input.status) ||
      !text(input.jurisdiction, 40) ||
      (input.validForDate != null && !isoDate(input.validForDate))) {
    fail();
  }

  const record = {
    schema: input.schema,
    kind: input.kind,
    proposition: input.proposition.trim(),
    jurisdiction: input.jurisdiction.trim().toUpperCase(),
    validForDate: input.validForDate || null,
    sourceReferenceDigests: [...input.sourceReferenceDigests].sort(),
    supportingFactIds: [...input.supportingFactIds].map(value => value.trim()).sort(),
    applicabilityConditions: input.applicabilityConditions.map(value => value.trim()),
    exceptions: input.exceptions.map(value => value.trim()),
    counterarguments: input.counterarguments.map(value => value.trim()),
    confidence: input.confidence,
    unknowns: input.unknowns.map(value => value.trim()),
    status: input.status
  };
  const propositionDigest = createHash('sha256').update(canonicalJson(record)).digest('hex');
  return Object.freeze({ ...record, propositionDigest });
}
