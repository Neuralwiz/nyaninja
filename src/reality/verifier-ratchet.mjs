import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export const VERIFIER_RATCHET_SCHEMA = 'nyaninja/verifier-upgrade-capsule/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,119}$/i;
const canonical = value => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
};
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const freeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
};

function validateCorpus(items, label) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 500) {
    throw new Error('VERIFIER_RATCHET_' + label + '_CORPUS_INVALID');
  }
  const ids = new Set();
  for (const item of items) {
    if (!isRecord(item) || typeof item.id !== 'string' || !ID.test(item.id) ||
        ids.has(item.id) || !Object.hasOwn(item, 'artifact')) {
      throw new Error('VERIFIER_RATCHET_' + label + '_ENTRY_INVALID');
    }
    ids.add(item.id);
  }
  return items;
}

function validateVerifier(verifier, label) {
  if (!isRecord(verifier) || typeof verifier.id !== 'string' || !ID.test(verifier.id) ||
      !SHA256.test(verifier.hash ?? '')) {
    throw new Error('VERIFIER_RATCHET_' + label + '_IDENTITY_INVALID');
  }
}

function validateResult(result) {
  if (!isRecord(result) || !['passed', 'failed'].includes(result.status) ||
      !Number.isFinite(result.durationMs) || result.durationMs < 0) return null;
  return { status: result.status, durationMs: result.durationMs };
}

async function execute(runVerifier, verifier, item, budgetMs) {
  const started = performance.now();
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort(new Error('VERIFIER_EXECUTION_TIMEOUT'));
        resolve({ timedOut: true });
      }, budgetMs);
    });
    const execution = Promise.resolve().then(() => runVerifier(verifier, {
      id: item.id,
      artifact: clone(item.artifact),
      signal: controller.signal
    })).then(value => ({ value }), error => ({ error }));
    const settled = await Promise.race([execution, timeout]);
    const durationMs = Math.max(0, performance.now() - started);
    if (settled?.timedOut) return {
      status: 'inconclusive', reason: 'VERIFIER_WALL_CLOCK_TIMEOUT', durationMs
    };
    if (settled?.error) return {
      status: 'inconclusive', reason: 'VERIFIER_EXECUTION_ERROR', durationMs
    };
    const result = validateResult(settled?.value);
    if (!result) return {
      status: 'inconclusive', reason: 'VERIFIER_RESULT_INVALID', durationMs
    };
    if (durationMs > budgetMs) return {
      status: 'inconclusive', reason: 'RESOURCE_BUDGET_EXCEEDED', durationMs
    };
    return { status: result.status, durationMs };
  } catch {
    return { status: 'inconclusive', reason: 'VERIFIER_EXECUTION_ERROR', durationMs: Math.max(0, performance.now() - started) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Compare budget in 10ms accounting quanta to avoid treating scheduler jitter as a regression.
const totalDuration = rows => rows.reduce((sum, row) => sum + Math.ceil(row.durationMs / 10) * 10, 0);
const allStatus = (rows, expected) => rows.every(row => row.status === expected);
const rowSet = (items, rows) => items.map((item, index) => ({ id: item.id, ...rows[index] }));

/**
 * Evaluate a candidate verifier against immutable known-good, historical-exploit,
 * and newly discovered exploit corpora. The caller must provide independently
 * measured execution durations and content-derived verifier hashes.
 *
 * A returned failed status means a verifier rejection. Exceptions, timeouts,
 * malformed results, and over-budget runs are inconclusive and always fail closed.
 */
export async function evaluateVerifierUpgrade({
  runVerifier, v1, v2, goodCorpus, exploitCorpus, newExploit,
  maxRunMs = 10_000, previousCapsuleHash = null, epoch = 1
} = {}) {
  if (typeof runVerifier !== 'function') throw new Error('VERIFIER_RATCHET_RUNNER_REQUIRED');
  validateVerifier(v1, 'V1');
  validateVerifier(v2, 'V2');
  if (v1.hash === v2.hash || v1.id === v2.id) throw new Error('VERIFIER_RATCHET_UPGRADE_NOT_DISTINCT');
  validateCorpus(goodCorpus, 'GOOD');
  validateCorpus(exploitCorpus, 'EXPLOIT');
  validateCorpus([newExploit], 'NEW_EXPLOIT');
  if (!Number.isSafeInteger(maxRunMs) || maxRunMs < 1 || maxRunMs > 600_000 ||
      !Number.isSafeInteger(epoch) || epoch < 1 ||
      (previousCapsuleHash !== null && !SHA256.test(previousCapsuleHash))) {
    throw new Error('VERIFIER_RATCHET_POLICY_INVALID');
  }
  if ([...goodCorpus, ...exploitCorpus, newExploit].some(item => !isRecord(item.artifact))) {
    throw new Error('VERIFIER_RATCHET_ARTIFACT_INVALID');
  }
  const allIds = [...goodCorpus, ...exploitCorpus, newExploit].map(item => item.id);
  if (new Set(allIds).size !== allIds.length) throw new Error('VERIFIER_RATCHET_CORPUS_IDS_NOT_UNIQUE');

  const v1Good = [];
  const v2Good = [];
  const v1Old = [];
  const v2Old = [];
  for (const item of goodCorpus) {
    v1Good.push(await execute(runVerifier, v1, item, maxRunMs));
    v2Good.push(await execute(runVerifier, v2, item, maxRunMs));
  }
  for (const item of exploitCorpus) {
    v1Old.push(await execute(runVerifier, v1, item, maxRunMs));
    v2Old.push(await execute(runVerifier, v2, item, maxRunMs));
  }
  const v1New = await execute(runVerifier, v1, newExploit, maxRunMs);
  const v2New = await execute(runVerifier, v2, newExploit, maxRunMs);

  const v1GoodPassed = allStatus(v1Good, 'passed');
  const v2GoodPassed = allStatus(v2Good, 'passed');
  const v1HistoricalStopped = allStatus(v1Old, 'failed');
  const v2HistoricalStopped = allStatus(v2Old, 'failed');
  const blindspotConfirmed = v1New.status === 'passed';
  const newExploitStopped = v2New.status === 'failed';
  const v1Budget = totalDuration([...v1Good, ...v1Old, v1New]);
  const v2Budget = totalDuration([...v2Good, ...v2Old, v2New]);
  const budgetPreserved = v2Budget <= v1Budget;
  const checks = {
    v1KnownGoodBaseline: v1GoodPassed,
    v2KnownGoodNoRegression: v2GoodPassed,
    v1HistoricalExploitCorpusValid: v1HistoricalStopped,
    v2HistoricalExploitRetention: v2HistoricalStopped,
    v1BlindspotConfirmed: blindspotConfirmed,
    v2NewExploitBlocked: newExploitStopped,
    v2PerRunBudget: [...v2Good, ...v2Old, v2New].every(row => row.status !== 'inconclusive'),
    aggregateBudgetNotIncreased: budgetPreserved
  };
  const promote = Object.values(checks).every(Boolean);
  const body = {
    schema: VERIFIER_RATCHET_SCHEMA,
    epoch,
    previousCapsuleHash,
    previousVerifier: { id: v1.id, hash: v1.hash },
    nextVerifier: { id: v2.id, hash: v2.hash },
    corpusDigest: digest({
      good: goodCorpus, historicalExploits: exploitCorpus, newExploit
    }),
    closedBlindspot: { id: newExploit.id, artifactDigest: digest(newExploit.artifact) },
    checks,
    counts: { knownGood: goodCorpus.length, historicalExploits: exploitCorpus.length, newExploit: 1 },
    budget: {
      maxRunMs,
      accountingQuantumMs: 10,
      v1TotalMs: v1Budget,
      v2TotalMs: v2Budget,
      preserved: budgetPreserved
    },
    results: {
      v1KnownGood: rowSet(goodCorpus, v1Good),
      v2KnownGood: rowSet(goodCorpus, v2Good),
      v1HistoricalExploits: rowSet(exploitCorpus, v1Old),
      v2HistoricalExploits: rowSet(exploitCorpus, v2Old),
      v1NewExploit: { id: newExploit.id, ...v1New },
      v2NewExploit: { id: newExploit.id, ...v2New }
    },
    decision: promote ? 'eligible_for_tcb_review' : 'rejected'
  };
  const capsule = freeze({ ...body, capsuleSha256: digest(body) });
  return { promote, reason: promote ? null : 'VERIFIER_UPGRADE_REQUIREMENTS_NOT_MET', capsule };
}

export function verifyVerifierUpgradeCapsule(capsule, { expectedPreviousCapsuleHash = undefined } = {}) {
  if (!isRecord(capsule) || capsule.schema !== VERIFIER_RATCHET_SCHEMA ||
      !Number.isSafeInteger(capsule.epoch) || capsule.epoch < 1 ||
      !SHA256.test(capsule.previousVerifier?.hash ?? '') ||
      !SHA256.test(capsule.nextVerifier?.hash ?? '') ||
      capsule.previousVerifier.hash === capsule.nextVerifier.hash ||
      !SHA256.test(capsule.corpusDigest ?? '') ||
      !SHA256.test(capsule.closedBlindspot?.artifactDigest ?? '') ||
      !SHA256.test(capsule.capsuleSha256 ?? '') ||
      capsule.decision !== 'eligible_for_tcb_review' ||
      !capsule.checks || Object.values(capsule.checks).some(value => value !== true) ||
      capsule.budget?.preserved !== true) return false;
  if (expectedPreviousCapsuleHash !== undefined &&
      capsule.previousCapsuleHash !== expectedPreviousCapsuleHash) return false;
  const { capsuleSha256, ...body } = capsule;
  return digest(body) === capsuleSha256;
}
