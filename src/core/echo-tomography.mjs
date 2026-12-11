import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const HASH = /^[a-f0-9]{64}$/;
const MAX_RUNS = 120;
const MAX_EVENTS = 600;
const MAX_CONTEXT_BYTES = 4096;
const MAX_MOTIFS = 5000;

function fail(code) { throw new Error(code); }
function digest(value) { return createHash('sha256').update(canonicalJson(value)).digest('hex'); }
function validateSnapshot(snapshot) {
  if (snapshot?.schema !== 'nyaninja/mission-dna/v1' || snapshot.chainIntegrity !== 'verified' ||
      !Array.isArray(snapshot.events) || snapshot.events.length > MAX_EVENTS ||
      typeof snapshot.dnaDigest !== 'string' || !HASH.test(snapshot.dnaDigest)) {
    fail('ECHO_TOMOGRAPHY_SNAPSHOT_INVALID');
  }
  const { dnaDigest, ...body } = snapshot;
  if (digest(body) !== dnaDigest) fail('ECHO_TOMOGRAPHY_DNA_DIGEST_MISMATCH');
  for (const event of snapshot.events) {
    if (!HASH.test(event.receiptHash ?? '') || typeof event.runId !== 'string' ||
        !Number.isSafeInteger(event.seq) || typeof event.name !== 'string' ||
        typeof event.kind !== 'string' || typeof event.status !== 'string') {
      fail('ECHO_TOMOGRAPHY_EVENT_INVALID');
    }
  }
}
function token(event) {
  return [event.kind, event.name, event.status].join('::').slice(0, 240);
}
function combinations(tokens, maxN) {
  const found = new Set();
  for (let n = 1; n <= maxN; n += 1) {
    for (let i = 0; i + n <= tokens.length; i += 1) {
      found.add(tokens.slice(i, i + n).join(' → ').slice(0, 720));
    }
  }
  return found;
}
function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  let result = 0;
  for (let i = 1; i <= Math.min(k, n - k); i += 1) {
    result += Math.log(n - Math.min(k, n - k) + i) - Math.log(i);
  }
  return result;
}
function hypergeometric(a, row1, col1, total) {
  return Math.exp(logChoose(col1, a) + logChoose(total - col1, row1 - a) - logChoose(total, row1));
}
function fisherExactTwoSided(a, b, c, d) {
  const row1 = a + b, col1 = a + c, total = a + b + c + d;
  const min = Math.max(0, row1 - (total - col1));
  const max = Math.min(row1, col1);
  const observed = hypergeometric(a, row1, col1, total);
  let p = 0;
  for (let x = min; x <= max; x += 1) {
    const probability = hypergeometric(x, row1, col1, total);
    if (probability <= observed + 1e-12) p += probability;
  }
  return Math.min(1, p);
}
function wilson(successes, total, z = 1.959963984540054) {
  if (!total) return Object.freeze({ lower: null, upper: null });
  const p = successes / total;
  const denominator = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / denominator;
  const margin = z * Math.sqrt((p * (1 - p) / total) + (z * z / (4 * total * total))) / denominator;
  return Object.freeze({ lower: Number(Math.max(0, center - margin).toFixed(6)), upper: Number(Math.min(1, center + margin).toFixed(6)) });
}
function validateContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) fail('ECHO_TOMOGRAPHY_CONTEXT_REQUIRED');
  const encoded = canonicalJson(context);
  if (new TextEncoder().encode(encoded).byteLength > MAX_CONTEXT_BYTES) fail('ECHO_TOMOGRAPHY_CONTEXT_TOO_LARGE');
  return digest(context);
}

/**
 * Compare pre-anchor event motifs across explicitly supplied failed/control cohorts.
 * Cohort labels are caller assertions, not independently verified mission outcomes.
 * This module discovers temporal associations only; it cannot establish causation.
 */
export function analyzeEchoTomography({ runs, context, maxN = 3, window = 24, minSupport = 2 } = {}) {
  if (!Array.isArray(runs) || runs.length < 4 || runs.length > MAX_RUNS) fail('ECHO_TOMOGRAPHY_RUN_COUNT_INVALID');
  if (!Number.isSafeInteger(maxN) || maxN < 1 || maxN > 3 ||
      !Number.isSafeInteger(window) || window < 2 || window > 80 ||
      !Number.isSafeInteger(minSupport) || minSupport < 2 || minSupport > 20) {
    fail('ECHO_TOMOGRAPHY_POLICY_INVALID');
  }
  const contextDigest = validateContext(context);
  const seenDigests = new Set();
  const seenRunIds = new Set();
  const prepared = runs.map(run => {
    validateSnapshot(run?.snapshot);
    if (!['failed', 'control'].includes(run?.cohort)) fail('ECHO_TOMOGRAPHY_COHORT_INVALID');
    if (typeof run.anchorReceiptHash !== 'string' || !HASH.test(run.anchorReceiptHash)) fail('ECHO_TOMOGRAPHY_ANCHOR_INVALID');
    const anchorIndex = run.snapshot.events.findIndex(event => event.receiptHash === run.anchorReceiptHash);
    if (anchorIndex < 0) fail('ECHO_TOMOGRAPHY_ANCHOR_NOT_FOUND');
    if (seenDigests.has(run.snapshot.dnaDigest)) fail('ECHO_TOMOGRAPHY_DUPLICATE_SNAPSHOT');
    seenDigests.add(run.snapshot.dnaDigest);
    const runIds = new Set(run.snapshot.events.map(event => event.runId));
    if (runIds.size !== 1) fail('ECHO_TOMOGRAPHY_SNAPSHOT_RUN_SCOPE_INVALID');
    const sourceRunId = [...runIds][0];
    if (seenRunIds.has(sourceRunId)) fail('ECHO_TOMOGRAPHY_DUPLICATE_RUN');
    seenRunIds.add(sourceRunId);
    const anchor = run.snapshot.events[anchorIndex];
    const sameRun = run.snapshot.events.slice(0, anchorIndex)
      .filter(event => event.runId === anchor.runId)
      .slice(-window);
    return Object.freeze({
      cohort: run.cohort,
      missionId: run.snapshot.missionId,
      runId: sourceRunId,
      dnaDigest: run.snapshot.dnaDigest,
      anchorReceiptHash: run.anchorReceiptHash,
      anchor: Object.freeze({ kind: anchor.kind, name: anchor.name }),
      tokens: Object.freeze(sameRun.map(token)),
      motifSet: combinations(sameRun.map(token), maxN)
    });
  });
  const anchorKeys = new Set(prepared.map(run => canonicalJson({ kind: run.anchor.kind, name: run.anchor.name })));
  if (anchorKeys.size !== 1) fail('ECHO_TOMOGRAPHY_ANCHOR_CONTEXT_MISMATCH');
  const failed = prepared.filter(run => run.cohort === 'failed');
  const controls = prepared.filter(run => run.cohort === 'control');
  if (failed.length < 2 || controls.length < 2) fail('ECHO_TOMOGRAPHY_COHORT_SIZE_INVALID');
  const allMotifs = new Set(prepared.flatMap(run => [...run.motifSet]));
  if (allMotifs.size > MAX_MOTIFS) fail('ECHO_TOMOGRAPHY_MOTIF_BUDGET_EXCEEDED');
  const results = [];
  for (const motif of allMotifs) {
    const a = failed.filter(run => run.motifSet.has(motif)).length;
    const b = failed.length - a;
    const c = controls.filter(run => run.motifSet.has(motif)).length;
    const d = controls.length - c;
    const failedRate = a / failed.length;
    const controlRate = c / controls.length;
    const pValue = fisherExactTwoSided(a, b, c, d);
    // Keep the working record mutable until the BH pass attaches its q-value.
    // The public projection is frozen only after all statistical fields exist.
    results.push({
      motif,
      ngramLength: motif.split(' → ').length,
      failedSupport: a,
      failedTotal: failed.length,
      failedRate: Number(failedRate.toFixed(6)),
      failedRate95CI: wilson(a, failed.length),
      controlSupport: c,
      controlTotal: controls.length,
      controlRate: Number(controlRate.toFixed(6)),
      controlRate95CI: wilson(c, controls.length),
      riskDifference: Number((failedRate - controlRate).toFixed(6)),
      fisherExactTwoSidedP: Number(pValue.toFixed(8)),
      enrichedInFailed: failedRate > controlRate
    });
  }
  // Benjamini-Hochberg correction across every observed motif tested above.
  const byPValue = results.slice().sort((left, right) => left.fisherExactTwoSidedP - right.fisherExactTwoSidedP);
  let runningQ = 1;
  for (let index = byPValue.length - 1; index >= 0; index -= 1) {
    const adjusted = Math.min(1, byPValue[index].fisherExactTwoSidedP * byPValue.length / (index + 1));
    runningQ = Math.min(runningQ, adjusted);
    byPValue[index].fdrQValue = Number(runningQ.toFixed(8));
  }
  results.sort((left, right) =>
    right.riskDifference - left.riskDifference ||
    left.fisherExactTwoSidedP - right.fisherExactTwoSidedP ||
    right.failedSupport - left.failedSupport ||
    left.motif.localeCompare(right.motif)
  );
  return Object.freeze({
    schema: 'nyaninja/echo-tomography/v1',
    method: 'pre_anchor_ngram_presence_with_fisher_exact',
    contextDigest,
    anchor: prepared[0].anchor,
    cohortCounts: Object.freeze({ failed: failed.length, control: controls.length }),
    cohortEvidence: Object.freeze(prepared.map(run => Object.freeze({
      cohort: run.cohort, missionId: run.missionId, runId: run.runId,
      dnaDigest: run.dnaDigest, anchorReceiptHash: run.anchorReceiptHash
    }))),
    windowEvents: window,
    maxNgramLength: maxN,
    motifs: Object.freeze(results.filter(item => item.failedSupport >= minSupport).slice(0, 200)
      .map(item => Object.freeze(item))),
    cohortLabelSemantics: 'caller_asserted_not_independently_verified',
    confidenceSemantics: 'wilson_95_percent_intervals_for_descriptive_support_rates',
    pValueSemantics: 'exploratory_two_sided_fisher_exact_no_causal_claim',
    multipleTestingCorrection: 'benjamini_hochberg_fdr_over_all_observed_motifs',
    causalConclusion: 'not_asserted',
    outcomeConclusion: 'not_asserted',
    repairAuthority: 'none',
    resonanceMemoryAdmission: 'not_authorized'
  });
}
