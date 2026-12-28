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
  'separate_loose', 'analyze_curvature', 'measure_geometry',
  'add_tube', 'build_skeleton', 'unify_manifold', 'solve_ground_contact',
  'add_chain', 'add_suspended_payload', 'apply_surface_material', 'verify_structure'
]);

export const BLENDER_RENDER_VIEWS = Object.freeze([
  'front', 'side', 'three-quarter', 'back', 'rear', 'closeup', 'material',
  'silhouette', 'wireframe', 'skeleton', 'contact_sheet', 'neutral', 'inspection',
  'hero', 'ground', 'support'
]);

/** Discoverable argument hints for common bridge operations, not creative presets. */
export const BLENDER_OPERATION_HINTS = Object.freeze({
  inspect: Object.freeze({ required: [], args: {} }),
  add_primitive: Object.freeze({
    required: ['kind', 'name'],
    args: { kind: ['cube', 'uv_sphere', 'ico_sphere', 'cylinder', 'cone', 'plane', 'torus'],
      name: 'string (1-63 chars)', location: '[x,y,z]', rotation: '[x,y,z]', scale: '[x,y,z]' }
  }),
  transform: Object.freeze({ required: ['name'], args: {
    name: 'existing object name', location: '[x,y,z]', rotation: '[x,y,z]', scale: '[x,y,z]', space: 'local or world' } }),
  measure_geometry: Object.freeze({ required: [], args: { groundZ: 'number', contactDistance: 'number' } }),
  join: Object.freeze({ required: ['names'], args: { names: 'array of 2-32 mesh object names', name: 'optional result object name' } }),
  save_blend: Object.freeze({ required: [], args: { path: 'assets/application/scene.blend' } }),
  open_blend: Object.freeze({ required: [], args: { path: 'assets/application/scene.blend' } }),
  render_views: Object.freeze({ required: [], args: { views: BLENDER_RENDER_VIEWS, width: 'integer', height: 'integer' } }),
  export_glb: Object.freeze({ required: [], args: { path: 'assets/application/export.glb' } }),
  build_skeleton: Object.freeze({
    required: ['name', 'segments'],
    args: { name: 'string', segments: 'array of {name, points, radii, role, semanticId}', voxelSize: 'number', groundZ: 'number' }
  }),
  add_tube: Object.freeze({ required: ['name', 'points'], args: { name: 'string', points: '[[x,y,z],...]', radii: '[r0,r1,...]', role: 'support_limb|structural' } }),
  add_chain: Object.freeze({ required: ['name', 'anchor'], args: { name: 'string', anchor: '[x,y,z]', dropLength: 'number' } }),
  add_suspended_payload: Object.freeze({ required: ['name'], args: { name: 'string', hook: '[x,y,z]', parent: 'body object', chain: 'chain object', dropLength: 'number' } }),
  apply_surface_material: Object.freeze({ required: ['object'], args: { object: 'mesh name', style: ['organic_fissured', 'weathered_metal', 'transmissive_enclosure', 'emissive_core'], color: '[r,g,b]', bake: 'boolean' } }),
  verify_structure: Object.freeze({ required: ['name'], args: { name: 'body mesh', supports: 'array', suspended: 'array' } })
});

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
