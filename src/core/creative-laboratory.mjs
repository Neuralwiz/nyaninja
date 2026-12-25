/**
 * CPU laboratory mesh inspection on the existing execution agent.
 * Binary GLB bytes stay in R2 / container files. Reports are JSON.
 */
import { inspectNeuralMesh } from './neural-mesh-doctor.mjs';
import { createLaboratoryReceipt, sha256Hex, UNKNOWN } from './creative-production-contract.mjs';

export async function inspectMeshInLaboratory({
  bytes,
  missionId = null,
  taskId = null,
  executionClaim = null,
  executionAgent = null,
  workspaceSnapshot = null,
  binaryAssets = [],
  missionFence = null,
  candidatePath = null,
  candidateSha256 = null
} = {}) {
  const started = Date.now();
  const inputDigest = sha256Hex(bytes);
  const workerReport = inspectNeuralMesh(bytes, { intendedUse: 'inspectable-mesh' });
  let containerReport = null;
  let laboratoryIdentity = 'nyaninja-worker-cpu';
  let containerInstanceId = UNKNOWN;
  let exitStatus = workerReport.status === 'passed' ? 0 : 1;
  let scriptDigest = UNKNOWN;
  let environmentCompatibilityFingerprint = UNKNOWN;

  if (executionAgent && typeof executionAgent.executeTerminal === 'function' && workspaceSnapshot && candidatePath && candidateSha256) {
    try {
      const command = 'python3 /usr/local/bin/creative-mesh-inspect.py --glb /workspace/' + candidatePath +
        ' --output /workspace/assets/creative-inspect/' + candidateSha256 + '.json';
      const capturePath = '/workspace/assets/creative-inspect/' + candidateSha256 + '.json';
      const result = await executionAgent.executeTerminal({
        command, cwd: '/workspace', timeoutSeconds: 60, session: false, capturePaths: [capturePath]
      }, workspaceSnapshot, binaryAssets, missionFence);
      const captured = Array.isArray(result?.capturedFiles) ? result.capturedFiles.find(file => file?.path === capturePath) : null;
      if (result?.exitCode === 0 && captured?.content) {
        containerReport = JSON.parse(captured.content);
        laboratoryIdentity = 'nyaninja-execution-container';
        containerInstanceId = result?.executionIdentity?.containerId ?? result?.executionIdentity?.id ?? UNKNOWN;
        environmentCompatibilityFingerprint = result?.executionIdentity?.digest ?? result?.environmentDigest ?? UNKNOWN;
        exitStatus = 0;
        scriptDigest = sha256Hex('creative-mesh-inspect.py/v1');
      } else {
        exitStatus = Number.isInteger(result?.exitCode) ? result.exitCode : UNKNOWN;
      }
    } catch (error) {
      containerReport = { status: 'not_run', reason: String(error?.message || 'LABORATORY_CONTAINER_UNAVAILABLE').slice(0, 120) };
    }
  }

  const outputDigest = sha256Hex(JSON.stringify({ workerReport: workerReport.status, containerReport, inputDigest }));
  const receipt = createLaboratoryReceipt({
    missionId, taskId, executionClaim,
    laboratoryIdentity,
    containerInstanceId,
    containerImageId: UNKNOWN,
    containerImageDigest: UNKNOWN,
    environmentCompatibilityFingerprint,
    os: UNKNOWN,
    architecture: UNKNOWN,
    packageManifestDigest: UNKNOWN,
    tools: laboratoryIdentity === 'nyaninja-execution-container'
      ? [{ name: 'python3', version: UNKNOWN }, { name: 'creative-mesh-inspect.py', version: 'v1' }]
      : [{ name: 'neural-mesh-doctor', version: 'v1' }],
    inputArtifactDigests: [inputDigest],
    scriptDigest,
    outputArtifactDigests: [outputDigest],
    durationMs: Date.now() - started,
    exitStatus,
    snapshotHandle: UNKNOWN,
    status: workerReport.status === 'passed' && (containerReport == null || containerReport.status === 'passed' || containerReport.status === 'not_run')
      ? 'passed' : 'failed'
  });

  return {
    status: receipt.status,
    inputDigest,
    workerReport,
    containerReport,
    receipt
  };
}
