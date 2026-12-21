import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const EVIDENCE_LAYERS_SCHEMA = 'nyaninja/evidence-layers/v1';
const HASH = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'after', 'before', 'into',
  'was', 'were', 'are', 'not', 'but', 'its', 'has', 'have', 'had', 'did', 'does',
  'a', 'an', 'of', 'to', 'in', 'on', 'or', 'as', 'by', 'at', 'is', 'be'
]);

function tokens(value) {
  return String(value ?? '').toLowerCase().split(/[^a-z0-9/_.:-]+/u)
    .map(item => item.trim())
    .filter(item => item.length > 2 && !STOP.has(item));
}

function distinctiveAtoms(value) {
  const text = String(value ?? '');
  const atoms = new Set();
  for (const match of text.matchAll(/\b[A-Z][A-Z0-9_]{3,}\b/g)) atoms.add(match[0]);
  for (const match of text.matchAll(/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]{1,120}/g)) atoms.add(match[0]);
  for (const match of text.matchAll(/\b[a-z][a-z0-9]+(?:_[a-z0-9]+)+\b/g)) atoms.add(match[0]);
  return atoms;
}

function receiptText(receipt) {
  if (!isRecord(receipt)) return '';
  const output = isRecord(receipt.output) ? receipt.output : {};
  const input = isRecord(receipt.input) ? receipt.input : {};
  return [
    receipt.name, receipt.status, receipt.kind, receipt.subject,
    output.error, output.reason, output.code, output.diagnostic, output.errorCode,
    output.path, output.query, output.repository,
    input.path, input.query, input.repository, input.prefix
  ].filter(item => typeof item === 'string' && item.trim()).join(' ');
}

/**
 * Keep journal integrity, provenance, semantic support, causal evidence and
 * generalization as separate fields. A matching receipt never upgrades a later
 * layer by itself.
 */
export function classifyEvidenceLayers({
  journalIntegrity = 'unknown',
  citationsMatched = false,
  claim = '',
  receipts = [],
  causalAdmission = null,
  generalizationHoldout = null
} = {}) {
  if (!['valid', 'invalid', 'unknown'].includes(journalIntegrity)) fail('EVIDENCE_JOURNAL_INTEGRITY_INVALID');
  const matched = Array.isArray(receipts) ? receipts.filter(isRecord) : [];
  const provenance = citationsMatched === true && matched.length > 0 ? 'matched' : 'missing';
  const claimAtoms = distinctiveAtoms(claim);
  const receiptAtoms = new Set(matched.flatMap(item => [...distinctiveAtoms(receiptText(item))]));
  const receiptTokens = new Set(matched.flatMap(item => tokens(receiptText(item))));
  const claimTokens = tokens(claim);
  const unsupportedAtoms = [...claimAtoms].filter(atom =>
    ![...receiptAtoms].some(candidate => candidate === atom || candidate.includes(atom) || atom.includes(candidate)));
  const overlap = claimTokens.filter(token => receiptTokens.has(token) ||
    [...receiptTokens].some(candidate => candidate.includes(token) || token.includes(candidate)));
  let semanticSupport = 'not_evaluated';
  if (provenance !== 'matched') semanticSupport = 'unsupported';
  else if (unsupportedAtoms.length) semanticSupport = 'unsupported';
  else if (claimAtoms.size > 0 && unsupportedAtoms.length === 0) semanticSupport = 'supported';
  else if (overlap.length >= 2) semanticSupport = 'supported';
  else semanticSupport = 'unsupported';

  const causalEvidence = causalAdmission?.status === 'admitted' &&
    causalAdmission?.lesson?.claim === 'causal_under_declared_conditions'
    ? 'admitted_under_declared_conditions' : 'not_established';
  const generalization = generalizationHoldout?.status === 'passed' &&
    generalizationHoldout?.independent === true
    ? 'holdout_supported' : 'not_established';

  const body = {
    schema: EVIDENCE_LAYERS_SCHEMA,
    journalIntegrity,
    provenance,
    semanticSupport,
    causalEvidence,
    generalization,
    claimStatus: semanticSupport === 'supported' ? 'semantically_supported_hypothesis' : 'hypothesis',
    authority: 'none',
    workMethod: false,
    caveat: 'Journal integrity proves the chain. Provenance proves citation identity. Semantic support is still not causal evidence or generalization.'
  };
  return Object.freeze({ ...body, layersSha256: digest(body) });
}

export function verifyEvidenceLayers(layers) {
  try {
    if (!isRecord(layers) || layers.schema !== EVIDENCE_LAYERS_SCHEMA || !HASH.test(layers.layersSha256 ?? '')) {
      return false;
    }
    const { layersSha256, ...body } = layers;
    return digest(body) === layersSha256;
  } catch {
    return false;
  }
}
