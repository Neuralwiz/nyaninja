/**
 * Allowlisted Blender bridge operations. The Operator may compose these.
 * There is no creature recipe and no free-form Python execution path.
 */
export const BLENDER_BRIDGE_OPS = Object.freeze([
  'reset_scene', 'open_blend', 'save_blend', 'add_primitive', 'transform', 'join',
  'subdivide', 'extrude', 'add_material', 'uv_unwrap', 'geometry_nodes',
  'add_armature', 'bind_mesh', 'add_action', 'add_camera', 'add_light',
  'render_views', 'export_glb', 'inspect'
]);

const OPS = new Set(BLENDER_BRIDGE_OPS);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validateBlenderOperations(operations) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 64) {
    throw new Error('BLENDER_OPERATIONS_INVALID');
  }
  return operations.map((operation, index) => {
    if (!isRecord(operation) || !OPS.has(operation.op)) throw new Error('BLENDER_OPERATION_UNKNOWN');
    const args = operation.args == null ? {} : operation.args;
    if (!isRecord(args)) throw new Error('BLENDER_OPERATION_ARGS_INVALID');
    if (JSON.stringify(args).length > 8000) throw new Error('BLENDER_OPERATION_ARGS_TOO_LARGE');
    return Object.freeze({ index, op: operation.op, args: Object.freeze({ ...args }) });
  });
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
