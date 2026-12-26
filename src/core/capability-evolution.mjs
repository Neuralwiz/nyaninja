/**
 * Detect recurring expensive workflows and compare candidate versions.
 * Promotion requires independent verification. Prior versions stay recoverable.
 */
import { digestValue } from './capability-identity.mjs';

export function detectReusableSequences(journalEntries = [], { minCount = 2 } = {}) {
  const names = (Array.isArray(journalEntries) ? journalEntries : [])
    .filter(entry => entry?.kind === 'tool' && typeof entry.name === 'string' && entry.status === 'ok')
    .map(entry => entry.name);
  const counts = new Map();
  for (let index = 0; index < names.length - 1; index += 1) {
    const key = names[index] + '>' + names[index + 1];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= minCount)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([sequence, count]) => Object.freeze({ sequence, count, candidate: 'composition' }));
}

export function compareCapabilityVersions({ baseline, candidate } = {}) {
  const metrics = ['correctness', 'generalization', 'runtimeMs', 'modelCalls', 'toolCalls', 'settledCost', 'failureRate', 'resourceUsage'];
  const deltas = {};
  for (const metric of metrics) {
    const left = Number(baseline?.[metric]);
    const right = Number(candidate?.[metric]);
    deltas[metric] = Number.isFinite(left) && Number.isFinite(right) ? right - left : null;
  }
  const requiredHolds = candidate?.correctness === true && candidate?.generalization === true &&
    candidate?.independentVerification === true;
  const improved = requiredHolds && (
    (deltas.runtimeMs != null && deltas.runtimeMs < 0) ||
    (deltas.toolCalls != null && deltas.toolCalls < 0) ||
    (deltas.settledCost != null && deltas.settledCost < 0) ||
    (deltas.failureRate != null && deltas.failureRate < 0)
  );
  return Object.freeze({
    schema: 'nyaninja/capability-version-comparison/v1',
    baselineIdentity: baseline?.identity ?? null,
    candidateIdentity: candidate?.identity ?? null,
    deltas,
    requiredBehaviorPreserved: requiredHolds,
    promote: requiredHolds && improved,
    rollbackPreserved: true,
    comparisonDigest: digestValue({ baseline: baseline?.identity ?? null, candidate: candidate?.identity ?? null, deltas })
  });
}
