import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

export const PATTERN_SCHEMA = 'nyaninja/pattern-card/v1';
export const PATTERN_RELATIONS = Object.freeze(['derived_from', 'supersedes', 'contradicts', 'supports', 'duplicates', 'deprecated_by']);
const TYPES = new Set(['primitive', 'pattern', 'pattern_system', 'meta_pattern']);
const LEGACY_INTERNAL_TENANT_SCOPE = 'internal:nyaninja-studio';
const PROMOTION_ELIGIBILITY = new Set(['private_only', 'anonymized_pattern', 'global_verified']);
function validateTenantScope(value) {
  if (value === LEGACY_INTERNAL_TENANT_SCOPE || (typeof value === 'string' && /^external:[a-z0-9][a-z0-9._-]{0,119}$/.test(value))) return value;
  throw new Error('PATTERN_TENANT_SCOPE_INVALID');
}
const OUTCOMES = new Set(['supported', 'proven_in_scope', 'falsified', 'inconclusive', 'superseded', 'deprecated']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const cleanText = (value, field, max = 2000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('PATTERN_' + field.toUpperCase() + '_INVALID');
  return value.trim();
};
const cleanList = (value, field, max = 24) => {
  if (!Array.isArray(value) || value.length > max || value.some(x => typeof x !== 'string' || !x.trim() || x.length > 240)) {
    throw new Error('PATTERN_' + field.toUpperCase() + '_INVALID');
  }
  return [...new Set(value.map(x => x.trim()))];
};
const safePayload = value => {
  const serialized = canonicalJson(value ?? null);
  if (serialized.length > 12000) throw new Error('PATTERN_PAYLOAD_TOO_LARGE');
  return clone(value ?? null);
};
const tokens = value => new Set(String(value || '').toLowerCase().split(/[^a-z0-9åäö]+/u).filter(x => x.length > 2));

export function createPatternEngine({ journal, verifyProof = null, now = () => new Date(), tenantScope = LEGACY_INTERNAL_TENANT_SCOPE, authorizePromotion = null, persistPattern = null } = {}) {
  if (!journal || typeof journal.append !== 'function') throw new Error('PATTERN_JOURNAL_REQUIRED');
  validateTenantScope(tenantScope);
  if (authorizePromotion != null && typeof authorizePromotion !== 'function') throw new Error('PATTERN_PROMOTION_AUTHORIZER_INVALID');
  if (persistPattern != null && typeof persistPattern !== 'function') throw new Error('PATTERN_PERSISTENCE_ADAPTER_INVALID');
  const withScope = (record, eligibility = record.promotionEligibility ?? 'private_only') => Object.freeze({
    ...record, tenantScope, promotionEligibility: eligibility
  });
  const observations = new Map();
  const patterns = new Map();
  const links = [];
  const outcomes = new Map();
  const challenges = [];
  let restoredProjectMemory = null;

  async function emit(event, record, status = 'ok') {
    const scopedRecord = record.tenantScope === tenantScope ? record : withScope(record);
    const receipt = await journal.append({ kind: 'pattern', name: event, status, input: { schema: PATTERN_SCHEMA, event, record: scopedRecord },
      output: { recordId: scopedRecord.id ?? scopedRecord.patternId ?? null } });
    return { record: scopedRecord, receipt };
  }
  function getPattern(patternId) {
    const value = patterns.get(patternId);
    return value ? clone(value) : null;
  }

  async function recordObservation(input = {}) {
    if (!isObject(input.source) || typeof input.source.kind !== 'string' || typeof input.source.id !== 'string') {
      throw new Error('PATTERN_OBSERVATION_SOURCE_REQUIRED');
    }
    const record = withScope({
      id: 'obs_' + randomUUID(), schema: PATTERN_SCHEMA,
      domain: cleanText(input.domain, 'observation_domain', 120),
      statement: cleanText(input.statement, 'observation_statement', 2000),
      source: Object.freeze({ kind: cleanText(input.source.kind, 'source_kind', 80),
        id: cleanText(input.source.id, 'source_id', 240), digest: input.source.digest ?? null }),
      payloadDigest: digest(canonicalJson(safePayload(input.payload ?? null))),
      trust: 'untrusted_input', createdAt: now().toISOString()
    });
    await emit('observation_recorded', record);
    observations.set(record.id, record);
    return clone(record);
  }

  async function createPattern(input = {}) {
    if (!isObject(input) || !TYPES.has(input.type ?? 'pattern')) throw new Error('PATTERN_TYPE_INVALID');
    const parentPatternIds = cleanList(input.parentPatternIds ?? [], 'parents');
    const sourceObservationIds = cleanList(input.sourceObservationIds ?? [], 'observations');
    for (const id of parentPatternIds) if (!patterns.has(id)) throw new Error('PATTERN_PARENT_NOT_FOUND');
    for (const id of sourceObservationIds) if (!observations.has(id)) throw new Error('PATTERN_OBSERVATION_NOT_FOUND');
    const pattern = withScope({
      schema: PATTERN_SCHEMA, patternId: 'pat_' + randomUUID(), type: input.type ?? 'pattern',
      title: cleanText(input.title, 'title', 180), purpose: cleanText(input.purpose, 'purpose', 1200),
      mechanism: cleanText(input.mechanism, 'mechanism', 2400), invariants: cleanList(input.invariants, 'invariants'),
      preconditions: cleanList(input.preconditions ?? [], 'preconditions'),
      targetEngine: cleanText(input.targetEngine, 'target_engine', 120),
      applicability: cleanList(input.applicability ?? [], 'applicability'),
      falsificationTest: cleanText(input.falsificationTest, 'falsification_test', 1200),
      blastRadius: cleanText(input.blastRadius, 'blast_radius', 500),
      tradeoffs: cleanList(input.tradeoffs ?? [], 'tradeoffs'), composition: Object.freeze(parentPatternIds),
      sourceObservationIds: Object.freeze(sourceObservationIds), createdAt: now().toISOString(), state: 'candidate'
    });
    await emit('pattern_created', pattern);
    patterns.set(pattern.patternId, pattern);
    outcomes.set(pattern.patternId, []);
    for (const parentPatternId of parentPatternIds) await linkPatterns({ from: pattern.patternId, to: parentPatternId, relation: 'derived_from' });
    return clone(pattern);
  }

  async function linkPatterns(input = {}) {
    if (!patterns.has(input.from) || !patterns.has(input.to) || input.from === input.to) throw new Error('PATTERN_LINK_ENDPOINT_INVALID');
    if (!PATTERN_RELATIONS.includes(input.relation)) throw new Error('PATTERN_RELATION_INVALID');
    const key = input.from + ':' + input.relation + ':' + input.to;
    if (links.some(link => link.key === key)) return clone(links.find(link => link.key === key));
    const link = withScope({ id: 'lnk_' + randomUUID(), key, from: input.from, to: input.to,
      relation: input.relation, createdAt: now().toISOString() });
    await emit('lineage_linked', link);
    links.push(link);
    return clone(link);
  }

  async function recordOutcome(input = {}) {
    const pattern = patterns.get(input.patternId);
    if (!pattern) throw new Error('PATTERN_NOT_FOUND');
    if (!OUTCOMES.has(input.outcome)) throw new Error('PATTERN_OUTCOME_INVALID');
    const evidenceRefs = cleanList(input.evidenceRefs, 'evidence_refs', 32);
    if (['supported', 'proven_in_scope', 'falsified'].includes(input.outcome) && evidenceRefs.length === 0) {
      throw new Error('PATTERN_EVIDENCE_REQUIRED');
    }
    let proof = null;
    if (input.outcome === 'proven_in_scope') {
      if (typeof verifyProof !== 'function' || typeof input.scope !== 'string' || !input.scope.trim()) {
        throw new Error('PATTERN_PROOF_GATE_FAILED');
      }
      try {
        proof = await verifyProof({
          pattern: clone(pattern), evidenceRefs, scope: input.scope,
          baselineDigest: input.baselineDigest ?? null, candidateDigest: input.candidateDigest ?? null
        });
      } catch {
        throw new Error('PATTERN_PROOF_GATE_FAILED');
      }
      if (proof?.verified !== true || proof?.independent !== true || proof?.status !== 'passed' ||
          proof?.scope !== input.scope || typeof proof?.verifierId !== 'string' || !proof.verifierId.trim()) {
        throw new Error('PATTERN_PROOF_GATE_FAILED');
      }
    }
    const record = withScope({
      id: 'out_' + randomUUID(), patternId: pattern.patternId, outcome: input.outcome,
      scope: input.scope ? cleanText(input.scope, 'outcome_scope', 240) : null,
      verificationStatus: proof ? 'passed' : (input.verificationStatus ?? 'not_run'), independentVerifier: proof?.independent === true,
      verifierId: proof?.verifierId ?? null, proofDigest: proof ? digest(canonicalJson(proof)) : null,
      evidenceRefs: Object.freeze(evidenceRefs), baselineDigest: input.baselineDigest ?? null,
      candidateDigest: input.candidateDigest ?? null, metricSummary: safePayload(input.metricSummary ?? null),
      conclusion: cleanText(input.conclusion, 'outcome_conclusion', 1200), createdAt: now().toISOString()
    });
    const emitted = await emit('outcome_recorded', record);
    outcomes.get(pattern.patternId).push(record);
    if (persistPattern && ['supported', 'proven_in_scope', 'falsified', 'inconclusive', 'superseded', 'deprecated'].includes(record.outcome)) {
      try {
        await persistPattern({ pattern: clone(pattern), outcome: clone(record), receipt: emitted.receipt });
      } catch {
        throw new Error('PATTERN_PROJECT_MEMORY_PERSIST_FAILED');
      }
    }
    return clone(record);
  }

  async function proposeEvolution(input = {}) {
    const parents = cleanList(input.parentPatternIds, 'parents');
    if (!parents.length) throw new Error('PATTERN_EVOLUTION_PARENT_REQUIRED');
    return createPattern({ ...input, type: input.type ?? (parents.length > 1 ? 'pattern_system' : 'pattern'), parentPatternIds: parents });
  }
  async function compose(input = {}) {
    if (!Array.isArray(input.parentPatternIds) || input.parentPatternIds.length < 2) throw new Error('PATTERN_COMPOSITION_REQUIRES_MULTIPLE_PARENTS');
    return proposeEvolution({ ...input, type: 'pattern_system' });
  }
  function maturity(patternId) { return (outcomes.get(patternId) ?? []).at(-1)?.outcome ?? 'candidate'; }

  async function retrieve({ query = '', domain = null, limit = 5, includeCandidates = false } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('PATTERN_RETRIEVAL_LIMIT_INVALID');
    const queryTokens = tokens(query), ranked = [];
    for (const pattern of patterns.values()) {
      const status = maturity(pattern.patternId);
      if (!includeCandidates && !['supported', 'proven_in_scope'].includes(status)) continue;
      if (domain && pattern.applicability.length && !pattern.applicability.includes(domain)) continue;
      const haystack = tokens([pattern.title, pattern.purpose, pattern.mechanism, ...pattern.invariants, ...pattern.preconditions].join(' '));
      let score = 0;
      for (const token of queryTokens) if (haystack.has(token)) score++;
      if (domain && pattern.applicability.includes(domain)) score += 4;
      // Confidence only ranks matches. It cannot create relevance.
      if (queryTokens.size && score === 0) continue;
      if (status === 'proven_in_scope') score += 3;
      else if (status === 'supported') score++;
      ranked.push({ ...clone(pattern), maturity: status, score });
    }
    return ranked.sort((a, b) => b.score - a.score || a.patternId.localeCompare(b.patternId)).slice(0, limit);
  }

  async function discover({ runId, observationIds, abstractor, challengeBridge = null, maxCandidates = 4, signal } = {}) {
    if (typeof runId !== 'string' || !runId.trim() || typeof abstractor?.propose !== 'function') {
      throw new Error('PATTERN_DISCOVERY_ADAPTERS_REQUIRED');
    }
    if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 4) {
      throw new Error('PATTERN_DISCOVERY_BUDGET_INVALID');
    }
    const ids = cleanList(observationIds, 'discovery_observations', 24);
    if (!ids.length) throw new Error('PATTERN_DISCOVERY_OBSERVATIONS_REQUIRED');
    const sourceObservations = ids.map(id => observations.get(id));
    if (sourceObservations.some(x => !x)) throw new Error('PATTERN_OBSERVATION_NOT_FOUND');
    if (signal?.aborted) throw new Error('PATTERN_DISCOVERY_ABORTED');
    const discoveryId = 'dis_' + randomUUID();
    await emit('discovery_started', { id: discoveryId, runId, observationIds: ids, maxCandidates });
    const existingPatterns = [...patterns.values()].slice(-40).map(item => ({
      patternId: item.patternId, type: item.type, title: item.title, purpose: item.purpose,
      mechanism: item.mechanism, invariants: item.invariants, maturity: maturity(item.patternId)
    }));
    const response = await abstractor.propose({
      runId, observations: clone(sourceObservations), existingPatterns,
      constraints: { maxCandidates, requireFalsificationTest: true, requireInvariants: true,
        proofInheritance: false, output: 'structured-pattern-cards-only' }, signal
    });
    const proposed = Array.isArray(response?.candidates) ? response.candidates.slice(0, maxCandidates) : [];
    const results = [];
    for (const candidate of proposed) {
      if (signal?.aborted) throw new Error('PATTERN_DISCOVERY_ABORTED');
      try {
        const pattern = await createPattern({
          ...candidate,
          sourceObservationIds: ids,
          parentPatternIds: candidate.parentPatternIds ?? []
        });
        let challenge = null;
        if (challengeBridge && typeof challengeBridge.challenge === 'function') {
          try {
            challenge = await challengeBridge.challenge({
              runId, patternId: pattern.patternId,
              context: { discoveryId, sourceObservationIds: ids }, signal
            });
          } catch (error) {
            challenge = { status: 'unknown', reason: String(error?.code ?? error?.name ?? 'CHALLENGE_FAILED').slice(0, 120) };
          }
        }
        await emit('discovery_candidate_created', {
          id: discoveryId + ':' + pattern.patternId, runId, patternId: pattern.patternId,
          challengeStatus: challenge?.status ?? 'not_run'
        });
        results.push({ pattern, challenge, maturity: 'candidate' });
      } catch (error) {
        const rejected = {
          id: 'rej_' + randomUUID(), discoveryId,
          reason: String(error?.message ?? 'PATTERN_CANDIDATE_REJECTED').slice(0, 160)
        };
        await emit('discovery_candidate_rejected', rejected, 'failed');
        results.push({ rejected: true, reason: rejected.reason });
      }
    }
    await emit('discovery_completed', {
      id: discoveryId, runId, proposed: proposed.length,
      created: results.filter(x => x.pattern).length,
      rejected: results.filter(x => x.rejected).length
    });
    return {
      discoveryId, runId, status: results.some(x => x.pattern) ? 'candidate_created' : 'no_candidate',
      results
    };
  }

  async function recordChallenge(input = {}) {
    if (!patterns.has(input.patternId)) throw new Error('PATTERN_NOT_FOUND');
    const challenge = withScope({
      id: 'chl_' + randomUUID(), patternId: input.patternId,
      specialist: cleanText(input.specialist, 'specialist', 120),
      status: ['completed', 'failed', 'unknown'].includes(input.status) ? input.status : 'unknown',
      findings: safePayload(input.findings ?? null), createdAt: now().toISOString()
    });
    await emit('challenge_recorded', challenge, challenge.status === 'completed' ? 'ok' : challenge.status);
    challenges.push(challenge);
    return clone(challenge);
  }

  async function setPromotionEligibility({ patternId, eligibility } = {}) {
    const pattern = patterns.get(patternId);
    if (!pattern) throw new Error('PATTERN_NOT_FOUND');
    if (!PROMOTION_ELIGIBILITY.has(eligibility)) throw new Error('PATTERN_PROMOTION_ELIGIBILITY_INVALID');
    let authorizationDigest = null;
    if (eligibility !== 'private_only') {
      if (typeof authorizePromotion !== 'function') throw new Error('PATTERN_PROMOTION_AUTHORIZER_REQUIRED');
      const latestOutcome = (outcomes.get(patternId) ?? []).at(-1) ?? null;
      if (eligibility === 'global_verified' &&
          (latestOutcome?.outcome !== 'proven_in_scope' || latestOutcome.scope !== 'global' ||
           latestOutcome.independentVerifier !== true || !latestOutcome.proofDigest)) {
        throw new Error('PATTERN_GLOBAL_PROMOTION_PROOF_REQUIRED');
      }
      let authorization;
      try {
        authorization = await authorizePromotion({
          tenantScope, pattern: clone(pattern), eligibility,
          latestOutcome: latestOutcome ? clone(latestOutcome) : null
        });
      } catch {
        throw new Error('PATTERN_PROMOTION_AUTHORIZATION_FAILED');
      }
      if (authorization?.authorized !== true || authorization.tenantScope !== tenantScope ||
          authorization.eligibility !== eligibility ||
          (eligibility === 'anonymized_pattern' && authorization.anonymized !== true)) {
        throw new Error('PATTERN_PROMOTION_AUTHORIZATION_FAILED');
      }
      authorizationDigest = digest(canonicalJson(authorization));
    }
    const updated = withScope({
      ...pattern,
      promotionAuthorizationDigest: authorizationDigest,
      promotionUpdatedAt: now().toISOString()
    }, eligibility);
    await emit('promotion_eligibility_changed', updated);
    patterns.set(patternId, updated);
    return clone(updated);
  }

  async function hydrateProjectMemory(records = [], { projectId } = {}) {
    if (typeof projectId !== 'string' || !projectId.trim() || !Array.isArray(records)) {
      throw new Error('PATTERN_PROJECT_MEMORY_INPUT_INVALID');
    }
    restoredProjectMemory = { records: clone(records), projectId };
    let restored = 0;
    for (const memory of records) {
      const metadata = memory?.metadata;
      if (memory?.kind !== 'lesson' || memory.status !== 'active' ||
          (memory.projectId != null && memory.projectId !== projectId) ||
          metadata?.schema !== 'nyaninja/pattern-memory/v1' || metadata.projectId !== projectId) continue;
      const pattern = metadata.pattern;
      const outcome = metadata.outcome;
      if (!pattern || pattern.schema !== PATTERN_SCHEMA ||
          pattern.tenantScope !== tenantScope ||
          !/^pat_[a-f0-9-]{36}$/.test(pattern.patternId ?? '') ||
          outcome?.patternId !== pattern.patternId ||
          !OUTCOMES.has(outcome.outcome)) {
        throw new Error('PATTERN_PROJECT_MEMORY_RECORD_INVALID');
      }
      if (outcome.outcome === 'proven_in_scope' &&
          (outcome.verificationStatus !== 'passed' || outcome.independentVerifier !== true ||
           !/^[a-f0-9]{64}$/.test(outcome.proofDigest ?? '') || !outcome.scope)) {
        throw new Error('PATTERN_PROJECT_MEMORY_PROOF_INVALID');
      }
      // A cached positive outcome must never mask contradictory evidence
      // already replayed from this run. Conflicts require fresh proof.
      const current = outcomes.get(pattern.patternId)?.at(-1);
      if (current && !['supported', 'proven_in_scope'].includes(current.outcome) &&
          ['supported', 'proven_in_scope'].includes(outcome.outcome)) continue;
      patterns.set(pattern.patternId, withScope(pattern,
        PROMOTION_ELIGIBILITY.has(pattern.promotionEligibility) ? pattern.promotionEligibility : 'private_only'));
      outcomes.set(pattern.patternId, [Object.freeze(clone(outcome))]);
      restored++;
    }
    return Object.freeze({ restored });
  }

  async function hydrate() {
    if (typeof journal.hydrate === 'function') await journal.hydrate();
    observations.clear(); patterns.clear(); links.length = 0; challenges.length = 0; outcomes.clear();
    for (const entry of journal.entries ?? []) {
      if (entry.kind !== 'pattern' || entry.input?.schema !== PATTERN_SCHEMA) continue;
      const { event, record } = entry.input;
      if (!record) continue;
      // Legacy records without tenant metadata are internal-only. External
      // tenants never inherit historical unscoped memory.
      const storedScope = record.tenantScope ?? LEGACY_INTERNAL_TENANT_SCOPE;
      if (storedScope !== tenantScope) continue;
      const scopedRecord = withScope(record, PROMOTION_ELIGIBILITY.has(record.promotionEligibility) ? record.promotionEligibility : 'private_only');
      if (event === 'observation_recorded') observations.set(scopedRecord.id, scopedRecord);
      if (event === 'pattern_created') { patterns.set(scopedRecord.patternId, scopedRecord); if (!outcomes.has(scopedRecord.patternId)) outcomes.set(scopedRecord.patternId, []); }
      if (event === 'promotion_eligibility_changed' && patterns.has(scopedRecord.patternId)) patterns.set(scopedRecord.patternId, scopedRecord);
      if (event === 'lineage_linked' && !links.some(x => x.id === scopedRecord.id)) links.push(scopedRecord);
      if (event === 'outcome_recorded') { if (!outcomes.has(scopedRecord.patternId)) outcomes.set(scopedRecord.patternId, []); outcomes.get(scopedRecord.patternId).push(scopedRecord); }
      if (event === 'challenge_recorded' && !challenges.some(x => x.id === scopedRecord.id)) challenges.push(scopedRecord);
    }
    if (restoredProjectMemory) {
      await hydrateProjectMemory(restoredProjectMemory.records, { projectId: restoredProjectMemory.projectId });
    }
    return { observations: observations.size, patterns: patterns.size, links: links.length, challenges: challenges.length };
  }

  return Object.freeze({
    recordObservation, createPattern, linkPatterns, recordOutcome, proposeEvolution, compose, retrieve, discover,
    getPattern, recordChallenge, setPromotionEligibility, hydrate, hydrateProjectMemory, listObservations: () => clone([...observations.values()]), listLineage: () => clone(links),
    listOutcomes: patternId => clone(outcomes.get(patternId) ?? []),
    listChallenges: patternId => clone(challenges.filter(x => !patternId || x.patternId === patternId))
  });
}
