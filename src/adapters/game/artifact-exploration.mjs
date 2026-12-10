/**
 * Bounded exploratory play of a signed NyaNinja artifact.
 *
 * The lane may choose allowlisted keys and notice when the page stops changing.
 * Its receipt is always exploration_only. It cannot pass a gameplay contract,
 * replace the claim ledger, or authorize a ready project.
 * The owner's raw goal never leaves this module as text or as browser code.
 */
export const EXPLORATION_SCHEMA = 'nyaninja/artifact-exploration/v1';
export const EXPLORATION_MAX_ACTIONS = 8;
export const EXPLORATION_KEYS = Object.freeze([
  'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Space', 'Enter', 'KeyW', 'KeyA', 'KeyS', 'KeyD'
]);
const PROFILES = Object.freeze(['platformer', 'shooter', 'arpg', 'puzzle', 'exploration', 'general']);
const OBJECTIVES = Object.freeze(['combat', 'collect', 'interact', 'explore', 'traverse', 'progress']);
const SHA256 = /^[a-f0-9]{64}$/;
const CONTROL_ID = /^c(?:[0-9]|1[0-9]|2[0-3])$/;
const START = /^\s*(?:start|play|spela|börja|starta|new game)(?:[\s!.]+.*)?$/i;
const PREFERRED = Object.freeze({
  platformer: ['ArrowRight', 'Space', 'ArrowUp', 'ArrowLeft', 'KeyD', 'KeyW', 'KeyA', 'ArrowDown', 'KeyS', 'Enter'],
  shooter: ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'Enter', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'],
  arpg: ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Space', 'Enter', 'KeyW', 'KeyA', 'KeyS', 'KeyD'],
  puzzle: ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Enter', 'Space', 'KeyW', 'KeyD', 'KeyS', 'KeyA'],
  exploration: ['KeyW', 'KeyD', 'KeyS', 'KeyA', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Enter', 'Space'],
  general: ['ArrowRight', 'ArrowUp', 'Space', 'ArrowLeft', 'ArrowDown', 'Enter', 'KeyW', 'KeyD', 'KeyA', 'KeyS']
});
const CONTROL_PRIORITY = Object.freeze({
  combat: ['attack', 'fight', 'fire', 'shoot', 'strike', 'attackera', 'slå'],
  collect: ['collect', 'pickup', 'loot', 'plocka', 'samla', 'ta upp'],
  interact: ['interact', 'use', 'open', 'unlock', 'interagera', 'öppna', 'använd'],
  explore: ['explore', 'continue', 'next', 'map', 'utforska', 'fortsätt'],
  traverse: ['jump', 'hoppa', 'continue', 'play', 'start'],
  progress: ['continue', 'play', 'start', 'next', 'spela', 'fortsätt']
});

function publicIntent(intent) {
  return {
    profile: PROFILES.includes(intent?.profile) ? intent.profile : 'general',
    objective: OBJECTIVES.includes(intent?.objective) ? intent.objective : 'progress'
  };
}

/** Fixed labels only. The raw owner sentence is not returned. */
export function deriveExplorationIntent(goal = '') {
  const text = String(goal || '').slice(0, 12_000).toLocaleLowerCase('sv-SE');
  const profile = /\b(?:platformer|plattform(?:s?spel)?|hopp(?:a|ning)?|jump)\b/u.test(text) ? 'platformer'
    : /\b(?:shooter|fps|first.person|skjut|skott|vapen)\b/u.test(text) ? 'shooter'
    : /\b(?:diablo|action.?rpg|arpg|hack.and.slash|rollspel)\b/u.test(text) ? 'arpg'
    : /\b(?:pussel|puzzle|logik)\b/u.test(text) ? 'puzzle'
    : /\b(?:utforsk|explor|äventyr|adventure)\b/u.test(text) ? 'exploration'
    : 'general';
  const objective = /\b(?:boss|besegra|defeat|fight|combat|strid|attack|attackera|shooter|fps|skjut|fiende|enemy)\b/u.test(text) ? 'combat'
    : /\b(?:samla|collect|plocka|hämta|loot|föremål|item)\b/u.test(text) ? 'collect'
    : /\b(?:pussel|puzzle|öppna|unlock|nyckel|switch|spak)\b/u.test(text) ? 'interact'
    : /\b(?:utforsk|explor|hitta|discover|äventyr)\b/u.test(text) ? 'explore'
    : /\b(?:hopp|jump|plattform|platformer)\b/u.test(text) ? 'traverse'
    : 'progress';
  return {
    profile,
    objective,
    preferredKeys: PREFERRED[profile],
    controlPriority: CONTROL_PRIORITY[objective]
  };
}

export function explorationFingerprint(observation) {
  const controls = Array.isArray(observation?.controls) ? observation.controls.slice(0, 24) : [];
  return JSON.stringify({
    text: String(observation?.text || '').replace(/\s+/g, ' ').slice(0, 700),
    canvas: observation?.canvas === true,
    controls: controls.map(control => [String(control?.label || '').slice(0, 48), control?.visible !== false, control?.disabled === true])
  });
}

export function explorationActions(observation) {
  const keys = EXPLORATION_KEYS.map(key => ({ kind: 'key', key }));
  const controls = (Array.isArray(observation?.controls) ? observation.controls : [])
    .filter(control => control && control.visible !== false && control.disabled !== true && CONTROL_ID.test(control.id))
    .slice(0, 6)
    .map(control => ({ kind: 'control', id: control.id }));
  return [...keys, ...controls];
}

export function validExplorationAction(action, offered) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return false;
  const names = Object.keys(action).sort().join(',');
  const list = Array.isArray(offered) ? offered : [];
  if (action.kind === 'key') {
    return names === 'key,kind' && EXPLORATION_KEYS.includes(action.key) && list.some(item => item?.kind === 'key' && item.key === action.key);
  }
  if (action.kind === 'control') {
    return names === 'id,kind' && CONTROL_ID.test(action.id) && list.some(item => item?.kind === 'control' && item.id === action.id);
  }
  return false;
}

/** Deterministic fallback. An unchanged page rotates away from the last unused keys. */
export function chooseExplorationAction(observation, history, offered, intent = deriveExplorationIntent('')) {
  const labels = (Array.isArray(observation?.controls) ? observation.controls : []).filter(control => control?.visible !== false && control?.disabled !== true);
  const start = labels.find(control => START.test(String(control?.label || '')));
  if (start) {
    const action = (offered || []).find(item => item?.kind === 'control' && item.id === start.id);
    if (action) return action;
  }
  for (const token of intent?.controlPriority || []) {
    const match = labels.find(control => String(control?.label || '').toLocaleLowerCase('sv-SE').includes(token));
    const action = match && (offered || []).find(item => item?.kind === 'control' && item.id === match.id);
    if (action) return action;
  }
  const prior = Array.isArray(history) ? history : [];
  const last = prior.at(-1);
  const unchanged = Boolean(last && last.afterFingerprint === last.beforeFingerprint);
  const recent = new Set(prior.slice(-3).filter(step => step?.changed !== true).map(step => step?.action?.key).filter(key => EXPLORATION_KEYS.includes(key)));
  const ordered = (Array.isArray(intent?.preferredKeys) ? intent.preferredKeys : EXPLORATION_KEYS).filter(key => EXPLORATION_KEYS.includes(key));
  const pool = unchanged ? ordered.filter(key => !recent.has(key)) : ordered;
  const usable = pool.length ? pool : ordered;
  const key = usable[prior.length % usable.length] || EXPLORATION_KEYS[prior.length % EXPLORATION_KEYS.length];
  return (offered || []).find(item => item?.kind === 'key' && item.key === key) || (offered || []).find(item => item?.kind === 'key') || null;
}

function acceptedPressSteps(steps) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > EXPLORATION_MAX_ACTIONS) return null;
  const accepted = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return null;
    if (Object.keys(step).some(key => !['type', 'key', 'durationMs'].includes(key))) return null;
    const durationMs = step.durationMs ?? 180;
    if (step.type !== 'press' || !EXPLORATION_KEYS.includes(step.key) || !Number.isSafeInteger(durationMs) || durationMs < 40 || durationMs > 1200) return null;
    accepted.push({ type: 'press', key: step.key, durationMs });
  }
  return accepted;
}

/**
 * One-shot key plan for the existing artifact probe.
 * Control clicks stay in chooseExplorationAction for a caller that can see the page;
 * this plan only emits probe press steps, because that probe cannot click arbitrary controls.
 */
export function planExplorationProbeSteps({ goal = '', observations = [], maxActions = 6 } = {}) {
  const intent = deriveExplorationIntent(goal);
  const max = Math.min(EXPLORATION_MAX_ACTIONS, Math.max(1, Math.trunc(maxActions) || 6));
  const history = [];
  const steps = [];
  const seen = Array.isArray(observations) ? observations.slice(0, max + 1) : [];
  for (let index = 0; index < max; index += 1) {
    const observation = seen[index] && typeof seen[index] === 'object' && !Array.isArray(seen[index]) ? seen[index] : { text: '', canvas: false, controls: [] };
    const offered = explorationActions(observation).filter(action => action.kind === 'key');
    const action = chooseExplorationAction(observation, history, offered, intent);
    if (!validExplorationAction(action, offered) || action.kind !== 'key') break;
    const beforeFingerprint = explorationFingerprint(observation);
    const next = seen[index + 1];
    const afterFingerprint = next && typeof next === 'object' ? explorationFingerprint(next) : beforeFingerprint;
    steps.push({ type: 'press', key: action.key, durationMs: 180 });
    history.push({ action: { kind: 'key', key: action.key }, beforeFingerprint, afterFingerprint, changed: beforeFingerprint !== afterFingerprint });
  }
  return {
    schema: EXPLORATION_SCHEMA,
    intent: publicIntent(intent),
    steps,
    verdict: 'exploration_only'
  };
}

function blankExploration(reason, artifactDigest, intent) {
  return {
    schema: EXPLORATION_SCHEMA,
    status: 'not_run',
    verification: 'not_run',
    verdict: 'exploration_only',
    reason,
    artifactDigest: SHA256.test(artifactDigest ?? '') ? artifactDigest : null,
    intent: publicIntent(intent),
    steps: [],
    inputsExecuted: 0,
    visualFrameChanged: false,
    scope: 'bounded-exploration-not-gameplay-proof'
  };
}

/** Force a probe summary down to an exploration receipt. A contract pass cannot survive. */
export function sealExplorationObservation(probeSummary, { artifactDigest, intent, steps } = {}) {
  const planned = acceptedPressSteps(steps);
  if (!planned) return blankExploration('EXPLORATION_STEPS_INVALID', artifactDigest, intent);
  const digestOk = SHA256.test(artifactDigest ?? '');
  const bound = digestOk && probeSummary?.artifactDigest === artifactDigest;
  const inputs = Number.isSafeInteger(probeSummary?.inputsExecuted) ? probeSummary.inputsExecuted : 0;
  const measured = bound && inputs >= planned.length && probeSummary?.status && probeSummary.status !== 'not_run';
  if (!measured) {
    return {
      ...blankExploration(!digestOk || !bound ? 'EXPLORATION_ARTIFACT_MISMATCH' : String(probeSummary?.reason || 'EXPLORATION_NOT_MEASURED').slice(0, 180), artifactDigest, intent),
      steps: planned
    };
  }
  return {
    schema: EXPLORATION_SCHEMA,
    status: 'measured',
    verification: 'not_run',
    verdict: 'exploration_only',
    reason: null,
    artifactDigest,
    intent: publicIntent(intent),
    steps: planned,
    inputsExecuted: inputs,
    visualFrameChanged: probeSummary?.visualFrameChanged === true,
    scope: 'bounded-exploration-not-gameplay-proof'
  };
}

export function isExplorationOnlyEvidence(output) {
  return output?.schema === EXPLORATION_SCHEMA || output?.verdict === 'exploration_only';
}
