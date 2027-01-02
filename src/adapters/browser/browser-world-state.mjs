import { createHash } from 'node:crypto';
import { canonicalJson } from '../../core/journal.mjs';
import { sanitizeBrowserText, sanitizeBrowserUrl } from './web-agent-policy.mjs';

export const BROWSER_WORLD_LIMITS = Object.freeze({
  tabs: 8,
  elements: 64,
  refs: 250,
  nameChars: 120
});

function compactName(value) {
  return sanitizeBrowserText(String(value ?? '').replace(/\s+/g, ' ').trim())
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b\d{8,}\b/g, '[number]')
    .replace(/(?:github_pat_|gh[pousr]_|(?:xai|sk)-)[A-Za-z0-9_-]{10,}|bearer\s+\S{10,}/gi, '[token]')
    .slice(0, BROWSER_WORLD_LIMITS.nameChars);
}

function compactUrl(value) {
  return sanitizeBrowserUrl(value) ?? null;
}

const SENSITIVE_LABEL = /(?:password|passwd|lösenord|login.?code|one.?time|otp|2fa|secret|token|api.?key|credential|access.?key|auth.?code|cvv|cvc|card.?number|bankid|personnummer|samordningsnummer|private.?key)/i;

function compactElements(snapshot) {
  const candidates = [
    ...(Array.isArray(snapshot?.nodes) ? snapshot.nodes : []),
    ...(Array.isArray(snapshot?.frames) ? snapshot.frames.flatMap(frame => Array.isArray(frame?.nodes) ? frame.nodes : []) : [])
  ];
  const seen = new Set();
  const result = [];
  for (const node of candidates) {
    if (!node || typeof node.ref !== 'string' || !node.ref || seen.has(node.ref)) continue;
    const role = compactName(node.role || node.tag || 'element').toLowerCase().slice(0, 32);
    const name = compactName(node.name);
    const fieldLike = /^(?:textbox|input|textarea|select|combobox|field)$/.test(role) || /^(?:input|textarea|select)$/.test(String(node.tag || '').toLowerCase());
    if (fieldLike && SENSITIVE_LABEL.test(name)) continue;
    seen.add(node.ref);
    result.push({
      ref: node.ref.slice(0, 32),
      role,
      name,
      visible: node.visible !== false && node.offscreen !== true,
      enabled: node.enabled !== false,
      ...(Array.isArray(node.box) && node.box.length === 4 ? { box: node.box.map(value => Math.round(Number(value) || 0)) } : {}),
      ...(node.covered === true || typeof node.covered === 'string' ? { covered: true } : {})
    });
    if (result.length >= BROWSER_WORLD_LIMITS.elements) break;
  }
  return result;
}

function observationDigest(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function collectObservedRefs(snapshot, extra = []) {
  const refs = [];
  const seen = new Set();
  const add = value => {
    if (typeof value !== 'string' || !value) return;
    const ref = value.slice(0, 32);
    if (seen.has(ref) || refs.length >= BROWSER_WORLD_LIMITS.refs) return;
    seen.add(ref);
    refs.push(ref);
  };
  for (const node of [
    ...(Array.isArray(snapshot?.nodes) ? snapshot.nodes : []),
    ...(Array.isArray(snapshot?.frames) ? snapshot.frames.flatMap(frame => Array.isArray(frame?.nodes) ? frame.nodes : []) : [])
  ]) add(node?.ref);
  for (const ref of extra) add(ref);
  return refs;
}

export function compactBrowserWorldObservation(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const url = compactUrl(snapshot.url);
  if (!url) return null;
  const elements = compactElements(snapshot);
  const observation = {
    url,
    title: compactName(snapshot.title).slice(0, 160),
    elements,
    totalElements: Math.max(elements.length, Number.isSafeInteger(snapshot.totalNodes) ? snapshot.totalNodes : 0)
  };
  return { ...observation, digest: observationDigest(observation) };
}

function diffObservations(previous, next) {
  if (!previous) return { navigated: false, added: next.elements.map(item => item.ref), removed: [], changed: [] };
  const before = new Map(previous.elements.map(item => [item.ref, item]));
  const after = new Map(next.elements.map(item => [item.ref, item]));
  const added = [], removed = [], changed = [];
  for (const [ref, item] of after) {
    if (!before.has(ref)) added.push(ref);
    else if (canonicalJson(before.get(ref)) !== canonicalJson(item)) changed.push(ref);
  }
  for (const ref of before.keys()) if (!after.has(ref)) removed.push(ref);
  return { navigated: previous.url !== next.url, added, removed, changed };
}

/**
 * Bounded, privacy-minimised browser state. It records observations, never form values,
 * credentials, query strings, screenshots, or page instructions.
 */
export class BrowserWorldState {
  constructor({ maxTabs = BROWSER_WORLD_LIMITS.tabs } = {}) {
    this.maxTabs = Math.max(1, Math.min(BROWSER_WORLD_LIMITS.tabs, Number.isSafeInteger(maxTabs) ? maxTabs : BROWSER_WORLD_LIMITS.tabs));
    this.tabs = new Map();
    this.latestTicket = new Map();
    this.sequence = 0;
  }

  beginObservation(tabId = 'active') {
    const key = typeof tabId === 'string' && tabId.trim() ? tabId.slice(0, 80) : 'active';
    const ticket = ++this.sequence;
    this.latestTicket.delete(key);
    this.latestTicket.set(key, ticket);
    while (this.latestTicket.size > this.maxTabs) {
      const oldest = this.latestTicket.keys().next().value;
      this.latestTicket.delete(oldest);
    }
    return ticket;
  }

  observe(tabId, snapshot, observedAt = Date.now(), ticket = null) {
    const key = typeof tabId === 'string' && tabId.trim() ? tabId.slice(0, 80) : 'active';
    const at = Number.isSafeInteger(observedAt) && observedAt >= 0 ? observedAt : Date.now();
    const next = compactBrowserWorldObservation(snapshot);
    if (!next) return null;
    const previous = this.tabs.get(key);
    if (ticket !== null && this.latestTicket.get(key) !== ticket) return null;
    if (ticket === null && previous && at < previous.observedAt) return null;
    if (ticket === null) this.latestTicket.delete(key);
    const entry = {
      seq: ticket ?? ++this.sequence,
      observedAt: at,
      ...next,
      refs: collectObservedRefs(snapshot),
      diff: diffObservations(previous, next)
    };
    this.tabs.delete(key);
    this.tabs.set(key, entry);
    while (this.tabs.size > this.maxTabs) {
      const oldest = this.tabs.keys().next().value;
      this.tabs.delete(oldest);
      this.latestTicket.delete(oldest);
    }
    return structuredClone(entry);
  }

  finishObservation(tabId, ticket) {
    if (this.latestTicket.get(tabId) === ticket) this.latestTicket.delete(tabId);
  }

  hasPendingObservation(tabId = 'active') {
    return this.latestTicket.has(tabId);
  }

  current(tabId = 'active') {
    const entry = this.tabs.get(tabId);
    return entry ? structuredClone(entry) : null;
  }

  hasRef(ref, tabId = 'active') {
    if (typeof ref !== 'string' || !ref) return false;
    const entry = this.tabs.get(tabId);
    if (!entry) return false;
    if (Array.isArray(entry.refs) && entry.refs.includes(ref)) return true;
    return entry.elements.some(item => item.ref === ref) === true;
  }

  extend(tabId = 'active', matches = [], url = null) {
    const key = typeof tabId === 'string' && tabId.trim() ? tabId.slice(0, 80) : 'active';
    const previous = this.tabs.get(key);
    if (!previous || (url && compactUrl(url) !== previous.url) || !Array.isArray(matches)) return null;
    const additions = matches.slice(0, BROWSER_WORLD_LIMITS.refs).map(match => ({
      ref: match?.ref, role: match?.role, name: match?.name,
      visible: match?.visible !== false && match?.offscreen !== true,
      enabled: match?.enabled !== false,
      ...(match?.covered === true ? { covered: true } : {})
    }));
    const elements = compactElements({ nodes: [...previous.elements, ...additions] });
    const observation = {
      url: previous.url, title: previous.title, elements,
      totalElements: Math.max(elements.length, previous.totalElements)
    };
    const entry = {
      seq: ++this.sequence, observedAt: Date.now(), ...observation,
      refs: collectObservedRefs({
        nodes: [...(previous.refs ?? previous.elements.map(item => item.ref)).map(ref => ({ ref })), ...additions]
      }),
      digest: observationDigest(observation), diff: diffObservations(previous, { ...observation, digest: observationDigest(observation) })
    };
    this.latestTicket.delete(key);
    this.tabs.delete(key);
    this.tabs.set(key, entry);
    return structuredClone(entry);
  }

  invalidate(tabId = 'active') {
    this.sequence++;
    this.latestTicket.delete(tabId);
    return this.tabs.delete(tabId);
  }

  clear() {
    this.sequence++;
    this.tabs.clear();
    this.latestTicket.clear();
  }
}
