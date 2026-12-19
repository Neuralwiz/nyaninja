import { currentJournalActions } from '../core/cognitive-attention.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { PREDICTION_SCHEMA, predictionDigest } from './prediction-calibration.mjs';

export const PREDICTIVE_REALITY_SCHEMA = 'nyaninja/predictive-reality-loop/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const MAX_BRANCHES = 5;

function summarizeTimeline(entries) {
  const counts = { completed: 0, failed: 0, blocked: 0, unknown: 0, not_run: 0, running: 0, other: 0 };
  const events = [];
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.status !== 'string' || typeof entry.hash !== 'string') {
      fail('PREDICTIVE_REALITY_TIMELINE_ENTRY_INVALID');
    }
    if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
    else counts.other++;
    events.push(Object.freeze({
      seq: Number.isSafeInteger(entry.seq) ? entry.seq : index + 1,
      id: entry.id,
      name: entry.name,
      status: entry.status,
      receiptHash: entry.hash
    }));
  }
  return { counts, events };
}

/**
 * PHANTOM-inspired, read-only reconciliation over the canonical NyaNinja journal.
 * This deliberately reports journal coverage only; it does not claim that a
 * journal receipt proves external world state or replace an independent verifier.
 */
export async function reconcileJournalReality({ journal, scope = 'run' } = {}) {
  if (!journal || typeof journal.verify !== 'function' || !Array.isArray(journal.entries) ||
      typeof scope !== 'string' || !scope.trim() || scope.length > 200) {
    fail('PREDICTIVE_REALITY_INPUT_INVALID');
  }
  const integrity = await journal.verify();
  if (integrity !== true) {
    return Object.freeze({
      schema: PREDICTIVE_REALITY_SCHEMA,
      status: 'integrity_failed',
      scope,
      journalIntegrity: 'invalid',
      coverage: 'journal_only',
      timelineDigest: null,
      summary: null,
      findings: Object.freeze([{ code: 'JOURNAL_INTEGRITY_INVALID', severity: 'critical' }]),
      authority: 'advisory_only'
    });
  }
  const { counts, events } = summarizeTimeline(journal.entries);
  const projection = {
    scope,
    events: events.map(({ seq, id, name, status, receiptHash }) => ({ seq, id, name, status, receiptHash }))
  };
  const unresolved = currentJournalActions(journal.entries).filter(event => ['failed', 'blocked', 'unknown', 'not_run', 'running'].includes(event.status));
  const findings = [];
  if (unresolved.some(event => event.status === 'failed' || event.status === 'blocked')) {
    findings.push({ code: 'UNRESOLVED_EXECUTION_FAILURE', severity: 'high', count: unresolved.filter(event => ['failed', 'blocked'].includes(event.status)).length });
  }
  if (unresolved.some(event => event.status === 'unknown' || event.status === 'not_run')) {
    findings.push({ code: 'UNPROVEN_OR_UNRUN_WORK', severity: 'medium', count: unresolved.filter(event => ['unknown', 'not_run'].includes(event.status)).length });
  }
  if (unresolved.some(event => event.status === 'running')) {
    findings.push({ code: 'INCOMPLETE_JOURNAL_OPERATIONS', severity: 'medium', count: unresolved.filter(event => event.status === 'running').length });
  }
  return Object.freeze({
    schema: PREDICTIVE_REALITY_SCHEMA,
    status: findings.some(item => item.severity === 'high') ? 'divergence_detected'
      : findings.length ? 'attention_required' : 'journal_consistent',
    scope,
    journalIntegrity: 'valid',
    coverage: 'journal_only',
    timelineDigest: digest(projection),
    summary: Object.freeze({ eventCount: events.length, ...counts, unresolvedCount: unresolved.length }),
    findings: Object.freeze(findings.map(item => Object.freeze(item))),
    authority: 'advisory_only',
    execution: 'not_performed'
  });
}

function preparationFor(kind, level) {
  const cautious = level === 'cautious' || level === 'protective';
  if (kind === 'blocker') return cautious
    ? ['preserve_checkpoint', 'inspect_latest_failure_receipt', 'prepare_one_alternative_strategy']
    : ['inspect_latest_failure_receipt', 'prepare_one_alternative_strategy'];
  if (kind === 'safety') return ['preserve_checkpoint', 'increase_observation', 'require_policy_review_before_risky_action'];
  if (kind === 'knowledge_gap') return ['request_fresh_observation', 'keep_unknown_state_unresolved'];
  if (kind === 'deadline') return ['recheck_remaining_budget', 'prioritize_goal_critical_work'];
  if (kind === 'opportunity') return ['capture_evidence', 'evaluate_against_current_goal'];
  return ['increase_observation'];
}

/**
 * Build bounded, non-executing shadow branches from real attention signals.
 * Scores are attention scores, never probabilities or predictions of fact.
 */
export function buildShadowProjection({ attention, posture, nowMs = Date.now(), maxBranches = MAX_BRANCHES } = {}) {
  if (!isRecord(attention) || !Array.isArray(attention.ranked) || !Array.isArray(attention.deferred) ||
      !isRecord(posture) || !['normal', 'alert', 'cautious', 'protective'].includes(posture.level) ||
      !Number.isSafeInteger(nowMs) || nowMs < 1 ||
      !Number.isSafeInteger(maxBranches) || maxBranches < 1 || maxBranches > MAX_BRANCHES) {
    fail('SHADOW_PROJECTION_INPUT_INVALID');
  }
  const candidates = [...attention.ranked, ...attention.deferred]
    .filter(item => isRecord(item) && typeof item.id === 'string' && typeof item.kind === 'string' &&
      Number.isFinite(item.score) && item.score >= 0 && item.score <= 100)
    .slice(0, maxBranches);
  const branches = candidates.map((item, index) => Object.freeze({
    id: 'shadow:' + digest({ id: item.id, kind: item.kind }).slice(0, 20),
    sourceSignalId: item.id,
    trigger: item.kind,
    attentionScore: item.score,
    priority: item.score >= 75 ? 'high' : item.score >= 45 ? 'medium' : 'low',
    basis: 'journal_or_sensor_attention',
    preparation: Object.freeze(preparationFor(item.kind, posture.level)),
    expiresAt: nowMs + 30_000,
    execution: 'not_performed'
  }));
  return Object.freeze({
    schema: 'nyaninja/shadow-projection/v1',
    status: branches.length ? 'prepared' : 'no_branches',
    posture: posture.level,
    branches: Object.freeze(branches),
    omittedCount: Math.max(0, attention.ranked.length + attention.deferred.length - branches.length),
    probabilitiesAssigned: false,
    authority: 'advisory_only',
    permissionsChanged: false,
    execution: 'not_performed'
  });
}

function projectOpenForecasts(journal, nowMs, maxForecasts = 4) {
  const recorded = new Map();
  const resolved = new Set();
  for (const entry of journal.entries) {
    if (entry?.name === 'reality.prediction_recorded') {
      const id = entry.input?.predictionId;
      if (typeof id !== 'string' || !id || recorded.has(id)) fail('SHADOW_FORECAST_ID_AMBIGUOUS');
      const prediction = {
        schema: PREDICTION_SCHEMA,
        id,
        projectId: entry.input?.projectId,
        proposition: entry.output?.proposition,
        outcomes: entry.output?.outcomes,
        contextDigest: entry.output?.contextDigest,
        createdAt: entry.startedAt,
        expiresAt: entry.output?.expiresAt
      };
      if (predictionDigest(prediction) !== entry.input?.predictionDigest) fail('SHADOW_FORECAST_DIGEST_INVALID');
      recorded.set(id, { entry, prediction });
    } else if (entry?.name === 'reality.prediction_resolved') {
      const id = entry.input?.predictionId;
      if (typeof id === 'string') {
        if (resolved.has(id)) fail('SHADOW_FORECAST_RESOLUTION_AMBIGUOUS');
        resolved.add(id);
      }
    }
  }
  const open = [...recorded.entries()]
    .filter(([id, row]) => !resolved.has(id) && Date.parse(row.prediction.expiresAt) > nowMs)
    .slice(-maxForecasts);
  return Object.freeze(open.map(([id, row]) => Object.freeze({
    predictionId: id,
    proposition: row.prediction.proposition,
    forecastDigest: row.entry.input.predictionDigest,
    expiresAt: row.prediction.expiresAt,
    outcomes: Object.freeze([...row.prediction.outcomes]
      .sort((a, b) => b.probability - a.probability || a.id.localeCompare(b.id))
      .slice(0, 3)
      .map(outcome => Object.freeze({
        outcomeId: outcome.id,
        forecastProbability: outcome.probability,
        basis: 'journaled_forecast_not_fact',
        preparationMappingRequired: true,
        execution: 'not_performed'
      }))),
    authority: 'advisory_only'
  })));
}

export async function buildPredictiveRealitySnapshot({ journal, scope, attention, posture, nowMs = Date.now() } = {}) {
  const phantom = await reconcileJournalReality({ journal, scope });
  const forecasts = phantom.journalIntegrity === 'valid'
    ? projectOpenForecasts(journal, nowMs) : Object.freeze([]);
  const baseShadow = phantom.journalIntegrity === 'valid'
    ? buildShadowProjection({ attention, posture, nowMs })
    : Object.freeze({
      schema: 'nyaninja/shadow-projection/v1',
      status: 'withheld_integrity_failure',
      posture: posture?.level ?? 'unknown',
      branches: Object.freeze([]),
      omittedCount: 0,
      probabilitiesAssigned: false,
      authority: 'advisory_only',
      permissionsChanged: false,
      execution: 'not_performed'
    });
  const shadow = Object.freeze({
    ...baseShadow,
    status: baseShadow.branches.length || forecasts.length ? 'prepared' : baseShadow.status,
    forecasts,
    forecastCount: forecasts.length
  });
  const snapshotDigest = digest({ scope, phantom: phantom.timelineDigest, phantomStatus: phantom.status,
    shadow: shadow.branches.map(branch => ({ id: branch.id, sourceSignalId: branch.sourceSignalId, preparation: branch.preparation })),
    forecasts });
  return Object.freeze({
    schema: PREDICTIVE_REALITY_SCHEMA,
    status: phantom.journalIntegrity === 'valid' ? 'ready' : 'blocked',
    scope,
    snapshotDigest,
    phantom,
    shadow,
    authority: 'advisory_only',
    execution: 'not_performed'
  });
}
