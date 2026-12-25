const PROJECT_ID = /^[a-f0-9]{32}$/;
const DELIVERY = /^[A-Za-z0-9._:-]{8,80}$/;
const PREFIX = 'nyaninja:github-event-admission:v1:';
const MAX_EVENTS = 500;

export function createGitHubEventAdmissionStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof storage?.kv?.list !== 'function' || typeof now !== 'function') {
    throw new Error('GITHUB_EVENT_ADMISSION_STORAGE_INVALID');
  }

  const eventKey = (projectId, deliveryId) => PREFIX + projectId + ':event:' + deliveryId;
  const indexKey = projectId => PREFIX + projectId + ':index';
  const projectionKey = projectId => PREFIX + projectId + ':projection';
  const admissionKey = (projectId, admissionId) => PREFIX + projectId + ':admission:' + admissionId;
  const metricsKey = projectId => PREFIX + projectId + ':metrics';

  function readIndex(projectId) {
    const rows = storage.kv.get(indexKey(projectId));
    return Array.isArray(rows) ? rows : [];
  }

  function emptyMetrics() {
    return {
      eventsReceived: 0,
      eventsDeduplicated: 0,
      observationsStored: 0,
      findingsProduced: 0,
      missionsAdmitted: 0,
      missionsPrevented: 0
    };
  }

  return Object.freeze({
    admit({ projectId, deliveryId, observation, payloadDigest } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !DELIVERY.test(deliveryId ?? '') ||
          !observation || observation.deliveryId !== deliveryId) {
        throw new Error('GITHUB_EVENT_ADMISSION_INPUT_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const existing = storage.kv.get(eventKey(projectId, deliveryId));
        const metrics = storage.kv.get(metricsKey(projectId)) ?? emptyMetrics();
        metrics.eventsReceived += 1;
        if (existing) {
          metrics.eventsDeduplicated += 1;
          storage.kv.put(metricsKey(projectId), metrics);
          result = { accepted: true, duplicate: true, deliveryId, observationId: existing.observation.observationId };
          return;
        }
        const record = {
          schema: 'nyaninja/github-event-admission-record/v1',
          projectId,
          deliveryId,
          payloadDigest: payloadDigest ?? observation.payloadDigest,
          observation,
          status: 'accepted',
          acceptedAt: now()
        };
        storage.kv.put(eventKey(projectId, deliveryId), record);
        const index = readIndex(projectId).filter(id => id !== deliveryId);
        index.push(deliveryId);
        storage.kv.put(indexKey(projectId), index.slice(-MAX_EVENTS));
        metrics.observationsStored += 1;
        storage.kv.put(metricsKey(projectId), metrics);
        result = { accepted: true, duplicate: false, deliveryId, observationId: observation.observationId };
      });
      return result;
    },
    get({ projectId, deliveryId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !DELIVERY.test(deliveryId ?? '')) return null;
      const record = storage.kv.get(eventKey(projectId, deliveryId));
      return record ? structuredClone(record) : null;
    },
    list({ projectId, limit = 50 } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
        throw new Error('GITHUB_EVENT_ADMISSION_LIST_INVALID');
      }
      return readIndex(projectId).slice(-limit).map(deliveryId => {
        const record = storage.kv.get(eventKey(projectId, deliveryId));
        return record ? structuredClone(record) : null;
      }).filter(Boolean);
    },
    saveProjection({ projectId, projection } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !projection) throw new Error('GITHUB_EVENT_PROJECTION_INVALID');
      storage.kv.put(projectionKey(projectId), structuredClone(projection));
      return structuredClone(projection);
    },
    getProjection({ projectId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '')) return null;
      const projection = storage.kv.get(projectionKey(projectId));
      return projection ? structuredClone(projection) : null;
    },
    claimAdmission({ projectId, admissionId, missionId, findingId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || typeof admissionId !== 'string' || typeof missionId !== 'string') {
        throw new Error('GITHUB_EVENT_ADMISSION_RECORD_INVALID');
      }
      let result;
      storage.transactionSync(() => {
        const key = admissionKey(projectId, admissionId);
        const existing = storage.kv.get(key);
        if (existing) {
          result = { created: false, duplicate: true, record: structuredClone(existing) };
          return;
        }
        const record = {
          admissionId,
          missionId,
          findingId: findingId ?? null,
          status: 'claimed',
          claimedAt: now(),
          recordedAt: now()
        };
        storage.kv.put(key, record);
        result = { created: true, duplicate: false, record: structuredClone(record) };
      });
      return result;
    },
    recordAdmission({ projectId, admissionId, missionId, findingId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || typeof admissionId !== 'string' || typeof missionId !== 'string') {
        throw new Error('GITHUB_EVENT_ADMISSION_RECORD_INVALID');
      }
      let created = false;
      storage.transactionSync(() => {
        const key = admissionKey(projectId, admissionId);
        const existing = storage.kv.get(key);
        if (existing?.status === 'admitted') return;
        storage.kv.put(key, {
          admissionId,
          missionId: existing?.missionId ?? missionId,
          findingId: findingId ?? existing?.findingId ?? null,
          status: 'admitted',
          claimedAt: existing?.claimedAt ?? now(),
          recordedAt: now()
        });
        const metrics = storage.kv.get(metricsKey(projectId)) ?? emptyMetrics();
        metrics.missionsAdmitted += 1;
        storage.kv.put(metricsKey(projectId), metrics);
        created = existing?.status !== 'admitted';
      });
      return { created };
    },
    getAdmission({ projectId, admissionId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || typeof admissionId !== 'string') return null;
      const record = storage.kv.get(admissionKey(projectId, admissionId));
      return record ? structuredClone(record) : null;
    },
    listAdmissionIds({ projectId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '')) return [];
      return Array.from(storage.kv.list({ prefix: PREFIX + projectId + ':admission:' }), ([, record]) => record?.admissionId)
        .filter(id => typeof id === 'string');
    },
    notePrevented({ projectId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '')) return;
      const metrics = storage.kv.get(metricsKey(projectId)) ?? emptyMetrics();
      metrics.missionsPrevented += 1;
      storage.kv.put(metricsKey(projectId), metrics);
    },
    noteFindings({ projectId, count } = {}) {
      if (!PROJECT_ID.test(projectId ?? '') || !Number.isSafeInteger(count) || count < 0) return;
      const metrics = storage.kv.get(metricsKey(projectId)) ?? emptyMetrics();
      metrics.findingsProduced += count;
      storage.kv.put(metricsKey(projectId), metrics);
    },
    metrics({ projectId } = {}) {
      if (!PROJECT_ID.test(projectId ?? '')) return emptyMetrics();
      return structuredClone(storage.kv.get(metricsKey(projectId)) ?? emptyMetrics());
    }
  });
}
