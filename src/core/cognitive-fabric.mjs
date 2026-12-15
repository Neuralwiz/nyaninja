import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/cognitive-fabric/v1';
const MAX_SIGNALS = 16;
const SIGNAL_IDS = new Set([
  'resource_pressure', 'tool_failure_risk', 'uncertainty', 'execution_friction', 'stagnation',
  'evidence_density', 'integrity_risk', 'verification_gap', 'productive_progress', 'novelty_opportunity'
]);
const INTENTS = new Set([
  'explore_hypotheses', 'gather_evidence', 'change_strategy',
  'reduce_scope', 'diagnose_execution', 'verify_result', 'continue'
]);
const clamp = (n, min = 0, max = 100) => Math.max(min, Math.min(max, n));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const finite = value => Number.isFinite(value) ? value : 0;

/**
 * Cognitive Fabric is the shared, bounded vocabulary between passive observers.
 * Signals describe evidence; intents describe reasoning strategy. Neither grants authority.
 */
export function normalizeCognitiveSignals(inputs = []) {
  const rows = Array.isArray(inputs) ? inputs.slice(0, MAX_SIGNALS) : [];
  const seen = new Set();
  const signals = [];
  for (const row of rows) {
    if (!row || !SIGNAL_IDS.has(row.id) || seen.has(row.id)) continue;
    if (typeof row.source !== 'string' || !row.source || row.source.length > 64) continue;
    seen.add(row.id);
    signals.push({
      id: row.id,
      value: clamp(finite(row.value)),
      present: row.present === true,
      source: row.source,
      confidence: clamp(finite(row.confidence ?? 0)),
      evidenceKind: row.evidenceKind === 'forecast' ? 'forecast' : 'observation',
      receiptSeq: Number.isSafeInteger(row.receiptSeq) && row.receiptSeq >= 0 ? row.receiptSeq : null
    });
  }
  return signals;
}

export function resolveCognitiveIntent({ signals = [], taskRisk = 'unknown', userIntent = null } = {}) {
  const normalized = normalizeCognitiveSignals(signals);
  const byId = Object.fromEntries(normalized.map(signal => [signal.id, signal]));
  const value = id => byId[id]?.value ?? 0;
  const present = id => byId[id]?.present === true;
  let primary = 'continue';
  let rationale = 'No dominant limiting signal; continue proportionally.';
  let curiosity = { breadth: 20, hypothesisGeneration: 20, assumptionChallenge: 20 };
  let evidence = { minimumConfidence: 60, requireIndependentVerification: true };
  if (present('integrity_risk') || taskRisk === 'critical') {
    primary = 'verify_result';
    rationale = 'Integrity or critical-risk signal requires verification before relying on results.';
    curiosity = { breadth: 0, hypothesisGeneration: 0, assumptionChallenge: 100 };
    evidence = { minimumConfidence: 95, requireIndependentVerification: true };
  } else if (present('verification_gap') || present('uncertainty') || value('uncertainty') >= 60) {
    primary = 'gather_evidence';
    rationale = 'Evidence is insufficient; gather or reconcile evidence before asserting a conclusion.';
    curiosity = { breadth: 35, hypothesisGeneration: 55, assumptionChallenge: 80 };
    evidence = { minimumConfidence: 85, requireIndependentVerification: true };
  } else if (byId.tool_failure_risk?.evidenceKind === 'forecast' && value('tool_failure_risk') >= 50) {
    primary = 'diagnose_execution';
    rationale = 'A bounded tool-risk forecast is elevated; inspect fresh evidence and verify the tool contract before any reuse. Forecasts alone never authorize blocking or retirement.';
    curiosity = { breadth: 15, hypothesisGeneration: 35, assumptionChallenge: 85 };
    evidence = { minimumConfidence: 90, requireIndependentVerification: true };
  } else if (value('resource_pressure') >= 75) {
    primary = 'reduce_scope';
    rationale = 'Resource pressure is dominant; preserve the mission by prioritizing its highest-value subgoal.';
    curiosity = { breadth: 10, hypothesisGeneration: 20, assumptionChallenge: 35 };
  } else if (value('stagnation') >= 50) {
    primary = 'change_strategy';
    rationale = 'Progress has stalled; change the observation angle instead of repeating the same approach.';
    curiosity = { breadth: 80, hypothesisGeneration: 85, assumptionChallenge: 75 };
  } else if (value('execution_friction') >= 35) {
    primary = 'diagnose_execution';
    rationale = 'Execution friction is elevated; diagnose the failure before retrying.';
    curiosity = { breadth: 25, hypothesisGeneration: 40, assumptionChallenge: 70 };
  } else if (value('productive_progress') >= 60 && value('evidence_density') >= 50) {
    primary = 'continue';
    rationale = 'Evidence-backed progress is present; continue without unnecessary strategy churn.';
  } else if (byId.novelty_opportunity?.evidenceKind !== 'forecast' &&
      (byId.novelty_opportunity?.confidence ?? 0) >= 50 && value('novelty_opportunity') >= 60) {
    primary = 'explore_hypotheses';
    rationale = 'Independent strategy and analogy observers found a bounded alternative worth testing as a hypothesis.';
    curiosity = { breadth: 75, hypothesisGeneration: 80, assumptionChallenge: 70 };
  } else if (userIntent === 'curiosity') {
    primary = 'explore_hypotheses';
    rationale = 'The requested intent is curiosity; explore bounded alternatives while preserving evidence requirements.';
    curiosity = { breadth: 70, hypothesisGeneration: 75, assumptionChallenge: 65 };
  }
  if (!INTENTS.has(primary)) primary = 'continue';
  return seal({
    schema: SCHEMA,
    intent: { primary, rationale, curiosity, evidence },
    signals: normalized,
    taskRisk: ['unknown', 'low', 'normal', 'high', 'critical'].includes(taskRisk) ? taskRisk : 'unknown',
    boundary: {
      advisoryOnly: true,
      actionTaken: false,
      executionAuthority: 'none',
      policyRemainsSoleAuthority: true,
      unknownNeverPromotedToSuccess: true
    }
  });
}

function seal(value) {
  return Object.freeze({ ...value, digest: sha(value) });
}

export function verifyCognitiveIntent(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const { digest, ...payload } = state;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) && sha(payload) === digest;
}

export function formatCognitiveIntent(state) {
  if (!state || state.schema !== SCHEMA || !INTENTS.has(state.intent?.primary) ||
      !verifyCognitiveIntent(state) ||
      state.boundary?.executionAuthority !== 'none' || state.boundary?.actionTaken !== false ||
      state.boundary?.policyRemainsSoleAuthority !== true || state.boundary?.unknownNeverPromotedToSuccess !== true) {
    throw new Error('COGNITIVE_FABRIC_STATE_INVALID');
  }
  return 'COGNITIVE INTENT (advisory strategy; not authority): ' +
    JSON.stringify({ intent: state.intent, taskRisk: state.taskRisk,
      boundary: state.boundary }) +
    '\nUse this to guide reasoning only. Re-check evidence and follow Policy for every action.';
}
