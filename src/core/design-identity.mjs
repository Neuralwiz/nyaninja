/**
 * Adaptive design identity for one project. This is a typed projection over the
 * existing workspace and project-memory path, not a second design store.
 * Unknown fields stay unknown. A later revision keeps the previous identity
 * unless the owner asked to change it.
 */
import { createHash } from 'node:crypto';

export const DESIGN_IDENTITY_SCHEMA = 'nyaninja/design-identity/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (value, max) => {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean && clean.length <= max ? clean : null;
};
const list = (value, maxItems, maxLen) => {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => text(item, maxLen)).filter(Boolean))].slice(0, maxItems);
};
const unknown = value => value == null || value === '' || value === 'unknown';

const FIELDS = Object.freeze([
  'purpose', 'audience', 'functionalRequirements', 'brandIdentity', 'visualDirection',
  'typography', 'colorRelationships', 'spacingSystem', 'layoutPrinciples',
  'componentSemantics', 'responsiveBehavior', 'interactionStates',
  'accessibilityRequirements', 'referenceProvenance'
]);

function fieldValue(name, value) {
  if (unknown(value)) return 'unknown';
  if (['functionalRequirements', 'layoutPrinciples', 'componentSemantics',
    'interactionStates', 'accessibilityRequirements', 'referenceProvenance'].includes(name)) {
    const items = list(value, 12, 160);
    return items.length ? items : 'unknown';
  }
  if (name === 'typography' || name === 'colorRelationships' || name === 'spacingSystem') {
    if (!isRecord(value)) return text(value, 240) ?? 'unknown';
    const entries = Object.fromEntries(Object.entries(value).slice(0, 12)
      .map(([key, item]) => [text(key, 40), text(String(item), 80)])
      .filter(([key, item]) => key && item));
    return Object.keys(entries).length ? entries : 'unknown';
  }
  return text(value, 400) ?? 'unknown';
}

export function createDesignIdentity(input = {}) {
  if (!isRecord(input)) throw new Error('DESIGN_IDENTITY_INPUT_INVALID');
  const body = {
    schema: DESIGN_IDENTITY_SCHEMA,
    projectId: text(input.projectId, 120),
    workspaceRevision: Number.isSafeInteger(input.workspaceRevision) ? input.workspaceRevision : null,
    sourceDigest: SHA256.test(input.sourceDigest ?? '') ? input.sourceDigest : null
  };
  for (const name of FIELDS) body[name] = fieldValue(name, input[name]);
  const unknownFields = FIELDS.filter(name => body[name] === 'unknown');
  return Object.freeze({
    ...body,
    unknownFields,
    identityDigest: digest(body),
    authority: 'project_projection',
    competingStore: false
  });
}

export function preserveDesignIdentity({ previous = null, next = {}, ownerRequestedChange = false } = {}) {
  const incoming = createDesignIdentity(next);
  if (!previous || previous.schema !== DESIGN_IDENTITY_SCHEMA) {
    return Object.freeze({ status: 'created', identity: incoming, preserved: [], changed: FIELDS.filter(name => incoming[name] !== 'unknown') });
  }
  if (ownerRequestedChange === true) {
    return Object.freeze({
      status: 'revised',
      identity: incoming,
      preserved: FIELDS.filter(name => incoming[name] === 'unknown' && previous[name] !== 'unknown'),
      changed: FIELDS.filter(name => incoming[name] !== 'unknown' && JSON.stringify(incoming[name]) !== JSON.stringify(previous[name]))
    });
  }
  const merged = { projectId: incoming.projectId ?? previous.projectId, workspaceRevision: incoming.workspaceRevision, sourceDigest: incoming.sourceDigest };
  const preserved = [];
  const changed = [];
  for (const name of FIELDS) {
    if (incoming[name] === 'unknown' && previous[name] !== 'unknown') {
      merged[name] = previous[name];
      preserved.push(name);
    } else if (previous[name] !== 'unknown' && incoming[name] !== 'unknown' &&
        JSON.stringify(incoming[name]) !== JSON.stringify(previous[name])) {
      merged[name] = previous[name];
      preserved.push(name);
    } else {
      merged[name] = incoming[name] === 'unknown' ? previous[name] ?? 'unknown' : incoming[name];
      if (previous[name] === 'unknown' && incoming[name] !== 'unknown') changed.push(name);
    }
  }
  return Object.freeze({
    status: changed.length ? 'extended' : 'preserved',
    identity: createDesignIdentity(merged),
    preserved,
    changed
  });
}

export function serializeDesignIdentityForMemory(identity) {
  if (!identity || identity.schema !== DESIGN_IDENTITY_SCHEMA) return null;
  const parts = [
    identity.visualDirection !== 'unknown' ? 'direction ' + identity.visualDirection : null,
    identity.purpose !== 'unknown' ? 'purpose ' + identity.purpose : null,
    identity.audience !== 'unknown' ? 'audience ' + identity.audience : null,
    identity.typography !== 'unknown' ? 'type ' + (typeof identity.typography === 'string' ? identity.typography : JSON.stringify(identity.typography)) : null
  ].filter(Boolean);
  const summary = (parts.join('; ') || 'design identity recorded with unknown fields').slice(0, 400);
  return Object.freeze({
    kind: 'style',
    text: summary,
    identityDigest: identity.identityDigest,
    unknownFields: identity.unknownFields
  });
}

export function designIdentityFromBrief({ goal = '', projectId = null, workspaceRevision = null, sourceDigest = null } = {}) {
  const purpose = text(goal, 400);
  return createDesignIdentity({
    projectId, workspaceRevision, sourceDigest,
    purpose: purpose ?? 'unknown',
    audience: 'unknown',
    functionalRequirements: 'unknown',
    brandIdentity: 'unknown',
    visualDirection: 'unknown',
    typography: 'unknown',
    colorRelationships: 'unknown',
    spacingSystem: 'unknown',
    layoutPrinciples: 'unknown',
    componentSemantics: 'unknown',
    responsiveBehavior: 'unknown',
    interactionStates: 'unknown',
    accessibilityRequirements: ['semantic HTML', 'visible focus', 'labelled controls', 'contrast against measured background'],
    referenceProvenance: 'unknown'
  });
}
