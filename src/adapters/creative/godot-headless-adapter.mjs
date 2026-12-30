/**
 * First real engine adapter: Godot headless import/smoke.
 * Missing Godot stays not_run. A passing smoke is not gameplay proof.
 */
import { Buffer } from 'node:buffer';
import { sha256Hex } from '../../core/creative-compute-contract.mjs';

export const GODOT_SMOKE_COMMAND = 'python3 /usr/local/bin/godot-headless-smoke.py';

export function createGodotHeadlessAdapter({
  executionAgent,
  projectCoordinator,
  getMissionRunFence = null,
  loadBinaryAssets = null
} = {}) {
  if (!executionAgent || typeof executionAgent.executeTerminal !== 'function') {
    return createUnavailableGodotAdapter();
  }

  return Object.freeze({
    id: 'godot-headless',
    kind: 'engine',
    async smoke({ glbBytes, glbSha256 }) {
      if (!(glbBytes instanceof Uint8Array) || sha256Hex(glbBytes) !== glbSha256) {
        return { status: 'rejected', reason: 'GODOT_SMOKE_INPUT_HASH_MISMATCH', gameplay: 'not_run', runtime: 'not_run' };
      }
      const snapshot = await projectCoordinator.getWorkspaceExecutionSnapshot();
      if (!snapshot || !Array.isArray(snapshot.files)) {
        return { status: 'not_run', reason: 'PROJECT_WORKSPACE_SNAPSHOT_UNAVAILABLE', gameplay: 'not_run', runtime: 'not_run' };
      }
      const candidateAsset = {
        path: 'public/assets/creative-output.glb',
        contentBase64: Buffer.from(glbBytes).toString('base64'),
        sha256: glbSha256
      };
      const hydrated = typeof loadBinaryAssets === 'function' ? await loadBinaryAssets(snapshot) : [];
      const binaryAssets = [
        ...(Array.isArray(hydrated) ? hydrated.filter(asset => asset?.path !== candidateAsset.path) : []),
        candidateAsset
      ];
      const fence = typeof getMissionRunFence === 'function' ? getMissionRunFence() : null;
      const result = await executionAgent.executeTerminal({
        command: GODOT_SMOKE_COMMAND,
        cwd: '/workspace',
        timeoutSeconds: 60,
        session: false
      }, snapshot, binaryAssets, fence);
      const stdout = String(result?.stdout || '');
      if (stdout.includes('GODOT_HEADLESS_NOT_INSTALLED') || stdout.includes('GODOT_EXPORT_TEMPLATES_MISSING') ||
          result?.exitCode === 2) {
        const reason = stdout.includes('GODOT_EXPORT_TEMPLATES_MISSING')
          ? 'GODOT_EXPORT_TEMPLATES_MISSING'
          : 'GODOT_HEADLESS_NOT_INSTALLED';
        return {
          status: 'not_run',
          reason,
          gameplay: 'not_run',
          runtime: 'not_run',
          import: 'not_run',
          export: 'not_run',
          exitCode: result?.exitCode ?? null
        };
      }
      if (result?.exitCode !== 0) {
        return {
          status: 'rejected',
          reason: 'GODOT_HEADLESS_SMOKE_FAILED',
          gameplay: 'not_run',
          runtime: 'failed',
          import: 'failed',
          exitCode: result?.exitCode ?? null,
          stdout: stdout.slice(0, 2000)
        };
      }
      return {
        status: 'produced',
        reason: null,
        gameplay: 'not_run',
        runtime: 'smoke_passed',
        import: stdout.includes('"import":"passed"') || stdout.includes('"import": "passed"') ? 'passed' : 'observed',
        glbSha256,
        exitCode: 0,
        stdout: stdout.slice(0, 2000)
      };
    }
  });
}

export function createUnavailableGodotAdapter({ reason = 'NYANINJA_LINUX_CONTAINER_NOT_CONFIGURED' } = {}) {
  return Object.freeze({
    id: 'godot-headless',
    kind: 'engine',
    async smoke() {
      return { status: 'not_run', reason, gameplay: 'not_run', runtime: 'not_run', import: 'not_run' };
    }
  });
}
