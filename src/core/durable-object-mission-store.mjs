import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { compileMissionPlan } from './mission-task-graph.mjs';
import { reduceMission, MISSION_EVENT_TYPES } from './mission-state.mjs';

const clone = value => structuredClone(value);
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateStorage(storage) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' ||
      typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function') fail('MISSION_DURABLE_OBJECT_STORAGE_INVALID');
}

function validateCommand(command) {
  if (!isRecord(command) || !PROJECT_ID.test(command.projectId || '') ||
      !MISSION_ID.test(command.missionId || '')) fail('MISSION_COMMAND_IDENTITY_INVALID');
  if (!MISSION_EVENT_TYPES.includes(command.type)) fail('MISSION_EVENT_UNSUPPORTED');
  if (!isRecord(command.actor) || !['owner', 'operator', 'capability', 'system'].includes(command.actor.kind) ||
      typeof command.actor.id !== 'string' || !command.actor.id.trim() || command.actor.id.length > 160) {
    fail('MISSION_ACTOR_INVALID');
  }
  if (typeof command.correlationId !== 'string' || !command.correlationId.trim() || command.correlationId.length > 160) {
    fail('MISSION_CORRELATION_REQUIRED');
  }
  if (command.causationId != null && (typeof command.causationId !== 'string' || command.causationId.length > 160)) {
    fail('MISSION_CAUSATION_INVALID');
  }
  if (typeof command.idempotencyKey !== 'string' || !command.idempotencyKey.trim() || command.idempotencyKey.length > 160) {
    fail('MISSION_IDEMPOTENCY_REQUIRED');
  }
  if (!isRecord(command.payload ?? {})) fail('MISSION_PAYLOAD_INVALID');
  return {
    projectId: command.projectId,
    missionId: command.missionId,
    type: command.type,
    actor: clone(command.actor),
    correlationId: command.correlationId,
    causationId: command.causationId ?? null,
    idempotencyKey: command.idempotencyKey,
    payload: clone(command.payload ?? {}),
    occurredAt: command.occurredAt ?? new Date().toISOString()
  };
}

/**
 * Atomic mission event log + projection store for the existing per-project SQLite DO.
 * Sequence allocation, idempotency and reduction happen in one transaction.
 */
export function createDurableObjectMissionStore({ storage, prefix = 'nyaninja:missions:', capabilityProfiles = null } = {}) {
  validateStorage(storage);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 160) fail('MISSION_DURABLE_OBJECT_PREFIX_INVALID');
  const key = value => {
    if (typeof value !== 'string' || !value || value.length > 420) fail('MISSION_STORE_KEY_INVALID');
    return prefix + value;
  };
  const stateKey = missionId => key('state:' + missionId);
  const eventPrefix = missionId => key('events:' + missionId + ':');
  const idemKey = (missionId, idempotencyKey) => key('idempotency:' + missionId + ':' + encodeURIComponent(idempotencyKey));

  return Object.freeze({
    async append(input) {
      const command = validateCommand(input);
      let eventPayload = command.payload;
      if (command.type === 'mission.plan_committed') {
        if (!Array.isArray(capabilityProfiles) || capabilityProfiles.length === 0) {
          fail('MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED');
        }
        const rawPlan = command.payload.plan;
        if (!isRecord(rawPlan) || rawPlan.missionId !== command.missionId ||
            rawPlan.projectId !== command.projectId) fail('MISSION_PLAN_IDENTITY_MISMATCH');
        const compiledPlan = compileMissionPlan({
          plan: rawPlan,
          capabilityProfiles
        });
        if (command.payload.planDigest != null && command.payload.planDigest !== compiledPlan.planDigest) {
          fail('MISSION_PLAN_DIGEST_MISMATCH');
        }
        const profileSnapshot = capabilityProfiles.map(profile => ({
          ...profile,
          permissions: Array.isArray(profile?.permissions) ? [...profile.permissions].sort() : profile?.permissions
        })).sort((left, right) => String(left.id).localeCompare(String(right.id)) ||
          String(left.version).localeCompare(String(right.version)));
        eventPayload = {
          compiledPlan,
          planDigest: compiledPlan.planDigest,
          capabilityProfileDigest: sha256(canonicalJson(profileSnapshot))
        };
      }
      const commandIdentity = canonicalJson({
        projectId: command.projectId, missionId: command.missionId, type: command.type,
        actor: command.actor, correlationId: command.correlationId, causationId: command.causationId,
        payload: eventPayload
      });
      let result;
      storage.transactionSync(() => {
        const idempotencyStorageKey = idemKey(command.missionId, command.idempotencyKey);
        const prior = storage.kv.get(idempotencyStorageKey);
        const current = storage.kv.get(stateKey(command.missionId)) ?? null;
        if (prior !== undefined) {
          if (prior.commandIdentity !== commandIdentity) fail('MISSION_IDEMPOTENCY_CONFLICT');
          result = { created: false, event: clone(prior.event), mission: current ? clone(current) : null };
          return;
        }
        if (current && current.projectId !== command.projectId) fail('MISSION_IDENTITY_MISMATCH');
        const seq = (current?.lastSeq ?? 0) + 1;
        const event = {
          schema: 'nyaninja/mission-event/v1',
          eventId: randomUUID(),
          actor: command.actor,
          correlationId: command.correlationId,
          causationId: command.causationId,
          idempotencyKey: command.idempotencyKey,
          missionId: command.missionId,
          projectId: command.projectId,
          type: command.type,
          seq,
          expectedVersion: current?.version ?? 0,
          occurredAt: command.occurredAt,
          payload: eventPayload
        };
        const mission = reduceMission(current, event);
        const eventStorageKey = eventPrefix(command.missionId) + String(seq).padStart(8, '0');
        storage.kv.put(eventStorageKey, clone(event));
        storage.kv.put(stateKey(command.missionId), clone(mission));
        storage.kv.put(idempotencyStorageKey, { commandIdentity, event: clone(event) });
        result = { created: true, event, mission };
      });
      return clone(result);
    },
    async getMission({ projectId, missionId } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !MISSION_ID.test(missionId || '')) fail('MISSION_COMMAND_IDENTITY_INVALID');
      const mission = storage.kv.get(stateKey(missionId));
      if (mission === undefined) return null;
      if (mission.projectId !== projectId) return null;
      return clone(mission);
    },
    async listEvents({ projectId, missionId } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !MISSION_ID.test(missionId || '')) fail('MISSION_COMMAND_IDENTITY_INVALID');
      const mission = storage.kv.get(stateKey(missionId));
      if (mission === undefined || mission.projectId !== projectId) return [];
      const rows = storage.kv.list({ prefix: eventPrefix(missionId) });
      return [...rows.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, value]) => clone(value));
    }
  });
}
