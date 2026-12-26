/**
 * Allowlisted Blender bridge operations. The Operator may compose these.
 * There is no creature recipe. Isolated scripts stay inside the existing
 * Blender process and cannot import host, network or process modules.
 */
export const BLENDER_BRIDGE_OPS = Object.freeze([
  'reset_scene', 'open_blend', 'save_blend', 'add_primitive', 'transform', 'join',
  'subdivide', 'extrude', 'add_material', 'uv_unwrap', 'geometry_nodes',
  'add_armature', 'bind_mesh', 'add_action', 'add_camera', 'add_light',
  'render_views', 'export_glb', 'inspect',
  'shade_smooth', 'subdivision_surface', 'remesh', 'boolean', 'bevel', 'displace',
  'add_curve', 'add_metaball', 'import_mesh', 'add_constraint', 'add_shape_key',
  'correct_weights', 'sample_motion', 'run_isolated_script',
  'separate_loose', 'analyze_curvature'
]);

export const BLENDER_RENDER_VIEWS = Object.freeze([
  'front', 'side', 'three-quarter', 'back', 'rear', 'closeup', 'material',
  'silhouette', 'wireframe', 'skeleton', 'contact_sheet', 'neutral', 'inspection'
]);

const OPS = new Set(BLENDER_BRIDGE_OPS);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const BLOCKED_SCRIPT = /(?:^|\n)\s*(?:import|from)\s+(?:os|sys|subprocess|socket|urllib|pathlib|shutil|ctypes)\b|__import__|eval\(|exec\(|open\(|compile\(/;

export function validateBlenderOperations(operations) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 64) {
    throw new Error('BLENDER_OPERATIONS_INVALID');
  }
  return operations.map((operation, index) => {
    if (!isRecord(operation) || !OPS.has(operation.op)) throw new Error('BLENDER_OPERATION_UNKNOWN');
    const args = operation.args == null ? {} : operation.args;
    if (!isRecord(args)) throw new Error('BLENDER_OPERATION_ARGS_INVALID');
    if (JSON.stringify(args).length > 8000) throw new Error('BLENDER_OPERATION_ARGS_TOO_LARGE');
    if (operation.op === 'run_isolated_script') validateIsolatedScriptArgs(args);
    if (operation.op === 'render_views' && Array.isArray(args.views)) {
      if (args.views.some(view => !BLENDER_RENDER_VIEWS.includes(view))) throw new Error('BLENDER_VIEW_INVALID');
    }
    return Object.freeze({ index, op: operation.op, args: Object.freeze({ ...args }) });
  });
}

export function validateIsolatedScriptArgs(args) {
  if (typeof args.path !== 'string' || !args.path.startsWith('assets/application/scripts/') || !args.path.endsWith('.py')) {
    throw new Error('BLENDER_SCRIPT_PATH_INVALID');
  }
  if (typeof args.source === 'string' && BLOCKED_SCRIPT.test(args.source)) {
    throw new Error('BLENDER_SCRIPT_FORBIDDEN');
  }
  return true;
}

export function blenderBridgeCommand({
  requestPath = '/workspace/assets/application/request.json',
  resultPath = '/workspace/assets/application/result.json',
  workspace = '/workspace',
  scriptPath = '/workspace/assets/application/blender-bridge.py'
} = {}) {
  return 'blender --background --factory-startup --python-exit-code 1 --python ' + scriptPath +
    ' -- --request ' + requestPath + ' --result ' + resultPath + ' --workspace ' + workspace;
}
