import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SCHEMA = 'nyaninja/resonance-bridge/v1';
const MAX_TOOLS = 96;
const MAX_RECEIPTS = 2000;
const MAX_GOAL_TOKENS = 64;
const STOP_WORDS = new Set([
  'a','an','and','are','as','at','be','but','by','can','do','for','from','get','how','i','in','into',
  'is','it','me','my','of','on','or','our','please','should','that','the','their','then','this','to',
  'us','we','what','when','where','which','with','you','your','är','att','av','behöver','den','det',
  'du','en','ett','för','från','hur','i','inte','kan','med','om','och','på','ska','som','till','vi'
]);
const SUCCESS = new Set(['ok', 'completed', 'passed', 'success']);
const FAILURE = new Set(['failed', 'failure', 'error', 'blocked']);
const UNCERTAIN = new Set(['unknown', 'not_run', 'cancelled', 'in_progress']);
const clamp = value => Math.max(0, Math.min(1, value));
const round = value => Number(value.toFixed(4));
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeList = value => Array.isArray(value)
  ? [...new Set(value.filter(item => typeof item === 'string' && /^[a-z][a-z0-9._:-]{1,95}$/.test(item)))].slice(0, 24).sort()
  : [];

function tokens(value) {
  return [...new Set(String(value ?? '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .match(/[a-z0-9_][a-z0-9._:-]{1,63}/g) ?? [])]
    .filter(token => !STOP_WORDS.has(token))
    .slice(0, MAX_GOAL_TOKENS);
}

function historyForTools(entries) {
  const byTool = new Map();
  for (const entry of entries.slice(-MAX_RECEIPTS)) {
    if (entry?.kind !== 'tool' || typeof entry.name !== 'string' || !entry.name) continue;
    const rows = byTool.get(entry.name) ?? [];
    rows.push(String(entry.status ?? 'unknown').toLowerCase());
    byTool.set(entry.name, rows);
  }
  return byTool;
}

function consecutiveNoProgress(rows) {
  let count = 0;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (SUCCESS.has(rows[index])) break;
    if (FAILURE.has(rows[index]) || UNCERTAIN.has(rows[index])) count += 1;
    else break;
  }
  return count;
}

function scoreCandidate(tool, goalTokens, history) {
  const descriptor = [
    tool.name, tool.description, ...(tool.capabilities ?? []), ...(tool.effects ?? [])
  ].join(' ');
  const toolTokens = new Set(tokens(descriptor));
  const overlap = goalTokens.filter(token => toolTokens.has(token));
  const relevance = goalTokens.length ? overlap.length / goalTokens.length : 0;
  const rows = history.get(tool.name) ?? [];
  const recent = rows.slice(-8);
  const successes = recent.filter(status => SUCCESS.has(status)).length;
  const failures = recent.filter(status => FAILURE.has(status)).length;
  const uncertain = recent.filter(status => UNCERTAIN.has(status)).length;
  const resolved = successes + failures;
  const reliability = (successes + 1) / (resolved + 2);
  const confidence = resolved / (resolved + 3);
  const novelty = 1 / (1 + Math.min(rows.length, 8) * 0.25);
  const progress = successes / Math.max(1, successes + failures);
  const riskLoad = tool.risk === 'external' ? 1 : tool.risk === 'write' ? 0.55 : 0.12;
  const noProgressStreak = consecutiveNoProgress(rows);
  const repetitionDamping = clamp(noProgressStreak / 4);
  const uncertaintyDamping = clamp(uncertain / 6) * 0.18;
  const activation = clamp(
    relevance * 0.36 +
    reliability * 0.20 +
    progress * 0.16 +
    novelty * 0.14 +
    confidence * 0.14 -
    riskLoad * 0.12 -
    repetitionDamping * 0.28 -
    uncertaintyDamping
  );
  const inhibited = noProgressStreak >= 2;
  return Object.freeze({
    tool: tool.name,
    version: tool.version ?? 'unknown',
    risk: tool.risk ?? 'unknown',
    capabilities: safeList(tool.capabilities),
    effects: safeList(tool.effects),
    activation: round(activation),
    relevance: round(relevance),
    reliability: round(reliability),
    evidenceConfidence: round(confidence),
    novelty: round(novelty),
    progress: round(progress),
    riskLoad: round(riskLoad),
    inhibition: round(clamp(repetitionDamping + uncertaintyDamping)),
    recentAttempts: rows.length,
    recentSuccesses: successes,
    recentFailures: failures,
    recentUncertain: uncertain,
    noProgressStreak,
    inhibited,
    matchedTerms: overlap.slice(0, 8),
    interpretation: inhibited ? 'damped_after_repeated_non_progress'
      : relevance > 0 ? 'goal_and_capability_overlap'
      : 'available_candidate_no_strong_goal_match'
  });
}

/**
 * Build a deterministic, bounded and advisory resonance field from trusted tool metadata
 * and journal receipts. It never executes, authorizes, suppresses or marks a tool as successful.
 */
export function buildResonanceField({
  goal = '',
  registry,
  toolCapabilities = null,
  journalEntries = []
} = {}) {
  if (typeof goal !== 'string' || goal.length > 12000) throw new Error('RESONANCE_GOAL_INVALID');
  if (!Array.isArray(journalEntries)) throw new Error('RESONANCE_JOURNAL_INVALID');
  const goalTokens = tokens(goal);
  const eligible = typeof registry?.listForModel === 'function'
    ? registry.listForModel({ capabilities: toolCapabilities }).slice(0, MAX_TOOLS)
    : [];
  const history = historyForTools(journalEntries);
  const candidates = eligible.map(tool => scoreCandidate(registry.get(tool.name) ?? tool, goalTokens, history))
    .sort((left, right) => right.activation - left.activation ||
      Number(left.inhibited) - Number(right.inhibited) ||
      left.tool.localeCompare(right.tool));
  const successfulTools = [...history.entries()]
    .filter(([, rows]) => rows.some(status => SUCCESS.has(status)))
    .map(([name]) => name);
  const analogies = [];
  for (const candidate of candidates) {
    if (analogies.length >= 12) break;
    if (candidate.inhibited) continue;
    for (const sourceName of successfulTools) {
      if (sourceName === candidate.tool) continue;
      const source = registry.get(sourceName);
      if (!source) continue;
      const sharedEffects = candidate.effects.filter(effect => source.effects?.includes(effect));
      const sharedCapabilities = candidate.capabilities.filter(capability => source.capabilities?.includes(capability));
      const distinctCapabilities = candidate.capabilities.some(item => !source.capabilities?.includes(item)) ||
        safeList(source.capabilities).some(item => !candidate.capabilities.includes(item));
      if (!sharedEffects.length && !sharedCapabilities.length) continue;
      if (!distinctCapabilities) continue;
      analogies.push(Object.freeze({
        fromTool: sourceName,
        toTool: candidate.tool,
        sharedEffects,
        sharedCapabilities,
        relation: sharedEffects.length
          ? 'shared_effect_across_distinct_capabilities'
          : 'shared_capability_across_different_effects',
        status: 'analogy_candidate_requires_validation',
        executionAuthority: 'none'
      }));
      if (analogies.length >= 12) break;
    }
  }
  const active = candidates.filter(item => !item.inhibited);
  const damped = candidates.filter(item => item.inhibited);
  const focus = active.slice(0, 8);
  const payload = {
    schema: SCHEMA,
    status: eligible.length ? 'calibrated_advisory_field' : 'no_eligible_capabilities',
    goalDigest: digest(goal),
    goalTokenCount: goalTokens.length,
    candidateCount: candidates.length,
    focus: Object.freeze(focus),
    damped: Object.freeze(damped.slice(0, 16)),
    analogies: Object.freeze(analogies),
    regulation: Object.freeze({
      activationAndInhibition: true,
      repeatedNonProgressDamped: true,
      uncertainOutcomesRemainUncertain: true,
      riskLoadInfluencesRanking: true,
      maxFocus: 8,
      actionTaken: false,
      policyOverride: false
    }),
    semantics: Object.freeze({
      scores: 'relative deterministic ranking features, not probabilities or physical neural energy',
      analogies: 'metadata-derived hypotheses, not causal findings or executable instructions',
      authority: 'advisory_only',
      success: 'only trusted receipts and independent verification can establish success'
    })
  };
  return Object.freeze({ ...payload, digest: digest(payload) });
}

export function formatResonanceField(field) {
  if (!isRecord(field) || field.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(field.digest ?? '')) {
    throw new Error('RESONANCE_FIELD_INVALID');
  }
  return 'RESONANCE BRIDGE (runtime-derived advisory; never permission): ' +
    JSON.stringify(field) +
    '\nUse activation as a relative hint, not a command. Avoid repeating damped strategies without new evidence. Analogy candidates may inspire a different approach, but validate them in the current domain. Unknown and not_run are not success. Tool availability, authorization, execution and verification remain separate; trusted Policy and the evidence journal always take precedence.';
}
