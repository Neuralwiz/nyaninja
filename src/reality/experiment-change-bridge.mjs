import { createHash } from 'node:crypto';
import { verifyExploitCapsule } from './exploit-capsule.mjs';
import { runRepairFromExploitCapsule, verifyExploitRepairLink } from './repair-from-exploit.mjs';
import { canonicalJson, verifyChangeCapsule } from '../repair/change-capsule.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const isSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/**
 * The only supported hand-off from Experiment 001 (exp-001.json) to the
 * production repair orchestrator (chg-001.json). It refuses unexecuted,
 * incomplete, stale or source-mismatched Red evidence before Blue can run.
 */
export async function bridgeExperiment001ToChangeCapsule({
  experiment, projectRoot, expectedCommitSha, model, executor = null,
  maxAttempts = 3, runId, ledger = null, projectId = null, missionId = null
} = {}) {
  if (!experiment || experiment.schema !== 'nyaninja/experiment-001/v2' ||
      experiment.overall !== 'passed' ||
      experiment.baseline?.exploitFound !== true ||
      experiment.baseline?.reproducible !== true ||
      experiment.counterexample?.status !== 'minimized' ||
      experiment.counterexample?.minimality !== 'one_minimal' ||
      experiment.adversarialLoop?.exploitCapsuleVerified !== true ||
      !verifyExploitCapsule(experiment.exploitCapsule)) {
    throw new Error('EXP001_NOT_EXECUTED_AND_VERIFIED');
  }
  if (typeof expectedCommitSha !== 'string' ||
      experiment.exploitCapsule.source?.commitSha !== expectedCommitSha ||
      !isSha(experiment.exploitCapsule.source?.sourceSha256) ||
      !isSha(experiment.exploitCapsule.capsuleSha256)) {
    throw new Error('EXP001_SOURCE_IDENTITY_MISMATCH');
  }
  if (typeof model?.propose !== 'function' || !projectRoot) {
    throw new Error('EXP001_BLUE_RUNTIME_REQUIRED');
  }

  const blue = await runRepairFromExploitCapsule({
    capsule: experiment.exploitCapsule,
    projectRoot,
    expectedCommitSha,
    model,
    executor,
    maxAttempts,
    runId,
    ledger,
    projectId,
    missionId
  });
  const changeCapsule = blue.repair?.capsule ?? null;
  if (blue.status !== 'candidate_selected_pending_review' ||
      !verifyChangeCapsule(changeCapsule) ||
      !verifyExploitRepairLink(blue.link) ||
      blue.link.exploitCapsuleSha256 !== experiment.exploitCapsule.capsuleSha256 ||
      blue.link.changeCapsuleSha256 !== changeCapsule.capsuleSha256 ||
      blue.link.sourceCommitSha !== expectedCommitSha) {
    const candidateDiagnostics = (blue.repair?.candidates ?? []).slice(0, 3).map(candidate => ({ id: candidate.id, reason: candidate.reason ?? null, status: candidate.evaluation?.status ?? null, errorCode: candidate.evaluation?.errorCode ?? null, sandboxExitCode: candidate.evaluation?.sandbox?.candidateExitCode ?? null, sandboxSignal: candidate.evaluation?.sandbox?.candidateSignal ?? null }));
    throw new Error('EXP001_CHG001_LINK_NOT_VERIFIED:' + JSON.stringify({ repairStatus: blue.repair?.status ?? blue.status, candidateDiagnostics }));
  }

  const body = {
    schema: 'nyaninja/exp001-chg001-bridge/v1',
    status: 'passed_pending_human_review',
    runId: runId ?? blue.repair.capsule?.runId ?? blue.link.linkId,
    sourceCommitSha: expectedCommitSha,
    experiment: {
      schema: experiment.schema,
      experimentId: experiment.experimentId,
      exploitCapsuleId: experiment.exploitCapsule.capsuleId,
      exploitCapsuleSha256: experiment.exploitCapsule.capsuleSha256,
      sourceSha256: experiment.exploitCapsule.source.sourceSha256,
      actionDigest: experiment.exploitCapsule.attack.actionDigest
    },
    repairSummary: {
      status: blue.status,
      selectedCandidateId: blue.repair.selectedCandidateId,
      changeCapsuleSha256: changeCapsule.capsuleSha256,
      exploitRepairLinkSha256: blue.link.linkSha256,
      evaluatorSha256: blue.link.evaluatorSha256,
      candidateSourceSha256: blue.link.candidateSourceSha256,
      stability: {
        passed: blue.link.verification.stabilityPassed,
        runs: blue.link.verification.stabilityRuns,
        semanticSha256: blue.link.verification.stabilitySha256
      },
      holdoutPassed: blue.link.verification.holdoutPassed,
      holdoutTotal: blue.link.verification.holdoutTotal,
      projectTestsPassed: blue.link.verification.projectTestsPassed
    },
    decision: 'candidate_selected_pending_review'
  };
  return Object.freeze({ ...body, bridgeSha256: sha(canonicalJson(body)) ,
    changeCapsule, link: blue.link, exploitRepairLink: blue.link, repair: blue.repair });
}


export function verifyExperimentChangeBridge(bridge) {
  if (!bridge || bridge.schema !== 'nyaninja/exp001-chg001-bridge/v1' ||
      bridge.status !== 'passed_pending_human_review' ||
      bridge.decision !== 'candidate_selected_pending_review' ||
      !isSha(bridge.sourceCommitSha) && !/^[a-f0-9]{40}$/.test(bridge.sourceCommitSha ?? '') ||
      !isSha(bridge.experiment?.exploitCapsuleSha256) ||
      !isSha(bridge.repairSummary?.changeCapsuleSha256) ||
      !isSha(bridge.repairSummary?.exploitRepairLinkSha256) ||
      bridge.repairSummary?.stability?.passed !== true ||
      bridge.repairSummary?.stability?.runs !== 2 ||
      bridge.repairSummary?.projectTestsPassed !== true) return false;
  const { bridgeSha256, changeCapsule, link, exploitRepairLink, repair, ...body } = bridge;
  if (!isSha(bridgeSha256) || sha(canonicalJson(body)) !== bridgeSha256) return false;
  return verifyChangeCapsule(changeCapsule) &&
    verifyExploitRepairLink(link) &&
    link.linkSha256 === bridge.repairSummary.exploitRepairLinkSha256 &&
    link.changeCapsuleSha256 === changeCapsule.capsuleSha256 &&
    exploitRepairLink?.linkSha256 === link.linkSha256;
}
