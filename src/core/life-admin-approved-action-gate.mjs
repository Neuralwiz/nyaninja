import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const ACTION_TYPES = new Set(['email.send', 'form.submit', 'payment.create', 'document.upload']);

function validateAction(action) {
  if (!isRecord(action) || action.schema !== 'nyaninja/life-admin-action/v1' ||
      !ACTION_TYPES.has(action.actionType) ||
      typeof action.provider !== 'string' || !action.provider.trim() ||
      typeof action.destination !== 'string' || !action.destination.trim() ||
      !/^[a-f0-9]{64}$/.test(action.payloadDigest || '') ||
      !Array.isArray(action.attachmentDigests) || action.attachmentDigests.length > 20 ||
      action.attachmentDigests.some(value => !/^[a-f0-9]{64}$/.test(value)) ||
      typeof action.caseId !== 'string' || !action.caseId.trim() ||
      !/^[a-f0-9]{64}$/.test(action.previewDigest || '')) fail('LIFE_ADMIN_ACTION_INVALID');
  return JSON.parse(canonicalJson(action));
}

/** Human approval gate. Authentication/ownership and provider adapter selection
 * remain trusted Worker responsibilities. A consumed permit is never replayed. */
export function createLifeAdminApprovedActionGate({
  permitStore, authorizeOwner, execute, verifyProviderReceipt, appendJournal,
  now = () => Date.now()
} = {}) {
  if (typeof permitStore?.create !== 'function' || typeof permitStore?.get !== 'function' ||
      typeof permitStore?.approve !== 'function' || typeof permitStore?.consume !== 'function' ||
      typeof authorizeOwner !== 'function' || typeof execute !== 'function' ||
      typeof verifyProviderReceipt !== 'function' || typeof appendJournal !== 'function' ||
      typeof now !== 'function') fail('LIFE_ADMIN_ACTION_GATE_DEPENDENCY_INVALID');

  async function journal(name, status, input, output = null) {
    await appendJournal({ kind: 'life_admin_action', name, status, input, output });
  }

  return Object.freeze({
    async prepare({ projectId, missionId, ownerId, action, permitId, expiresAt } = {}) {
      const boundAction = validateAction(action);
      const permit = await permitStore.create({
        projectId, missionId, ownerId, action: boundAction, permitId, expiresAt, now: now()
      });
      await journal('action_prepared', 'pending_approval', {
        projectId, missionId, ownerId, permitId: permit.permitId,
        actionDigest: permit.actionDigest, actionType: boundAction.actionType,
        provider: boundAction.provider, destination: boundAction.destination,
        payloadDigest: boundAction.payloadDigest,
        attachmentDigests: boundAction.attachmentDigests
      });
      return Object.freeze({
        permitId: permit.permitId, actionDigest: permit.actionDigest,
        status: permit.status, expiresAt: permit.expiresAt, action: boundAction
      });
    },

    async approveAndExecute({ permitId, projectId, missionId, ownerId, authenticatedOwnerId } = {}) {
      if (typeof authenticatedOwnerId !== 'string' || authenticatedOwnerId !== ownerId) {
        fail('LIFE_ADMIN_APPROVER_IDENTITY_MISMATCH');
      }
      const permit = await permitStore.get({ permitId, projectId, ownerId, now: now() });
      if (!permit) fail('LIFE_ADMIN_PERMIT_NOT_FOUND');
      if (permit.missionId !== missionId) fail('LIFE_ADMIN_MISSION_MISMATCH');
      if (!['pending', 'approved'].includes(permit.status)) fail('LIFE_ADMIN_PERMIT_NOT_PENDING');
      if (permit.status === 'approved' && permit.approvedBy !== authenticatedOwnerId) {
        fail('LIFE_ADMIN_APPROVER_IDENTITY_MISMATCH');
      }
      const action = validateAction(permit.action);
      if (await authorizeOwner({ projectId, missionId, ownerId, actionType: action.actionType }) !== true) {
        fail('LIFE_ADMIN_OWNER_AUTHORIZATION_REQUIRED');
      }

      if (permit.status === 'pending') {
        await permitStore.approve({
          permitId, projectId, missionId, ownerId,
          actionDigest: permit.actionDigest, approvedBy: authenticatedOwnerId, now: now()
        });
        await journal('action_approved', 'approved', {
          projectId, missionId, permitId, actionDigest: permit.actionDigest,
          approvedBy: authenticatedOwnerId
        });
      } else {
        // Recover the narrow crash window where durable approval committed but
        // journaling failed. The same owner must re-authenticate; no new approval
        // is minted and the permit remains bound to its original immutable action.
        await journal('action_approval_recovered', 'approved', {
          projectId, missionId, permitId, actionDigest: permit.actionDigest,
          approvedBy: authenticatedOwnerId
        });
      }

      // Consume before dispatch. A crash after this point is unknown; reconcile
      // provider state rather than replaying a possibly completed external action.
      const consumed = await permitStore.consume({
        permitId, projectId, missionId, ownerId, action,
        actionDigest: permit.actionDigest, now: now()
      });
      await journal('action_consumed', 'dispatch_authorized', {
        projectId, missionId, permitId, actionDigest: consumed.actionDigest
      });

      let providerResult;
      try {
        providerResult = await execute(Object.freeze({
          action, idempotencyKey: sha256('life-admin:' + permitId + ':' + permit.actionDigest)
        }));
      } catch {
        await journal('action_outcome', 'unknown', {
          projectId, missionId, permitId, actionDigest: permit.actionDigest
        }, { reason: 'PROVIDER_EXECUTION_OUTCOME_UNKNOWN' });
        return Object.freeze({ status: 'unknown', permitId, actionDigest: permit.actionDigest });
      }

      let verification;
      try { verification = await verifyProviderReceipt({ action, providerResult }); }
      catch { verification = null; }
      if (verification?.verified !== true ||
          typeof verification.receiptDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(verification.receiptDigest)) {
        await journal('action_outcome', 'unknown', {
          projectId, missionId, permitId, actionDigest: permit.actionDigest
        }, { reason: 'PROVIDER_CONFIRMATION_UNVERIFIED' });
        return Object.freeze({ status: 'unknown', permitId, actionDigest: permit.actionDigest });
      }

      await journal('action_outcome', 'completed', {
        projectId, missionId, permitId, actionDigest: permit.actionDigest
      }, { receiptDigest: verification.receiptDigest });
      return Object.freeze({
        status: 'completed', permitId, actionDigest: permit.actionDigest,
        receiptDigest: verification.receiptDigest
      });
    }
  });
}
