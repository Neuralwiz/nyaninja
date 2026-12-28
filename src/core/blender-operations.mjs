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
  'add_tube', 'add_loft', 'build_skeleton', 'unify_manifold', 'solve_ground_contact',
  'add_chain', 'add_suspended_payload', 'apply_surface_material', 'verify_structure'
]);

export const BLENDER_RENDER_VIEWS = Object.freeze([
  'front', 'side', 'three-quarter', 'back', 'rear', 'closeup', 'material',
  'silhouette', 'wireframe', 'skeleton', 'contact_sheet', 'neutral', 'inspection',
  'hero', 'ground', 'support'
]);

export const BLENDER_VALIDATION_CODES = Object.freeze([
  'BLENDER_OPERATION_UNKNOWN',
  'BLENDER_OPERATIONS_INVALID',
  'BLENDER_OPERATION_ARGS_INVALID',
  'BLENDER_OPERATION_ARGS_TOO_LARGE',
  'BLENDER_VIEW_INVALID',
  'BLENDER_SCRIPT_PATH_INVALID',
  'BLENDER_SCRIPT_FORBIDDEN',
  'BLENDER_SCRIPT_TOO_LARGE',
  'APPLICATION_ARGUMENTS_INVALID',
  'APPLICATION_UNSUPPORTED',
  'BLENDER_SCENE_STATE_CONFLICT',
  'BLENDER_EXPECTED_SCENE_INVALID',
  'BLENDER_VERIFICATION_SAVE_FORBIDDEN'
]);

/** Discoverable argument hints for bridge operations, not creative presets. */
export const BLENDER_OPERATION_HINTS = Object.freeze({
  reset_scene: Object.freeze({ required: [], args: {} }),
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
  add_camera: Object.freeze({ required: ['name'], args: { name: 'string', location: '[x,y,z]', lookAt: '[x,y,z]' } }),
  add_light: Object.freeze({ required: ['name'], args: { name: 'string', kind: ['AREA', 'SUN', 'POINT', 'SPOT'], location: '[x,y,z]', energy: 'number' } }),
  add_material: Object.freeze({ required: ['name'], args: { name: 'string', object: 'mesh name', color: '[r,g,b]', metallic: 'number', roughness: 'number' } }),
  build_skeleton: Object.freeze({
    required: ['name', 'segments'],
    args: { name: 'string', segments: 'array of {name, points, radii, role, semanticId}', voxelSize: 'number', groundZ: 'number' }
  }),
  add_tube: Object.freeze({ required: ['name', 'points'], args: { name: 'string', points: '[[x,y,z],...]', radii: '[r0,r1,...]', role: 'support_limb|structural' } }),
  add_loft: Object.freeze({
    required: ['name', 'profiles'],
    args: { name: 'string', profiles: 'array of equal-length rings, each ring [[x,y,z],...]', closeCaps: 'boolean' }
  }),
  add_chain: Object.freeze({ required: ['name', 'anchor'], args: { name: 'string', anchor: '[x,y,z]', dropLength: 'number', parent: 'support object' } }),
  add_suspended_payload: Object.freeze({ required: ['name'], args: { name: 'string', hook: '[x,y,z]', parent: 'body object', chain: 'chain object', dropLength: 'number' } }),
  apply_surface_material: Object.freeze({ required: ['object'], args: { object: 'mesh name', style: ['organic_fissured', 'weathered_metal', 'transmissive_enclosure', 'emissive_core'], color: '[r,g,b]', bake: 'boolean' } }),
  verify_structure: Object.freeze({ required: ['name'], args: { name: 'body mesh', supports: 'array', suspended: 'array' } }),
  solve_ground_contact: Object.freeze({ required: ['name'], args: { name: 'mesh name', groundZ: 'number' } }),
  unify_manifold: Object.freeze({ required: ['name'], args: { name: 'mesh name', voxelSize: 'number' } }),
  run_isolated_script: Object.freeze({
    required: ['path'],
    args: {
      path: 'assets/application/scripts/<name>.py',
      source: 'optional script body; geom primitives are available as geom.* without importing host modules'
    }
  })
});

export const BLENDER_GEOM_LIB_PRIMITIVES = Object.freeze([
  Object.freeze({ name: 'build_tube_object', via: 'add_tube', use: 'swept tubes, cables, limbs, ribs and frames along a polyline' }),
  Object.freeze({ name: 'build_loft_object', via: 'add_loft', use: 'lofted or vaulted surfaces between equal-length cross-section rings' }),
  Object.freeze({ name: 'build_skeleton_object', via: 'build_skeleton', use: 'fused manifold from named segments; not an object recipe' }),
  Object.freeze({ name: 'build_chain_object', via: 'add_chain', use: 'interlocking chain or cable links from an anchor' }),
  Object.freeze({ name: 'build_suspended_payload', via: 'add_suspended_payload', use: 'hanging payload attached to a chain' }),
  Object.freeze({ name: 'make_surface_material', via: 'apply_surface_material', use: 'procedural PBR and emissive materials' }),
  Object.freeze({ name: 'solve_ground_contact_points', via: 'solve_ground_contact', use: 'ground contact for supports' }),
  Object.freeze({ name: 'verify_structure', via: 'verify_structure', use: 'BVH clearance, attachment and ground-contact measurement' })
]);

export const BLENDER_CONSTRUCTION_LOOP = Object.freeze([
  'application_discover',
  'application_invoke',
  'application_observe',
  'application_visual_observe',
  'chat_asset_import_engine_manifest'
]);

const OPS = new Set(BLENDER_BRIDGE_OPS);
const VALIDATION = new Set(BLENDER_VALIDATION_CODES);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const BLOCKED_SCRIPT = /(?:^|\n)\s*(?:import|from)\s+(?:os|sys|subprocess|socket|urllib|pathlib|shutil|ctypes)\b|__import__|eval\(|exec\(|open\(|compile\(/;

export function isBlenderValidationCode(code) {
  const value = String(code ?? '');
  return VALIDATION.has(value) || value.startsWith('APPLICATION_ARGUMENTS_INVALID');
}

export function blenderOperationExample() {
  return Object.freeze({
    applicationId: 'blender',
    resetScene: true,
    operations: Object.freeze([
      Object.freeze({ op: 'build_skeleton', args: Object.freeze({
        name: 'Body',
        segments: Object.freeze([
          Object.freeze({ name: 'supportA', role: 'support_limb', points: [[0.4, 0.4, 1.1], [0.7, 0.7, 0.08]], radii: [0.08, 0.05] })
        ])
      }) }),
      Object.freeze({ op: 'add_loft', args: Object.freeze({
        name: 'Vault',
        profiles: Object.freeze([
          Object.freeze([[-0.6, -0.2, 1.1], [0.6, -0.2, 1.1], [0.6, 0.2, 1.1], [-0.6, 0.2, 1.1]]),
          Object.freeze([[-0.4, -0.15, 1.7], [0.4, -0.15, 1.7], [0.4, 0.15, 1.7], [-0.4, 0.15, 1.7]])
        ])
      }) }),
      Object.freeze({ op: 'add_chain', args: Object.freeze({ name: 'chainA', anchor: [0.3, 0, 1.4], dropLength: 0.45, parent: 'Body' }) }),
      Object.freeze({ op: 'add_suspended_payload', args: Object.freeze({ name: 'payloadA', parent: 'Body', chain: 'chainA', dropLength: 0.45 }) }),
      Object.freeze({ op: 'apply_surface_material', args: Object.freeze({ object: 'Body', style: 'organic_fissured', bake: true }) }),
      Object.freeze({ op: 'add_camera', args: Object.freeze({ name: 'Camera', location: [4.2, -4.2, 2.2], lookAt: [0, 0, 1.05] }) }),
      Object.freeze({ op: 'add_light', args: Object.freeze({ name: 'Key', kind: 'AREA', location: [3.4, -2.6, 3.8], energy: 1600 }) }),
      Object.freeze({ op: 'verify_structure', args: Object.freeze({ name: 'Body' }) }),
      Object.freeze({ op: 'render_views', args: Object.freeze({ views: ['hero', 'three-quarter', 'ground'], width: 384, height: 384 }) }),
      Object.freeze({ op: 'export_glb', args: Object.freeze({ path: 'assets/application/export.glb' }) }),
      Object.freeze({ op: 'save_blend', args: Object.freeze({ path: 'assets/application/scene.blend' }) })
    ])
  });
}

export function blenderOperationCatalog() {
  return Object.freeze({
    schema: 'nyaninja/blender-operation-catalog/v1',
    operationNames: BLENDER_BRIDGE_OPS,
    argumentHints: BLENDER_OPERATION_HINTS,
    geomLib: Object.freeze({
      module: 'blender_geom_lib',
      path: 'assets/application/blender_geom_lib.py',
      primitives: BLENDER_GEOM_LIB_PRIMITIVES,
      isolatedScriptAccess: 'run_isolated_script may call geom.<primitive>(...) ; host, network and process imports stay forbidden'
    }),
    constructionLoop: BLENDER_CONSTRUCTION_LOOP,
    example: blenderOperationExample(),
    note: 'Each operations[] item must use op from operationNames and an args object. Aliases operation/name and parameters/arguments are normalized. useDiscoveredComposition:true compiles a general skeleton/chain/payload batch from extracted requirements. Asset-graph compilation cannot prove ground contact, hanging clearance or joined structure. There is no object recipe.'
  });
}

export function blenderInvokeRecovery({ code = 'BLENDER_OPERATION_UNKNOWN', operations = null, unknownOp = null } = {}) {
  const received = Array.isArray(operations)
    ? operations.slice(0, 8).map(item => (isRecord(item) ? (item.op ?? item.operation ?? item.name ?? null) : typeof item === 'string' ? item : null))
    : [];
  return Object.freeze({
    schema: 'nyaninja/blender-invoke-recovery/v1',
    code: String(code ?? 'BLENDER_OPERATION_UNKNOWN').slice(0, 80),
    unknownOp: typeof unknownOp === 'string' ? unknownOp.slice(0, 63) : received.find(item => item && !OPS.has(item)) ?? null,
    receivedOps: Object.freeze(received),
    validOperations: BLENDER_BRIDGE_OPS,
    requiredFields: Object.freeze(['applicationId', 'operations[].op', 'operations[].args']),
    argumentHints: BLENDER_OPERATION_HINTS,
    example: blenderOperationExample(),
    next: 'Retry application_invoke with op set to one of validOperations. Do not switch to chat_asset_compile_graph for joined parts, ground contact or hanging supports. Isolated scripts may use geom primitives from blender_geom_lib.',
    recoverable: true
  });
}

export function attachBlenderRecovery(error, extras = {}) {
  const failure = error instanceof Error ? error : new Error(String(error ?? 'BLENDER_OPERATION_UNKNOWN'));
  if (!isBlenderValidationCode(failure.message) && !String(failure.message ?? '').startsWith('APPLICATION_ARGUMENTS_INVALID')) {
    return failure;
  }
  failure.recovery = blenderInvokeRecovery({
    code: failure.message,
    operations: extras.operations ?? null,
    unknownOp: extras.unknownOp ?? null
  });
  failure.sideEffect = 'none';
  return failure;
}

function aliasOp(operation) {
  if (typeof operation === 'string' && OPS.has(operation)) return { op: operation, args: {} };
  if (!isRecord(operation)) return operation;
  const op = typeof operation.op === 'string' ? operation.op
    : typeof operation.operation === 'string' ? operation.operation
    : typeof operation.name === 'string' && OPS.has(operation.name) ? operation.name
    : operation.op;
  const args = operation.args ?? operation.parameters ?? operation.arguments ?? {};
  return { ...operation, op, args };
}

export function normalizeBlenderOperations(operations) {
  if (!Array.isArray(operations)) return operations;
  return operations.map(aliasOp);
}

export function normalizeBlenderInvokeArguments(input) {
  if (!isRecord(input)) return input;
  const next = { ...input };
  if (Array.isArray(next.operations)) next.operations = normalizeBlenderOperations(next.operations);
  return next;
}

export function validateBlenderOperations(operations) {
  const normalized = normalizeBlenderOperations(operations);
  if (!Array.isArray(normalized) || normalized.length < 1 || normalized.length > 64) {
    throw attachBlenderRecovery(new Error('BLENDER_OPERATIONS_INVALID'), { operations: normalized });
  }
  return normalized.map((operation, index) => {
    if (!isRecord(operation) || !OPS.has(operation.op)) {
      throw attachBlenderRecovery(new Error('BLENDER_OPERATION_UNKNOWN'), {
        operations: normalized,
        unknownOp: isRecord(operation) ? operation.op : null
      });
    }
    const args = operation.args == null ? {} : operation.args;
    if (!isRecord(args)) throw attachBlenderRecovery(new Error('BLENDER_OPERATION_ARGS_INVALID'), { operations: normalized });
    if (JSON.stringify(args).length > 8000) throw attachBlenderRecovery(new Error('BLENDER_OPERATION_ARGS_TOO_LARGE'), { operations: normalized });
    if (operation.op === 'run_isolated_script') {
      try { validateIsolatedScriptArgs(args); }
      catch (error) { throw attachBlenderRecovery(error, { operations: normalized }); }
    }
    if (operation.op === 'render_views' && Array.isArray(args.views)) {
      if (args.views.some(view => !BLENDER_RENDER_VIEWS.includes(view))) {
        throw attachBlenderRecovery(new Error('BLENDER_VIEW_INVALID'), { operations: normalized });
      }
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
