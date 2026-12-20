import { compareExperiment, compareRuntimeExperiment } from './experiment-comparison.mjs';

/**
 * Evidence-led, game-specific quality decisions.
 *
 * The creative contract supplies objectives and importance for this project.
 * This module ranks proposed actions; it does not invent genre targets, certify
 * quality, or treat a rendered preview as gameplay evidence.
 */
const ID = /^[a-z][a-z0-9._-]{1,63}$/;
const TOOL = /^[a-z][a-z0-9_]{1,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const EVIDENCE_KINDS = new Set([
  'source_hash', 'artifact_digest', 'browser_observation', 'playtest_claim',
  'simulation', 'asset_audit', 'test_result', 'runtime_diagnostic'
]);
const STATUSES = new Set(['verified', 'failed', 'not_run', 'inconclusive']);
const ACTION_TYPES = new Set(['inspect', 'verify', 'repair', 'create', 'integrate', 'improve']);

function boundedText(value, code, max = 1200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(code);
  return value.trim();
}
function finiteUnit(value, code) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(code);
  return value;
}
function validateEvidence(rows, status) {
  if (!Array.isArray(rows) || rows.length > 12) throw new Error('GAME_QUALITY_EVIDENCE_INVALID');
  const seen = new Set();
  return rows.map(row => {
    if (!row || typeof row !== 'object' || !EVIDENCE_KINDS.has(row.kind)) throw new Error('GAME_QUALITY_EVIDENCE_INVALID');
    const ref = boundedText(row.ref, 'GAME_QUALITY_EVIDENCE_REF_INVALID', 240);
    const evidenceStatus = row.status;
    if (!['observed', 'failed', 'not_run'].includes(evidenceStatus)) throw new Error('GAME_QUALITY_EVIDENCE_STATUS_INVALID');
    if ((status === 'verified' && evidenceStatus !== 'observed') ||
        (status === 'failed' && evidenceStatus !== 'failed')) throw new Error('GAME_QUALITY_EVIDENCE_CONFLICT');
    if (row.sha256 != null && (typeof row.sha256 !== 'string' || !DIGEST.test(row.sha256))) throw new Error('GAME_QUALITY_EVIDENCE_HASH_INVALID');
    if (row.artifactDigest != null && (typeof row.artifactDigest !== 'string' || !DIGEST.test(row.artifactDigest))) throw new Error('GAME_QUALITY_ARTIFACT_DIGEST_INVALID');
    const key = row.kind + ':' + ref;
    if (seen.has(key)) throw new Error('GAME_QUALITY_EVIDENCE_DUPLICATE');
    seen.add(key);
    return {
      kind: row.kind, ref, status: evidenceStatus,
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.artifactDigest ? { artifactDigest: row.artifactDigest } : {}),
      ...(typeof row.note === 'string' && row.note.trim() ? { note: row.note.trim().slice(0, 360) } : {})
    };
  });
}

/**
 * Evaluate a project-authored contract, current observations and available actions.
 * Scores are relative prioritization aids, never pass/fail quality thresholds.
 */
export function evaluateGameQualityDecision(input = {}) {
  const contract = input.contract;
  if (!contract || typeof contract !== 'object') throw new Error('GAME_QUALITY_CONTRACT_REQUIRED');
  const intent = boundedText(contract.intent, 'GAME_QUALITY_INTENT_REQUIRED', 4000);
  if (!Array.isArray(contract.objectives) || contract.objectives.length < 1 || contract.objectives.length > 32) {
    throw new Error('GAME_QUALITY_OBJECTIVES_INVALID');
  }
  const objectives = contract.objectives.map(row => {
    if (!row || !ID.test(row.id ?? '')) throw new Error('GAME_QUALITY_OBJECTIVE_ID_INVALID');
    return {
      id: row.id,
      outcome: boundedText(row.outcome, 'GAME_QUALITY_OBJECTIVE_OUTCOME_INVALID', 600),
      importance: finiteUnit(row.importance, 'GAME_QUALITY_OBJECTIVE_IMPORTANCE_INVALID')
    };
  });
  if (new Set(objectives.map(row => row.id)).size !== objectives.length) throw new Error('GAME_QUALITY_OBJECTIVE_DUPLICATE');
  const objectiveById = new Map(objectives.map(row => [row.id, row]));

  if (!Array.isArray(input.observations) || input.observations.length > 96) throw new Error('GAME_QUALITY_OBSERVATIONS_INVALID');
  const observations = input.observations.map(row => {
    if (!row || !objectiveById.has(row.objectiveId) || !STATUSES.has(row.status)) throw new Error('GAME_QUALITY_OBSERVATION_INVALID');
    return {
      objectiveId: row.objectiveId, status: row.status,
      impact: finiteUnit(row.impact, 'GAME_QUALITY_IMPACT_INVALID'),
      confidence: finiteUnit(row.confidence, 'GAME_QUALITY_CONFIDENCE_INVALID'),
      evidence: validateEvidence(row.evidence ?? [], row.status),
      ...(typeof row.finding === 'string' && row.finding.trim() ? { finding: row.finding.trim().slice(0, 800) } : {})
    };
  });
  if (new Set(observations.map(row => row.objectiveId)).size !== observations.length) throw new Error('GAME_QUALITY_OBSERVATION_DUPLICATE');
  for (const observation of observations) {
    if (observation.status !== 'not_run' && observation.evidence.length === 0) throw new Error('GAME_QUALITY_EVIDENCE_REQUIRED');
  }
  const knownEvidenceRefs = new Set(observations.flatMap(row => row.evidence.map(item => item.ref)));

  const observationById = new Map(observations.map(row => [row.objectiveId, row]));
  const missingEvidence = objectives.filter(row => !observationById.has(row.id) ||
    ['not_run', 'inconclusive'].includes(observationById.get(row.id).status) ||
    (observationById.get(row.id).status !== 'not_run' && observationById.get(row.id).evidence.length === 0)
  ).map(row => row.id);

  if (!Array.isArray(input.actions) || input.actions.length > 64) throw new Error('GAME_QUALITY_ACTIONS_INVALID');
  const actions = input.actions.map(row => {
    if (!row || !ID.test(row.id ?? '') || !objectiveById.has(row.objectiveId) ||
        !ACTION_TYPES.has(row.type) || !TOOL.test(row.tool ?? '') || row.tool === 'game_quality_director') throw new Error('GAME_QUALITY_ACTION_INVALID');
    const evidenceRefs = Array.isArray(row.evidenceRefs) ? row.evidenceRefs : [];
    if (evidenceRefs.length > 12 || evidenceRefs.some(ref => typeof ref !== 'string' || ref.length > 240)) {
      throw new Error('GAME_QUALITY_ACTION_EVIDENCE_INVALID');
    }
    const observation = observationById.get(row.objectiveId);
    if (!observation && !['inspect', 'verify', 'create'].includes(row.type)) throw new Error('GAME_QUALITY_ACTION_WITHOUT_OBSERVATION');
    if (observation?.status === 'verified' && ['repair', 'integrate'].includes(row.type)) {
      throw new Error('GAME_QUALITY_ACTION_CONFLICTS_WITH_EVIDENCE');
    }
    if (evidenceRefs.some(ref => !knownEvidenceRefs.has(ref))) throw new Error('GAME_QUALITY_ACTION_EVIDENCE_UNKNOWN');
    return {
      id: row.id, objectiveId: row.objectiveId, type: row.type, tool: row.tool,
      description: boundedText(row.description, 'GAME_QUALITY_ACTION_DESCRIPTION_INVALID', 500),
      rationale: boundedText(row.rationale, 'GAME_QUALITY_ACTION_RATIONALE_INVALID', 800),
      expectedGain: finiteUnit(row.expectedGain, 'GAME_QUALITY_ACTION_GAIN_INVALID'),
      confidence: finiteUnit(row.confidence, 'GAME_QUALITY_ACTION_CONFIDENCE_INVALID'),
      cost: finiteUnit(row.cost, 'GAME_QUALITY_ACTION_COST_INVALID'),
      dependenciesReady: row.dependenciesReady === true,
      evidenceRefs
    };
  });
  if (new Set(actions.map(row => row.id)).size !== actions.length) throw new Error('GAME_QUALITY_ACTION_DUPLICATE');

  const ranked = actions.map(action => {
    const objective = objectiveById.get(action.objectiveId);
    const observation = observationById.get(action.objectiveId);
    const gap = !observation ? 0.5
      : observation.status === 'failed' ? 1
        : observation.status === 'inconclusive' ? 0.65
          : observation.status === 'not_run' ? 0.45 : 0.25;
    const evidenceConfidence = observation?.evidence.length
      ? observation.evidence.filter(item => item.status !== 'not_run').length / observation.evidence.length
      : 0.5;
    const readiness = action.dependenciesReady ? 1 : 0;
    const confidenceFactor = action.type === 'inspect' || action.type === 'verify'
      ? Math.max(observation?.confidence ?? 0.5, 0.5) : (observation?.confidence ?? 0.5);
    const score = readiness
      ? objective.importance * Math.max(gap, action.type === 'improve' ? 0.25 : 0) *
        (observation?.impact ?? 0.5) * confidenceFactor * action.expectedGain *
        action.confidence * (0.5 + evidenceConfidence * 0.5) / (0.05 + action.cost)
      : 0;
    return { ...action, score: Number(score.toFixed(8)), blocked: !action.dependenciesReady };
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const selected = ranked.find(row => !row.blocked && row.score > 0) ?? null;
  const allObserved = objectives.every(row => {
    const observation = observationById.get(row.id);
    return observation?.status === 'verified' && observation.evidence.length > 0 &&
      observation.evidence.every(item => item.status === 'observed');
  });
  const status = selected ? 'action_selected'
    : missingEvidence.length ? 'evidence_required'
      : allObserved ? 'no_open_evidence_gaps' : 'no_action_available';

  return {
    schema: 'nyaninja/game-quality-decision/v1',
    intent,
    status,
    selected: selected ? {
      id: selected.id, objectiveId: selected.objectiveId, type: selected.type,
      tool: selected.tool, description: selected.description, rationale: selected.rationale,
      relativePriority: selected.score, evidenceRefs: selected.evidenceRefs
    } : null,
    rankedActions: ranked.slice(0, 8).map(row => ({
      id: row.id, objectiveId: row.objectiveId, type: row.type, tool: row.tool,
      relativePriority: row.score, blocked: row.blocked
    })),
    missingEvidence,
    objectiveStates: objectives.map(row => ({
      id: row.id, status: observationById.get(row.id)?.status ?? 'not_run',
      importance: row.importance,
      evidenceCount: observationById.get(row.id)?.evidence.length ?? 0,
      evidenceRefs: (observationById.get(row.id)?.evidence ?? []).map(item => item.ref).slice(0, 8)
    })),
    caveat: 'Relative action ranking only. This decision does not certify game quality, prove an observation, or execute the selected tool.'
  };
}

/**
 * Internal integration point for runtime-owned experiment observations.
 * The caller must authenticate receipts and establish equivalent scenarios.
 * Never expose this as a model-supplied promotion decision.
 */
export function evaluateGameQualityExperiment({ decisionInput, objectives, baseline, candidate }) {
  const decision = evaluateGameQualityDecision(decisionInput);
  const comparison = compareExperiment({ objectives, baseline, candidate });
  return finalizeExperimentDecision(decision, comparison);
}

/** Internal receipt-based path. The runtime caller must authenticate receipts first. */
export function evaluateGameQualityRuntimeExperiment({ decisionInput, objectives, baseline, candidate }) {
  const comparison = compareRuntimeExperiment({ objectives, baseline, candidate });
  const decision = evaluateGameQualityDecision(decisionInput);
  // A verified observation for an older artifact cannot close a candidate gap.
  const candidateEvidenceComplete = decisionInput.observations.every(row =>
    row.status === 'verified' && row.evidence.length > 0 &&
    row.evidence.every(item => item.status === 'observed' && item.artifactDigest === comparison.candidateDigest));
  return finalizeExperimentDecision(decision, comparison, candidateEvidenceComplete);
}

function finalizeExperimentDecision(decision, comparison, candidateEvidenceComplete = true) {
  // Numeric gains cannot override missing or failed project-level evidence.
  const evidenceComplete = candidateEvidenceComplete && decision.status === 'no_open_evidence_gaps' &&
    decision.objectiveStates.every(row => row.status === 'verified' && row.evidenceCount > 0);
  const recommendation = comparison.recommendation === 'review_candidate' && !evidenceComplete
    ? 'collect_evidence' : comparison.recommendation;
  return { decision, comparison, recommendation, promotionAuthorized: false };
}

/** Operator tool that records each decision in the existing mission journal. */
export function createGameQualityDirectorTool({ persistDecision = null, emit = () => {}, isToolAvailable = null } = {}) {
  return {
    name: 'game_quality_director',
    description: 'Evaluate a game-specific creative contract against current evidence and rank the next improvement using expected gain, importance, confidence, dependencies and cost. Objectives and priorities must come from this game, not a fixed genre checklist. Evidence status must reflect actual source/build/browser/playtest/simulation/asset observations; not_run and inconclusive are never passes. Returns one recommended existing tool action and persists the decision in the current mission journal. It does not execute the selected action or certify quality.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        contract: {
          type: 'object', properties: {
            intent: { type: 'string', minLength: 1, maxLength: 4000 },
            objectives: {
              type: 'array', minItems: 1, maxItems: 32,
              items: { type: 'object', properties: {
                id: { type: 'string', pattern: '^[a-z][a-z0-9._-]{1,63}$' },
                outcome: { type: 'string', minLength: 1, maxLength: 600 },
                importance: { type: 'number', minimum: 0, maximum: 1 }
              }, required: ['id','outcome','importance'], additionalProperties: false }
            }
          }, required: ['intent','objectives'], additionalProperties: false
        },
        observations: {
          type: 'array', maxItems: 96,
          items: { type: 'object', properties: {
            objectiveId: { type: 'string' },
            status: { type: 'string', enum: ['verified','failed','not_run','inconclusive'] },
            impact: { type: 'number', minimum: 0, maximum: 1 },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            finding: { type: 'string', maxLength: 800 },
            evidence: { type: 'array', maxItems: 12, items: { type: 'object', properties: {
              kind: { type: 'string', enum: ['source_hash','artifact_digest','browser_observation','playtest_claim','simulation','asset_audit','test_result','runtime_diagnostic'] },
              ref: { type: 'string', minLength: 1, maxLength: 240 },
              status: { type: 'string', enum: ['observed','failed','not_run'] },
              sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              artifactDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              note: { type: 'string', maxLength: 360 }
            }, required: ['kind','ref','status'], additionalProperties: false } }
          }, required: ['objectiveId','status','impact','confidence','evidence'], additionalProperties: false }
        },
        actions: {
          type: 'array', maxItems: 64,
          items: { type: 'object', properties: {
            id: { type: 'string', pattern: '^[a-z][a-z0-9._-]{1,63}$' },
            objectiveId: { type: 'string' },
            type: { type: 'string', enum: ['inspect','verify','repair','create','integrate','improve'] },
            tool: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,63}$' },
            description: { type: 'string', minLength: 1, maxLength: 500 },
            rationale: { type: 'string', minLength: 1, maxLength: 800 },
            expectedGain: { type: 'number', minimum: 0, maximum: 1 },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            cost: { type: 'number', minimum: 0, maximum: 1 },
            dependenciesReady: { type: 'boolean' },
            evidenceRefs: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 240 } }
          }, required: ['id','objectiveId','type','tool','description','rationale','expectedGain','confidence','cost','dependenciesReady'], additionalProperties: false }
        }
      },
      required: ['contract','observations','actions'], additionalProperties: false
    },
    execute: async input => {
      if (typeof isToolAvailable === 'function' && input.actions.some(action => !isToolAvailable(action.tool))) {
        throw new Error('GAME_QUALITY_ACTION_TOOL_UNAVAILABLE');
      }
      const decision = evaluateGameQualityDecision(input);
      if (typeof persistDecision === 'function') {
        await persistDecision(decision);
        return { ...decision, journal: 'persisted' };
      }
      emit({ type: 'game.quality_decision_unpersisted', status: decision.status });
      return { ...decision, journal: 'unavailable' };
    }
  };
}
