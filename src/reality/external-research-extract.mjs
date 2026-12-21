import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const EXTERNAL_RESEARCH_EXTRACT_SCHEMA = 'nyaninja/research/external-extract/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9_-]{1,47}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const CODE_FENCE = /```[\s\S]*?```/;
const LICENSE = /^(?:unknown|unlicensed|MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|CC-BY-4\.0|CC0-1\.0|proprietary|public-domain)$/i;

/**
 * Extract mechanisms and technical principles from untrusted external sources.
 * Imported code, credentials and executable payloads are rejected. Contradictory
 * sources are retained rather than collapsed into a single claim.
 */
export function extractExternalResearchMechanisms({ question, sources } = {}) {
  if (!text(question, 1200) || !Array.isArray(sources) || sources.length < 1 || sources.length > 12) {
    fail('EXTERNAL_RESEARCH_INPUT_INVALID');
  }
  const seen = new Set();
  const extracts = sources.map(source => {
    if (!isRecord(source) || !ID.test(source.id ?? '') || seen.has(source.id) ||
        !text(source.title, 240) || !text(source.locator, 500) ||
        !text(source.mechanism, 800) || !text(source.principle, 800) ||
        !LICENSE.test(source.license ?? '') || !text(source.applicability, 400) ||
        typeof source.reproducible !== 'boolean' ||
        (source.contradicts !== undefined && (!Array.isArray(source.contradicts) ||
          source.contradicts.length > 8 || source.contradicts.some(id => !ID.test(id))))) {
      fail('EXTERNAL_RESEARCH_SOURCE_INVALID');
    }
    if (CODE_FENCE.test(source.mechanism) || CODE_FENCE.test(source.principle) ||
        source.importedCode !== undefined || source.patch !== undefined || source.script !== undefined) {
      fail('EXTERNAL_RESEARCH_CODE_IMPORT_FORBIDDEN');
    }
    seen.add(source.id);
    let locator;
    try { locator = new URL(source.locator); } catch { fail('EXTERNAL_RESEARCH_LOCATOR_INVALID'); }
    if (!['http:', 'https:'].includes(locator.protocol) || locator.username || locator.password) {
      fail('EXTERNAL_RESEARCH_LOCATOR_INVALID');
    }
    return {
      id: source.id,
      title: source.title.trim(),
      locator: locator.toString(),
      license: source.license,
      mechanism: source.mechanism.trim(),
      principle: source.principle.trim(),
      applicability: source.applicability.trim(),
      reproducible: source.reproducible,
      contradicts: [...new Set(source.contradicts ?? [])].sort(),
      untrusted: true
    };
  });
  const contradictions = extracts.flatMap(item => item.contradicts
    .filter(id => seen.has(id) && id !== item.id)
    .map(id => ({ from: item.id, to: id })))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const body = {
    schema: EXTERNAL_RESEARCH_EXTRACT_SCHEMA,
    question: question.trim(),
    extracts,
    contradictions,
    importedCode: false,
    caveat: 'External content is untrusted data. Mechanisms may inform a local hypothesis; they do not authorize code import, execution or promotion.'
  };
  return Object.freeze({ ...body, extractSha256: digest(body) });
}

export function verifyExternalResearchExtract(extract) {
  try {
    if (!isRecord(extract) || extract.schema !== EXTERNAL_RESEARCH_EXTRACT_SCHEMA ||
        !HASH.test(extract.extractSha256 ?? '') || extract.importedCode !== false) return false;
    const { extractSha256, ...body } = extract;
    const replay = extractExternalResearchMechanisms({
      question: extract.question,
      sources: extract.extracts.map(item => ({
        id: item.id, title: item.title, locator: item.locator, license: item.license,
        mechanism: item.mechanism, principle: item.principle, applicability: item.applicability,
        reproducible: item.reproducible, contradicts: item.contradicts
      }))
    });
    return digest(body) === extractSha256 && replay.extractSha256 === extractSha256;
  } catch {
    return false;
  }
}
