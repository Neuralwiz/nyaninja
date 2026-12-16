import { createHash } from 'node:crypto';
import { validateToolArguments, isPlainObject } from '../core/tool-registry.mjs';
import { verifyAutonomousResearchPlan } from './autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult, verifyResearchVerificationReceipt } from './research-result-verifier.mjs';

const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const fail = code => { throw new Error(code); };
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/**
 * Executes one explicitly selected, bounded offline adapter. It never invokes a model,
 * performs network/physical work, or promotes an observation without independent review.
 */
export function createResearchExperimentExecutor({ registry, emit } = {}) {
  if (typeof registry?.get !== 'function') fail('RESEARCH_ADAPTER_REGISTRY_REQUIRED');
  if (typeof emit !== 'function') fail('RESEARCH_EXECUTOR_EMITTER_REQUIRED');

  return Object.freeze({
    async execute({ plan, experimentId, toolName, arguments: args = {}, evaluatorId } = {}) {
      if (!verifyAutonomousResearchPlan(plan) || typeof experimentId !== 'string' ||
          !plan.experimentPlan.selected.includes(experimentId) ||
          typeof toolName !== 'string' || !toolName.trim() || !isPlainObject(args) ||
          typeof evaluatorId !== 'string' || !evaluatorId.trim() || evaluatorId.length > 120) {
        fail('RESEARCH_EXECUTION_INPUT_INVALID');
      }
      const experiment = plan.experimentPlan.ranked.find(item => item.id === experimentId);
      if (!experiment || experiment.executionClass !== 'offline' ||
          experiment.admission !== 'proposed' || !experiment.withinBudget) {
        fail('RESEARCH_EXECUTION_CLASS_NOT_ADMITTED');
      }
      const tool = registry.get(toolName);
      const adapter = tool?.researchAdapter;
      if (!tool || tool.availability !== true || !adapter ||
          adapter.executionClass !== 'offline' || adapter.version !== tool.version ||
          tool.risk !== 'read' || (tool.effects?.length ?? 0) !== 0 ||
          typeof adapter.estimateCost !== 'function') fail('RESEARCH_OFFLINE_ADAPTER_UNAVAILABLE');
      const schemaCheck = validateToolArguments(tool.inputSchema, args);
      if (!schemaCheck.ok) fail('RESEARCH_ADAPTER_ARGUMENTS_INVALID:' + schemaCheck.code);
      const estimatedCostUnits = adapter.estimateCost(structuredClone(args), structuredClone(experiment));
      if (!Number.isSafeInteger(estimatedCostUnits) || estimatedCostUnits < 0 ||
          estimatedCostUnits > adapter.maxCostUnits || estimatedCostUnits > experiment.costUnits ||
          estimatedCostUnits > plan.experimentPlan.budget.maxCostUnits) {
        fail('RESEARCH_ADAPTER_COST_LIMIT_EXCEEDED');
      }

      const startedAt = Date.now();
      let execution;
      try {
        execution = await tool.execute(structuredClone(args));
      } catch (error) {
        const failure = { schema: 'nyaninja/research/experiment-execution/v1',
          planSha256: plan.receiptSha256, experimentId, toolName, toolVersion: tool.version,
          adapterId: adapter.id, adapterVersion: adapter.version, executionClass: 'offline',
          status: 'failed', reason: String(error?.message ?? 'ADAPTER_EXECUTION_FAILED').slice(0, 180),
          estimatedCostUnits, durationMs: Math.max(0, Date.now() - startedAt) };
        const receipt = { ...failure, receiptSha256: digest(failure) };
        emit({ type: 'mission.research_experiment_execution_failed', receipt });
        return receipt;
      }
      if (!isPlainObject(execution) || !Array.isArray(execution.observations) ||
          execution.observations.length < 1 || execution.observations.length > 32) {
        fail('RESEARCH_ADAPTER_OBSERVATIONS_INVALID');
      }
      const verification = independentlyVerifyResearchResult({
        plan, experimentId, evaluatorId, observations: execution.observations
      });
      if (!verifyResearchVerificationReceipt(verification)) fail('RESEARCH_VERIFICATION_RECEIPT_INVALID');
      const body = {
        schema: 'nyaninja/research/experiment-execution/v1',
        planSha256: plan.receiptSha256, experimentId, toolName, toolVersion: tool.version,
        adapterId: adapter.id, adapterVersion: adapter.version, verifierId: adapter.verifierId,
        executionClass: 'offline', status: 'observed', estimatedCostUnits,
        durationMs: Math.max(0, Date.now() - startedAt),
        observations: execution.observations, verification
      };
      const receipt = { ...body, receiptSha256: digest(body) };
      emit({ type: 'mission.research_experiment_executed', status: 'observed',
        experimentId, planSha256: plan.receiptSha256, receiptSha256: receipt.receiptSha256,
        verificationSha256: verification.verificationSha256, verdict: verification.verdict, receipt });
      return receipt;
    }
  });
}

export function verifyResearchExperimentExecutionReceipt(receipt) {
  try {
    if (!isPlainObject(receipt) || receipt.schema !== 'nyaninja/research/experiment-execution/v1' ||
        !validDigest(receipt.receiptSha256) || !validDigest(receipt.planSha256) ||
        typeof receipt.experimentId !== 'string' || typeof receipt.toolName !== 'string' ||
        typeof receipt.toolVersion !== 'string' || typeof receipt.adapterId !== 'string' ||
        typeof receipt.adapterVersion !== 'string' || typeof receipt.verifierId !== 'string' ||
        receipt.executionClass !== 'offline' || receipt.status !== 'observed' ||
        !Number.isSafeInteger(receipt.estimatedCostUnits) || receipt.estimatedCostUnits < 0 ||
        !Number.isSafeInteger(receipt.durationMs) || receipt.durationMs < 0 ||
        !Array.isArray(receipt.observations) || !verifyResearchVerificationReceipt(receipt.verification) ||
        receipt.verification.planSha256 !== receipt.planSha256 ||
        receipt.verification.experimentId !== receipt.experimentId) return false;
    const { receiptSha256, ...body } = receipt;
    return digest(body) === receiptSha256;
  } catch { return false; }
}
