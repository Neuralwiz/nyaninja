import { runResearchRoleCycle, verifyResearchRoleCycle } from '../reality/research-role-runner.mjs';
import { compactResearchPlanReceipt } from '../reality/research-journal-capsule.mjs';

export function createResearchRoleRunnerTool({ model, emit, maxCyclesPerRun = 1 } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_ROLE_RUNNER_EMITTER_REQUIRED');
  if (!Number.isInteger(maxCyclesPerRun) || maxCyclesPerRun < 1 || maxCyclesPerRun > 2) throw new Error('RESEARCH_ROLE_RUNNER_LIMIT_INVALID');
  let cyclesUsed = 0;
  return {
    name: 'mission_research_role_run',
    description: 'Actually runs four bounded, tool-free specialist model calls: two independent hypothesis scouts in parallel, an adversarial reviewer and an experiment designer. The deterministic compiler validates all proposals. Uses the configured Mission model adapter; no automatic paid-provider fallback. Independent verification and Research Memory remain separate steps.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: ['mission_journal_append'],
    availability: typeof model?.complete === 'function',
    availabilityReason: typeof model?.complete === 'function' ? null : 'MISSION_RESEARCH_MODEL_NOT_CONFIGURED',
    inputSchema: { type: 'object', properties: {
      question: { type: 'string', minLength: 1, maxLength: 1200 },
      evidence: { type: 'array', maxItems: 128, items: { type: 'object', additionalProperties: true } },
      constraints: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 500 } },
      knowledgeGaps: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: true } },
      budget: { type: 'object', additionalProperties: true },
      timeoutMs: { type: 'integer', minimum: 1000, maximum: 180000 }
    }, required: ['question','evidence','budget'], additionalProperties: false },
    toReceiptOutput: ({ output }) => ({
      schema: 'nyaninja/research/role-cycle-capsule/v1',
      cycleSha256: output.cycleSha256,
      plan: compactResearchPlanReceipt(output.plan),
      modelCalls: output.roleExecution?.modelCalls ?? 0
    }),
    toModelOutput: ({ output, receipt }) => JSON.stringify({ output, receipt: receipt.id }),
    execute: async input => {
      if (typeof model?.complete !== 'function') throw new Error('RESEARCH_ROLE_MODEL_UNAVAILABLE');
      if (cyclesUsed >= maxCyclesPerRun) throw new Error('RESEARCH_ROLE_CYCLE_RUN_LIMIT');
      cyclesUsed += 1;
      const cycle = await runResearchRoleCycle({ ...input, model, onProgress: event => emit(event) });
      if (!verifyResearchRoleCycle(cycle)) throw new Error('RESEARCH_ROLE_CYCLE_RECEIPT_INVALID');
      const receipt = { ...cycle };
      emit({ type: 'mission.research_role_cycle_completed', status: 'observed',
        cycleSha256: cycle.cycleSha256, planSha256: cycle.plan.receiptSha256,
        modelCalls: cycle.roleExecution.modelCalls, roleIds: cycle.roleReceipts.map(item => item.roleId),
        receipt });
      return receipt;
    }
  };
}
