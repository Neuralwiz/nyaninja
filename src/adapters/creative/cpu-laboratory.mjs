/**
 * CPU Laboratory dispatch through the existing execution Durable Object / container.
 * Commands are fixed adapters, never model-authored shell.
 * Repair sandbox is not used: creative post-processing needs the execution computer.
 */
import { Buffer } from 'node:buffer';
import { createLaboratoryReceipt, parseLaboratoryProbe } from '../../core/creative-laboratory-receipt.mjs';
import { createSnapshotHandle } from '../../core/creative-snapshot-binding.mjs';
import { sha256Hex } from '../../core/creative-compute-contract.mjs';

export const LABORATORY_PROBE_COMMAND = 'python3 /usr/local/bin/creative-cpu-probe.py';
export const LABORATORY_POSTPROCESS_COMMAND = 'python3 /usr/local/bin/creative-cpu-postprocess.py --input /workspace/public/assets/creative-input.glb --output /workspace/public/assets/creative-output.glb';
export const GODOT_SMOKE_COMMAND = 'python3 /usr/local/bin/godot-headless-smoke.py --glb /workspace/public/assets/creative-output.glb';

function bounded(text, max = 4000) {
  return String(text || '').slice(0, max);
}

export function createCpuLaboratoryAdapter({
  executionAgent,
  projectCoordinator,
  projectId,
  missionId = null,
  getMissionRunFence = null,
  loadBinaryAssets = null
} = {}) {
  if (!executionAgent || typeof executionAgent.executeTerminal !== 'function') {
    throw new Error('CREATIVE_LABORATORY_EXECUTION_REQUIRED');
  }
  if (!projectCoordinator || typeof projectCoordinator.getWorkspaceExecutionSnapshot !== 'function') {
    throw new Error('CREATIVE_LABORATORY_WORKSPACE_REQUIRED');
  }

  const fence = () => (typeof getMissionRunFence === 'function' ? getMissionRunFence() : null);

  async function runFixed(command, { timeoutSeconds = 60, binaryAssets = [] } = {}) {
    const snapshot = await projectCoordinator.getWorkspaceExecutionSnapshot();
    if (!snapshot || !Array.isArray(snapshot.files)) throw new Error('PROJECT_WORKSPACE_SNAPSHOT_UNAVAILABLE');
    const assets = binaryAssets.length
      ? binaryAssets
      : (typeof loadBinaryAssets === 'function' ? await loadBinaryAssets(snapshot) : []);
    return executionAgent.executeTerminal({
      command,
      cwd: '/workspace',
      timeoutSeconds,
      session: false
    }, snapshot, assets, fence());
  }

  return Object.freeze({
    kind: 'cpu_laboratory',
    cuda: false,
    schedulingPolicy: 'durable_object',

    async observe() {
      if (typeof executionAgent.observeComputer !== 'function') {
        return { status: 'not_run', reason: 'COMPUTER_OBSERVE_UNAVAILABLE' };
      }
      return executionAgent.observeComputer(fence());
    },

    async probe() {
      const observation = await this.observe().catch(() => null);
      const result = await runFixed(LABORATORY_PROBE_COMMAND, { timeoutSeconds: 40 });
      const parsed = parseLaboratoryProbe(result?.stdout);
      const receipt = createLaboratoryReceipt({
        projectId,
        missionId,
        imageIdentity: observation?.executionIdentity?.imageIdentity ?? observation?.imageIdentity ?? null,
        snapshotId: result?.executionIdentity?.snapshotId ?? null,
        snapshotKind: result?.workspacePersistence === 'durable' ? 'mission' : null,
        tools: parsed.tools,
        packages: parsed.packages,
        probeStdout: result?.stdout ?? '',
        probeExitCode: result?.exitCode ?? null,
        executionIdentity: result?.executionIdentity ?? observation?.executionIdentity ?? null
      });
      return {
        status: result?.exitCode === 0 && parsed.parse === 'ok' ? 'produced' : 'rejected',
        reason: result?.exitCode === 0 ? (parsed.parse === 'ok' ? null : 'LABORATORY_PROBE_PARSE_FAILED') : 'LABORATORY_PROBE_FAILED',
        receipt,
        stdout: bounded(result?.stdout),
        stderr: bounded(result?.stderr, 2000),
        workspacePersistence: result?.workspacePersistence ?? 'unknown',
        snapshotSize: result?.snapshotSize ?? null
      };
    },

    async postprocess({ inputBytes, inputSha256 }) {
      if (!(inputBytes instanceof Uint8Array) || inputBytes.byteLength < 12) {
        return { status: 'rejected', reason: 'LABORATORY_INPUT_INVALID', bytes: null };
      }
      if (sha256Hex(inputBytes) !== inputSha256) {
        return { status: 'rejected', reason: 'LABORATORY_INPUT_HASH_MISMATCH', bytes: null };
      }
      const probe = await this.probe();
      const blender = probe.receipt.tools.find(tool => tool.name === 'blender');
      const trimesh = probe.receipt.packages.find(item => item.name === 'trimesh');
      if (blender?.present !== true && trimesh?.present !== true) {
        return {
          status: 'not_run',
          reason: 'LABORATORY_POSTPROCESS_CAPABILITY_MISSING',
          bytes: inputBytes,
          sha256: inputSha256,
          laboratoryReceipt: probe.receipt
        };
      }
      const result = await runFixed(LABORATORY_POSTPROCESS_COMMAND, {
        timeoutSeconds: 120,
        binaryAssets: [{
          path: 'public/assets/creative-input.glb',
          contentBase64: Buffer.from(inputBytes).toString('base64'),
          sha256: inputSha256
        }]
      });
      let outputBytes = null;
      let readReason = null;
      if (result?.exitCode === 0 && typeof executionAgent.readContainerFile === 'function') {
        try {
          const captured = await executionAgent.readContainerFile({
            path: '/workspace/public/assets/creative-output.glb',
            maxBytes: 1024 * 1024
          });
          if (captured?.contentBase64 && captured?.sha256) {
            outputBytes = new Uint8Array(Buffer.from(captured.contentBase64, 'base64'));
            if (sha256Hex(outputBytes) !== captured.sha256) {
              outputBytes = null;
              readReason = 'LABORATORY_OUTPUT_HASH_MISMATCH';
            }
          } else {
            readReason = captured?.error || 'LABORATORY_POSTPROCESS_OUTPUT_MISSING';
          }
        } catch (error) {
          readReason = String(error?.message || 'LABORATORY_OUTPUT_READ_FAILED');
        }
      }
      if (result?.exitCode !== 0 || !outputBytes) {
        return {
          status: result?.timedOut ? 'rejected' : 'not_run',
          reason: result?.timedOut
            ? 'LABORATORY_POSTPROCESS_TIMEOUT'
            : (readReason === 'CONTAINER_FILE_TOO_LARGE' ? 'LABORATORY_OUTPUT_EXCEEDS_READ_LIMIT' : (readReason || 'LABORATORY_POSTPROCESS_OUTPUT_MISSING')),
          bytes: inputBytes,
          sha256: inputSha256,
          laboratoryReceipt: probe.receipt,
          stdout: bounded(result?.stdout),
          stderr: bounded(result?.stderr, 2000)
        };
      }
      return {
        status: 'produced',
        reason: null,
        bytes: outputBytes,
        sha256: sha256Hex(outputBytes),
        laboratoryReceipt: probe.receipt,
        workspacePersistence: result.workspacePersistence ?? 'unknown',
        snapshotSize: result.snapshotSize ?? null
      };
    },

    async snapshot({ kind = 'mission', jobId, imageIdentity = null } = {}) {
      const probe = await this.probe();
      let snapshotId = probe.receipt.snapshotId;
      if (typeof executionAgent.readStoredContainerSnapshot === 'function') {
        const stored = await executionAgent.readStoredContainerSnapshot();
        if (stored?.id) snapshotId = stored.id;
      }
      if (!snapshotId) {
        return { status: 'not_run', reason: 'LABORATORY_SNAPSHOT_UNAVAILABLE', handle: null, laboratoryReceipt: probe.receipt };
      }
      const handle = createSnapshotHandle({
        snapshotId,
        kind,
        imageIdentity: imageIdentity ?? probe.receipt.imageIdentity,
        projectId,
        missionId,
        jobId,
        sizeBytes: probe.snapshotSize
      });
      return { status: 'produced', handle, laboratoryReceipt: probe.receipt };
    }
  });
}

export function createUnavailableCpuLaboratory({ reason = 'NYANINJA_LINUX_CONTAINER_NOT_CONFIGURED' } = {}) {
  return Object.freeze({
    kind: 'cpu_laboratory',
    cuda: false,
    async observe() { return { status: 'not_run', reason }; },
    async probe() { return { status: 'not_run', reason, receipt: null }; },
    async postprocess({ inputBytes, inputSha256 }) {
      return { status: 'not_run', reason, bytes: inputBytes ?? null, sha256: inputSha256 ?? null };
    },
    async snapshot() { return { status: 'not_run', reason, handle: null }; }
  });
}
