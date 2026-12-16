import { createHash } from 'node:crypto';
import { verifyAutonomousResearchPlan } from './autonomous-research-loop.mjs';

export const RESEARCH_EXECUTOR_SCHEMA = 'nyaninja/research/execution-receipt/v1';

const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{1,47}$/.test(value);
const fail = code => { throw new Error(code); };
const safeJsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

function normalizeAdapter(adapter) {
  if (!isRecord(adapter) || !validId(adapter.id) ||
      typeof adapter.version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(adapter.version) ||
      adapter.executionClass !== 'offline' ||
      typeof adapter.validateInput !== 'function' ||
      typeof adapter.estimateCostUnits !== 'function' ||
      typeof adapter.execute !== 'function' ||
      !Number.isSafeInteger(adapter.maxInputBytes) || adapter.maxInputBytes < 1 || adapter.maxInputBytes > 262144 ||
      !Number.isSafeInteger(adapter.maxOutputBytes) || adapter.maxOutputBytes < 1 || adapter.maxOutputBytes > 1048576 ||
      !Number.isSafeInteger(adapter.timeoutMs) || adapter.timeoutMs < 100 || adapter.timeoutMs > 30000) {
    fail('RESEARCH_ADAPTER_INVALID');
  }
  return Object.freeze({ ...adapter });
}

/**
 * Trusted, allow-listed offline experiment executor.
 *
 * Model proposals select only an adapter ID/version and JSON input. They cannot
 * register code, widen schemas, set costs, grant approval or create permits.
 * The trusted authorize callback must return owner approval and a digest-bound
 * execution permit; both are independently checked before adapter execution.
 */
export function createResearchExperimentExecutor({
  adapters = [],
  authorize,
  verifyApprovalReceipt,
  verifyExecutionPermit,
  emit = () => {},
  maxOutputBytes = 262144
} = {}) {
  if (!Array.isArray(adapters) || adapters.length > 64 ||
      typeof authorize !== 'function' ||
      typeof verifyApprovalReceipt !== 'function' ||
      typeof verifyExecutionPermit !== 'function' ||
      typeof emit !== 'function' ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 1048576) {
    fail('RESEARCH_EXECUTOR_CONFIGURATION_INVALID');
  }

  const registry = new Map();
  for (const raw of adapters) {
    const adapter = normalizeAdapter(raw);
    const key = adapter.id + '@' + adapter.version;
    if (registry.has(key)) fail('RESEARCH_ADAPTER_DUPLICATE');
    registry.set(key, adapter);
  }

  const usedCostByPlan = new Map();
  const executions = new Map();

  async function executeApprovedResearchExperiment({
    plan, experimentId, adapterId, adapterVersion, input, budget
  } = {}) {
    if (!verifyAutonomousResearchPlan(plan) || !validId(experimentId) ||
        !validId(adapterId) || typeof adapterVersion !== 'string' ||
        !isRecord(budget) || !Number.isSafeInteger(budget.maxCostUnits) ||
        budget.maxCostUnits < 0 || budget.maxCostUnits > 100000) {
      fail('RESEARCH_EXECUTION_INPUT_INVALID');
    }

    const experiment = plan.experimentPlan.ranked.find(item => item.id === experimentId);
    if (!experiment) fail('RESEARCH_EXECUTION_EXPERIMENT_UNKNOWN');
    if (experiment.executionClass !== 'offline') fail('RESEARCH_EXECUTION_CLASS_BLOCKED');
    const adapter = registry.get(adapterId + '@' + adapterVersion);
    if (!adapter) fail('RESEARCH_ADAPTER_NOT_REGISTERED');
    const serializedInput = JSON.stringify(input);
    if (serializedInput === undefined || safeJsonBytes(input) > adapter.maxInputBytes) fail('RESEARCH_ADAPTER_INPUT_TOO_LARGE');
    if (adapter.validateInput(input) !== true) fail('RESEARCH_ADAPTER_INPUT_INVALID');

    const costUnits = adapter.estimateCostUnits(input);
    if (!Number.isSafeInteger(costUnits) || costUnits < 0 || costUnits > 100000) fail('RESEARCH_ADAPTER_COST_INVALID');
    if (costUnits > experiment.costUnits) fail('RESEARCH_ADAPTER_COST_EXCEEDS_PLAN');
    const planUsed = usedCostByPlan.get(plan.receiptSha256) ?? 0;
    if (planUsed + costUnits > budget.maxCostUnits) fail('RESEARCH_EXECUTION_BUDGET_EXCEEDED');

    const binding = {
      planSha256: plan.receiptSha256,
      experimentId,
      adapterId,
      adapterVersion,
      inputSha256: digest(input),
      costUnits,
      budgetMaxCostUnits: budget.maxCostUnits
    };
    const executionKey = digest(binding);
    const existing = executions.get(executionKey);
    if (existing) return existing;

    // Reserve synchronously before the first await to prevent concurrent overspend.
    usedCostByPlan.set(plan.receiptSha256, planUsed + costUnits);
    const run = (async () => {
      const authorization = await authorize(Object.freeze({ ...binding, executionKey }));
      if (!isRecord(authorization) ||
          await verifyApprovalReceipt(authorization.approvalReceipt, binding) !== true ||
          await verifyExecutionPermit(authorization.executionPermit, binding) !== true) {
        fail('RESEARCH_EXECUTION_AUTHORIZATION_INVALID');
      }

      const startedAt = new Date().toISOString();
      const controller = new AbortController();
      let timeout;
      let output;
      try {
        output = await Promise.race([
          Promise.resolve().then(() => adapter.execute(input, { signal: controller.signal, executionKey })),
          new Promise((_, reject) => {
            timeout = setTimeout(() => {
              controller.abort(new Error('RESEARCH_ADAPTER_TIMEOUT'));
              reject(new Error('RESEARCH_ADAPTER_TIMEOUT'));
            }, adapter.timeoutMs);
          })
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      if (output === undefined) fail('RESEARCH_ADAPTER_OUTPUT_INVALID');
      let outputBytes;
      try { outputBytes = safeJsonBytes(output); } catch { fail('RESEARCH_ADAPTER_OUTPUT_INVALID'); }
      if (outputBytes > Math.min(adapter.maxOutputBytes, maxOutputBytes)) fail('RESEARCH_ADAPTER_OUTPUT_TOO_LARGE');

      const body = {
        schema: RESEARCH_EXECUTOR_SCHEMA,
        status: 'completed',
        ...binding,
        executionKey,
        outputSha256: digest(output),
        outputBytes,
        output,
        startedAt,
        completedAt: new Date().toISOString(),
        authorization: {
          approvalReceiptSha256: digest(authorization.approvalReceipt),
          executionPermitSha256: digest(authorization.executionPermit)
        },
        limitations: [
          'Only the registered offline adapter version named in this receipt was executed.',
          'A successful adapter run is not an independent scientific verification or proof of real-world safety.'
        ]
      };
      const receipt = { ...body, receiptSha256: digest(body) };
      if (!verifyResearchExecutionReceipt(receipt)) fail('RESEARCH_EXECUTION_RECEIPT_INVALID');
      emit({ type: 'mission.research_experiment_executed', status: 'observed',
        planSha256: receipt.planSha256, experimentId: receipt.experimentId,
        adapterId: receipt.adapterId, adapterVersion: receipt.adapterVersion,
        costUnits: receipt.costUnits, receiptSha256: receipt.receiptSha256, receipt });
      return receipt;
    })();
    executions.set(executionKey, run);
    try { return await run; }
    catch (error) {
      // The reservation is intentionally not refunded after authorization/execution begins.
      throw error;
    }
  }

  return Object.freeze({
    listAdapters: () => [...registry.values()].map(({ id, version, executionClass }) => ({ id, version, executionClass })),
    executeApprovedResearchExperiment,
    getReservedCostUnits: planSha256 => usedCostByPlan.get(planSha256) ?? 0
  });
}

export function verifyResearchExecutionReceipt(receipt) {
  try {
    if (!isRecord(receipt) || receipt.schema !== RESEARCH_EXECUTOR_SCHEMA ||
        receipt.status !== 'completed' || !validId(receipt.experimentId) ||
        !validId(receipt.adapterId) || typeof receipt.adapterVersion !== 'string' ||
        !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(receipt.adapterVersion) ||
        !/^[a-f0-9]{64}$/.test(receipt.planSha256) ||
        !/^[a-f0-9]{64}$/.test(receipt.inputSha256) ||
        !/^[a-f0-9]{64}$/.test(receipt.outputSha256) ||
        !/^[a-f0-9]{64}$/.test(receipt.executionKey) ||
        !/^[a-f0-9]{64}$/.test(receipt.receiptSha256) ||
        !Number.isSafeInteger(receipt.costUnits) || receipt.costUnits < 0 ||
        !Number.isSafeInteger(receipt.budgetMaxCostUnits) ||
        receipt.costUnits > receipt.budgetMaxCostUnits ||
        !Number.isSafeInteger(receipt.outputBytes) || receipt.outputBytes < 0 ||
        safeJsonBytes(receipt.output) !== receipt.outputBytes ||
        digest(receipt.output) !== receipt.outputSha256 ||
        !isRecord(receipt.authorization) ||
        !/^[a-f0-9]{64}$/.test(receipt.authorization.approvalReceiptSha256) ||
        !/^[a-f0-9]{64}$/.test(receipt.authorization.executionPermitSha256) ||
        typeof receipt.startedAt !== 'string' || Number.isNaN(Date.parse(receipt.startedAt)) ||
        typeof receipt.completedAt !== 'string' || Number.isNaN(Date.parse(receipt.completedAt)) ||
        !Array.isArray(receipt.limitations) || receipt.limitations.length !== 2) return false;
    const { receiptSha256, ...body } = receipt;
    return digest(body) === receiptSha256;
  } catch { return false; }
}
