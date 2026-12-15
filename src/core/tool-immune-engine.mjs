import { verifyToolRetirementAssessment } from './tool-genome.mjs';

const HASH = /^[a-f0-9]{64}$/;

/**
 * Trusted quarantine boundary. Forecasting and assessment are advisory;
 * only a separately injected Policy/owner authorizer can approve registry mutation.
 * That trusted adapter must independently resolve and authenticate every referenced receipt;
 * the assessment digest alone is not evidence authenticity.
 */
export function createToolImmuneController({ registry, authorize, journal, missionId = null, projectId = null } = {}) {
  if (typeof registry?.get !== 'function' || typeof registry?.setAvailability !== 'function') {
    throw new Error('TOOL_IMMUNE_REGISTRY_UNAVAILABLE');
  }
  if (typeof authorize !== 'function') throw new Error('TOOL_QUARANTINE_AUTHORIZER_REQUIRED');
  if (typeof journal?.append !== 'function') throw new Error('TOOL_IMMUNE_JOURNAL_REQUIRED');

  return Object.freeze({
    async quarantine({ toolName, assessment } = {}) {
      if (!verifyToolRetirementAssessment(assessment) || assessment.toolName !== toolName ||
          assessment.recommendation !== 'quarantine_recommended_pending_trusted_policy_action') {
        throw new Error('TOOL_QUARANTINE_ASSESSMENT_NOT_ELIGIBLE');
      }
      const tool = registry.get(toolName);
      if (!tool || tool.availability !== true) throw new Error('TOOL_QUARANTINE_TOOL_NOT_ACTIVE');
      const request = Object.freeze({
        scope: 'tool_quarantine',
        toolName, toolVersion: tool.version,
        assessmentDigest: assessment.digest,
        evidence: assessment.evidence,
        missionId, projectId
      });
      let approval;
      try { approval = await authorize(request); }
      catch { throw new Error('TOOL_QUARANTINE_POLICY_UNAVAILABLE'); }
      if (!approval || approval.allowed !== true || approval.approved !== true ||
          approval.scope !== 'tool_quarantine' || approval.toolName !== toolName ||
          approval.toolVersion !== tool.version || approval.assessmentDigest !== assessment.digest ||
          approval.evidenceVerified !== true ||
          typeof approval.policyVersion !== 'string' || !approval.policyVersion.trim() || approval.policyVersion.length > 64 ||
          typeof approval.approvalId !== 'string' || !approval.approvalId.trim() || approval.approvalId.length > 160) {
        throw new Error('TOOL_QUARANTINE_POLICY_DENIED');
      }
      const intent = await journal.append({
        kind: 'security', name: 'tool.quarantine_started', status: 'in_progress',
        input: { toolName, toolVersion: tool.version, assessmentDigest: assessment.digest,
          approvalId: approval.approvalId, policyVersion: approval.policyVersion, missionId, projectId },
        output: { executionBlocked: false, registryChanged: false }
      });
      if (!HASH.test(intent?.hash ?? '')) throw new Error('TOOL_QUARANTINE_INTENT_RECEIPT_INVALID');
      // Re-check after the asynchronous approval and journal write. No await occurs between
      // this compare and the synchronous mutation, preventing duplicate concurrent quarantine.
      if (registry.get(toolName)?.availability !== true) throw new Error('TOOL_QUARANTINE_STATE_CHANGED');
      // ToolRegistry availability is checked by the agent and Mission dispatcher before execution.
      // This prevents future dispatch; it cannot cancel an invocation already in flight.
      try { registry.setAvailability(toolName, false); }
      catch {
        try { await journal.append({ kind: 'security', name: 'tool.quarantine_failed', status: 'failed',
          input: { toolName, toolVersion: tool.version, assessmentDigest: assessment.digest,
            intentReceiptHash: intent.hash, missionId, projectId },
          output: { reason: 'REGISTRY_MUTATION_FAILED', availabilityMayBeUnchanged: true } }); } catch {}
        throw new Error('TOOL_QUARANTINE_REGISTRY_MUTATION_FAILED');
      }
      let receipt;
      try { receipt = await journal.append({
        kind: 'security', name: 'tool.quarantined', status: 'completed',
        input: { toolName, toolVersion: tool.version, assessmentDigest: assessment.digest,
          approvalId: approval.approvalId, intentReceiptHash: intent.hash, missionId, projectId },
        output: { availability: false, implementationPreserved: true,
          activeInvocationsCancelled: false, quarantineScope: 'future_dispatch_only',
          rollbackRequiresFreshPolicyApproval: true, executionAuthority: 'trusted_policy_approval' }
      }); } catch { throw new Error('TOOL_QUARANTINED_RECEIPT_FINALIZATION_FAILED'); }
      return Object.freeze({
        status: 'quarantined', toolName, toolVersion: tool.version,
        assessmentDigest: assessment.digest, journalReceiptHash: receipt.hash,
        availability: false, implementationPreserved: true, activeInvocationsCancelled: false
      });
    }
  });
}
