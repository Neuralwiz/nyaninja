/**
 * Bounded exploratory play of a signed NyaNinja artifact.
 *
 * The runner opens that artifact in the existing Browser Run session, looks at
 * the page, and chooses one allowlisted key or visible control at a time.
 * The receipt is always exploration_only. It cannot pass a gameplay contract,
 * replace the claim ledger, or authorize a ready project.
 * The owner's raw goal never leaves this module as text or as browser code.
 */
import { GAMEPLAY_KEYS } from './artifact-gameplay-probe.mjs';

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

/** Deterministic fallback. A start control is clicked at most once, then keys rotate when the page stays still. */
export function chooseExplorationAction(observation, history, offered, intent = deriveExplorationIntent('')) {
  const prior = Array.isArray(history) ? history : [];
  if (!prior.some(step => step?.action?.kind === 'control')) {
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
  }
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

const OBSERVE_EXPRESSION = "JSON.stringify((() => {" +
  "const visible = element => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 4 && rect.height > 4 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0; };" +
  "const text = String(document.body && document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 700);" +
  "const controls = Array.from(document.querySelectorAll('button,[role=\"button\"]')).slice(0, 24).map((element, index) => {" +
  "const rect = element.getBoundingClientRect();" +
  "return { id: 'c' + index, label: String(element.getAttribute('aria-label') || element.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 48), x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), visible: visible(element), disabled: !!element.disabled };" +
  "}).filter(control => control.visible && !control.disabled && control.x >= 0 && control.y >= 0 && control.x < innerWidth && control.y < innerHeight);" +
  "const canvas = Array.from(document.querySelectorAll('canvas')).some(element => element.width > 0 && element.height > 0 && visible(element));" +
  "return { ready: document.readyState !== 'loading', canvas: canvas, text: text, controls: controls, origin: location.origin, pathname: location.pathname };" +
  "})())";

function explorationKeys() {
  return Object.fromEntries(EXPLORATION_KEYS.map(name => [name, GAMEPLAY_KEYS[name]]));
}

function targetFromUrl(artifactUrl) {
  let target;
  try { target = new URL(artifactUrl); }
  catch { return null; }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || String(artifactUrl).length > 4096) return null;
  return target;
}

/** One Browser Run call. The first call navigates; later calls stay on that artifact. */
export function buildExplorationStepCode(artifactUrl, action = null, { navigate = false, timeoutMs = 10_000 } = {}) {
  const target = targetFromUrl(artifactUrl);
  if (!target) throw new Error('EXPLORATION_URL_INVALID');
  const budgetMs = Number.isSafeInteger(timeoutMs) ? Math.min(20_000, Math.max(250, timeoutMs)) : 10_000;
  let encoded = null;
  if (action != null) {
    if (action.kind === 'key' && EXPLORATION_KEYS.includes(action.key) && Object.keys(action).length === 2) encoded = { kind: 'key', key: action.key };
    else if (action.kind === 'control' && CONTROL_ID.test(action.id) && Object.keys(action).length === 2) encoded = { kind: 'control', id: action.id };
    else throw new Error('EXPLORATION_ACTION_NOT_ALLOWLISTED');
  }
  return [
    'async () => {',
    'const DEADLINE = Date.now() + ' + budgetMs + ';',
    'const remaining = () => Math.max(0, DEADLINE - Date.now());',
    'const call = (method, params = {}) => { const left = remaining(); if (left < 100) throw new Error("EXPLORATION_TIME_BUDGET_EXHAUSTED"); return browser.cdp({ method, params, sessionId: "active", timeoutMs: Math.max(100, Math.min(10000, left - 50)) }); };',
    'const release = async (method, params) => { try { await browser.cdp({ method, params, sessionId: "active", timeoutMs: 500 }); } catch {} };',
    'const delay = ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, remaining())));',
    'const KEYS = ' + JSON.stringify(explorationKeys()) + ';',
    'const ACTION = ' + JSON.stringify(encoded) + ';',
    'const read = async () => { const response = await call("Runtime.evaluate", { expression: ' + JSON.stringify(OBSERVE_EXPRESSION) + ', returnByValue: true }); const value = response?.result?.result?.value ?? response?.result?.value ?? null; if (typeof value === "string") { try { return JSON.parse(value); } catch { throw new Error("EXPLORATION_OBSERVATION_INVALID"); } } if (value && typeof value === "object") return value; throw new Error("EXPLORATION_OBSERVATION_UNAVAILABLE"); };',
    'const samePage = observation => observation && observation.origin === ' + JSON.stringify(target.origin) + ' && observation.pathname === ' + JSON.stringify(target.pathname) + ';',
    navigate ? [
      'await call("Page.enable"); await call("Runtime.enable");',
      'await call("Page.navigate", { url: ' + JSON.stringify(target.toString()) + ' });',
      'const deadline = Math.min(DEADLINE, Date.now() + 8000); let opened = null; let readyAt = 0;',
      'while (Date.now() < deadline) { try { const snapshot = await read(); if (samePage(snapshot) && snapshot.ready === true) { if (!readyAt) readyAt = Date.now(); const surface = snapshot.canvas === true || (Array.isArray(snapshot.controls) && snapshot.controls.length > 0); if (surface || Date.now() - readyAt >= 1200) { opened = snapshot; break; } } } catch {} await delay(150); }',
      'if (!opened) throw new Error("EXPLORATION_PAGE_NOT_READY");'
    ].join('\n') : '',
    'let observation = await read();',
    'if (!samePage(observation)) throw new Error("EXPLORATION_ORIGIN_CHANGED");',
    'let executed = false; let reason = null;',
    'if (ACTION && ACTION.kind === "key") {',
    '  const spec = KEYS[ACTION.key]; if (!spec) throw new Error("EXPLORATION_ACTION_NOT_ALLOWLISTED");',
    '  const key = spec.key;',
    '  await call("Input.dispatchKeyEvent", { type: "keyDown", key: key, code: spec.code, windowsVirtualKeyCode: spec.virtualKeyCode });',
    '  try { await delay(180); } finally { await release("Input.dispatchKeyEvent", { type: "keyUp", key: key, code: spec.code, windowsVirtualKeyCode: spec.virtualKeyCode }); }',
    '  await delay(80); executed = true; observation = await read();',
    '  if (!samePage(observation)) throw new Error("EXPLORATION_ORIGIN_CHANGED");',
    '} else if (ACTION && ACTION.kind === "control") {',
    '  const fresh = await read(); if (!samePage(fresh)) throw new Error("EXPLORATION_ORIGIN_CHANGED");',
    '  const control = (fresh.controls || []).find(item => item && item.id === ACTION.id && item.visible !== false && item.disabled !== true && Number.isFinite(item.x) && Number.isFinite(item.y));',
    '  if (!control) reason = "CONTROL_CHANGED";',
    '  else {',
    '    const x = Math.round(control.x), y = Math.round(control.y);',
    '    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x, y: y });',
    '    await call("Input.dispatchMouseEvent", { type: "mousePressed", x: x, y: y, button: "left", buttons: 1, clickCount: 1 });',
    '    try { await delay(40); } finally { await release("Input.dispatchMouseEvent", { type: "mouseReleased", x: x, y: y, button: "left", buttons: 0, clickCount: 1 }); }',
    '    await delay(80); executed = true; observation = await read();',
    '    if (!samePage(observation)) throw new Error("EXPLORATION_ORIGIN_CHANGED");',
    '  }',
    '}',
    'return { type: "artifact_exploration_step", observation: observation, executed: executed, reason: reason };',
    '}'
  ].filter(Boolean).join('\n');
}

function sanitizeObservation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.origin !== 'string' || typeof value.pathname !== 'string' || !value.pathname.startsWith('/')) return null;
  const controls = (Array.isArray(value.controls) ? value.controls : []).slice(0, 24).flatMap(control => {
    if (!control || typeof control !== 'object' || Array.isArray(control)) return [];
    if (!CONTROL_ID.test(control.id) || control.visible === false || control.disabled === true) return [];
    if (!Number.isSafeInteger(control.x) || !Number.isSafeInteger(control.y) || control.x < 0 || control.y < 0 || control.x > 10000 || control.y > 10000) return [];
    return [{ id: control.id, label: String(control.label || '').slice(0, 48), x: control.x, y: control.y, visible: true, disabled: false }];
  });
  return {
    ready: value.ready === true,
    canvas: value.canvas === true,
    text: String(value.text || '').slice(0, 700),
    controls,
    origin: value.origin,
    pathname: value.pathname
  };
}

function stepPayload(result) {
  const raw = result?.status === 'completed' && result.result?.type === 'artifact_exploration_step' ? result.result : null;
  const observation = sanitizeObservation(raw?.observation);
  if (!observation) return null;
  return {
    observation,
    executed: raw.executed === true,
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 64) : null
  };
}

function acceptedRunSteps(steps) {
  if (!Array.isArray(steps) || steps.length > EXPLORATION_MAX_ACTIONS) return null;
  const accepted = [];
  for (const step of steps) {
    const action = step?.action;
    const keyCount = action && typeof action === 'object' ? Object.keys(action).length : 0;
    const keyStep = action?.kind === 'key' && keyCount === 2 && EXPLORATION_KEYS.includes(action.key);
    const controlStep = action?.kind === 'control' && keyCount === 2 && CONTROL_ID.test(action.id);
    if (!Number.isSafeInteger(step?.index) || step.index !== accepted.length || step.changed !== true && step.changed !== false || (!keyStep && !controlStep)) return null;
    accepted.push({
      index: step.index,
      action: keyStep ? { kind: 'key', key: action.key } : { kind: 'control', id: action.id },
      changed: step.changed === true
    });
  }
  return accepted;
}

export function explorationNotRun(reason, goal = '', artifactDigest = null) {
  return {
    schema: EXPLORATION_SCHEMA,
    status: 'not_run',
    verification: 'not_run',
    verdict: 'exploration_only',
    reason: String(reason || 'EXPLORATION_NOT_MEASURED').slice(0, 180),
    artifactDigest: SHA256.test(artifactDigest ?? '') ? artifactDigest : null,
    intent: publicIntent(deriveExplorationIntent(goal)),
    steps: [],
    inputsExecuted: 0,
    observedChanges: 0,
    scope: 'bounded-exploration-not-gameplay-proof'
  };
}

export function sealExplorationRun({ artifactDigest, goal = '', intent = null, steps = [], reason = null } = {}) {
  const accepted = acceptedRunSteps(steps);
  const digestOk = SHA256.test(artifactDigest ?? '');
  if (!accepted || !accepted.length || !digestOk) {
    return explorationNotRun(reason || (!digestOk ? 'EXPLORATION_ARTIFACT_MISMATCH' : 'EXPLORATION_NOT_MEASURED'), goal, digestOk ? artifactDigest : null);
  }
  return {
    schema: EXPLORATION_SCHEMA,
    status: 'measured',
    verification: 'not_run',
    verdict: 'exploration_only',
    reason: typeof reason === 'string' ? reason.slice(0, 180) : null,
    artifactDigest,
    intent: publicIntent(intent ?? deriveExplorationIntent(goal)),
    steps: accepted,
    inputsExecuted: accepted.length,
    observedChanges: accepted.filter(step => step.changed).length,
    scope: 'bounded-exploration-not-gameplay-proof'
  };
}

function browserFailure(error) {
  const message = String(error?.message ?? error ?? '');
  return /^[A-Z0-9_:-]{1,120}$/.test(message) ? message : 'EXPLORATION_BROWSER_FAILED';
}

/**
 * Watch the signed artifact and play it one allowlisted action at a time.
 * A green contract cannot be produced here.
 */
export async function runArtifactExploration({
  executeBrowser, artifactUrl, artifactDigest, goal = '', maxActions = 6, maxMs = 12_000, now = () => Date.now(), signal = null, emit = () => {}
} = {}) {
  const intent = deriveExplorationIntent(goal);
  if (typeof executeBrowser !== 'function') return explorationNotRun('EXPLORATION_BROWSER_REQUIRED', goal, artifactDigest);
  if (!SHA256.test(artifactDigest ?? '') || !targetFromUrl(artifactUrl)) return explorationNotRun('EXPLORATION_ARTIFACT_MISMATCH', goal, artifactDigest);
  const max = Math.min(EXPLORATION_MAX_ACTIONS, Math.max(1, Math.trunc(maxActions) || 6));
  const budget = Math.min(20_000, Math.max(1000, Math.trunc(maxMs) || 12_000));
  const started = now();
  const stopAt = started + budget;
  emit({ type: 'gameplay.exploration_started', artifactDigest, stepCount: max, profile: intent.profile, objective: intent.objective });
  const finish = (steps, reason) => {
    const sealed = sealExplorationRun({ artifactDigest, goal, intent, steps, reason });
    emit({
      type: 'gameplay.exploration_completed', artifactDigest, status: sealed.status, verdict: sealed.verdict,
      inputsExecuted: sealed.inputsExecuted, observedChanges: sealed.observedChanges, reason: sealed.reason
    });
    return sealed;
  };
  if (signal?.aborted) return finish([], 'ABORTED');
  let observation;
  try {
    const openBudget = Math.max(250, Math.min(20_000, stopAt - now()));
    const opened = await executeBrowser(buildExplorationStepCode(artifactUrl, null, { navigate: true, timeoutMs: openBudget }));
    if (opened?.status === 'error') return finish([], browserFailure(opened.error));
    observation = stepPayload(opened)?.observation ?? null;
    if (!observation) return finish([], 'EXPLORATION_STEP_INVALID');
    if (now() >= stopAt) return finish([], 'TIME_BUDGET_EXHAUSTED');
  } catch (error) {
    return finish([], browserFailure(error));
  }
  const target = targetFromUrl(artifactUrl);
  if (!observation?.ready || (observation.canvas !== true && observation.controls.length === 0)) return finish([], 'NO_OBSERVABLE_GAME_SURFACE');
  if (observation.origin !== target.origin || observation.pathname !== target.pathname) return finish([], 'EXPLORATION_ORIGIN_CHANGED');
  const history = [];
  const steps = [];
  let reason = null;
  for (let index = 0; index < max; index += 1) {
    if (signal?.aborted) { reason = 'ABORTED'; break; }
    if (now() + 500 >= stopAt) { reason = 'TIME_BUDGET_EXHAUSTED'; break; }
    const offered = explorationActions(observation);
    const action = chooseExplorationAction(observation, history, offered, intent);
    if (!validExplorationAction(action, offered)) { reason = 'DECISION_NOT_ALLOWLISTED'; break; }
    const before = explorationFingerprint(observation);
    let payload;
    try {
      const stepBudget = Math.max(250, Math.min(20_000, stopAt - now()));
      const result = await executeBrowser(buildExplorationStepCode(artifactUrl, action.kind === 'key'
        ? { kind: 'key', key: action.key } : { kind: 'control', id: action.id }, { navigate: false, timeoutMs: stepBudget }));
      if (result?.status === 'error') { reason = browserFailure(result.error); break; }
      payload = stepPayload(result);
    } catch (error) {
      reason = browserFailure(error);
      break;
    }
    if (!payload) { reason = 'EXPLORATION_STEP_INVALID'; break; }
    if (!payload.executed) { reason = payload.reason || 'EXPLORATION_STEP_INVALID'; break; }
    if (payload.observation.origin !== target.origin || payload.observation.pathname !== target.pathname) { reason = 'EXPLORATION_ORIGIN_CHANGED'; break; }
    const changed = before !== explorationFingerprint(payload.observation);
    const recorded = { index, action: action.kind === 'key' ? { kind: 'key', key: action.key } : { kind: 'control', id: action.id }, changed };
    steps.push(recorded);
    history.push({ ...recorded, beforeFingerprint: before, afterFingerprint: explorationFingerprint(payload.observation) });
    observation = payload.observation;
    if (now() >= stopAt) { reason = 'TIME_BUDGET_EXHAUSTED'; break; }
  }
  if (!steps.length) return finish([], reason || 'EXPLORATION_NOT_MEASURED');
  return finish(steps, reason);
}

export function explorationStatusLabel(event) {
  if (event?.type === 'gameplay.exploration_started') return 'Provar om spelet reagerar på riktiga tryck';
  if (event?.type !== 'gameplay.exploration_completed') return null;
  if (event.status === 'measured') {
    const changes = Number.isSafeInteger(event.observedChanges) ? event.observedChanges : 0;
    const inputs = Number.isSafeInteger(event.inputsExecuted) ? event.inputsExecuted : 0;
    return 'Sidan reagerade på ' + changes + ' av ' + inputs + ' tryck · detta är inte ett godkänt speltest';
  }
  return 'Provningen gav ingen mätning · inte ett godkänt speltest';
}
