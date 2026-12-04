import { memoryJournalStore, RunJournal } from './journal.mjs';
import { runAgent } from './agent-loop.mjs';
import { runMissionTaskGraph as executeMissionTaskGraph } from './mission-task-scheduler.mjs';
import { runRepairAgent, runRepairAgentLoop } from '../repair/repair-agent.mjs';
import { createPatternEngine } from '../patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../patterns/subninja-bridge.mjs';

/**
 * Compose one NyaNinja runtime around one authoritative run journal.
 * Providers, proof verification and specialist workers remain explicit adapters.
 */
export function createNyaNinjaRuntime({
  runId, journal = null, store = memoryJournalStore(), idempotency = null, verifyPatternProof = null,
  specialists = [], projectId = null, missionId = null, repository = null,
  sourceCommitSha = null, workspaceRevision = null, now = () => new Date(),
  missionTaskStore = null, executeMissionTask = null, verifyMissionTask = null, authorizeMissionTask = null
} = {}) {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('RUNTIME_RUN_ID_REQUIRED');
  const sharedJournal = journal ?? new RunJournal({ runId, store, now });
  if (sharedJournal.runId && sharedJournal.runId !== runId) throw new Error('RUNTIME_JOURNAL_RUN_MISMATCH');

  const patternEngine = createPatternEngine({
    journal: sharedJournal,
    verifyProof: verifyPatternProof,
    now
  });
  const subNinja = createSubNinjaBridge({ patternEngine, specialists });

  return Object.freeze({
    runId,
    journal: sharedJournal,
    patternEngine,
    subNinja,
    runMissionTaskGraph: input => executeMissionTaskGraph({
      ...input,
      store: input?.store ?? missionTaskStore,
      executeTask: input?.executeTask ?? executeMissionTask,
      verifyTask: input?.verifyTask ?? verifyMissionTask,
      authorizeTask: input?.authorizeTask ?? authorizeMissionTask
    }),
    runAgent: input => runAgent({
      ...input,
      runId: input?.runId ?? runId,
      journal: sharedJournal,
      idempotency: input?.idempotency ?? idempotency ?? undefined,
      patternEngine
    }),
    runRepairAgent: input => runRepairAgent({
      ...input,
      projectId: input?.projectId ?? projectId,
      missionId: input?.missionId ?? missionId,
      repository: input?.repository ?? repository,
      sourceCommitSha: input?.sourceCommitSha ?? sourceCommitSha,
      workspaceRevision: input?.workspaceRevision ?? workspaceRevision,
      patternEngine,
      journal: sharedJournal
    }),
    runRepairAgentLoop: (input, options) => runRepairAgentLoop(
      repairInput => runRepairAgent({
        ...repairInput,
        projectId: repairInput?.projectId ?? projectId,
        missionId: repairInput?.missionId ?? missionId,
        repository: repairInput?.repository ?? repository,
        sourceCommitSha: repairInput?.sourceCommitSha ?? sourceCommitSha,
        workspaceRevision: repairInput?.workspaceRevision ?? workspaceRevision,
        patternEngine, journal: sharedJournal
      }),
      { ...input, journal: sharedJournal },
      options
    )
  });
}
