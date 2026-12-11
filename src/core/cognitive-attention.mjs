import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const KINDS = new Set(['blocker', 'safety', 'deadline', 'goal_progress', 'knowledge_gap', 'opportunity']);
const STATUSES = new Set(['active', 'resolved', 'stale']);
const MAX_SIGNALS = 48;
const MAX_EVIDENCE = 8;

function validateSignal(signal, index) {
  const label = String(index);
  if (!isRecord(signal) ||
      typeof signal.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(signal.id) ||
      !KINDS.has(signal.kind) || !STATUSES.has(signal.status ?? 'active')) {
    fail('COGNITIVE_ATTENTION_SIGNAL_INVALID:' + label);
  }
  for (const field of ['severity', 'urgency', 'impact', 'confidence', 'freshness', 'goalRelevance']) {
    const value = signal[field];
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      fail('COGNITIVE_ATTENTION_SCORE_INVALID:' + label + ':' + field);
    }
  }
  if (!Array.isArray(signal.evidence) || signal.evidence.length > MAX_EVIDENCE ||
      signal.evidence.some(item => !isRecord(item) ||
        !['observed', 'inferred', 'synthetic'].includes(item.kind) ||
        typeof item.ref !== 'string' || !item.ref.trim() || item.ref.length > 200 ||
        (item.digest != null && !/^[a-f0-9]{64}$/.test(item.digest)))) {
    fail('COGNITIVE_ATTENTION_EVIDENCE_INVALID:' + label);
  }
  const observedEvidence = signal.evidence.filter(item => item.kind === 'observed');
  const confidence = signal.confidence / 100;
  const score = Math.round(
    signal.severity * 0.22 +
    signal.urgency * 0.20 +
    signal.impact * 0.20 +
    signal.confidence * 0.16 +
    signal.freshness * 0.10 +
    signal.goalRelevance * 0.12
  );
  const interrupt = (signal.kind === 'safety' && signal.severity >= 70 && confidence >= 0.75) ||
    (signal.severity >= 90 && signal.urgency >= 85 && confidence >= 0.85);
  return Object.freeze({
    id: signal.id,
    kind: signal.kind,
    score,
    status: signal.status ?? 'active',
    observedEvidenceCount: observedEvidence.length,
    evidenceCount: signal.evidence.length,
    evidenceDigest: digest(signal.evidence),
    interruptEligible: interrupt && observedEvidence.length > 0,
    reason: interrupt && observedEvidence.length === 0
      ? 'OBSERVED_EVIDENCE_REQUIRED_FOR_INTERRUPT'
      : null
  });
}

/**
 * Deterministic executive attention arbitration. It ranks bounded signals but
 * never executes tools, changes mission state or grants authority.
 * Inferred/synthetic evidence may inform monitoring, never an interrupt.
 */
export function rankCognitiveAttention({ signals, currentFocusId = null, maxFocus = 5 } = {}) {
  if (!Array.isArray(signals) || signals.length > MAX_SIGNALS) fail('COGNITIVE_ATTENTION_SIGNALS_INVALID');
  if (currentFocusId !== null && (typeof currentFocusId !== 'string' || currentFocusId.length > 120)) {
    fail('COGNITIVE_ATTENTION_FOCUS_INVALID');
  }
  if (!Number.isSafeInteger(maxFocus) || maxFocus < 1 || maxFocus > 8) fail('COGNITIVE_ATTENTION_POLICY_INVALID');
  const ids = new Set();
  const validated = signals.map(validateSignal);
  for (const item of validated) {
    if (ids.has(item.id)) fail('COGNITIVE_ATTENTION_SIGNAL_DUPLICATE');
    ids.add(item.id);
  }
  const active = validated.filter(item => item.status === 'active');
  const ranked = active.sort((a, b) =>
    Number(b.interruptEligible) - Number(a.interruptEligible) ||
    b.score - a.score ||
    a.id.localeCompare(b.id)
  );
  const interrupt = ranked.find(item => item.interruptEligible) ?? null;
  const focus = interrupt ?? ranked.find(item => item.id === currentFocusId) ??
    ranked.find(item => item.score >= 45) ?? null;
  const remaining = ranked.filter(item => item.id !== focus?.id);
  if (focus && !interrupt) {
    // When the current focus wins, keep it visibly ahead of unrelated work.
    remaining.sort((a, b) =>
      Number(b.id === currentFocusId) - Number(a.id === currentFocusId) ||
      b.score - a.score || a.id.localeCompare(b.id)
    );
  } else if (focus && interrupt) {
    // A verified interrupt takes focus, but preserve the previous focus as the
    // first follow-up so the executive can resume it after handling the interrupt.
    remaining.sort((a, b) =>
      Number(b.id === currentFocusId) - Number(a.id === currentFocusId) ||
      b.score - a.score || a.id.localeCompare(b.id)
    );
  }
  const selected = remaining.slice(0, Math.max(0, maxFocus - (focus ? 1 : 0)));
  const deferred = remaining.filter(item => !selected.some(chosen => chosen.id === item.id))
    .map(item => ({ id: item.id, score: item.score, kind: item.kind }));
  return Object.freeze({
    schema: 'nyaninja/cognitive-attention/v1',
    status: interrupt ? 'interrupt_required' : focus ? 'focus_selected' : 'no_active_signal',
    signalCount: active.length,
    focus: focus ? Object.freeze({ id: focus.id, kind: focus.kind, score: focus.score }) : null,
    ranked: Object.freeze([...(focus ? [focus] : []), ...selected].slice(0, maxFocus)
      .map(item => Object.freeze({ id: item.id, kind: item.kind, score: item.score,
        interruptEligible: item.interruptEligible, reason: item.reason }))),
    deferred: Object.freeze(deferred),
    policy: Object.freeze({
      maxFocus,
      currentFocusRetained: Boolean(focus && focus.id === currentFocusId && !interrupt),
      interruptRequiresObservedEvidence: true,
      modelMayOverridePolicy: false,
      actionTaken: false
    })
  });
}

/**
 * Derive attention signals from the latest journal receipt for each exact
 * action signature. A later successful receipt closes an earlier failure;
 * an unknown/not_run receipt remains a knowledge gap, not a success.
 */
export function deriveAttentionSignalsFromJournal(entries, { limit = 48 } = {}) {
  if (!Array.isArray(entries) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SIGNALS) {
    fail('COGNITIVE_ATTENTION_JOURNAL_INPUT_INVALID');
  }
  const latest = new Map();
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.kind !== 'string' || typeof entry.status !== 'string' ||
        typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.hash)) continue;
    const signature = digest({ kind: entry.kind, name: entry.name, input: entry.input ?? null });
    latest.set(signature, { entry, index });
  }
  const rows = [...latest.values()].sort((a, b) => b.index - a.index);
  const candidates = rows.filter(({ entry }) => ['blocked', 'failed', 'unknown', 'not_run'].includes(entry.status)).slice(0, limit);
  const newestIndex = Math.max(1, entries.length);
  return candidates.map(({ entry, index }) => {
    const unresolved = entry.status === 'blocked' || entry.status === 'failed';
    const unknown = entry.status === 'unknown';
    return {
      id: entry.id,
      kind: unresolved ? 'blocker' : 'knowledge_gap',
      status: 'active',
      severity: entry.status === 'blocked' ? 82 : entry.status === 'failed' ? 72 : unknown ? 62 : 38,
      urgency: entry.status === 'blocked' ? 72 : entry.status === 'failed' ? 58 : unknown ? 52 : 30,
      impact: entry.status === 'blocked' ? 75 : entry.status === 'failed' ? 68 : unknown ? 55 : 35,
      confidence: 100,
      freshness: Math.round(100 * (index + 1) / newestIndex),
      goalRelevance: entry.kind === 'mission' ? 80 : 65,
      evidence: [{ kind: 'observed', ref: 'journal:' + entry.runId + ':' + entry.id, digest: entry.hash }]
    };
  });
}
