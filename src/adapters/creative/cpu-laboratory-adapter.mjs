/**
 * CPU Laboratory dispatch on the existing execution Durable Object / container.
 * Repair sandbox stays egress-denied and is not used for mesh download or Blender work.
 * Current image: Blender + FFmpeg + Python. Trimesh, Open3D, meshoptimizer and
 * glTF Validator are not installed; those checks stay not_run.
 * scheduling_policy remains durable_object. Snapshots capture filesystem only.
 */
import { Buffer } from 'node:buffer';
import { CREATIVE_PREFLIGHT_SCHEMA } from '../../core/creative-compute-contract.mjs';

export const CPU_LABORATORY_ADAPTER_SCHEMA = 'nyaninja/cpu-laboratory-adapter/v1';
export const CPU_LAB_REQUIRED_EXECUTABLES = Object.freeze(['blender', 'ffmpeg', 'python3']);
export const CPU_LAB_MISSING_FROM_IMAGE = Object.freeze(['trimesh', 'open3d', 'meshoptimizer', 'gltf-validator']);

const fail = code => { throw new Error(code); };

function toolchainMap(observation) {
  const rows = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  const map = {};
  for (const row of rows) {
    if (typeof row?.name === 'string') map[row.name] = row;
  }
  return map;
}

export function composeLaboratoryPreflight(observation, { cached = null } = {}) {
  const identity = observation?.toolchainIdentity ?? observation?.executionIdentity?.toolchainIdentity ?? null;
  if (cached?.schema === CREATIVE_PREFLIGHT_SCHEMA && cached.toolchainIdentity && cached.toolchainIdentity === identity) {
    return Object.freeze({ ...cached, reused: true });
  }
  const tools = toolchainMap(observation);
  const present = name => tools[name]?.available === true || (name === 'blender' && observation?.blenderAvailable === true);
  const missingRequired = CPU_LAB_REQUIRED_EXECUTABLES.filter(name => !present(name));
  return Object.freeze({
    schema: CREATIVE_PREFLIGHT_SCHEMA,
    reused: false,
    toolchainIdentity: identity,
    blender: present('blender'),
    ffmpeg: present('ffmpeg'),
    python3: present('python3'),
    blenderVersion: tools.blender?.version ?? null,
    ffmpegVersion: tools.ffmpeg?.version ?? null,
    cuda: false,
    missingRequired: Object.freeze(missingRequired),
    unavailableInImage: CPU_LAB_MISSING_FROM_IMAGE,
    gltfValidator: 'not_run',
    meshoptimizer: 'not_run',
    numpy: present('numpy') ? (tools.numpy?.version ?? 'available') : 'not_run',
    mujoco: present('mujoco') ? (tools.mujoco?.version ?? 'available') : 'not_run',
    trimesh: 'not_run',
    open3d: 'not_run',
    snapshotSafe: true,
    processesPreserved: false,
    status: missingRequired.length ? 'not_run' : 'passed'
  });
}

export function createCpuLaboratoryAdapter({
  observeComputer = null,
  executeTerminal = null,
  getWorkspaceSnapshot = null,
  loadBinaryAssets = null
} = {}) {
  let cachedPreflight = null;

  return Object.freeze({
    schema: CPU_LABORATORY_ADAPTER_SCHEMA,
    available() {
      return typeof observeComputer === 'function' && typeof executeTerminal === 'function';
    },
    async preflight({ missionFence = null } = {}) {
      if (typeof observeComputer !== 'function') {
        return composeLaboratoryPreflight(null);
      }
      const observation = await observeComputer(missionFence);
      cachedPreflight = composeLaboratoryPreflight(observation, { cached: cachedPreflight });
      return cachedPreflight;
    },
    async postprocessGlb({
      assetPath,
      sha256,
      missionFence = null,
      timeoutSeconds = 90
    } = {}) {
      if (!/^public\/assets\/[A-Za-z0-9._/-]{1,180}\.glb$/.test(assetPath ?? '')) fail('CPU_LAB_ASSET_PATH_INVALID');
      if (!/^[a-f0-9]{64}$/.test(sha256 ?? '')) fail('CPU_LAB_HASH_INVALID');
      const preflight = await this.preflight({ missionFence });
      if (preflight.status !== 'passed' || preflight.blender !== true) {
        return Object.freeze({
          status: 'not_run',
          reason: 'CPU_LAB_BLENDER_UNAVAILABLE',
          preflight,
          outputPath: null,
          visualQuality: 'not_run'
        });
      }
      if (typeof getWorkspaceSnapshot !== 'function' || typeof loadBinaryAssets !== 'function') {
        return Object.freeze({
          status: 'not_run',
          reason: 'CPU_LAB_HYDRATION_UNAVAILABLE',
          preflight,
          outputPath: null,
          visualQuality: 'not_run'
        });
      }
      const snapshot = await getWorkspaceSnapshot();
      if (!snapshot || !Array.isArray(snapshot.files)) {
        return Object.freeze({
          status: 'not_run',
          reason: 'PROJECT_WORKSPACE_SNAPSHOT_UNAVAILABLE',
          preflight,
          outputPath: null,
          visualQuality: 'not_run'
        });
      }
      const binaryAssets = await loadBinaryAssets();
      if (!Array.isArray(binaryAssets) || !binaryAssets.some(asset => asset.path === assetPath && asset.sha256 === sha256)) {
        return Object.freeze({
          status: 'failed',
          reason: 'CPU_LAB_SOURCE_NOT_HYDRATED',
          preflight,
          outputPath: null,
          visualQuality: 'not_run'
        });
      }
      // Terminal capture is capped at 256 KiB, so a postprocessed GLB cannot round-trip
      // through capturePaths. This slice records a bounded Blender inspection receipt
      // and leaves derivative publication not_run until chunked import is wired.
      const outputDir = '/workspace/assets/creative/' + sha256;
      const reportPath = outputDir + '/inspect.json';
      const command = [
        'mkdir -p ' + outputDir,
        'blender --background --factory-startup --python-exit-code 1 --python-expr "' +
          "import bpy, json; bpy.ops.wm.read_factory_settings(use_empty=True); " +
          "bpy.ops.import_scene.gltf(filepath='/workspace/" + assetPath + "'); " +
          "meshes=[{'name':o.name,'verts':len(o.data.vertices),'polys':len(o.data.polygons)} for o in bpy.data.objects if o.type=='MESH']; " +
          "open('" + reportPath + "','w').write(json.dumps({'schema':'nyaninja/cpu-lab-inspect/v1','sha256':'" + sha256 + "','meshes':meshes,'blender':bpy.app.version_string}))" +
        '"'
      ].join(' && ');
      const result = await executeTerminal({
        command,
        cwd: '/workspace',
        timeoutSeconds,
        session: false,
        capturePaths: [reportPath]
      }, snapshot, binaryAssets, missionFence);
      if (result?.timedOut === true || result?.exitCode === 124) {
        return Object.freeze({ status: 'failed', reason: 'CPU_LAB_TIMEOUT', preflight, report: null, visualQuality: 'not_run', derivative: 'not_run' });
      }
      if (result?.exitCode !== 0) {
        return Object.freeze({
          status: 'failed',
          reason: 'CPU_LAB_BLENDER_FAILED',
          diagnostic: String(result?.stderr || result?.stdout || '').slice(0, 400),
          preflight,
          report: null,
          visualQuality: 'not_run',
          derivative: 'not_run'
        });
      }
      const captured = Array.isArray(result?.capturedFiles) ? result.capturedFiles : [];
      const file = captured.find(item => item?.path === reportPath) ?? null;
      let report = null;
      try {
        const raw = typeof file?.contentBase64 === 'string'
          ? Buffer.from(file.contentBase64, 'base64').toString('utf8')
          : typeof file?.text === 'string' ? file.text : null;
        report = raw ? JSON.parse(raw) : null;
      } catch { report = null; }
      if (!report || report.sha256 !== sha256) {
        return Object.freeze({
          status: 'not_run',
          reason: 'CPU_LAB_REPORT_NOT_CAPTURED',
          preflight,
          report: null,
          visualQuality: 'not_run',
          derivative: 'not_run'
        });
      }
      return Object.freeze({
        status: 'produced',
        reason: null,
        preflight,
        report,
        visualQuality: 'not_run',
        remesh: 'not_run',
        decimation: 'not_run',
        derivative: 'not_run',
        captureLimitBytes: 262144
      });
    }
  });
}
