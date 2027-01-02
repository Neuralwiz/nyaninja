/**
 * Minimal sufficient decision context over the derived incremental index.
 * Unchanged segments are reused when source digest, revision and dependency
 * edges still match. Authoritative and verified sources outrank model claims.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { estimateTokens } from './incremental-memory-index.mjs';

export const INCREMENTAL_CONTEXT_SCHEMA = 'nyaninja/incremental-context/v1';

const AUTHORITY_RANK = Object.freeze({
  owner: 0, verified: 1, receipt: 2, source: 3, unverified: 4, model: 5
});
const digestValue = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const clone = value => structuredClone(value);

const segmentCache = new Map();

function authorityOf(segment) {
  return AUTHORITY_RANK[segment?.authority] ?? 9;
}

function tokensOf(text) {
  return estimateTokens(text);
}

function relevanceScore(segment, goal) {
  const text = String(segment?.text ?? '').toLocaleLowerCase('sv');
  const needle = String(goal ?? '').toLocaleLowerCase('sv');
  if (!needle) return segment?.pinned === true ? 2 : 1;
  const terms = needle.split(/[^\p{L}\p{N}]+/u).filter(term => term.length >= 3);
  const hits = terms.filter(term => text.includes(term)).length;
  return hits * 10 + (segment?.pinned === true ? 3 : 0) + (segment?.verified === true ? 2 : 0);
}

export function segmentIdentity(segment) {
  return {
    id: segment.id,
    digest: segment.digest,
    revision: segment.revision,
    dependencies: Array.isArray(segment.dependencies) ? segment.dependencies : []
  };
}

export function canReuseSegment(previous, next) {
  if (!previous || !next) return false;
  return previous.id === next.id &&
    previous.digest === next.digest &&
    previous.revision === next.revision &&
    canonicalJson(previous.dependencies ?? []) === canonicalJson(next.dependencies ?? []) &&
    previous.status !== 'tombstoned' &&
    next.status !== 'tombstoned' &&
    next.status !== 'needs_reverification';
}

export function reuseContextSegments(previousSegments, nextSegments) {
  const prior = new Map((Array.isArray(previousSegments) ? previousSegments : []).map(item => [item.id, item]));
  let reused = 0;
  let rebuilt = 0;
  const segments = (Array.isArray(nextSegments) ? nextSegments : []).map(segment => {
    const cached = prior.get(segment.id) ?? segmentCache.get(segment.id);
    if (canReuseSegment(cached, segment) && typeof cached.rendered === 'string') {
      reused += 1;
      return { ...segment, rendered: cached.rendered, reused: true };
    }
    rebuilt += 1;
    const rendered = typeof segment.rendered === 'string' ? segment.rendered : String(segment.text ?? '');
    const stored = { ...segment, rendered, reused: false };
    segmentCache.set(segment.id, stored);
    return stored;
  });
  return { segments, reused, rebuilt };
}

export function assembleMinimalDecisionContext({
  goal = '',
  segments = [],
  maxChars = 6_000,
  maxSegments = 40
} = {}) {
  const started = Date.now();
  const live = (Array.isArray(segments) ? segments : [])
    .filter(segment => segment && segment.status !== 'tombstoned' && segment.status !== 'needs_reverification');
  const ranked = [...live].sort((left, right) =>
    authorityOf(left) - authorityOf(right) ||
    relevanceScore(right, goal) - relevanceScore(left, goal) ||
    (right.revision ?? 0) - (left.revision ?? 0)
  );
  const selected = [];
  let used = 0;
  for (const segment of ranked) {
    if (selected.length >= maxSegments) break;
    const rendered = typeof segment.rendered === 'string' ? segment.rendered : String(segment.text ?? '');
    if (!rendered) continue;
    if (used + rendered.length + 1 > maxChars && selected.length) break;
    selected.push({ ...segment, rendered });
    used += rendered.length + 1;
  }
  const content = selected.map(item => item.rendered).join('\n');
  return {
    schema: INCREMENTAL_CONTEXT_SCHEMA,
    content,
    selected: selected.map(item => item.id),
    omitted: live.length - selected.length,
    chars: content.length,
    tokens: tokensOf(content),
    latencyMs: Date.now() - started,
    digest: digestValue(selected.map(segmentIdentity))
  };
}

export function compactContextSegments(segments, {
  previous = [],
  changedIds = [],
  maxChars = 6_000,
  goal = ''
} = {}) {
  const changed = new Set(changedIds);
  const prior = new Map((Array.isArray(previous) ? previous : []).map(item => [item.id, item]));
  const next = (Array.isArray(segments) ? segments : []).map(segment => {
    const cached = prior.get(segment.id);
    if (!changed.has(segment.id) && canReuseSegment(cached, segment)) {
      return { ...segment, rendered: cached.rendered, reused: true };
    }
    return { ...segment, reused: false };
  });
  const reused = reuseContextSegments(previous, next);
  const assembled = assembleMinimalDecisionContext({
    goal, segments: reused.segments, maxChars
  });
  return {
    ...assembled,
    reused: reused.reused,
    rebuilt: reused.rebuilt,
    invalidated: next.filter(item => item.status === 'needs_reverification' || item.status === 'tombstoned').map(item => item.id)
  };
}

export function projectMemorySegments(records, { missionId = null } = {}) {
  return (Array.isArray(records) ? records : []).map(record => {
    const verified = record?.by === 'owner' ||
      ['nyaninja/causal-lesson-memory/v1', 'nyaninja/verified-experience-memory/v1'].includes(record?.metadata?.schema);
    const sourceMission = typeof record?.source?.missionId === 'string' ? record.source.missionId : null;
    const rendered = '[' + record.id + '] ' + String(record.kind ?? '').toUpperCase() + ' · ' +
      (record.by === 'owner' ? 'OWNER' : 'AGENT') +
      (record.pinned ? ' · PINNED' : '') +
      (sourceMission ? ' · MISSION ' + sourceMission + (missionId && sourceMission !== missionId ? ' · OTHER MISSION' : '') : '') +
      ' · ' + String(record.updatedAt ?? '').slice(0, 10) + ': ' + JSON.stringify(record.text);
    return {
      id: record.id,
      memoryType: 'project',
      digest: digestValue({
        id: record.id, kind: record.kind, text: record.text, by: record.by,
        status: record.status, pinned: record.pinned === true, updatedAt: record.updatedAt ?? null,
        metadata: record.metadata ?? null
      }),
      revision: Number.isSafeInteger(record.revision) ? record.revision : Math.max(1, Date.parse(record.updatedAt ?? '') || 1),
      dependencies: record.supersedes ? [{ id: record.supersedes, digest: null, revision: null }] : [],
      text: String(record.text ?? ''),
      rendered,
      authority: record.by === 'owner' ? 'owner' : verified ? 'verified' : 'unverified',
      verified,
      pinned: record.pinned === true,
      status: record.status === 'active' ? (record.indexStatus ?? 'active') : 'tombstoned'
    };
  });
}

export function conversationSegments(missions, missionEvents, { projectId, currentMissionId } = {}) {
  const eventMap = new Map();
  for (const entry of Array.isArray(missionEvents) ? missionEvents : []) {
    if (entry?.projectId === projectId && typeof entry.missionId === 'string') {
      eventMap.set(entry.missionId, entry.events ?? []);
    }
  }
  return (Array.isArray(missions) ? missions : [])
    .filter(mission => mission?.projectId === projectId && mission.missionId !== currentMissionId)
    .map(mission => {
      const events = eventMap.get(mission.missionId) ?? [];
      const digest = digestValue({
        missionId: mission.missionId,
        updatedAt: mission.updatedAt ?? null,
        lastSeq: mission.lastSeq ?? events.at(-1)?.seq ?? 0,
        state: mission.state ?? null
      });
      return {
        id: 'mission:' + mission.missionId,
        memoryType: 'conversation',
        digest,
        revision: Number.isSafeInteger(mission.lastSeq) && mission.lastSeq > 0 ? mission.lastSeq : 1,
        dependencies: [],
        text: String(mission.goal ?? ''),
        authority: 'unverified',
        status: 'active',
        mission
      };
    });
}

export function measureContextQuality({ fixture, assembled }) {
  const labels = Array.isArray(fixture?.relevant) ? fixture.relevant : [];
  const content = String(assembled?.content ?? '');
  const retained = labels.filter(fact => content.includes(fact));
  const retrieved = Array.isArray(assembled?.selected) ? assembled.selected : [];
  const relevantIds = new Set(Array.isArray(fixture?.relevantIds) ? fixture.relevantIds : []);
  const hits = retrieved.filter(id => relevantIds.has(id));
  return {
    relevantRetained: retained.length,
    relevantTotal: labels.length,
    qualityPerToken: assembled?.tokens ? retained.length / assembled.tokens : 0,
    recall: relevantIds.size ? hits.length / relevantIds.size : 1,
    precision: retrieved.length ? hits.length / retrieved.length : 1,
    tokens: assembled?.tokens ?? tokensOf(content),
    chars: assembled?.chars ?? content.length
  };
}

export function countAvoidedModelCalls({ lostFactsBefore = 0, lostFactsAfter = 0 } = {}) {
  const neededBefore = lostFactsBefore > 0 ? 1 : 0;
  const neededAfter = lostFactsAfter > 0 ? 1 : 0;
  return {
    modelCallSitesNeededBefore: neededBefore,
    modelCallSitesNeededAfter: neededAfter,
    unnecessaryModelCallsAvoided: Math.max(0, neededBefore - neededAfter)
  };
}

export function cachedSegment(id) {
  const value = segmentCache.get(id);
  return value ? clone(value) : null;
}
