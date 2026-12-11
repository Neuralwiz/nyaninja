const blocked = reason => Object.freeze({ status: 'not_run', reviewStatus: 'not_available', reason });

function trustedFailurePacket(packet) {
  const context = packet?.repairContext;
  const boundary = context?.sandboxBoundary;
  return Boolean(context && Array.isArray(context.diagnostics) && context.diagnostics.length > 0 &&
    context.workspaceIntegrityStatus === 'verified' && boundary?.status === 'verified' &&
    boundary?.boundaryProbe?.hostHidden === true &&
    boundary?.boundaryProbe?.workspaceReadOnly === true &&
    boundary?.boundaryProbe?.networkBlocked === true &&
    Number.isSafeInteger(context.workspaceRevision));
}

/** Adapter to the existing repair loop; deliberately not another agent or executor. */
export function createRepositoryRepairTool({ getSnapshot, getFailurePacket, runRepair, rememberResult = null } = {}) {
  if (typeof getSnapshot !== 'function' || typeof getFailurePacket !== 'function' ||
      typeof runRepair !== 'function' || (rememberResult !== null && typeof rememberResult !== 'function')) {
    throw new Error('REPOSITORY_REPAIR_TOOL_ADAPTERS_REQUIRED');
  }
  return Object.freeze({
    name: 'repository_repair',
    description: 'Run NyaNinja’s existing evidence-bound repair engine against the active project workspace. Use after project_build has produced concrete failure diagnostics. It checks the exact workspace revision and verified sandbox boundary, then reuses Failure Intelligence, diagnostic experiments, candidate evaluation, Change Capsule, Repair Episode, the existing repair journal and owner-approval flow. It prepares a candidate; it never silently applies a patch. The target must already be the active project workspace; this tool does not clone arbitrary GitHub URLs.',
    risk: 'write',
    version: '1.0.0',
    capabilities: ['workspace.read', 'repair.execute'],
    effects: ['workspace.read', 'process', 'evidence.write'],
    approvalPolicy: 'policy',
    inputSchema: {
      type: 'object',
      properties: { goal: { type: 'string', minLength: 1, maxLength: 2000 } },
      additionalProperties: false
    },
    execute: async ({ goal } = {}, executionContext = {}) => {
      const packet = await getFailurePacket();
      if (!packet) return blocked('REPOSITORY_FAILURE_EVIDENCE_REQUIRED');
      if (packet.priorRepair?.reviewStatus === 'pending_review' ||
          packet.priorRepair?.status === 'candidate_selected_pending_review') {
        return Object.freeze({
          status: packet.priorRepair.status ?? 'candidate_selected_pending_review',
          reviewStatus: packet.priorRepair.reviewStatus ?? 'pending_review',
          reason: 'EXISTING_REPAIR_CANDIDATE_ALREADY_AWAITS_OWNER_REVIEW',
          priorResult: packet.priorRepair
        });
      }
      if (!trustedFailurePacket(packet)) return blocked('REPOSITORY_FAILURE_EVIDENCE_NOT_TRUSTED');
      const snapshot = await getSnapshot();
      if (!snapshot || !Array.isArray(snapshot.files) ||
          snapshot.revision !== packet.repairContext.workspaceRevision) {
        return blocked('REPOSITORY_WORKSPACE_REVISION_CHANGED');
      }
      const repairContext = {
        ...packet.repairContext,
        ...(typeof goal === 'string' && goal.trim() ? { goal: goal.trim().slice(0, 2000) } : {})
      };
      const result = await runRepair({ snapshot, repairContext,
        modelCostBudget: executionContext.modelCostBudget ?? null,
        consumeWorkerStep: typeof executionContext.consumeWorkerStep === 'function' ? executionContext.consumeWorkerStep : null
      });
      if (rememberResult) await rememberResult(packet, result);
      const isMissionTask = typeof executionContext.planDigest === 'string' &&
        /^[a-f0-9]{64}$/.test(executionContext.planDigest) &&
        typeof executionContext.taskId === 'string' && typeof executionContext.missionId === 'string';
      if (isMissionTask) {
        const capsule = result?.capsule ?? null;
        const capsuleJournal = result?.capsuleJournal ?? null;
        return Object.freeze({
          status: result?.status ?? 'unknown',
          reviewStatus: result?.reviewStatus ?? 'unknown',
          ...(typeof result?.reason === 'string' ? { reason: result.reason.slice(0, 240) } : {}),
          selectedCandidateId: result?.selectedCandidateId ?? null,
          candidateCount: Array.isArray(result?.candidates) ? result.candidates.length : 0,
          capsule: capsule ? {
            schema: capsule.schema ?? null,
            runId: capsule.runId ?? null,
            projectId: capsule.projectId ?? null,
            missionId: capsule.missionId ?? null,
            capsuleSha256: capsule.capsuleSha256 ?? null,
            createdAt: capsule.createdAt ?? null,
            baselineSourceSha256: capsule.baseline?.sourceSha256 ?? null
          } : null,
          capsuleJournalStatus: capsuleJournal?.status ?? 'not_connected',
          capsuleJournalReceiptHash: capsuleJournal?.receipt?.hash ?? null,
          target: 'active_project_workspace',
          workspaceRevision: snapshot.revision,
          diagnosticsUsed: repairContext.diagnostics.length
        });
      }
      return Object.freeze({
        ...result, target: 'active_project_workspace',
        workspaceRevision: snapshot.revision, diagnosticsUsed: repairContext.diagnostics.length
      });
    }
  });
}
