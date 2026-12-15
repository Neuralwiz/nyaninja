import { createHash } from 'node:crypto';
import { verifyToolRetirementAssessment } from './tool-genome.mjs';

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
      // ToolRegistry availability is checked by the agent and Mission dispatcher before execution.
      // Keep the tool and its evidence; do not delete or rewrite its implementation.
      registry.setAvailability(toolName, false);
      const receipt = await journal.append({
        kind: 'security', name: 'tool.quarantined', status: 'completed',
        input: { toolName, toolVersion: tool.version, assessmentDigest: assessment.digest,
          approvalId: approval.approvalId, intentReceiptHash: intent.hash, missionId, projectId },
        output: { availability: false, implementationPreserved: true,
          activeInvocationsCancelled: false, quarantineScope: 'future_dispatch_only',
          rollbackRequiresFreshPolicyApproval: true, executionAuthority: 'trusted_policy_approval' }
      });
      return Object.freeze({
        status: 'quarantined', toolName, toolVersion: tool.version,
        assessmentDigest: assessment.digest, journalReceiptHash: receipt.hash,
        availability: false, implementationPreserved: true, activeInvocationsCancelled: false
      });
    }
  });
}
