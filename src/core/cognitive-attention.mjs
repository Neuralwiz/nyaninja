import { createHash } from 'node:crypto';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { failureOf } from './progress-ledger.mjs';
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
  const current = ranked.find(item => item.id === currentFocusId) ?? null;
  // Hysteresis prevents minor score changes from thrashing executive focus.
  const challenger = current && ranked.find(item => item.id !== current.id &&
    item.observedEvidenceCount > 0 && item.score >= 45 && item.score >= current.score + 15);
  const focus = interrupt ?? challenger ?? current ?? ranked.find(item => item.score >= 45) ?? null;
  const remaining = ranked.filter(item => item.id !== focus?.id);
  if (focus && !interrupt && !challenger) {
    // When the current focus wins, keep it visibly ahead of unrelated work.
    remaining.sort((a, b) =>
      Number(b.id === currentFocusId) - Number(a.id === currentFocusId) ||
      b.score - a.score || a.id.localeCompare(b.id)
    );
  } else if (focus && (interrupt || challenger)) {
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
      focusSwitchReason: interrupt ? 'observed_interrupt' : challenger ? 'material_observed_priority_change' : current ? 'retain_focus' : 'initial_selection',
      focusSwitchMargin: 15,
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
export function currentJournalActions(entries) {
  const latest = new Map();
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.kind !== 'string' || typeof entry.status !== 'string' ||
        typeof entry.hash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.hash)) continue;
    // An ambiguous effect has a durable operation identity. Another result
    // with the same arguments cannot resolve it. Only a provider-backed
    // recovery receipt for this operation and contract closes the gap.
    const key = entry.output?.idempotencyKey;
    if (entry.kind === 'tool' && typeof key === 'string') {
      const operation = digest({ name: entry.name, contract: entry.contractDigest, key });
      if (entry.status === 'duplicate' && entry.output.priorStatus === 'completed' &&
          (entry.output.reconciled === true || latest.get(operation)?.entry.status === 'in_progress')) latest.delete(operation);
      if (entry.status === 'failed' && entry.output.reconciled === true && entry.output.effectState === 'not_applied') latest.delete(operation);
      if (['unknown', 'in_progress'].includes(entry.status) && entry.output.effectRisk !== 'read') {
        latest.set(operation, { entry, index, status: 'unknown', pendingEffect: true });
        continue;
      }
    }
    // Advice and replay do not independently establish a new outcome.
    if (entry.kind === 'strategy' || (entry.kind === 'mission' && entry.name.startsWith('inertia_')) ||
        (entry.kind === 'tool' && (entry.status === 'duplicate' || (entry.status === 'blocked' && entry.output?.reason === 'MISSION_STRATEGY_FROZEN')))) continue;
    const signature = digest({ kind: entry.kind, name: entry.name, contract: entry.contractDigest, input: entry.input ?? null });
    let status = entry.status;
    if (entry.kind === 'tool') {
      if (['in_progress', 'awaiting_approval', 'awaiting_input', 'cancelled'].includes(status)) status = 'unknown';
      if (status === 'ok' && ['unknown', 'partial'].includes(classifyToolOutcome(entry))) {
        status = 'unknown';
      } else if (status === 'ok' && classifyToolOutcome(entry) === 'blocked') {
        status = 'blocked';
      } else if (status === 'ok' && (classifyToolOutcome(entry) === 'failure' || failureOf(entry))) {
        status = /^(unknown|not_run|needs_human|awaiting_approval|awaiting_input|output_redacted)$/i.test(entry.output?.status) ? 'unknown' : 'failed';
      }
    }
    latest.set(signature, { entry, index, status });
  }
  return [...latest.values()];
}

export function deriveAttentionSignalsFromJournal(entries, { limit = 48 } = {}) {
  if (!Array.isArray(entries) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SIGNALS) {
    fail('COGNITIVE_ATTENTION_JOURNAL_INPUT_INVALID');
  }
  const rows = currentJournalActions(entries).sort((a, b) => b.index - a.index);
  const candidates = rows.filter(({ status }) => ['blocked', 'failed', 'unknown', 'not_run'].includes(status)).slice(0, limit);
  const newestIndex = Math.max(1, entries.length);
  return candidates.map(({ entry, index, status }) => {
    const unresolved = status === 'blocked' || status === 'failed';
    const unknown = status === 'unknown';
    return {
      id: entry.id,
      kind: unresolved ? 'blocker' : 'knowledge_gap',
      status: 'active',
      severity: status === 'blocked' ? 82 : status === 'failed' ? 72 : unknown ? 62 : 38,
      urgency: status === 'blocked' ? 72 : status === 'failed' ? 58 : unknown ? 52 : 30,
      impact: status === 'blocked' ? 75 : status === 'failed' ? 68 : unknown ? 55 : 35,
      confidence: 100,
      freshness: Math.round(100 * (index + 1) / newestIndex),
      goalRelevance: entry.kind === 'mission' ? 80 : 65,
      evidence: [{ kind: 'observed', ref: 'journal:' + entry.runId + ':' + entry.id, digest: entry.hash }]
    };
  });
}

/** Convert timestamped sensor observations into advisory attention signals.
 * The caller supplies trusted receipt metadata; this does not authenticate sensors.
 * No physical control, permissions, or interrupt execution is performed.
 */
export function deriveAttentionSignalsFromObservations(observations, { nowMs, maxAgeMs = 5000 } = {}) {
  if (!Array.isArray(observations) || observations.length > MAX_SIGNALS ||
      !Number.isSafeInteger(nowMs) || nowMs < 0 ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) fail('OBSERVATION_ATTENTION_INPUT_INVALID');
  const latest = new Map();
  for (const row of observations) {
    if (!isRecord(row) || typeof row.sourceId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,55}$/.test(row.sourceId) ||
        typeof row.subjectId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,55}$/.test(row.subjectId) ||
        !Number.isSafeInteger(row.observedAtMs) || row.observedAtMs < 0 || row.observedAtMs > nowMs ||
        !['observed','inferred','synthetic'].includes(row.evidenceKind) ||
        typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest) ||
        !Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 100 ||
        !['changed','uncertain','stable'].includes(row.state)) fail('OBSERVATION_ATTENTION_ROW_INVALID');
    const key = digest([row.sourceId,row.subjectId]);
    const prior = latest.get(key);
    if (prior && prior.observedAtMs === row.observedAtMs && digest(prior) !== digest(row)) fail('OBSERVATION_ATTENTION_CONFLICT');
    if (!prior || row.observedAtMs > prior.observedAtMs) latest.set(key,row);
  }
  return [...latest.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([id,row])=>{
    const age = nowMs-row.observedAtMs;
    const stale = age >= maxAgeMs;
    return {
      id:'observation:'+id,kind:stale||row.state==='uncertain'?'knowledge_gap':'opportunity',
      status:!stale&&row.state==='stable'?'resolved':'active',
      severity:stale?45:row.state==='uncertain'?55:35,urgency:stale?45:35,impact:50,
      confidence:row.confidence,freshness:Math.max(0,Math.round(100*(1-age/maxAgeMs))),goalRelevance:50,
      evidence:[{kind:row.evidenceKind,ref:'observation:'+row.sourceId+':'+row.subjectId,digest:row.digest}]
    };
  });
}
