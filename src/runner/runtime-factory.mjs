import { RunJournal } from '../core/journal.mjs';
import { createNyaNinjaRuntime } from '../core/runtime.mjs';
import { createRemoteDurableObjectJournalStore } from '../core/durable-object-journal-store.mjs';
import { createRemoteDurableObjectAgentIdempotencyStore } from '../core/durable-object-agent-idempotency-store.mjs';
import { createRemoteDurableObjectAgentCheckpointStore } from '../core/durable-object-agent-checkpoint-store.mjs';
import { createRemoteDurableObjectMissionTaskStore } from '../core/mission-task-scheduler.mjs';

/**
 * Compose a project runtime over its RepairCoordinator's SQLite journal.
 * Hydration is mandatory before the runtime can append, preventing a restart
 * from resetting the hash-chain tip to GENESIS.
 */
export async function createProjectNyaNinjaRuntime({
  runId,
  coordinator,
  ...runtimeOptions
} = {}) {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('RUNTIME_RUN_ID_REQUIRED');
  const store = createRemoteDurableObjectJournalStore({ coordinator });
  const idempotency = createRemoteDurableObjectAgentIdempotencyStore({ coordinator });
  const checkpointCoordinatorReady = [
    'getAgentCheckpoint', 'saveAgentCheckpoint', 'clearAgentCheckpoint'
  ].every(method => typeof coordinator?.[method] === 'function');
  const agentCheckpointStore = checkpointCoordinatorReady
    ? createRemoteDurableObjectAgentCheckpointStore({ coordinator })
    : null;
  const missionTaskCoordinatorReady = [
    'getMissionTaskStates', 'claimMissionTask', 'settleMissionTask', 'renewMissionTaskLease'
  ].every(method => typeof coordinator?.[method] === 'function');
  const missionTaskStore = missionTaskCoordinatorReady
    ? createRemoteDurableObjectMissionTaskStore({ coordinator })
    : null;
  const missionAgentMessagingReady = [
    'sendMissionAgentMessage', 'listMissionAgentMessages'
  ].every(method => typeof coordinator?.[method] === 'function');
  const missionAgentMessaging = missionAgentMessagingReady && runtimeOptions.projectId
    ? Object.freeze({
        send: input => coordinator.sendMissionAgentMessage({
          ...input, projectId: runtimeOptions.projectId
        }),
        list: input => coordinator.listMissionAgentMessages({
          ...input, projectId: runtimeOptions.projectId
        })
      })
    : null;
  const workspaceCoordinatorReady = [
    'createWorkspaceExecutionSnapshot', 'readWorkspaceExecutionSnapshot',
    'applyWorkspaceEdits', 'getWorkspaceSnapshot'
  ].every(method => typeof coordinator?.[method] === 'function');
  const projectWorkspaceStore = workspaceCoordinatorReady ? Object.freeze({
    createExecutionSnapshot: () => coordinator.createWorkspaceExecutionSnapshot(),
    readExecutionSnapshot: input => coordinator.readWorkspaceExecutionSnapshot(input),
    applyEdits: input => coordinator.applyWorkspaceEdits(input),
    getSnapshot: () => coordinator.getWorkspaceSnapshot()
  }) : null;
  const projectMemoryCoordinatorReady = [
    'listProjectMemory', 'rememberProjectMemory'
  ].every(method => typeof coordinator?.[method] === 'function');
  const projectMemoryStore = projectMemoryCoordinatorReady ? Object.freeze({
    list: input => coordinator.listProjectMemory(input),
    remember: input => coordinator.rememberProjectMemory(input)
  }) : null;
  const journal = new RunJournal({
    runId,
    store,
    now: runtimeOptions.now ?? (() => new Date()),
    projectId: runtimeOptions.projectId ?? null,
    missionId: runtimeOptions.missionId ?? null,
    attemptId: runtimeOptions.attemptId ?? null
  });
  await journal.hydrate();
  const runtime = createNyaNinjaRuntime({
    ...runtimeOptions,
    runId,
    journal,
    idempotency,
    agentCheckpointStore,
    missionTaskStore,
    projectWorkspaceStore,
    projectMemoryStore,
    missionAgentMessaging,
    assertMissionRunFence: typeof coordinator?.assertMissionRunFence === 'function'
      ? fence => coordinator.assertMissionRunFence(fence)
      : null
  });
  // Sovereign's diary/scorecard pattern becomes project continuity: only scoped,
  // typed pattern outcomes are restored; candidate cards never become trusted memory.
  if (projectMemoryStore && runtimeOptions.projectId) {
    await runtime.patternEngine.hydrate();
    const records = await projectMemoryStore.list({ projectId: runtimeOptions.projectId });
    await runtime.patternEngine.hydrateProjectMemory(records, { projectId: runtimeOptions.projectId });
  }
  return runtime;
}
