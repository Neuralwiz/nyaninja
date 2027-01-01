const KEY = 'nyaninja:chat-start-diagnostics:v1';
const LIMIT = 50;
const PROJECT_ID = /^[a-f0-9]{32}$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ERROR_CODE = /^[A-Z0-9_:-]{1,120}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
const STAGES = new Set([
  'http_admission', 'project_access', 'live_run_start', 'hosted_reentry',
  'budget_authorize', 'budget_reserve', 'model_select', 'tool_registration', 'other'
]);

function cleanText(value, pattern) {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

export function createDurableObjectChatStartDiagnosticStore({ storage, now = () => Date.now() } = {}) {
  if (typeof storage?.transactionSync !== 'function' ||
      typeof storage?.kv?.get !== 'function' || typeof storage?.kv?.put !== 'function' ||
      typeof now !== 'function') {
    throw new Error('CHAT_START_DIAGNOSTIC_STORAGE_INVALID');
  }

  const read = () => {
    const record = storage.kv.get(KEY);
    if (record == null) return [];
    if (!record || record.schema !== 'nyaninja/chat-start-diagnostics/v1' || !Array.isArray(record.entries)) {
      throw new Error('CHAT_START_DIAGNOSTIC_RECORD_INVALID');
    }
    return record.entries;
  };

  return Object.freeze({
    record(input = {}) {
      const projectId = cleanText(input.projectId, PROJECT_ID);
      const error = cleanText(input.error, ERROR_CODE);
      const stage = STAGES.has(input.stage) ? input.stage : 'other';
      const status = Number.isSafeInteger(input.status) && input.status >= 400 && input.status <= 599 ? input.status : null;
      if (!projectId || !error || status == null) throw new Error('CHAT_START_DIAGNOSTIC_INVALID');
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new Error('CHAT_START_DIAGNOSTIC_CLOCK_INVALID');
      const entry = {
        at: new Date(timestamp).toISOString(),
        error,
        stage,
        status,
        versionId: typeof input.versionId === 'string' && input.versionId.length > 0 && input.versionId.length <= 80
          ? input.versionId : null,
        versionTag: typeof input.versionTag === 'string' && /^[a-f0-9]{7,64}$/.test(input.versionTag)
          ? input.versionTag : null,
        projectId,
        missionId: cleanText(input.missionId, MISSION_ID),
        authorizeMissionCostUsd: input.authorizeMissionCostUsd === true,
        errorName: cleanText(input.errorName, ERROR_NAME) ?? 'Error'
      };
      let entries;
      storage.transactionSync(() => {
        entries = [...read(), entry].slice(-LIMIT);
        storage.kv.put(KEY, { schema: 'nyaninja/chat-start-diagnostics/v1', entries });
      });
      return structuredClone(entry);
    },
    list() {
      return structuredClone(read());
    }
  });
}

export function chatStartDiagnosticStage(error, { hosted = false } = {}) {
  const code = typeof error === 'string' ? error : '';
  if (code.startsWith('PROJECT_ACCESS_') || code === 'PROJECT_ACCESS_KEY_REQUIRED' || code === 'PROJECT_ACCESS_DENIED') {
    return 'project_access';
  }
  if (code.includes('MISSION_COST_AUTHORIZE') || code.includes('MISSION_COST_CAP')) return 'budget_authorize';
  if (code.includes('MISSION_COST_RESERV') || code === 'MISSION_MODEL_COST_BUDGET_EXCEEDED') return 'budget_reserve';
  if (code.startsWith('LIVE_RUN_') || code === 'MISSION_RUN_ALREADY_ACTIVE') return 'live_run_start';
  if (code.startsWith('CHAT_') || code.startsWith('MODEL_') || code.startsWith('REPAIR_CONTROL_') ||
      code === 'METHOD_NOT_ALLOWED' || code === 'XAI_API_KEY_NOT_CONFIGURED' || code === 'RATE_LIMITED') {
    return 'http_admission';
  }
  if (hosted) return 'hosted_reentry';
  return 'other';
}
