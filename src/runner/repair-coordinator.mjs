import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonicalJson, RunJournal } from '../core/journal.mjs';
import { attestGameplayObservation, verifyGameplayObservation } from './gameplay-observation.mjs';
import { DurableObject } from 'cloudflare:workers';
import { createDurableObjectRunnerStore } from './durable-object-store.mjs';
import { createDurableObjectJournalStore } from '../core/durable-object-journal-store.mjs';
import { createDurableObjectMissionStore } from '../core/durable-object-mission-store.mjs';
import { createDurableObjectAgentIdempotencyStore } from '../core/durable-object-agent-idempotency-store.mjs';
import { createDurableObjectAgentCheckpointStore } from '../core/durable-object-agent-checkpoint-store.mjs';
import { createDurableObjectOwnerPermitStore } from '../core/durable-object-owner-permit-store.mjs';
import { createDurableObjectMissionTaskStore } from '../core/mission-task-scheduler.mjs';
import { createDurableObjectMissionRunLeaseStore } from '../core/durable-object-mission-run-lease-store.mjs';
import { createDurableObjectProjectWorkspaceStore } from '../core/durable-object-project-workspace-store.mjs';
import { createDurableObjectProjectAssetStore } from '../core/durable-object-project-asset-store.mjs';
import { createDurableObjectRunnerArtifactStore } from './durable-object-runner-artifact-store.mjs';
import { createDurableObjectGameAssetBudgetStore } from '../core/durable-object-game-asset-budget-store.mjs';
import { createDurableObjectMissionCostBudgetStore } from '../core/durable-object-mission-cost-budget-store.mjs';
import { createDurableObjectChatStartDiagnosticStore } from '../core/durable-object-chat-start-diagnostic-store.mjs';
import { createDurableObjectMissionWorkBudgetStore } from '../core/durable-object-mission-work-budget-store.mjs';
import { createDurableObjectMissionAttachmentStore } from '../core/durable-object-mission-attachment-store.mjs';
import { createDurableObjectProjectMemoryStore } from '../core/project-memory.mjs';
import { createDurableObjectContinuityStore } from '../core/cognitive-continuity.mjs';
import { createDurableObjectFinanceStore } from '../core/durable-object-finance-store.mjs';
import { financeWatchDue, nextFinanceAlarmAt } from '../core/finance-review.mjs';
import { runProjectFinanceReview } from '../tools/finance-review.mjs';
import { createRunnerBridge, projectRunnerJobToMissionTaskState, buildRunnerMissionTaskSettlementEvent } from './runner-bridge.mjs';
import { createDurableObjectRunnerDeviceStore } from './durable-object-runner-device-store.mjs';
import { createProjectOwnerAccessStore } from './project-access.mjs';
import { createDelegatedAgentGrantStore } from './delegated-agent-grant-store.mjs';
import { createOwnerWorkspaceDirectoryStore, createOwnerWorkspaceStore } from './owner-workspace.mjs';
import { createProjectConnectionVault } from './project-connection-vault.mjs';
import { createProjectSecretVault } from './project-secret-vault.mjs';
import { createGitHubOAuthStateStore } from './github-oauth-state.mjs';
import { createGitHubRepositorySnapshotStore } from './github-repository-snapshot-store.mjs';
import { createGitHubWritebackStore } from './github-writeback-store.mjs';
import { createGitHubEventAdmissionStore } from './github-event-admission-store.mjs';
import { rebuildRepositoryProjection } from '../core/repository-projection.mjs';
import { analyzeRepositoryProjection, coalesceFindings } from '../core/repository-deterministic-analysis.mjs';
import { decideObservationMissionAdmission, findingAdmissionIdentity } from '../core/mission-observation-admission.mjs';
import { correlateCausalProvenance, findingProvenance } from '../core/github-causal-provenance.mjs';
import {
  currentStewardshipPolicyFromEnv, evaluateObservationAdmissionAuthority, isStewardMissionId
} from '../core/observation-admission-authority.mjs';
import { commitAndExecuteObservationMission } from './observation-mission-commit.mjs';
import { reconcileRepositoryProjectionFromGitHub } from './github-projection-reconciliation.mjs';
import { createWorldSessionStore } from './world-session-store.mjs';
import { parseBotProfilesConfig } from '../core/bot-profiles.mjs';
import { armRunnerReconciliationAlarm } from './runner-lifecycle-alarm.mjs';
import { assertExpectedMissionFence, isDeferredTaskFenceRejection } from './mission-fence.mjs';
import { reconcileRunnerTaskSettlements } from './runner-mission-settlement.mjs';
import { continuationCheckpointSequence, createMissionContinuationCheckpoint, decideMissionContinuation } from '../core/mission-supervisor.mjs';
import { resolveProductionMissionBindings } from './mission-production-bindings.mjs';

const CONTINUATION_WAKE_KEY = 'nyaninja:mission-continuation-wake:v1';

const CONTINUATION_WAKE_RETRY_REASONS = new Set([
  'RUNNER_SETTLEMENT_NOT_RECONCILED',
  'MISSION_TASKS_STILL_RUNNING',
  'MISSION_DEPENDENCIES_NOT_READY',
  'MISSION_TASK_REQUIRES_VERIFICATION',
  'MISSION_CONTINUATION_WAKE_FAILED',
  'MISSION_CONTINUATION_COORDINATOR_UNAVAILABLE'
]);

function continuationWakeId(mission) {
  return mission.projectId + ':' + mission.missionId;
}

function missionCapabilityProfilesFromEnvironment(env) {
  try { return resolveProductionMissionBindings(env).capabilityProfiles; }
  catch (error) {
    if (String(error?.message ?? '').endsWith('_INVALID')) throw new Error('MISSION_CAPABILITY_PROFILES_CONFIG_INVALID');
    throw error;
  }
}

function missionBotProfilesFromEnvironment(env) {
  try { return parseBotProfilesConfig(env.MISSION_BOT_PROFILES_JSON); }
  catch { throw new Error('MISSION_BOT_PROFILES_CONFIG_INVALID'); }
}

function verifierExecutionProfilesFromEnvironment(env) {
  const encoded = env.VERIFIER_EXECUTION_PROFILES_JSON;
  if (encoded == null || encoded === '') return null;
  if (typeof encoded !== 'string' || encoded.length > 32 * 1024) {
    throw new Error('VERIFIER_EXECUTION_PROFILES_CONFIG_INVALID');
  }
  let profiles;
  try { profiles = JSON.parse(encoded); }
  catch { throw new Error('VERIFIER_EXECUTION_PROFILES_CONFIG_INVALID'); }
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles) ||
      Object.keys(profiles).length < 1 || Object.keys(profiles).length > 32) {
    throw new Error('VERIFIER_EXECUTION_PROFILES_CONFIG_INVALID');
  }
  return profiles;
}

function requireVerifierExecutionAttestationFromEnvironment(env) {
  const value = env.RUNNER_REQUIRE_VERIFIER_EXECUTION_ATTESTATION;
  if (value == null || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('RUNNER_VERIFIER_ATTESTATION_POLICY_INVALID');
}

function missionBindingsFromEnvironment(env, key) {
  const resolved = resolveProductionMissionBindings(env);
  return key === 'MISSION_TOOL_BINDINGS_JSON' ? resolved.executionBindings : resolved.verifierBindings;
}

/**
 * One strongly consistent coordinator per project.
 * All job transitions and lease CAS operations remain inside this DO's SQLite storage.
 */
export class RepairCoordinator extends DurableObject {
  #receiptKey;
  constructor(ctx, env) {
    super(ctx, env);
    const encodedKey = env.RUNNER_RECEIPT_SIGNING_KEY ?? '';
    if (!/^[A-Za-z0-9+/]{43}=$/.test(encodedKey)) {
      throw new Error('RUNNER_RECEIPT_SIGNING_KEY_INVALID');
    }
    const signingKey = Buffer.from(encodedKey, 'base64');
    if (signingKey.length !== 32) throw new Error('RUNNER_RECEIPT_SIGNING_KEY_INVALID');
    this.#receiptKey = signingKey;
    this.journalStore = createDurableObjectJournalStore({ storage: ctx.storage, prefix: 'nyaninja:journal:' });
    this.agentIdempotencyStore = createDurableObjectAgentIdempotencyStore({
      storage: ctx.storage,
      prefix: 'nyaninja:agent-idempotency:'
    });
    this.agentCheckpointStore = createDurableObjectAgentCheckpointStore({
      storage: ctx.storage,
      prefix: 'nyaninja:agent-checkpoint:'
    });
    this.ownerPermitStore = createDurableObjectOwnerPermitStore({ storage: ctx.storage, prefix: 'nyaninja:owner-permits:' });
    this.projectWorkspaceStore = createDurableObjectProjectWorkspaceStore({ storage: ctx.storage, prefix: 'nyaninja:workspace:' });
    this.storage = ctx.storage;
    this.runnerDeviceStore = createDurableObjectRunnerDeviceStore({ storage: ctx.storage, prefix: 'nyaninja:runner-devices:' });
    this.assetBucket = env.GAME_ASSETS;

    const configuredAssetBudget = env.GAME_ASSET_BUDGET_USD == null
      ? 5 : Number(env.GAME_ASSET_BUDGET_USD);
    if (!Number.isFinite(configuredAssetBudget) || configuredAssetBudget < 0 || configuredAssetBudget > 1000) {
      throw new Error('GAME_ASSET_BUDGET_CONFIG_INVALID');
    }
    this.gameAssetBudgetStore = createDurableObjectGameAssetBudgetStore({
      storage: ctx.storage, budgetUsd: configuredAssetBudget
    });
    const configuredMissionCostBudgetUsd = env.MISSION_MODEL_COST_BUDGET_USD == null
      ? 2 : Number(env.MISSION_MODEL_COST_BUDGET_USD);
    if (!Number.isFinite(configuredMissionCostBudgetUsd) ||
        configuredMissionCostBudgetUsd < 0.01 || configuredMissionCostBudgetUsd > 1000) {
      throw new Error('MISSION_MODEL_COST_BUDGET_CONFIG_INVALID');
    }
    this.missionModelCostBudgetStore = createDurableObjectMissionCostBudgetStore({
      storage: ctx.storage,
      budgetMicroUsd: Math.round(configuredMissionCostBudgetUsd * 1_000_000)
    });
    this.chatStartDiagnosticStore = createDurableObjectChatStartDiagnosticStore({ storage: ctx.storage });
    const configuredMissionWorkBudgetUnits = env.MISSION_COMPUTE_WORK_BUDGET_UNITS == null
      ? 25_000_000 : Number(env.MISSION_COMPUTE_WORK_BUDGET_UNITS);
    if (!Number.isSafeInteger(configuredMissionWorkBudgetUnits) ||
        configuredMissionWorkBudgetUnits < 1 || configuredMissionWorkBudgetUnits > 1_000_000_000) {
      throw new Error('MISSION_COMPUTE_WORK_BUDGET_CONFIG_INVALID');
    }
    this.missionComputeWorkBudgetStore = createDurableObjectMissionWorkBudgetStore({
      storage: ctx.storage, budgetWorkUnits: configuredMissionWorkBudgetUnits
    });
    this.projectOwnerAccessStore = createProjectOwnerAccessStore({ storage: ctx.storage });
    this.delegatedAgentGrantStore = createDelegatedAgentGrantStore({ storage: ctx.storage });
    this.ownerWorkspaceStore = createOwnerWorkspaceStore({
      storage: ctx.storage,
      encryptionKey: env.CONNECTION_VAULT_ENCRYPTION_KEY
    });
    this.ownerWorkspaceDirectoryStore = createOwnerWorkspaceDirectoryStore({ storage: ctx.storage });
    this.worldSessionStore = createWorldSessionStore({ storage: ctx.storage });
    this.projectConnectionVault = createProjectConnectionVault({
      storage: ctx.storage,
      encryptionKey: env.CONNECTION_VAULT_ENCRYPTION_KEY
    });
    this.projectSecretVault = createProjectSecretVault({
      storage: ctx.storage,
      encryptionKey: env.CONNECTION_VAULT_ENCRYPTION_KEY,
      previousEncryptionKey: env.CONNECTION_VAULT_PREVIOUS_ENCRYPTION_KEY,
      keyId: env.CONNECTION_VAULT_KEY_ID || 'primary'
    });
    this.githubOAuthStateStore = createGitHubOAuthStateStore({ storage: ctx.storage });
    this.githubRepositorySnapshotStore = createGitHubRepositorySnapshotStore({ storage: ctx.storage });
    this.githubWritebackStore = createGitHubWritebackStore({ storage: ctx.storage });
    this.githubEventAdmissionStore = createGitHubEventAdmissionStore({ storage: ctx.storage });
    this.missionStore = createDurableObjectMissionStore({
      storage: ctx.storage,
      prefix: 'nyaninja:missions:',
      capabilityProfiles: missionCapabilityProfilesFromEnvironment(env),
      botProfiles: missionBotProfilesFromEnvironment(env),
      executionBindings: missionBindingsFromEnvironment(env, 'MISSION_TOOL_BINDINGS_JSON'),
      verifierBindings: missionBindingsFromEnvironment(env, 'MISSION_TASK_VERIFIER_BINDINGS_JSON')
    });
    this.projectMemoryStore = createDurableObjectProjectMemoryStore({ storage: ctx.storage, prefix: 'nyaninja:project-memory:' });
    this.continuityStore = createDurableObjectContinuityStore({ storage: ctx.storage, prefix: 'nyaninja:continuity:' });
    this.financeStore = createDurableObjectFinanceStore({ storage: ctx.storage });
    this.missionTaskStore = createDurableObjectMissionTaskStore({ storage: ctx.storage, prefix: 'nyaninja:mission-tasks:', requireMissionFence: true });
    this.missionRunLeaseStore = createDurableObjectMissionRunLeaseStore({ storage: ctx.storage, prefix: 'nyaninja:mission-run-lease:', leaseMs: 2 * 60_000 });
    this.bridge = createRunnerBridge({
      store: createDurableObjectRunnerStore({ storage: ctx.storage, prefix: 'nyaninja:runner:' }),
      signingKey,
      keyId: env.RUNNER_RECEIPT_KEY_ID || 'runner-bridge-v1',
      requireMissionFence: true,
      verifierExecutionProfiles: verifierExecutionProfilesFromEnvironment(env),
      requireVerifierExecutionAttestation: requireVerifierExecutionAttestationFromEnvironment(env)
    });
  }

  createRunnerPairing(input) { return this.runnerDeviceStore.createPairing(input); }
  completeRunnerPairing(input) { return this.runnerDeviceStore.completePairing(input); }
  authenticateRunnerDevice(input) { return this.runnerDeviceStore.authenticate(input); }
  listRunnerDevices() { return this.runnerDeviceStore.list(); }
  rotateRunnerDeviceCredential(input) { return this.runnerDeviceStore.rotateCredential(input); }
  revokeRunnerDevice(input) { return this.runnerDeviceStore.revoke(input); }

  async syncRunnerMissionOutbox() {
    try {
      return await this.bridge.flushMissionOutbox({
        appendMissionEvent: command => this.appendMissionEvent({
          ...command,
          actor: { kind: 'system', id: 'runner-bridge' }
        })
      });
    } catch {
      return { status: 'pending', delivered: 0, remaining: 1 };
    }
  }

  async appendRunnerTaskSettlementEvidence(job, link, state, taskState) {
    // The lifecycle alarm flushes the Runner outbox once before reconciliation.
    // If this exact activity receipt is still absent, pin the cursor for retry.
    const missionEvents = await this.missionStore.listEvents({
      projectId: job.projectId, missionId: job.missionId
    });
    const runnerActivity = missionEvents.find(item => {
      const payload = item?.payload;
      return item?.type === 'mission.runner_activity' &&
        payload?.jobId === job.jobId &&
        payload?.runId === job.runId &&
        payload?.state === job.state &&
        ['completed', 'failed', 'needs_reconciliation'].includes(job.state) &&
        payload?.payloadDigest === job.payloadDigest &&
        payload?.sourceCommitSha === job.source?.commitSha &&
        payload?.receiptDigest === job.receiptDigest &&
        payload?.evaluatorSha256 === job.evaluator?.sha256 &&
        payload?.missionTask?.taskId === link.taskId &&
        payload?.missionTask?.planDigest === link.planDigest &&
        payload?.missionTask?.claimId === link.claimId &&
        canonicalJson(payload.missionFence ?? null) === canonicalJson(job.missionFence ?? null);
    });
    if (!runnerActivity || !Number.isSafeInteger(runnerActivity.seq) || runnerActivity.seq < 1) return false;
    const event = buildRunnerMissionTaskSettlementEvent({ job, link, state, taskState });
    if (!event) throw new Error('RUNNER_MISSION_SETTLEMENT_EVIDENCE_INVALID');
    await this.missionStore.append({
      projectId: job.projectId,
      missionId: job.missionId,
      type: event.type,
      actor: { kind: 'system', id: 'runner-bridge' },
      correlationId: job.missionId,
      causationId: job.jobId,
      idempotencyKey: event.idempotencyKey,
      payload: event.payload
    });
    return true;
  }

  async reconcileRunnerTaskSettlements() {
    return reconcileRunnerTaskSettlements({
      storage: this.ctx.storage,
      bridge: this.bridge,
      missionRunLeaseStore: this.missionRunLeaseStore,
      missionTaskStore: this.missionTaskStore,
      appendEvidence: (job, link, state, taskState) =>
        this.appendRunnerTaskSettlementEvidence(job, link, state, taskState)
    });
  }

  async reconcileRunnerLifecycle() {
    const recovery = await this.bridge.reconcileExpiredLeases();
    // Preserve causal order: Runner activity receipt first, Mission task settlement second.
    await this.syncRunnerMissionOutbox();
    const taskSettlement = await this.reconcileRunnerTaskSettlements();
    const continuationWakes = await this.wakeAuthorizedMissionContinuations(taskSettlement.missions ?? []);
    const taskLeases = await this.missionTaskStore.reconcileExpiredLeases({ now: Date.now(), limit: 1000 });
    const delivery = await this.syncRunnerMissionOutbox();
    const pending = taskSettlement.pending > 0 || taskSettlement.nextCursor !== null ||
      taskLeases.pendingScan || delivery.remaining > 0 || recovery.pendingOutbox > 0 ||
      continuationWakes.pending > 0;
    const leaseTimes = [recovery.nextLeaseExpiresAt, taskLeases.nextLeaseExpiresAt]
      .filter(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
      .map(value => Date.parse(value));
    const leaseAt = leaseTimes.length ? Math.min(...leaseTimes) : null;
    if (pending || leaseAt !== null) {
      const retryAt = pending ? Date.now() + 5_000 : Number.POSITIVE_INFINITY;
      const nextAt = leaseAt === null ? retryAt : Math.min(retryAt, leaseAt);
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 1_000, nextAt));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
    await this.armFinanceWatchAlarm();
    return { ...recovery, taskSettlements: taskSettlement.settled, taskSettlementsPending: taskSettlement.pending,
      continuationWakes: continuationWakes.woken, continuationWakesPending: continuationWakes.pending,
      taskLeasesExpired: taskLeases.expired, taskLeaseScanPending: taskLeases.pendingScan,
      delivered: delivery.delivered ?? 0, remaining: delivery.remaining ?? 0 };
  }

  async wakeAuthorizedMissionContinuations(missions = []) {
    // The chat host alarm attempts one grant-bound or committed-mission wake after a
    // completed, paused, or reset run. If Runner settlement is still pending then,
    // that attempt is discarded. This alarm is only a later wakeup for owner-authorized
    // grants: the host rechecks authorization and the supervisor still owns the
    // continue/wait/stop decision. Ordinary committed-mission recovery stays on the
    // host's single bounded alarm attempt and never retries unknown task outcomes.
    const stored = await this.ctx.storage.get(CONTINUATION_WAKE_KEY);
    const pending = new Map();
    for (const mission of [...(Array.isArray(stored) ? stored : []), ...(Array.isArray(missions) ? missions : [])]) {
      if (typeof mission?.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(mission.projectId) ||
          typeof mission?.missionId !== 'string' || !mission.missionId) continue;
      pending.set(continuationWakeId(mission), { projectId: mission.projectId, missionId: mission.missionId });
    }
    if (pending.size === 0) {
      await this.ctx.storage.delete(CONTINUATION_WAKE_KEY);
      return { woken: 0, pending: 0 };
    }
    if (typeof this.env?.CHAT_RUN_HOST?.getByName !== 'function') {
      await this.ctx.storage.delete(CONTINUATION_WAKE_KEY);
      return { woken: 0, pending: 0 };
    }
    const remaining = [];
    let woken = 0;
    const now = Date.now();
    for (const mission of pending.values()) {
      const authorization = await this.getMissionContinuationAuthorization({ missionId: mission.missionId, now });
      if (!authorization || authorization.enabled !== true || authorization.revokedAt != null ||
          authorization.effectiveStatus !== 'enabled' || authorization.expiresAt <= now) {
        continue;
      }
      if (isStewardMissionId(mission.missionId)) {
        const authority = await this.currentStewardMutationAuthority({
          projectId: mission.projectId, missionId: mission.missionId
        });
        if (!authority.authorized) continue;
      }
      try {
        const host = this.env.CHAT_RUN_HOST.getByName(continuationWakeId(mission));
        const response = await host.fetch('https://live-run/wake-continuation', { method: 'POST' });
        const body = await response.json().catch(() => null);
        if (body?.continued === true) {
          woken++;
          continue;
        }
        if (CONTINUATION_WAKE_RETRY_REASONS.has(body?.reason)) remaining.push(mission);
      } catch {
        remaining.push(mission);
      }
    }
    if (remaining.length) await this.ctx.storage.put(CONTINUATION_WAKE_KEY, remaining);
    else await this.ctx.storage.delete(CONTINUATION_WAKE_KEY);
    return { woken, pending: remaining.length };
  }

  async withRunnerLifecycle(operation) {
    // Keep recovery durable, but do not scan every job/task/outbox inline on
    // every heartbeat. The alarm coalesces frequent mutations and performs the
    // full reconciliation outside the request path.
    await armRunnerReconciliationAlarm(this.ctx.storage);
    return operation();
  }

  async armGitHubEventAlarm() {
    await armRunnerReconciliationAlarm(this.ctx.storage);
  }

  async alarm() {
    try {
      await this.reconcileRunnerLifecycle();
      await this.processGitHubEventAdmissions();
      await this.runFinanceWatch();
      await this.armFinanceWatchAlarm();
    } catch {
      await this.ctx.storage.setAlarm(Date.now() + 5_000);
    }
  }

  async admitGitHubEvent({ projectId, deliveryId, observation } = {}) {
    const admitted = this.githubEventAdmissionStore.admit({ projectId, deliveryId, observation });
    await this.ctx.storage.put('nyaninja:github-event-admission:project', projectId);
    await this.armGitHubEventAlarm();
    return admitted;
  }

  listGitHubEventAdmissions({ projectId, limit } = {}) {
    return this.githubEventAdmissionStore.list({ projectId, limit });
  }

  getGitHubRepositoryProjection({ projectId } = {}) {
    return this.githubEventAdmissionStore.getProjection({ projectId });
  }

  getGitHubStewardshipMetrics({ projectId } = {}) {
    return this.githubEventAdmissionStore.metrics({ projectId });
  }

  async processGitHubEventAdmissions({ projectId } = {}) {
    const storedProjectId = typeof this.ctx.storage.get === 'function'
      ? await this.ctx.storage.get('nyaninja:github-event-admission:project') : null;
    const activeProjectId = projectId ?? storedProjectId ?? this.ctx?.id?.name ?? null;
    if (!activeProjectId || !/^[a-f0-9]{32}$/.test(activeProjectId)) {
      return { processed: 0, findings: 0, admitted: 0 };
    }
    const observations = this.githubEventAdmissionStore.list({ projectId: activeProjectId, limit: 200 })
      .map(record => record.observation);
    if (!observations.length) return { processed: 0, findings: 0, admitted: 0 };
    const deploymentRevision = typeof this.env?.CF_VERSION_METADATA?.tag === 'string' &&
      /^[a-f0-9]{40}$/.test(this.env.CF_VERSION_METADATA.tag)
      ? this.env.CF_VERSION_METADATA.tag : null;
    let projection = rebuildRepositoryProjection({
      repository: observations[0].repository,
      observations,
      deploymentRevision
    });
    if (projection.needsReconciliation === true) {
      const githubState = await reconcileRepositoryProjectionFromGitHub({
        repository: observations[0].repository,
        projection,
        fetchImpl: fetch
      });
      if (githubState.available === true) {
        projection = rebuildRepositoryProjection({
          repository: observations[0].repository,
          observations,
          githubState,
          deploymentRevision
        });
      }
    }
    const prior = this.githubEventAdmissionStore.getProjection({ projectId: activeProjectId });
    this.githubEventAdmissionStore.saveProjection({ projectId: activeProjectId, projection });
    const analysis = analyzeRepositoryProjection(projection);
    const findings = coalesceFindings(analysis.findings);
    if (prior?.projectionDigest !== projection.projectionDigest) {
      this.githubEventAdmissionStore.noteFindings({ projectId: activeProjectId, count: findings.length });
    }
    const policy = currentStewardshipPolicyFromEnv(this.env);
    const receipts = typeof this.githubWritebackStore?.list === 'function'
      ? this.githubWritebackStore.list({ projectId: activeProjectId }) : [];
    const provenanceById = correlateCausalProvenance({ observations, receipts });
    let admitted = 0;
    let suspended = 0;
    const identities = this.githubEventAdmissionStore.listAdmissionIds({ projectId: activeProjectId });
    const boundRepository = observations[0]?.repository ?? null;
    for (const finding of findings) {
      const relevant = [...observations].reverse().filter(item => item.repository === finding.repository);
      const observation = (
        (finding.kind === 'main_check_failed' || finding.kind === 'pull_request_check_failed')
          ? relevant.find(item =>
            (item.event === 'check_run' || item.event === 'check_suite' || item.event === 'workflow_run') &&
            item.afterSha === finding.revision)
          : null
      ) ?? (finding.pullNumber
        ? relevant.find(item => item.event === 'pull_request' && item.pullNumber === finding.pullNumber)
        : null
      ) ?? relevant.find(item => item.afterSha === finding.revision) ?? relevant[0] ?? observations.at(-1);
      const provenance = findingProvenance(finding, observations, provenanceById);
      const admissionId = findingAdmissionIdentity({ projectId: activeProjectId, finding });
      const budgetAvailable = await this.observationBudgetAvailable({
        projectId: activeProjectId, missionId: 'steward-' + admissionId.slice(0, 24)
      });
      const authority = evaluateObservationAdmissionAuthority({
        policy, finding, projection, repository: finding.repository,
        boundRepository, budgetAvailable
      });
      const decision = decideObservationMissionAdmission({
        projectId: activeProjectId,
        observation,
        finding,
        projection,
        policy,
        admittedIdentities: identities,
        provenance,
        budgetAvailable
      });
      const missionId = 'steward-' + admissionId.slice(0, 24);
      const recover = async (claimedMissionId, { mutate }) => {
        const existing = await this.getMission({ projectId: activeProjectId, missionId: claimedMissionId });
        if (!mutate) {
          return { recovered: Boolean(existing), suspended: true, missionId: claimedMissionId };
        }
        const latest = evaluateObservationAdmissionAuthority({
          policy: currentStewardshipPolicyFromEnv(this.env),
          finding, projection, repository: finding.repository, boundRepository,
          budgetAvailable: await this.observationBudgetAvailable({
            projectId: activeProjectId, missionId: claimedMissionId
          })
        });
        if (!latest.authorized) {
          return { recovered: Boolean(existing), suspended: true, reason: latest.reason };
        }
        if (!existing) {
          await this.missionStore.append({
            projectId: activeProjectId,
            missionId: claimedMissionId,
            type: 'mission.accepted',
            actor: { kind: 'system', id: 'repository-steward' },
            correlationId: admissionId,
            causationId: finding.findingId,
            idempotencyKey: 'observation-admission:' + admissionId,
            payload: {
              goal: finding.problem,
              admission: {
                schema: 'nyaninja/observation-mission-admission/v1',
                admissionId,
                findingId: finding.findingId,
                repository: finding.repository,
                revision: finding.revision ?? null,
                pullNumber: finding.pullNumber ?? null,
                riskClass: 'R1',
                verificationRequired: true,
                mutationAuthorized: false
              }
            }
          });
        }
        const current = existing ?? await this.getMission({ projectId: activeProjectId, missionId: claimedMissionId });
        if (current && !current.compiledPlan && typeof finding.revision === 'string') {
          const beforeCommit = evaluateObservationAdmissionAuthority({
            policy: currentStewardshipPolicyFromEnv(this.env),
            finding, projection, repository: finding.repository, boundRepository,
            budgetAvailable: await this.observationBudgetAvailable({
              projectId: activeProjectId, missionId: claimedMissionId
            })
          });
          if (!beforeCommit.authorized) {
            return { recovered: true, suspended: true, reason: beforeCommit.reason };
          }
          await commitAndExecuteObservationMission({
            env: this.env, coordinator: this, projectId: activeProjectId, missionId: claimedMissionId,
            goal: current.goal ?? finding.problem,
            repository: finding.repository, revision: finding.revision,
            admissionId
          });
        }
        this.githubEventAdmissionStore.recordAdmission({
          projectId: activeProjectId, admissionId, missionId: claimedMissionId, findingId: finding.findingId
        });
        return { recovered: true, suspended: false };
      };
      if (decision.decision === 'duplicate' || identities.includes(admissionId)) {
        const claimed = this.githubEventAdmissionStore.getAdmission({ projectId: activeProjectId, admissionId });
        const recovered = await recover(claimed?.missionId ?? missionId, { mutate: authority.authorized === true });
        if (recovered?.suspended) {
          suspended += 1;
          this.githubEventAdmissionStore.notePrevented({ projectId: activeProjectId });
        }
        continue;
      }
      if (decision.decision !== 'admit' || authority.authorized !== true) {
        if (prior?.projectionDigest !== projection.projectionDigest &&
            (decision.decision === 'supersede' || decision.reason === 'STEWARDSHIP_ADMISSION_DISABLED' ||
             decision.reason === 'GITHUB_SELF_EVENT_FILTERED' ||
             decision.reason === 'GITHUB_PROVENANCE_UNKNOWN' ||
             decision.reason === 'GITHUB_RECONCILIATION_REQUIRED' ||
             authority.authorized !== true)) {
          this.githubEventAdmissionStore.notePrevented({ projectId: activeProjectId });
        }
        continue;
      }
      const claim = this.githubEventAdmissionStore.claimAdmission({
        projectId: activeProjectId, admissionId, missionId, findingId: finding.findingId
      });
      if (claim.duplicate) {
        const recovered = await recover(claim.record?.missionId ?? missionId, { mutate: authority.authorized === true });
        if (recovered?.suspended) suspended += 1;
        identities.push(admissionId);
        continue;
      }
      const recovered = await recover(missionId, { mutate: true });
      identities.push(admissionId);
      if (recovered?.suspended) suspended += 1;
      else admitted += 1;
    }
    return {
      processed: observations.length, findings: findings.length, admitted, suspended,
      projectionDigest: projection.projectionDigest,
      needsReconciliation: projection.needsReconciliation === true
    };
  }

  async observationBudgetAvailable({ projectId, missionId } = {}) {
    try {
      const work = await this.getMissionComputeWorkBudget({ projectId, missionId });
      if (!work || work.exceeded === true || !(work.remainingWorkUnits >= 1)) return false;
      return true;
    } catch {
      return false;
    }
  }

  async currentStewardMutationAuthority({ projectId, missionId } = {}) {
    // This guard is also used for claiming and resuming read-only stewardship
    // tasks. A scheduler/lease mutation is NOT permission for an external write.
    const mission = await this.getMission({ projectId, missionId });
    const tasks = mission?.compiledPlan?.tasks;
    const readOnly = Array.isArray(tasks) && tasks.length > 0 && tasks.every(task =>
      task?.risk === 'read' &&
      Array.isArray(task.permissions) &&
      task.permissions.length > 0 &&
      task.permissions.every(permission => typeof permission === 'string' && permission.endsWith('.read'))
    );
    if (!readOnly) {
      return { authorized: false, mutationAuthorized: false, reason: 'STEWARDSHIP_EXECUTION_SCOPE_UNVERIFIED' };
    }
    const policy = currentStewardshipPolicyFromEnv(this.env);
    return evaluateObservationAdmissionAuthority({
      policy,
      budgetAvailable: await this.observationBudgetAvailable({ projectId, missionId }),
      mutation: false
    });
  }

  async armFinanceWatchAlarm() {
    const state = await this.financeStore.get();
    const nextAt = nextFinanceAlarmAt({ watch: state.watch, lastReviewedAt: state.review?.reviewedAt ?? null });
    if (nextAt == null) return;
    const current = typeof this.ctx.storage.getAlarm === 'function' ? await this.ctx.storage.getAlarm() : null;
    const futureAlarmAt = Number.isSafeInteger(current) && current > Date.now() ? current : null;
    if (futureAlarmAt == null || nextAt < futureAlarmAt) await this.ctx.storage.setAlarm(nextAt);
  }

  getFinanceState() { return this.financeStore.get(); }
  async setFinanceWatch(input) {
    const state = await this.financeStore.setWatch(input);
    if (state.watch.enabled) {
      await this.runFinanceWatch({ force: true });
      await this.armFinanceWatchAlarm();
    }
    return this.financeStore.get();
  }
  saveFinanceReview(review) { return this.financeStore.saveReview(review); }
  async runFinanceWatch({ force = false } = {}) {
    const state = await this.financeStore.get();
    const revision = await this.getWorkspaceRevision();
    const stale = state.review?.workspaceRevision !== revision;
    if (!force && !state.watch.enabled) return state;
    if (!force && !stale && !financeWatchDue({ watch: state.watch, lastReviewedAt: state.review?.reviewedAt ?? null })) {
      return state;
    }
    try {
      const review = await runProjectFinanceReview(this, { workspaceRevision: revision });
      return this.financeStore.saveReview(review);
    } catch {
      return state;
    }
  }

  async enqueue(input, expectedMissionFence = null) {
    if (!input?.missionId || !await this.getMission({ projectId: input.projectId, missionId: input.missionId })) {
      throw new Error('RUNNER_MISSION_NOT_FOUND');
    }
    const lease = await this.missionRunLeaseStore.get({ missionId: input.missionId });
    if (lease?.status === 'erasing') throw new Error('RUNNER_MISSION_ERASING');
    if (!lease || lease.status !== 'running' || lease.runId !== input.runId ||
        !lease.attemptId || !Number.isSafeInteger(lease.generation) ||
        Date.parse(lease.leaseExpiresAt) <= Date.now()) throw new Error('RUNNER_MISSION_FENCE_REJECTED');
    const missionFence = assertExpectedMissionFence(lease, expectedMissionFence) ?? {
      missionId: lease.missionId, runId: lease.runId, attemptId: lease.attemptId, generation: lease.generation
    };
    return this.withRunnerLifecycle(() => this.bridge.enqueue(input, missionFence));
  }
  claimNext(input) { return this.withRunnerLifecycle(() => this.bridge.claimNext(input)); }
  async heartbeat(input) {
    return this.withRunnerLifecycle(async () => {
      const job = await this.bridge.getJob(input.jobId);
      const renewed = await this.bridge.heartbeat(input);
      if (job?.missionTask) await this.missionTaskStore.renewTaskLease({
        projectId: job.projectId, missionId: job.missionId,
        planDigest: job.missionTask.planDigest, taskId: job.missionTask.taskId,
        claimId: job.missionTask.claimId,
        leaseExpiresAt: new Date(Date.now() + 2 * 60_000).toISOString(), now: Date.now(),
        missionFence: job?.missionFence ?? null
      });
      return renewed;
    });
  }
  runnerArtifactStoreFor(projectId) {
    return createDurableObjectRunnerArtifactStore({ storage: this.storage, bucket: this.assetBucket, projectId });
  }
  async putRunnerArtifact({ jobId, runnerId, leaseToken, files, deletedPaths = [] } = {}) {
    const identity = await this.bridge.authorizeArtifactUpload({ jobId, runnerId, leaseToken });
    return this.runnerArtifactStoreFor(identity.projectId).put({ ...identity, files, deletedPaths });
  }
  async submitResult(input) {
    const job = await this.bridge.getJob(input?.jobId);
    if (!job) throw new Error('RUNNER_JOB_NOT_FOUND');
    const result = input?.result;
    const requiresCandidate = job.missionTask && ['completed', 'failed'].includes(result?.status);
    if (requiresCandidate && typeof result?.artifactDigest !== 'string') {
      throw new Error('RUNNER_MISSION_ARTIFACT_REQUIRED');
    }
    if (job.missionTask && result?.artifactDigest != null) {
      const artifact = await this.runnerArtifactStoreFor(job.projectId).get({
        artifactDigest: result.artifactDigest, jobId: job.jobId,
        missionId: job.missionId, taskId: job.missionTask?.taskId ?? null
      });
      if (!artifact || artifact.manifest.sourceCommitSha !== job.source.commitSha ||
          artifact.manifest.workspaceSnapshotDigest !== job.workspaceSnapshot?.manifestSha256) {
        throw new Error('RUNNER_MISSION_ARTIFACT_BINDING_MISMATCH');
      }
    }
    return this.withRunnerLifecycle(() => this.bridge.submitResult(input));
  }
  async getRunnerArtifactForVerifier({ jobId, verifierId } = {}) {
    const job = await this.bridge.getJob(jobId);
    if (!job) throw new Error('RUNNER_JOB_NOT_FOUND');
    if (job.state !== 'verifying' || job.verification?.verifierId !== verifierId ||
        verifierId === job.runnerReceipt?.runnerId) throw new Error('RUNNER_VERIFIER_DENIED');
    if (!job.runnerResult?.artifactDigest) throw new Error('RUNNER_ARTIFACT_NOT_FOUND');
    const artifact = await this.runnerArtifactStoreFor(job.projectId).get({
      artifactDigest: job.runnerResult.artifactDigest, jobId: job.jobId,
      missionId: job.missionId, taskId: job.missionTask?.taskId ?? null
    });
    if (!artifact) throw new Error('RUNNER_ARTIFACT_NOT_FOUND');
    this.storage.kv.put('nyaninja:runner-artifact-verifier-read:' + job.jobId + ':' + verifierId, {
      jobId: job.jobId, missionId: job.missionId, verifierId, artifactDigest: artifact.artifactDigest,
      resultDigest: job.runnerReceipt?.resultDigest, readAt: new Date().toISOString()
    });
    return artifact;
  }
  beginVerification(input) { return this.withRunnerLifecycle(() => this.bridge.beginVerification(input)); }
  async completeVerification(input) {
    const job = await this.bridge.getJob(input?.jobId);
    if (!job) throw new Error('RUNNER_JOB_NOT_FOUND');
    if (job.missionTask) {
      const expectedDigest = job.runnerResult?.artifactDigest;
      const read = this.storage.kv.get('nyaninja:runner-artifact-verifier-read:' + job.jobId + ':' + input.verifierId);
      if (typeof expectedDigest === 'string') {
        if (input.artifactDigest !== expectedDigest || read?.artifactDigest !== expectedDigest ||
            read?.resultDigest !== job.runnerReceipt?.resultDigest) {
          throw new Error('RUNNER_VERIFIER_ARTIFACT_NOT_READ');
        }
      } else if (input.artifactDigest != null || input.status === 'passed') {
        throw new Error('RUNNER_VERIFIER_ARTIFACT_NOT_READ');
      }
    }
    return this.withRunnerLifecycle(() => this.bridge.completeVerification(input));
  }
  getJob(jobId) { return this.bridge.getJob(jobId); }
  getMissionRecoverySnapshot(input) { return this.bridge.getMissionRecoverySnapshot(input); }
  authorizeProjectAccess(input) { return this.projectOwnerAccessStore.authorize(input); }
  matchesProjectAccess(input) { return this.projectOwnerAccessStore.matches(input); }
  recordChatStartDiagnostic(input) { return this.chatStartDiagnosticStore.record(input); }
  listChatStartDiagnostics() { return this.chatStartDiagnosticStore.list(); }
  resolveMcpWorkspaceTarget(input) {
    return this.ownerWorkspaceStore.mcpTarget(input, this.delegatedAgentGrantStore);
  }

  mintDelegatedAgentGrant(input) { return this.delegatedAgentGrantStore.mint(input); }
  authorizeDelegatedAgentGrant(input) { return this.delegatedAgentGrantStore.authorize(input); }
  recordDelegatedAgentGrantSpend(input) { return this.delegatedAgentGrantStore.recordSpend(input); }
  revokeDelegatedAgentGrant(input) { return this.delegatedAgentGrantStore.revoke(input); }
  listDelegatedAgentGrants(input) { return this.delegatedAgentGrantStore.list(input); }
  getProjectExecutionNamespaceId(input) { return this.projectOwnerAccessStore.getExecutionNamespaceId(input); }
  getProjectWorkspaceId(input) { return this.projectOwnerAccessStore.getWorkspaceId(input); }
  getProjectWorkspaceBinding(input) { return this.projectOwnerAccessStore.getWorkspaceBinding(input); }
  bindProjectWorkspace(input) { return this.projectOwnerAccessStore.bindWorkspace(input); }
  rebindProjectWorkspace(input) { return this.projectOwnerAccessStore.rebindWorkspace(input); }
  settleProjectWorkspaceBinding(input) { return this.projectOwnerAccessStore.settleWorkspaceBinding(input); }
  createOwnerWorkspace(input) { return this.ownerWorkspaceStore.create(input); }
  authorizeOwnerWorkspace(input) { return this.ownerWorkspaceStore.authorize(input); }
  readOwnerWorkspace(input) { return this.ownerWorkspaceStore.read(input?.session, input); }
  ownerWorkspaceProjectKey(input) { return this.ownerWorkspaceStore.projectKey(input?.session, input?.projectId); }
  claimOwnerWorkspaceProjects(input) { return this.ownerWorkspaceStore.claim(input?.session, input?.projects); }
  updateOwnerWorkspaceSettings(input) { return this.ownerWorkspaceStore.updateSettings(input?.session, input); }
  setOwnerWorkspaceActive(input) { return this.ownerWorkspaceStore.setActive(input?.session, input); }
  touchOwnerWorkspaceSession(input) { return this.ownerWorkspaceStore.touch(input?.session ?? input); }
  listOwnerWorkspaceSessions(input) { return this.ownerWorkspaceStore.listSessions(input?.session); }
  revokeOwnerWorkspaceSession(input) { return this.ownerWorkspaceStore.revokeSession(input?.session, input?.sessionId); }
  startOwnerWorkspacePairing(input) { return this.ownerWorkspaceStore.startPairing(input?.session); }
  exportOwnerWorkspaceForMerge(input) { return this.ownerWorkspaceStore.exportForMerge(input?.session); }
  absorbOwnerWorkspace(input) {
    return input?.session
      ? this.ownerWorkspaceStore.absorb(input.session, input.incoming, input)
      : this.ownerWorkspaceStore.absorbTrusted(input?.incoming, input);
  }
  issueOwnerWorkspaceSession(input) { return this.ownerWorkspaceStore.issueSession(input?.workspaceId); }
  markOwnerWorkspaceMerged(input) { return this.ownerWorkspaceStore.markMerged(input?.session, input?.survivingWorkspaceId); }
  beginOwnerWorkspaceOutgoingMerge(input) { return this.ownerWorkspaceStore.beginOutgoingMerge(input?.session, input); }
  ownerWorkspaceOutgoingMerge(input) { return this.ownerWorkspaceStore.outgoingMerge(input?.session); }
  rotateOwnerWorkspaceRecovery(input) { return this.ownerWorkspaceStore.rotateRecovery(input?.session); }
  rememberOwnerWorkspaceRecovery(input) { return this.ownerWorkspaceDirectoryStore.rememberRecovery(input); }
  lookupOwnerWorkspaceRecovery(input) { return this.ownerWorkspaceDirectoryStore.lookupRecovery(input); }
  lookupOwnerWorkspaceAccount(input) { return this.ownerWorkspaceDirectoryStore.lookupAccount(input); }
  bindOwnerWorkspaceAccount(input) { return this.ownerWorkspaceDirectoryStore.bindAccount(input); }
  rememberOwnerWorkspacePairing(input) { return this.ownerWorkspaceDirectoryStore.rememberPairing(input); }
  consumeOwnerWorkspacePairing(input) { return this.ownerWorkspaceDirectoryStore.consumePairing(input); }
  beginOwnerWorkspacePairingMerge(input) { return this.ownerWorkspaceDirectoryStore.beginPairingMerge(input); }
  beginOwnerWorkspaceRecoveryMerge(input) { return this.ownerWorkspaceDirectoryStore.beginRecoveryMerge(input); }
  recordOwnerWorkspaceMergeProgress(input) { return this.ownerWorkspaceDirectoryStore.recordMergeProgress(input); }
  settleOwnerWorkspaceMerge(input) { return this.ownerWorkspaceDirectoryStore.settleMerge(input); }
  ownerWorkspacePairingBlocked(input) { return this.ownerWorkspaceDirectoryStore.pairingBlocked(input); }
  noteOwnerWorkspacePairingFailure(input) { return this.ownerWorkspaceDirectoryStore.notePairingFailure(input); }
  async issueMissionContinuationHandoff(input = {}) {
    const { projectId, missionId, authorizationId, planDigest, claimId, runId, attemptId, generation, now = Date.now() } = input;
    const authorization = await this.getMissionContinuationAuthorization({ missionId, now });
    if (!authorization || authorization.enabled !== true || authorization.revokedAt != null ||
        authorization.authorizationId !== authorizationId || authorization.planDigest !== planDigest ||
        authorization.expiresAt <= now) {
      return { issued: false, reason: 'MISSION_HANDOFF_AUTHORIZATION_NOT_ACTIVE' };
    }
    const mission = await this.getMission({ projectId, missionId });
    if (!mission || mission.planDigest !== planDigest || mission.compiledPlan?.planDigest !== planDigest) {
      return { issued: false, reason: 'MISSION_HANDOFF_PLAN_NOT_CURRENT' };
    }
    try {
      await this.assertMissionContinuationClaim({
        missionId, authorizationId, planDigest, claimId, runId, attemptId, generation, now
      });
    } catch {
      return { issued: false, reason: 'MISSION_HANDOFF_CLAIM_NOT_ACTIVE' };
    }
    const lease = await this.getMissionRunLease({ missionId });
    if (!Number.isSafeInteger(lease?.continuationDeadlineAt)) {
      return { issued: false, reason: 'MISSION_HANDOFF_CLAIM_DEADLINE_UNAVAILABLE' };
    }
    try {
      return {
        issued: true,
        ...this.projectOwnerAccessStore.issueMissionContinuationHandoff({
          ...input, authorizationExpiresAt: authorization.expiresAt,
          claimDeadlineAt: lease.continuationDeadlineAt, now
        })
      };
    } catch (error) {
      return { issued: false, reason: String(error?.message ?? 'MISSION_HANDOFF_ISSUE_FAILED') };
    }
  }
  async consumeMissionContinuationHandoff(input = {}) {
    const consumed = this.projectOwnerAccessStore.consumeMissionContinuationHandoff(input);
    if (!consumed.authorized) return consumed;
    const handoff = consumed.handoff;
    const authorization = await this.getMissionContinuationAuthorization({
      missionId: handoff.missionId, now: input.now ?? Date.now()
    });
    if (!authorization || authorization.enabled !== true || authorization.revokedAt != null ||
        authorization.authorizationId !== handoff.authorizationId ||
        authorization.planDigest !== handoff.planDigest ||
        authorization.expiresAt <= (input.now ?? Date.now())) {
      return { authorized: false, reason: 'MISSION_HANDOFF_AUTHORIZATION_REVOKED_OR_EXPIRED' };
    }
    const mission = await this.getMission({ projectId: handoff.projectId, missionId: handoff.missionId });
    if (!mission || mission.planDigest !== handoff.planDigest ||
        mission.compiledPlan?.planDigest !== handoff.planDigest) {
      return { authorized: false, reason: 'MISSION_HANDOFF_PLAN_NOT_CURRENT' };
    }
    try {
      await this.assertMissionContinuationClaim({
        missionId: handoff.missionId, authorizationId: handoff.authorizationId,
        planDigest: handoff.planDigest, claimId: handoff.claimId,
        runId: handoff.runId, attemptId: handoff.attemptId,
        generation: handoff.generation, now: input.now ?? Date.now()
      });
    } catch {
      return { authorized: false, reason: 'MISSION_HANDOFF_CLAIM_NOT_ACTIVE' };
    }
    return consumed;
  }
  revokeMissionContinuationHandoff(input) { return this.projectOwnerAccessStore.revokeMissionContinuationHandoff(input); }
  createWorldSession(input) { return this.worldSessionStore.create(input); }
  joinWorldSession(input) { return this.worldSessionStore.join(input); }
  getWorldSessionState(input) { return this.worldSessionStore.state(input); }
  actInWorldSession(input) { return this.worldSessionStore.act(input); }
  closeWorldSession(input) { return this.worldSessionStore.close(input); }
  createGitHubOAuthState(input) { return this.githubOAuthStateStore.create(input); }
  consumeGitHubOAuthState(input) { return this.githubOAuthStateStore.consume(input); }
  putGitHubRepositorySnapshot(input) { return this.githubRepositorySnapshotStore.put(input); }
  getGitHubRepositorySnapshot(input) { return this.githubRepositorySnapshotStore.get(input); }
  listGitHubRepositorySnapshots(input) { return this.githubRepositorySnapshotStore.list(input); }
  putGitHubWriteback(input) { return this.githubWritebackStore.put(input); }
  getGitHubWriteback(input) { return this.githubWritebackStore.get(input); }
  projectConnectionVaultAvailable() { return this.projectConnectionVault.available; }
  listProjectConnections(input) { return this.projectConnectionVault.list(input); }
  getProjectConnectionCredential(input) { return this.projectConnectionVault.get(input); }
  putProjectConnectionCredential(input) { return this.projectConnectionVault.put(input); }
  revokeProjectConnection(input) { return this.projectConnectionVault.revoke(input); }
  projectSecretVaultAvailable() { return this.projectSecretVault.available; }
  listProjectSecrets(input) { return this.projectSecretVault.list(input); }
  getProjectSecret(input) { return this.projectSecretVault.get(input); }
  getProjectSecrets(input) { return this.projectSecretVault.getMany(input); }
  putProjectSecret(input) { return this.projectSecretVault.put(input); }
  deleteProjectSecret(input) { return this.projectSecretVault.delete(input); }
  rotateProjectSecrets(input) { return this.projectSecretVault.rotateProjectSecrets(input); }
  issueProjectPreviewCapability(input) { return this.projectOwnerAccessStore.issuePreviewCapability(input); }
  authorizeProjectPreviewCapability(input) { return this.projectOwnerAccessStore.authorizePreviewCapability(input); }
  issueRuntimeLaunch(input) { return this.projectOwnerAccessStore.issueRuntimeLaunch(input); }
  consumeRuntimeLaunch(input) { return this.projectOwnerAccessStore.consumeRuntimeLaunch(input); }
  authorizeRuntimeGrant(input) { return this.projectOwnerAccessStore.authorizeRuntimeGrant(input); }
  createWorkspaceExecutionSnapshot() { return this.projectWorkspaceStore.createExecutionSnapshot(); }
  readWorkspaceExecutionSnapshot({ snapshotId } = {}) { return this.projectWorkspaceStore.readExecutionSnapshot({ snapshotId }); }
  async readWorkspaceExecutionSnapshotForRunner(input) {
    const binding = await this.bridge.authorizeWorkspaceSnapshot(input);
    const snapshot = await this.projectWorkspaceStore.readExecutionSnapshot({ snapshotId: binding.snapshotId });
    if (!snapshot || snapshot.revision !== binding.revision || snapshot.manifestSha256 !== binding.manifestSha256) throw new Error('RUNNER_WORKSPACE_SNAPSHOT_BINDING_MISMATCH');
    return snapshot;
  }

  async attestGameplayObservation(input) {
    await this.assertMissionRunFence({ ...input.fence, now: Date.now() });
    if (this.projectWorkspaceStore.getRevision() !== input.revision) throw new Error('GAME_OBSERVATION_STALE');
    return attestGameplayObservation(input, this.#receiptKey);
  }
  verifyGameplayObservation(entry) { return verifyGameplayObservation(entry, this.#receiptKey); }
  async listGameplayObservations({ projectId, missionId, runId, contractDigest }) {
    // Verify the chain where it lives. Only compact authenticated observations
    // cross the RPC boundary, never the older run's file contents or tool inputs.
    const prior = new RunJournal({ projectId, missionId, runId, store:this.journalStore });
    await prior.hydrate();
    return prior.entries.filter(row => row.kind === 'evidence' &&
      row.projectId === projectId && row.missionId === missionId && row.runId === runId &&
      row.input?.evidence?.references?.[0]?.digest === contractDigest &&
      this.verifyGameplayObservation(row)).slice(-7);
  }
  appendJournalEntry({ key, value } = {}) { return this.journalStore.append(key, value); }
  listJournalEntries({ prefix } = {}) { return this.journalStore.list(prefix); }

  appendMissionEvent(command) { return this.missionStore.append(command); }
  getMissionTaskStates(input) { return this.missionTaskStore.getTaskStates(input); }
  migrateMissionTaskPlanDigest(input) { return this.missionTaskStore.migratePlanDigest(input); }
  getProjectAccessPolicy({ projectId } = {}) {
    const stored = this.storage.kv.get('nyaninja:project-access-policy:v1:' + projectId);
    return stored ?? { schema: 'nyaninja/project-access-policy/v1', github: true, cloudflare: true };
  }
  putProjectAccessPolicy({ projectId, github = true, cloudflare = true } = {}) {
    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('PROJECT_ACCESS_POLICY_INVALID');
    const policy = {
      schema: 'nyaninja/project-access-policy/v1',
      github: github !== false,
      cloudflare: cloudflare !== false
    };
    this.storage.kv.put('nyaninja:project-access-policy:v1:' + projectId, policy);
    return policy;
  }
  async claimMissionTask(input) {
    if (isStewardMissionId(input?.missionId)) {
      const authority = await this.currentStewardMutationAuthority({
        projectId: input.projectId, missionId: input.missionId
      });
      if (!authority.authorized) throw new Error(authority.reason || 'STEWARDSHIP_ADMISSION_DISABLED');
    }
    return this.withRunnerLifecycle(() => this.missionTaskStore.claimTask(input));
  }
  recheckMissionTask(input) { return this.withRunnerLifecycle(() => this.missionTaskStore.recheckTask(input)); }
  async reopenMissionTask(input) {
    const mission = await this.getMission({ projectId: input?.projectId, missionId: input?.missionId });
    const task = mission?.planDigest === input?.planDigest
      ? mission.compiledPlan?.tasks?.find(item => item.id === input.taskId) : null;
    if (!task || (input.reason === 'unknown_read_reconcile' &&
        (task.risk !== 'read' || task.worker || task.requiresApproval === true))) {
      return { reopened: false };
    }
    return this.withRunnerLifecycle(() => this.missionTaskStore.reopenTask(input));
  }
  settleMissionTask(input) { return this.withRunnerLifecycle(() => this.missionTaskStore.settleTask(input)); }
  renewMissionTaskLease(input) { return this.withRunnerLifecycle(() => this.missionTaskStore.renewTaskLease(input)); }
  claimMissionRun(input) { return this.missionRunLeaseStore.claim(input); }
  authorizeMissionContinuation(input) { return this.missionRunLeaseStore.authorizeContinuation(input); }
  getMissionContinuationAuthorization(input) { return this.missionRunLeaseStore.getContinuationAuthorization(input); }
  async revokeMissionContinuation(input) {
    const result = await this.missionRunLeaseStore.revokeContinuation(input);
    if (result?.revoked) {
      const authorization = await this.missionRunLeaseStore.getContinuationAuthorization({
        missionId: input.missionId, now: input.now ?? Date.now()
      });
      for (const claim of authorization?.claims ?? []) {
        if (typeof claim?.claimId !== 'string') continue;
        this.projectOwnerAccessStore.revokeMissionContinuationHandoff({
          projectId: claim.projectId, claimId: claim.claimId
        });
      }
    }
    return result;
  }
  async claimMissionContinuation(input = {}) {
    const { projectId, missionId, planDigest, previousRunId, previousAttemptId, previousGeneration, now = Date.now() } = input;
    const mission = await this.getMission({ projectId, missionId });
    if (isStewardMissionId(missionId)) {
      const authority = await this.currentStewardMutationAuthority({ projectId, missionId });
      if (!authority.authorized) {
        return { claimed: false, reason: authority.reason || 'STEWARDSHIP_ADMISSION_DISABLED' };
      }
    }
    if (!mission || mission.planDigest !== planDigest ||
        mission.compiledPlan?.planDigest !== planDigest) {
      return { claimed: false, reason: 'MISSION_CONTINUATION_PLAN_NOT_CURRENT' };
    }
    const authorization = await this.missionRunLeaseStore.getContinuationAuthorization({ missionId, now });
    const priorClaim = authorization?.claims?.find(item => item.claimId === input.claimId);
    if (priorClaim) {
      const sameIdentity = priorClaim.projectId === projectId && priorClaim.missionId === missionId &&
        priorClaim.planDigest === planDigest && priorClaim.previousRunId === previousRunId &&
        priorClaim.previousAttemptId === previousAttemptId &&
        priorClaim.previousGeneration === previousGeneration &&
        priorClaim.runId === input.runId && priorClaim.attemptId === input.attemptId;
      if (!sameIdentity) throw new Error('MISSION_CONTINUATION_CLAIM_IDEMPOTENCY_CONFLICT');
      if (authorization.enabled !== true || authorization.revokedAt != null ||
          authorization.expiresAt <= now) {
        return { claimed: false, reason: 'MISSION_CONTINUATION_NOT_AUTHORIZED' };
      }
      const currentLease = await this.missionRunLeaseStore.get({ missionId });
      if (currentLease?.status === 'running' &&
          currentLease.runId === priorClaim.runId &&
          currentLease.attemptId === priorClaim.attemptId &&
          currentLease.generation === priorClaim.generation &&
          currentLease.continuationClaimId === priorClaim.claimId) {
        return { claimed: true, reused: true, ...priorClaim };
      }
      return { claimed: false, reason: 'MISSION_CONTINUATION_CLAIM_ALREADY_SETTLED' };
    }
    const lease = await this.missionRunLeaseStore.get({ missionId });
    const continuable = lease && (lease.status === 'completed' ||
      (lease.status === 'unknown' && lease.interrupted === true));
    if (!continuable || lease.runId !== previousRunId ||
        lease.attemptId !== previousAttemptId || lease.generation !== previousGeneration) {
      return { claimed: false, reason: 'MISSION_CONTINUATION_PREVIOUS_RUN_FENCE_MISMATCH' };
    }
    const taskStates = await this.getMissionTaskStates({ projectId, missionId, planDigest });
    const events = await this.listMissionEvents({ projectId, missionId, limit: 500 });
    const sequence = continuationCheckpointSequence({ lastSeq: mission.lastSeq, events });
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      return { claimed: false, reason: 'MISSION_CONTINUATION_CHECKPOINT_HISTORY_INCOMPLETE' };
    }
    const checkpoint = createMissionContinuationCheckpoint({
      projectId, missionId, planDigest, runId: previousRunId,
      attemptId: previousAttemptId, generation: previousGeneration, sequence, taskStates
    });
    const runnerSettlement = await this.bridge.getMissionRunSettlementEvidence({
      projectId, missionId, planDigest, runId: previousRunId,
      attemptId: previousAttemptId, generation: previousGeneration
    });
    const decision = decideMissionContinuation({
      mission, taskStates, checkpoint, authorization,
      runFence: lease, runnerSettlement,
      budget: input.budget, now
    });
    if (decision.status !== 'continue' && decision.status !== 'verify') {
      return { claimed: false, reason: decision.reason, decision };
    }
    return this.missionRunLeaseStore.claimContinuation({
      ...input, now, checkpoint, runnerSettlement
    });
  }
  assertMissionContinuationClaim(input) { return this.missionRunLeaseStore.assertContinuationClaim(input); }
  heartbeatMissionRun(input) { return this.missionRunLeaseStore.heartbeat(input); }
  settleMissionRun(input) { return this.missionRunLeaseStore.settle(input); }
  abandonInterruptedMissionRun(input) { return this.missionRunLeaseStore.abandonInterrupted(input); }
  assertMissionRunFence(input = {}) {
    // Callers may forward the durable fence identity without a clock. The store
    // still requires one, so the coordinator stamps the current time.
    const now = Number.isFinite(input.now) ? input.now : Date.now();
    return this.missionRunLeaseStore.assertFence({ ...input, now });
  }
  getMissionRunLease(input) { return this.missionRunLeaseStore.get(input); }
  getMission(query) { return this.missionStore.getMission(query); }
  getMissionExecutionProfileDigests(input) { return this.missionStore.getCurrentProfileDigests(input); }
  listBotProfiles(input) { return this.missionStore.listBotProfiles(input); }
  getBotProfile(input) { return this.missionStore.getBotProfile(input); }
  registerBotProfile(input) { return this.missionStore.registerBotProfile(input); }
  retireBotProfile(input) { return this.missionStore.retireBotProfile(input); }
  listMissionEvents(query) { return this.missionStore.listEvents(query); }
  listRecentMissions(query) { return this.missionStore.listRecentMissions(query); }

  listProjectMemory(input) { return this.projectMemoryStore.list(input); }
  rememberProjectMemory(input) { return this.projectMemoryStore.remember(input); }
  resolveProjectMemory(input) { return this.projectMemoryStore.resolve(input); }
  pinProjectMemory(input) { return this.projectMemoryStore.pin(input); }
  forgetProjectMemory(input) { return this.projectMemoryStore.forget(input); }

  recordContinuityCheckpoint(input) { return this.continuityStore.recordCheckpoint(input); }
  getContinuityCheckpoint(input) { return this.continuityStore.getCheckpoint(input); }
  listContinuityCheckpoints(input) { return this.continuityStore.listCheckpoints(input); }
  isContinuityMissionTombstoned(input) { return this.continuityStore.isTombstoned(input); }
  clearDerivedContinuityCache(input) { return this.continuityStore.clearDerivedCache(input); }

  /**
   * The owner deletes a conversation for real. Everything that exists only because of this Mission goes:
   * its events and messages, what was learned only from it (project memory records it sourced), attached images (metadata and R2 bytes), owner permits, task rows, the
   * journal chains and checkpoints of its runs, their tool-call records and the run lease. Project files,
   * assets and saved games belong to the project and stay. Refused while a run of this Mission is active.
   * The Mission's own state is erased last, so an interrupted erasure can simply be repeated.
   */
  async eraseMission({ projectId, missionId, now = Date.now() } = {}) {
    const mission = await this.missionStore.getMission({ projectId, missionId });
    if (!mission) return { ok: false, error: 'MISSION_NOT_FOUND' };
    const erasure = await this.missionRunLeaseStore.beginErase({ missionId, now });
    if (!erasure.erasing) return { ok: false, error: erasure.reason };
    const runnerJobs = await this.bridge.eraseMission({ missionId });
    if (!runnerJobs.erased) return {
      ok: false, error: runnerJobs.reason, runnerJobsPending: runnerJobs.remaining
    };
    const verifierReads = Array.from(this.storage.kv.list({ prefix: 'nyaninja:runner-artifact-verifier-read:' }))
      .filter(([, value]) => value?.missionId === missionId);
    for (const [key] of verifierReads) this.storage.kv.delete(key);
    await this.missionRunLeaseStore.eraseContinuation({ missionId });
    const lease = await this.missionRunLeaseStore.erase({ missionId, now });
    if (!lease.erased) return { ok: false, error: lease.reason };
    const events = await this.missionStore.listEvents({ projectId, missionId });
    const runIds = [...new Set(events.flatMap(event => [event?.payload?.runId, event?.causationId])
      .filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id)))];
    const erased = { events: 0, memories: 0, runs: runIds.length, journalEntries: 0, checkpoints: 0, toolRecords: 0, permits: 0, tasks: 0, runnerJobs: runnerJobs.erasedJobs, runnerArtifacts: 0, runnerArtifactObjectsPending: 0, verifierArtifactReads: verifierReads.length, attachments: 0, attachmentObjectsPending: 0 };
    const runnerArtifacts = await this.runnerArtifactStoreFor(projectId).eraseMission({ missionId });
    erased.runnerArtifacts = runnerArtifacts.erased;
    erased.runnerArtifactObjectsPending = runnerArtifacts.pending;
    for (const runId of runIds) {
      erased.journalEntries += (await this.journalStore.eraseRun(runId)).erased;
      if ((await this.agentCheckpointStore.clear({ runId })).cleared) erased.checkpoints += 1;
    }
    erased.toolRecords = (await this.agentIdempotencyStore.eraseRuns(runIds)).erased;
    erased.permits = (await this.ownerPermitStore.eraseMission({ projectId, missionId })).erased;
    erased.tasks = (await this.missionTaskStore.eraseMission({ projectId, missionId })).erased;
    erased.memories = (await this.projectMemoryStore.eraseMission({ projectId, missionId })).erased;
    const continuityErased = await this.continuityStore.eraseMission({ projectId, missionId, now });
    erased.continuityCheckpoints = continuityErased.erased;
    erased.continuityRelations = continuityErased.relationsRemoved;
    if (this.assetBucket) {
      const attachments = await this.missionAttachmentStoreFor(projectId).eraseMission({ missionId });
      erased.attachments = attachments.erased;
      erased.attachmentObjectsPending = attachments.objectsPending;
    }
    erased.events = (await this.missionStore.eraseMission({ projectId, missionId })).events;
    return { ok: true, erased };
  }

  projectAssetStoreFor(projectId) {
    return createDurableObjectProjectAssetStore({ storage: this.storage, bucket: this.assetBucket, projectId });
  }
  listProjectAssets({ projectId } = {}) { return this.projectAssetStoreFor(projectId).listAssets(); }
  getProjectAsset({ projectId, assetId } = {}) { return this.projectAssetStoreFor(projectId).getAsset({ assetId }); }
  getProjectAssetRevision({ projectId, assetId, version } = {}) { return this.projectAssetStoreFor(projectId).getAssetRevision({ assetId, version }); }
  getProjectAssetByPath({ projectId, path } = {}) { return this.projectAssetStoreFor(projectId).getAssetByPath({ path }); }
  putProjectAsset(input) { return this.projectAssetStoreFor(input?.projectId).putAsset(input); }
  deleteProjectAsset(input) {
    if (!Number.isSafeInteger(input?.expectedWorkspaceRevision)) throw new Error('PROJECT_ASSET_WORKSPACE_REVISION_REQUIRED');
    if (this.projectWorkspaceStore.getRevision() !== input.expectedWorkspaceRevision) {
      throw new Error('PROJECT_ASSET_WORKSPACE_CHANGED');
    }
    // Both the workspace revision read and the asset-store transaction are synchronous
    // in this Durable Object turn, so a source write cannot slip between them.
    return this.projectAssetStoreFor(input?.projectId).deleteAsset(input);
  }
  missionAttachmentStoreFor(projectId) {
    return createDurableObjectMissionAttachmentStore({ storage: this.storage, bucket: this.assetBucket, projectId });
  }
  putMissionAttachment(input) { return this.missionAttachmentStoreFor(input?.projectId).put(input); }
  getMissionAttachment(input) { return this.missionAttachmentStoreFor(input?.projectId).get(input); }
  reserveGameAssetBudget(input) { return this.gameAssetBudgetStore.reserve(input); }
  settleGameAssetBudget(input) { return this.gameAssetBudgetStore.settle(input); }
  getGameAssetBudget() { return this.gameAssetBudgetStore.get(); }
  reserveMissionModelCost(input) { return this.missionModelCostBudgetStore.reserve(input); }
  settleMissionModelCost(input) { return this.missionModelCostBudgetStore.settle(input); }
  capMissionModelCostBudget(input) { return this.missionModelCostBudgetStore.cap(input); }
  authorizeMissionModelCostBudget(input) { return this.missionModelCostBudgetStore.authorize(input); }
  getMissionModelCostBudget(input) { return this.missionModelCostBudgetStore.get(input); }
  continueMissionModelCostBudget(input) { return this.missionModelCostBudgetStore.continueOwnerRun(input); }
  reserveMissionComputeWork(input) { return this.missionComputeWorkBudgetStore.reserve(input); }
  settleMissionComputeWork(input) { return this.missionComputeWorkBudgetStore.settle(input); }
  getMissionComputeWorkBudget(input) { return this.missionComputeWorkBudgetStore.get(input); }

  importWorkspaceRepositorySnapshot(input) { return this.projectWorkspaceStore.importRepositorySnapshot(input); }
  getWorkspaceRepositoryImportReceipt(input) { return this.projectWorkspaceStore.getRepositoryImportReceipt(input); }
  verifyWorkspaceRepositoryImportReceipt(input) { return this.projectWorkspaceStore.verifyRepositoryImportReceipt(input); }
  listWorkspaceFiles() { return this.projectWorkspaceStore.listFiles(); }
  readWorkspaceFile(input) { return this.projectWorkspaceStore.readFile(input); }
  readWorkspaceFileVersion(input) { return this.projectWorkspaceStore.readFileVersion(input); }
  writeWorkspaceFile(input) { return this.projectWorkspaceStore.writeFile(input); }
  applyWorkspaceRepairEdits(input) { return this.projectWorkspaceStore.applyRepairEdits(input); }
  applyWorkspaceEdits(input) { return this.projectWorkspaceStore.applyEdits(input); }
  getWorkspaceRepairApplication(input) { return this.projectWorkspaceStore.getRepairApplication(input); }
  appendWorkspaceFile(input) { return this.projectWorkspaceStore.appendFile(input); }
  restoreWorkspaceFile(input) { return this.projectWorkspaceStore.restoreFile(input); }
  deleteWorkspaceFile(input) { return this.projectWorkspaceStore.deleteFile(input); }
  listWorkspaceRevisions(input) { return this.projectWorkspaceStore.listRevisions(input); }
  async getWorkspaceExecutionSnapshot() {
    const manifest = await this.projectWorkspaceStore.createExecutionSnapshot();
    return this.projectWorkspaceStore.readExecutionSnapshot({ snapshotId: manifest.snapshotId });
  }
  getWorkspaceReferenceSnapshot() { return this.projectWorkspaceStore.getReferenceSnapshot(); }
  getWorkspaceRevision() { return this.projectWorkspaceStore.getRevision(); }
  getWorkspaceSnapshot() { return this.projectWorkspaceStore.getSnapshot(); }

  getAgentIdempotency({ key } = {}) { return this.agentIdempotencyStore.get(key); }
  createAgentIdempotency({ key, value } = {}) { return this.agentIdempotencyStore.create(key, value); }
  updateAgentIdempotency({ key, value } = {}) { return this.agentIdempotencyStore.update(key, value); }
  getAgentCheckpoint(input) { return this.agentCheckpointStore.get(input); }
  saveAgentCheckpoint(input) { return this.agentCheckpointStore.save(input); }
  clearAgentCheckpoint(input) { return this.agentCheckpointStore.clear(input); }

  createOwnerPermit(input) { return this.ownerPermitStore.create(input); }
  getOwnerPermit(input) { return this.ownerPermitStore.get(input); }
  approveOwnerPermit(input) { return this.ownerPermitStore.approve(input); }
  denyOwnerPermit(input) { return this.ownerPermitStore.deny(input); }
  consumeOwnerPermit(input) { return this.ownerPermitStore.consume(input); }
}

