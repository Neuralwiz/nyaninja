import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { compileMissionPlan } from './mission-task-graph.mjs';
import { normalizeBotProfiles, botProfileAssignmentsDigest } from './bot-profiles.mjs';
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
      typeof storage?.kv?.delete !== 'function' ||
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
export function createDurableObjectMissionStore({ storage, prefix = 'nyaninja:missions:', capabilityProfiles = null, botProfiles = [], executionBindings = null, verifierBindings = null } = {}) {
  validateStorage(storage);
  const trustedBotProfiles = normalizeBotProfiles(botProfiles);
  if (typeof prefix !== 'string' || !prefix.trim() || prefix.length > 160) fail('MISSION_DURABLE_OBJECT_PREFIX_INVALID');
  const key = value => {
    if (typeof value !== 'string' || !value || value.length > 420) fail('MISSION_STORE_KEY_INVALID');
    return prefix + value;
  };
  const statePrefix = key('state:');
  const stateKey = missionId => key('state:' + missionId);
  const eventPrefix = missionId => key('events:' + missionId + ':');
  const idemKey = (missionId, idempotencyKey) => key('idempotency:' + missionId + ':' + encodeURIComponent(idempotencyKey));
  const projectTimelinePrefix = projectId => key('project-timeline:' + sha256(projectId) + ':');
  const projectTimelineMarker = projectId => key('project-timeline-backfill:' + sha256(projectId));
  const projectTimelinePointer = (projectId, missionId) =>
    key('project-timeline-pointer:' + sha256(projectId) + ':' + sha256(missionId));
  const projectTimelineKey = (projectId, occurredAt, seq, missionId) => {
    const timestamp = new Date(Date.parse(occurredAt)).toISOString();
    return projectTimelinePrefix(projectId) + timestamp + ':' +
      String(seq).padStart(8, '0') + ':' + sha256(missionId);
  };

  const botRegistryPrefix = key('bot-registry:profiles:');
  const botRegistryRecordKey = (id, version) =>
    botRegistryPrefix + encodeURIComponent(id) + ':' + encodeURIComponent(version);
  const botRegistryCurrentKey = id => key('bot-registry:current:' + encodeURIComponent(id));
  const botRuntimeReadinessKey = projectId => key('bot-runtime-readiness:' + sha256(projectId));
  const botRegistryActor = actor => {
    if (!isRecord(actor) || actor.kind !== 'owner' ||
        typeof actor.id !== 'string' || !actor.id.trim() || actor.id.length > 160) {
      fail('MISSION_BOT_REGISTRY_OWNER_REQUIRED');
    }
    return { kind: 'owner', id: actor.id.trim() };
  };
  const botProfileRecord = profile => ({
    profile: {
      ...profile,
      capabilities: profile.capabilities.map(item => ({ ...item })),
      permissions: [...profile.permissions]
    },
    digest: sha256(canonicalJson(profile))
  });
  storage.transactionSync(() => {
    for (const profile of trustedBotProfiles) {
      const recordKey = botRegistryRecordKey(profile.id, profile.version);
      const record = botProfileRecord(profile);
      const existing = storage.kv.get(recordKey);
      if (existing && existing.digest !== record.digest) fail('MISSION_BOT_PROFILE_VERSION_CONFLICT');
      if (!existing) storage.kv.put(recordKey, { ...record, createdBy: 'deployment', createdAt: new Date().toISOString() });
      const currentKey = botRegistryCurrentKey(profile.id);
      if (storage.kv.get(currentKey) === undefined) {
        storage.kv.put(currentKey, { version: profile.version, status: 'active', updatedAt: new Date().toISOString() });
      }
    }
  });

  const registryBotProfiles = ({ activeOnly = false } = {}) => {
    const rows = Array.from(storage.kv.list({ prefix: botRegistryPrefix, limit: 3200 }));
    const profiles = [];
    for (const [, value] of rows) {
      if (!isRecord(value) || !isRecord(value.profile) || typeof value.digest !== 'string') continue;
      const current = storage.kv.get(botRegistryCurrentKey(value.profile.id));
      const isActive = current?.version === value.profile.version && current.status === 'active';
      if (activeOnly && !isActive) continue;
      profiles.push(value.profile);
    }
    return normalizeBotProfiles(profiles);
  };

  const currentCapabilityProfileDigest = compiledPlan => {
    if (!Array.isArray(capabilityProfiles) || capabilityProfiles.length === 0) {
      fail('MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED');
    }
    const assignments = compiledPlan?.tasks?.map(task => task.capability) ?? [];
    if (!assignments.length) return null;
    const selected = new Map();
    for (const assignment of assignments) {
      const key = assignment.id + '@' + assignment.version;
      const profile = capabilityProfiles.find(item => item.id === assignment.id && item.version === assignment.version);
      if (!profile) return null;
      selected.set(key, profile);
    }
    const snapshot = [...selected.values()].map(profile => ({
      ...profile,
      permissions: Array.isArray(profile?.permissions) ? [...profile.permissions].sort() : profile?.permissions
    })).sort((left, right) => String(left.id).localeCompare(String(right.id)) ||
      String(left.version).localeCompare(String(right.version)));
    return sha256(canonicalJson(snapshot));
  };
  const normalizeBindings = (bindings, verifier = false) => {
    if (!Array.isArray(bindings) || bindings.length === 0 || bindings.length > 64) return null;
    return bindings.map(binding => ({
      capabilityId: binding?.capabilityId,
      capabilityVersion: binding?.capabilityVersion,
      toolName: binding?.toolName,
      toolVersion: binding?.toolVersion,
      ...(verifier ? {} : { permissions: Array.isArray(binding?.permissions) ? [...binding.permissions].sort() : binding?.permissions }),
      toolCapabilities: Array.isArray(binding?.toolCapabilities) ? [...binding.toolCapabilities].sort() : binding?.toolCapabilities
    })).sort((left, right) => String(left.capabilityId).localeCompare(String(right.capabilityId)) ||
      String(left.capabilityVersion).localeCompare(String(right.capabilityVersion)));
  };
  const currentMissionExecutionBindingDigest = compiledPlan => {
    const tasks = compiledPlan?.tasks?.filter(task => task?.worker) ?? [];
    if (!tasks.length) return null;
    const executors = normalizeBindings(executionBindings);
    const verifiers = normalizeBindings(verifierBindings, true);
    if (!executors || !verifiers) return null;
    const assigned = new Map();
    for (const task of tasks) {
      const capabilityId = task.capability?.id;
      const capabilityVersion = task.capability?.version;
      const key = capabilityId + '@' + capabilityVersion;
      if (assigned.has(key)) continue;
      const matchingExecutors = executors.filter(binding =>
        binding.capabilityId === capabilityId && binding.capabilityVersion === capabilityVersion);
      const matchingVerifiers = verifiers.filter(binding =>
        binding.capabilityId === capabilityId && binding.capabilityVersion === capabilityVersion);
      if (matchingExecutors.length !== 1 || matchingVerifiers.length !== 1) return null;
      const executor = matchingExecutors[0];
      const verifier = matchingVerifiers[0];
      if (typeof executor.toolName !== 'string' || !executor.toolName ||
          typeof executor.toolVersion !== 'string' || !executor.toolVersion ||
          typeof verifier.toolName !== 'string' || !verifier.toolName ||
          typeof verifier.toolVersion !== 'string' || !verifier.toolVersion ||
          executor.toolName === verifier.toolName ||
          !Array.isArray(executor.permissions) || !Array.isArray(executor.toolCapabilities) ||
          !Array.isArray(verifier.toolCapabilities)) return null;
      assigned.set(key, {
        capability: { id: capabilityId, version: capabilityVersion },
        executor,
        verifier
      });
    }
    const snapshot = [...assigned.values()].sort((left, right) =>
      left.capability.id.localeCompare(right.capability.id) ||
      left.capability.version.localeCompare(right.capability.version));
    return sha256(canonicalJson(snapshot));
  };

  return Object.freeze({
    async recordBotRuntimeReadiness({ projectId, selfModel, now = Date.now() } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !isRecord(selfModel) ||
          selfModel.schema !== 'nyaninja/system-self-model/v1' ||
          selfModel.run?.projectId !== projectId ||
          typeof selfModel.run?.id !== 'string' || !selfModel.run.id ||
          !/^[a-f0-9]{64}$/.test(selfModel.digest || '') ||
          !isRecord(selfModel.bots) || !Array.isArray(selfModel.bots.profiles) ||
          selfModel.bots.profiles.length > 32 ||
          !isRecord(selfModel.missionExecution) ||
          !Array.isArray(selfModel.missionExecution.verifiedBindings) ||
          !Number.isSafeInteger(now) || now < 0) fail('BOT_RUNTIME_READINESS_INVALID');
      const { digest: selfModelDigest, ...selfModelSnapshot } = selfModel;
      if (sha256(canonicalJson(selfModelSnapshot)) !== selfModelDigest) fail('BOT_RUNTIME_READINESS_DIGEST_INVALID');
      const profiles = selfModel.bots.profiles.map(profile => {
        if (!isRecord(profile) || typeof profile.id !== 'string' || typeof profile.version !== 'string' ||
            !['ready', 'blocked'].includes(profile.executionStatus) ||
            !Array.isArray(profile.blockers) || profile.blockers.length > 24) fail('BOT_RUNTIME_READINESS_PROFILE_INVALID');
        return {
          id: profile.id, version: profile.version, role: profile.role ?? null,
          executionStatus: profile.executionStatus,
          blockers: profile.blockers.filter(item => typeof item === 'string').slice(0, 24),
          missingCapabilities: Array.isArray(profile.missingCapabilities) ? profile.missingCapabilities.slice(0, 8) : [],
          toolBindings: Array.isArray(profile.toolBindings) ? profile.toolBindings.slice(0, 8) : []
        };
      });
      const verifiedBindings = selfModel.missionExecution.verifiedBindings.slice(0, 32);
      const record = {
        schema: 'nyaninja/bot-runtime-readiness/v1',
        projectId,
        runId: selfModel.run.id,
        missionId: typeof selfModel.run.missionId === 'string' ? selfModel.run.missionId : null,
        selfModelDigest: selfModel.digest,
        observedAt: new Date(now).toISOString(),
        missionExecution: {
          enabled: selfModel.missionExecution.enabled === true,
          reason: typeof selfModel.missionExecution.reason === 'string' ? selfModel.missionExecution.reason : null,
          verifiedBindings
        },
        profiles
      };
      if (new TextEncoder().encode(JSON.stringify(record)).byteLength > 48 * 1024) fail('BOT_RUNTIME_READINESS_TOO_LARGE');
      storage.transactionSync(() => storage.kv.put(botRuntimeReadinessKey(projectId), record));
      return clone(record);
    },
    async getBotRuntimeReadiness({ projectId, now = Date.now(), maxAgeMs = 300000 } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !Number.isSafeInteger(now) || now < 0 ||
          !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1000 || maxAgeMs > 3600000) {
        fail('BOT_RUNTIME_READINESS_QUERY_INVALID');
      }
      const record = storage.kv.get(botRuntimeReadinessKey(projectId));
      if (!isRecord(record) || record.schema !== 'nyaninja/bot-runtime-readiness/v1' || record.projectId !== projectId) return null;
      const observed = Date.parse(record.observedAt);
      const ageMs = Number.isFinite(observed) ? now - observed : Number.POSITIVE_INFINITY;
      const fresh = ageMs >= 0 && ageMs <= maxAgeMs;
      return clone({ ...record, freshness: fresh ? 'fresh' : 'stale', ageMs: Number.isFinite(ageMs) ? ageMs : null });
    },
    async listBotProfiles({ includeRetired = false, limit = 100 } = {}) {
      if (typeof includeRetired !== 'boolean' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        fail('MISSION_BOT_REGISTRY_QUERY_INVALID');
      }
      const rows = Array.from(storage.kv.list({ prefix: botRegistryPrefix, limit: 3200 }));
      const records = [];
      for (const [, value] of rows) {
        if (!isRecord(value) || !isRecord(value.profile) || typeof value.digest !== 'string') continue;
        const current = storage.kv.get(botRegistryCurrentKey(value.profile.id));
        const status = current?.version === value.profile.version ? current.status : 'superseded';
        if (!includeRetired && status !== 'active') continue;
        records.push({ ...clone(value.profile), digest: value.digest, status, currentVersion: current?.version ?? null });
      }
      return clone(records.sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version)).slice(0, limit));
    },
    async getBotProfile({ id, version = null } = {}) {
      if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(id) ||
          (version !== null && (typeof version !== 'string' || !version.trim() || version.length > 64))) {
        fail('MISSION_BOT_REGISTRY_QUERY_INVALID');
      }
      const current = storage.kv.get(botRegistryCurrentKey(id));
      const selectedVersion = version ?? (current?.status === 'active' ? current.version : null);
      if (!selectedVersion) return null;
      const record = storage.kv.get(botRegistryRecordKey(id, selectedVersion));
      if (!record) return null;
      return clone({ ...record.profile, digest: record.digest, status: current?.version === selectedVersion ? current.status : 'superseded' });
    },
    async registerBotProfile({ profile, expectedCurrentVersion = null, actor } = {}) {
      const owner = botRegistryActor(actor);
      const [normalized] = normalizeBotProfiles([profile]);
      if (expectedCurrentVersion !== null &&
          (typeof expectedCurrentVersion !== 'string' || !expectedCurrentVersion.trim() || expectedCurrentVersion.length > 64)) {
        fail('MISSION_BOT_REGISTRY_VERSION_EXPECTATION_INVALID');
      }
      const recordKey = botRegistryRecordKey(normalized.id, normalized.version);
      const record = botProfileRecord(normalized);
      let result;
      storage.transactionSync(() => {
        const existing = storage.kv.get(recordKey);
        if (existing && existing.digest !== record.digest) fail('MISSION_BOT_PROFILE_VERSION_CONFLICT');
        const currentKey = botRegistryCurrentKey(normalized.id);
        const current = storage.kv.get(currentKey);
        if (current?.version === normalized.version && current.status === 'active') {
          fail('MISSION_BOT_PROFILE_VERSION_ALREADY_EXISTS');
        }
        if (current?.version === normalized.version && current.status === 'retired') {
          fail('MISSION_BOT_PROFILE_VERSION_RETIRED');
        }
        const actualVersion = current?.status === 'active' ? current.version : null;
        if (actualVersion !== expectedCurrentVersion) fail('MISSION_BOT_REGISTRY_VERSION_CONFLICT');
        if (!existing && Array.from(storage.kv.list({ prefix: botRegistryPrefix, limit: 1000 })).length >= 1000) {
          fail('MISSION_BOT_REGISTRY_HISTORY_LIMIT');
        }
        if (actualVersion === null) {
          const activeProfiles = Array.from(storage.kv.list({ prefix: key('bot-registry:current:'), limit: 33 }))
            .filter(([, value]) => value?.status === 'active');
          if (activeProfiles.length >= 32) fail('MISSION_BOT_REGISTRY_ACTIVE_LIMIT');
        }
        const now = new Date().toISOString();
        if (!existing) storage.kv.put(recordKey, { ...record, createdBy: owner.id, createdAt: now });
        storage.kv.put(currentKey, { version: normalized.version, status: 'active', updatedAt: now, updatedBy: owner.id });
        result = { ...clone(normalized), digest: record.digest, status: 'active' };
      });
      return clone(result);
    },
    async retireBotProfile({ id, expectedCurrentVersion, actor } = {}) {
      const owner = botRegistryActor(actor);
      if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(id) ||
          typeof expectedCurrentVersion !== 'string' || !expectedCurrentVersion.trim() || expectedCurrentVersion.length > 64) {
        fail('MISSION_BOT_REGISTRY_RETIREMENT_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const currentKey = botRegistryCurrentKey(id);
        const current = storage.kv.get(currentKey);
        if (!current || current.status !== 'active' || current.version !== expectedCurrentVersion) {
          fail('MISSION_BOT_REGISTRY_VERSION_CONFLICT');
        }
        const now = new Date().toISOString();
        storage.kv.put(currentKey, { version: current.version, status: 'retired', updatedAt: now, updatedBy: owner.id });
        result = { id, version: current.version, status: 'retired' };
      });
      return clone(result);
    },
    getCurrentProfileDigests({ workerAssignments = [], compiledPlan = null } = {}) {
      return {
        capabilityProfileDigest: currentCapabilityProfileDigest(compiledPlan),
        botProfileDigest: botProfileAssignmentsDigest(registryBotProfiles(), workerAssignments),
        missionExecutionBindingDigest: currentMissionExecutionBindingDigest(compiledPlan)
      };
    },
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
          capabilityProfiles,
          botProfiles: registryBotProfiles({ activeOnly: true })
        });
        if (command.payload.planDigest != null && command.payload.planDigest !== compiledPlan.planDigest) {
          fail('MISSION_PLAN_DIGEST_MISMATCH');
        }
        const botAssignments = compiledPlan.tasks.filter(task => task.worker).map(task => task.worker);
        const missionExecutionBindingDigest = currentMissionExecutionBindingDigest(compiledPlan);
        if (botAssignments.length && !missionExecutionBindingDigest) fail('MISSION_EXECUTION_BINDINGS_NOT_CONFIGURED');
        eventPayload = {
          compiledPlan,
          planDigest: compiledPlan.planDigest,
          capabilityProfileDigest: currentCapabilityProfileDigest(compiledPlan),
          botProfileDigest: botProfileAssignmentsDigest(registryBotProfiles(), botAssignments),
          missionExecutionBindingDigest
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
        if (['mission.accepted', 'mission.message_received', 'mission.assistant_response'].includes(command.type)) {
          const pointerKey = projectTimelinePointer(command.projectId, command.missionId);
          const previousIndexKey = storage.kv.get(pointerKey);
          const indexKey = projectTimelineKey(command.projectId, event.occurredAt, event.seq, command.missionId);
          if (typeof previousIndexKey === 'string' &&
              previousIndexKey.startsWith(projectTimelinePrefix(command.projectId)) &&
              previousIndexKey.endsWith(sha256(command.missionId)) &&
              previousIndexKey !== indexKey) {
            storage.kv.delete(previousIndexKey);
          }
          storage.kv.put(indexKey, {
            projectId: command.projectId, missionId: command.missionId,
            occurredAt: event.occurredAt, seq: event.seq
          });
          storage.kv.put(pointerKey, indexKey);
        }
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
    async listEvents({ projectId, missionId, limit = null } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !MISSION_ID.test(missionId || '')) fail('MISSION_COMMAND_IDENTITY_INVALID');
      if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)) {
        fail('MISSION_EVENT_LIMIT_INVALID');
      }
      const mission = storage.kv.get(stateKey(missionId));
      if (mission === undefined || mission.projectId !== projectId) return [];
      const rows = storage.kv.list({
        prefix: eventPrefix(missionId),
        ...(limit !== null ? { reverse: true, limit } : {})
      });
      // Mission IDs may contain ':', so a key prefix alone could also match another Mission's events.
      const events = Array.from(rows).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .filter(([, value]) => value?.missionId === missionId)
        .map(([, value]) => clone(value));
      return limit === null ? events : events.slice(-limit);
    },
    async listRecentMissions({ projectId, limit = 12, excludeMissionId = null } = {}) {
      if (!PROJECT_ID.test(projectId || '') ||
          (excludeMissionId !== null && !MISSION_ID.test(excludeMissionId || ''))) {
        fail('MISSION_COMMAND_IDENTITY_INVALID');
      }
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30) fail('MISSION_LIST_LIMIT_INVALID');

      // Incremental bounded backfill keeps old Missions discoverable without a second store.
      const backfillKey = projectTimelineMarker(projectId);
      const priorBackfill = storage.kv.get(backfillKey) ?? { complete: false, startAfter: null, scanned: 0 };
      let backfillComplete = priorBackfill.complete === true;
      if (!backfillComplete) {
        let startAfter = typeof priorBackfill.startAfter === 'string' ? priorBackfill.startAfter : null;
        let scannedThisCall = 0;
        for (let page = 0; page < 2; page += 1) {
          const states = Array.from(storage.kv.list({
            prefix: statePrefix, limit: 1000, ...(startAfter ? { startAfter } : {})
          }));
          if (!states.length) {
            backfillComplete = true;
            startAfter = null;
            break;
          }
          for (const [, candidate] of states) {
            scannedThisCall += 1;
            if (!candidate || candidate.projectId !== projectId ||
                typeof candidate.missionId !== 'string' || !MISSION_ID.test(candidate.missionId) ||
                typeof candidate.updatedAt !== 'string' ||
                !Number.isSafeInteger(candidate.lastSeq) || candidate.lastSeq < 1) continue;
            const pointerKey = projectTimelinePointer(projectId, candidate.missionId);
            const previousIndexKey = storage.kv.get(pointerKey);
            const indexKey = projectTimelineKey(
              projectId, candidate.updatedAt, candidate.lastSeq, candidate.missionId
            );
            if (previousIndexKey !== indexKey) {
              if (typeof previousIndexKey === 'string' &&
                  previousIndexKey.startsWith(projectTimelinePrefix(projectId)) &&
                  previousIndexKey.endsWith(sha256(candidate.missionId))) {
                storage.kv.delete(previousIndexKey);
              }
              storage.kv.put(indexKey, {
                projectId, missionId: candidate.missionId,
                occurredAt: candidate.updatedAt, seq: candidate.lastSeq
              });
              storage.kv.put(pointerKey, indexKey);
            }
          }
          const lastKey = states.at(-1)?.[0];
          if (states.length < 1000) {
            backfillComplete = true;
            startAfter = null;
            break;
          }
          if (typeof lastKey !== 'string' || lastKey === startAfter) break;
          startAfter = lastKey;
        }
        storage.kv.put(backfillKey, {
          complete: backfillComplete,
          startAfter,
          scanned: (Number.isSafeInteger(priorBackfill.scanned) ? priorBackfill.scanned : 0) + scannedThisCall,
          updatedAt: new Date().toISOString()
        });
      }

      const rows = storage.kv.list({
        prefix: projectTimelinePrefix(projectId), reverse: true, limit: 1000
      });
      const indexed = Array.from(rows).sort(([a], [b]) => a < b ? 1 : a > b ? -1 : 0);
      const seen = new Set();
      const missions = [];
      for (const [, entry] of indexed) {
        const missionId = entry?.missionId;
        if (entry?.projectId !== projectId || !MISSION_ID.test(missionId || '') ||
            missionId === excludeMissionId || seen.has(missionId)) continue;
        seen.add(missionId);
        const mission = storage.kv.get(stateKey(missionId));
        if (!mission || mission.projectId !== projectId) continue;
        missions.push({
          projectId,
          missionId: mission.missionId,
          goal: typeof mission.goal === 'string' ? mission.goal.slice(0, 2000) : '',
          state: mission.state,
          createdAt: mission.createdAt ?? null,
          updatedAt: mission.updatedAt ?? null,
          lastSeq: mission.lastSeq ?? 0,
          messageCount: mission.messageCount ?? 0,
          responseCount: mission.responseCount ?? 0,
          agentRunCount: mission.agentRunCount ?? 0,
          lastAgentRun: mission.lastAgentRun ? {
            status: mission.lastAgentRun.status ?? 'unknown',
            receiptCount: mission.lastAgentRun.receiptCount ?? 0
          } : null
        });
        if (missions.length >= limit) break;
      }
      return clone({ missions, backfillComplete });
    },
    /**
     * Owner erasure of one Mission: its state, every event, its idempotency records and its place in the
     * project timeline. Values are checked, not just key prefixes, because Mission IDs may contain ':'.
     */
    async eraseMission({ projectId, missionId } = {}) {
      if (!PROJECT_ID.test(projectId || '') || !MISSION_ID.test(missionId || '')) fail('MISSION_COMMAND_IDENTITY_INVALID');
      let result = { erased: false, events: 0 };
      storage.transactionSync(() => {
        const mission = storage.kv.get(stateKey(missionId));
        if (!mission || mission.projectId !== projectId) return;
        let events = 0;
        for (const [rowKey, event] of Array.from(storage.kv.list({ prefix: eventPrefix(missionId) }))) {
          if (event?.missionId !== missionId) continue;
          storage.kv.delete(rowKey); events += 1;
        }
        for (const [rowKey, row] of Array.from(storage.kv.list({ prefix: key('idempotency:' + missionId + ':') }))) {
          if (row?.event?.missionId === missionId) storage.kv.delete(rowKey);
        }
        const pointerKey = projectTimelinePointer(projectId, missionId);
        const indexKey = storage.kv.get(pointerKey);
        if (typeof indexKey === 'string' && indexKey.startsWith(projectTimelinePrefix(projectId)) &&
            indexKey.endsWith(sha256(missionId))) storage.kv.delete(indexKey);
        storage.kv.delete(pointerKey);
        storage.kv.delete(stateKey(missionId));
        result = { erased: true, events };
      });
      return result;
    }
  });
}
