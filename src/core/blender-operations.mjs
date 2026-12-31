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
  'shade_smooth', 'shade_flat', 'subdivision_surface', 'remesh', 'boolean', 'bevel', 'displace',
  'add_curve', 'add_metaball', 'import_mesh', 'add_constraint', 'add_shape_key',
  'correct_weights', 'sample_motion', 'run_isolated_script',
  'separate_loose', 'analyze_curvature', 'measure_geometry',
  'add_tube', 'add_loft', 'build_skeleton', 'unify_manifold', 'solve_ground_contact',
  'add_chain', 'add_suspended_payload', 'apply_surface_material', 'verify_structure',
  'add_sdf_mesh', 'edit_sdf_mesh', 'add_mesh', 'analyze_topology', 'measure_coverage', 'measure_features', 'simplify_mesh', 'deform_region', 'refine_local', 'repair_mesh'
]);

/** Modules an isolated Blender script may import. */
export const BLENDER_SCRIPT_IMPORTS = Object.freeze([
  'bpy', 'bmesh', 'math', 'blender_geom_lib', 'numpy', 'bisect', 'collections', 'functools', 'heapq', 'itertools', 'operator', 'random', 'statistics'
]);

/** Operations whose own output the Operator needs to read. */
export const BLENDER_REPORTED_OPS = Object.freeze([
  'add_material', 'apply_surface_material', 'add_sdf_mesh', 'edit_sdf_mesh', 'add_mesh', 'analyze_topology', 'measure_coverage', 'measure_features', 'analyze_curvature', 'simplify_mesh', 'deform_region', 'refine_local', 'repair_mesh', 'run_isolated_script'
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
  'BLENDER_VERIFICATION_SAVE_FORBIDDEN',
  'BLENDER_SCRIPT_TRANSACTION_INVALID',
  'BLENDER_CANDIDATE_INVALID',
  'BLENDER_SCRIPT_PRESERVATION_FAILED'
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
  add_armature: Object.freeze({ required: ['name', 'bones'], args: { name: 'string', bones: 'array of {name, head:[x,y,z], tail:[x,y,z], parent?}' } }),
  bind_mesh: Object.freeze({ required: ['mesh', 'armature'], args: { mesh: 'mesh name', armature: 'armature name' } }),
  add_action: Object.freeze({
    required: ['armature', 'name', 'keyframes'],
    args: {
      armature: 'armature name',
      name: 'action name',
      keyframes: 'array of {bone, frame, rotation?, location?}',
      events: 'optional array of {name, time} gameplay events carried into the exported GLB clip extras',
      loop: 'optional boolean'
    }
  }),
  add_camera: Object.freeze({ required: ['name'], args: { name: 'string', location: '[x,y,z]', lookAt: '[x,y,z]' } }),
  add_light: Object.freeze({ required: ['name'], args: { name: 'string', kind: ['AREA', 'SUN', 'POINT', 'SPOT'], location: '[x,y,z]', energy: 'number' } }),
  add_material: Object.freeze({ required: ['name'], args: { name: 'string', object: 'mesh name', color: '[r,g,b]', metallic: 'number', roughness: 'number', emission: '[r,g,b]', emissionStrength: 'number', transmission: 'number', alpha: 'number',
    graph: 'optional procedural shader graph {nodes: [{id, type, inputs: {Socket: value | "@id.Output"}, props, stops}], surface: {baseColor, roughness, metallic, normal, emission, emissionStrength, alpha, ...}}; node types coordinates, geometry, attribute, mapping, noise, voronoi, wave, gradient, checker, brick, math, vector_math, mix, ramp, map_range, clamp, bump, separate_xyz, combine_xyz, separate_color, combine_color, hue_saturation, invert, occlusion; duplicate sockets use "Value#1"',
    region: 'optional {center, radius} to assign this material only to faces in that world region',
    bake: 'boolean; bake linked color, roughness, metallic, normal and emission for GLB export', bakeSize: '64-1024' } }),
  uv_unwrap: Object.freeze({ required: ['name'], args: { name: 'mesh name', method: ['smart', 'cube', 'sphere', 'cylinder', 'unwrap'], angle: 'degrees 1-89', margin: '0-0.5' } }),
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
  apply_surface_material: Object.freeze({ required: ['object'], args: { object: 'mesh name', style: ['organic_fissured', 'weathered_metal', 'transmissive_enclosure', 'emissive_core', 'ground'], color: '[r,g,b]', bake: 'boolean' } }),
  verify_structure: Object.freeze({ required: ['name'], args: { name: 'body mesh', supports: 'array', suspended: 'array' } }),
  add_sdf_mesh: Object.freeze({
    required: ['name', 'primitives'],
    args: {
      name: 'string',
      primitives: 'array of 1-16 {kind: sphere, center, radius} | {kind: box, center, halfExtents} | {kind: capsule|cylinder, start, end, radius} | {kind: torus, center, majorRadius, minorRadius} | {kind: ellipsoid, center, radii} | {kind: polyline, points, radii} | {kind: sweep, points, radii, eccentricities, profiles, twists}, each with optional mode union|subtract|intersect and smoothK',
      resolution: 'integer 8-48 base samples along the longest axis; raised automatically for thin features. Receipt tradeoff reports resolution, deviation p95, source-to-mesh coverage, vertices, peak memory, meshing time and estimated export size',
      tolerance: 'optional world-space surface deviation that triggers local refinement; 0 disables refinement',
      maxVertices: 'optional integer 64-20000 vertex budget for refinement',
      smoothK: 'number',
      semanticId: 'optional string'
    }
  }),
  edit_sdf_mesh: Object.freeze({
    required: ['name', 'primitives'],
    args: {
      name: 'object created by add_sdf_mesh whose mesh has not been edited since',
      primitives: 'array of 1-16 add_sdf_mesh primitives in the object local coordinates, appended to the stored construction (32 total)',
      resolution: 'optional integer 8-48',
      smoothK: 'optional number for the appended primitives'
    }
  }),
  add_mesh: Object.freeze({ required: ['name', 'vertices', 'faces'], args: { name: 'string', vertices: '[[x,y,z],...] within the 8000-character args limit; compute larger meshes with geom.build_mesh in run_isolated_script', faces: '[[i,j,k,...],...]', semanticId: 'optional string' } }),
  analyze_topology: Object.freeze({ required: ['name'], args: { name: 'mesh name; reports manifoldness, holes, normals, area and volume' } }),
  measure_coverage: Object.freeze({ required: ['name'], args: { name: 'SDF mesh name; samples the stored source zero-set independently of mesh vertices and reports coverage percent, miss p95/max and missed regions', tolerance: 'optional world-space miss distance; defaults to the stored meshing cell size' } }),
  measure_features: Object.freeze({ required: ['name'], args: { name: 'SDF mesh name; reports cavity, thin-wall, sharp-edge and sampling-scale preservation against the stored source field' } }),
  simplify_mesh: Object.freeze({ required: ['name', 'ratio'], args: { name: 'mesh name', ratio: '0.05-1', maxDeviation: 'optional world-space limit; the original mesh is kept when exceeded' } }),
  deform_region: Object.freeze({ required: ['name', 'center', 'radius'], args: {
    name: 'mesh name', center: 'world [x,y,z]', radius: 'number, or [x,y,z] ellipsoid for modes other than offset',
    mode: ['offset', 'scale', 'inflate', 'smooth', 'noise', 'refine'],
    offset: 'world [x,y,z] for offset', factor: 'number or [x,y,z] for scale',
    amount: 'normal displacement for inflate and noise; 0-1 strength for smooth',
    frequency: 'noise frequency', octaves: '1-8 noise octaves', seed: 'integer', iterations: '1-20 for smooth', cuts: '1-3 for refine'
  } }),
  refine_local: Object.freeze({
    required: ['name', 'tolerance', 'maxVertices'],
    args: {
      name: 'mesh name',
      tolerance: 'world-space edge length above which a region is refined. Receipt tradeoff reports tolerance, vertices, longest remaining edge, peak memory and estimated export size',
      maxVertices: 'integer 64-20000 vertex budget; refinement stops before exceeding it',
      center: 'optional world [x,y,z]; with radius, refine only that region of the same mesh',
      radius: 'optional world-space sphere radius used with center'
    }
  }),
  repair_mesh: Object.freeze({ required: ['name'], args: { name: 'mesh name', mergeDistance: '0-0.1', fillHoles: 'boolean' } }),
  shade_smooth: Object.freeze({ required: ['name'], args: { name: 'mesh name' } }),
  shade_flat: Object.freeze({ required: ['name'], args: { name: 'mesh name' } }),
  solve_ground_contact: Object.freeze({ required: ['name'], args: { name: 'mesh name', groundZ: 'number' } }),
  unify_manifold: Object.freeze({ required: ['name'], args: { name: 'mesh name', voxelSize: 'number' } }),
  run_isolated_script: Object.freeze({
    required: ['path'],
    args: {
      path: 'assets/application/scripts/<name>.py',
      source: 'optional script body; geom primitives and preloaded numpy (when installed) are available without importing host modules',
      inputs: 'optional object exposed to the script as inputs; assign result to return bounded JSON',
      methodIdentity: 'optional identity of a stored Python algorithm method; its solve(inputs) is loaded into the script',
      selectedDigest: 'optional search.selectedDigest from this run for that method; its evaluated inputs are bound into inputs',
      transaction: 'apply (default), prepare, or commit; commit loads the verified candidate blend and never re-executes the script',
      candidateId: '24-hex candidate identity returned by prepare',
      expectedCandidateSha256: 'sha256 of the verified candidate.blend; commit fails closed on mismatch',
      expectedBaselineSceneDigest: 'scene digest that must still be current before prepare or commit',
      preserveObjects: 'optional object names whose mesh identity and world bounds must stay unchanged'
    }
  })
});

export const BLENDER_GEOM_LIB_PRIMITIVES = Object.freeze([
  Object.freeze({ name: 'build_tube_object', via: 'add_tube', use: 'swept tubes, cables, limbs, ribs and frames along a polyline' }),
  Object.freeze({ name: 'build_loft_object', via: 'add_loft', use: 'lofted or vaulted surfaces between equal-length cross-section rings' }),
  Object.freeze({ name: 'build_skeleton_object', via: 'build_skeleton', use: 'fused manifold from named segments; not an object recipe' }),
  Object.freeze({ name: 'build_chain_object', via: 'add_chain', use: 'interlocking chain or cable links from an anchor' }),
  Object.freeze({ name: 'build_suspended_payload', via: 'add_suspended_payload', use: 'hanging payload attached to a chain' }),
  Object.freeze({ name: 'make_surface_material', via: 'apply_surface_material', use: 'fixed procedural PBR and emissive styles' }),
  Object.freeze({ name: 'build_shader_graph', via: 'add_material', use: 'author a procedural shader graph from general nodes' }),
  Object.freeze({ name: 'write_attribute', via: 'run_isolated_script', use: 'write_attribute(obj, name, values) stores per-vertex values that an attribute shader node can read' }),
  Object.freeze({ name: 'bake_pbr_for_export', via: 'add_material', use: 'bake linked PBR channels into textures that survive GLB export' }),
  Object.freeze({ name: 'solve_ground_contact_points', via: 'solve_ground_contact', use: 'ground contact for supports' }),
  Object.freeze({ name: 'verify_structure', via: 'verify_structure', use: 'BVH clearance, attachment and ground-contact measurement' }),
  Object.freeze({ name: 'build_field_mesh', via: 'run_isolated_script', use: 'polygonize any signed field function(point) inside given bounds; vectorized=True passes an (n,3) numpy array and enables local refinement, tolerance sets its world-space deviation' }),
  Object.freeze({ name: 'edit_region', via: 'run_isolated_script', use: 'edit_region(obj, center, radius, transform) moves only vertices inside a world region; transform(points, normals, weights) returns new (n,3) points' }),
  Object.freeze({ name: 'refine_region', via: 'deform_region', use: 'subdivide only edges inside a world region before adding local detail' }),
  Object.freeze({ name: 'refine_local', via: 'refine_local', use: 'find edges longer than tolerance and subdivide only those regions within maxVertices; receipt tradeoff reports remaining edge length, vertices, memory and export size' }),
  Object.freeze({ name: 'build_mesh', via: 'add_mesh', use: 'explicit vertices and faces from a computed surface' }),
  Object.freeze({ name: 'analyze_topology', via: 'analyze_topology', use: 'manifoldness, boundary edges, normal consistency, area and volume' }),
  Object.freeze({ name: 'measure_surface_coverage', via: 'measure_coverage', use: 'sample the stored SDF zero-set independently of mesh vertices and report coverage percent, miss distance and missed regions' }),
  Object.freeze({ name: 'measure_feature_report', via: 'measure_features', use: 'compare stored source-field cavities, thin walls, sharp edges and sampling scale with the current mesh' }),
  Object.freeze({ name: 'build_sdf_mesh', via: 'add_sdf_mesh', use: 'implicit surfaces from signed-distance primitives combined by smooth union, subtraction or intersection' })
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
      Object.freeze({ op: 'add_primitive', args: Object.freeze({
        kind: 'cube', name: 'Plinth', location: [0, 0, 0.12], scale: [0.9, 0.9, 0.12]
      }) }),
      Object.freeze({ op: 'add_loft', args: Object.freeze({
        name: 'Shell',
        profiles: Object.freeze([
          Object.freeze([[-0.42, -0.28, 0.24], [0.42, -0.28, 0.24], [0.42, 0.28, 0.24], [-0.42, 0.28, 0.24]]),
          Object.freeze([[-0.28, -0.18, 0.92], [0.28, -0.18, 0.92], [0.28, 0.18, 0.92], [-0.28, 0.18, 0.92]])
        ])
      }) }),
      Object.freeze({ op: 'bevel', args: Object.freeze({ name: 'Plinth', width: 0.02, segments: 2 }) }),
      Object.freeze({ op: 'add_material', args: Object.freeze({
        name: 'Ceramic', object: 'Shell', color: [0.72, 0.68, 0.62], roughness: 0.38, metallic: 0.04
      }) }),
      Object.freeze({ op: 'add_camera', args: Object.freeze({ name: 'Camera', location: [3.4, -3.6, 1.8], lookAt: [0, 0, 0.5] }) }),
      Object.freeze({ op: 'add_light', args: Object.freeze({ name: 'Key', kind: 'AREA', location: [2.8, -2.2, 3.2], energy: 1200 }) }),
      Object.freeze({ op: 'render_views', args: Object.freeze({ views: ['hero', 'three-quarter', 'front'], quality: 'preview' }) }),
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
    note: 'Each operations[] item must use op from operationNames and an args object. Aliases operation/name and parameters/arguments are normalized. Author original geometry, materials, lights and cameras with the catalog or run_isolated_script. useDiscoveredComposition returns optional planning metadata only and never replaces authored operations. Asset-graph compilation cannot prove ground contact, hanging clearance or joined structure. There is no object recipe.'
  });
}

const hintText = value => Array.isArray(value) ? value.join('|') : String(value);

/** Compact operation signatures that fit the model's bounded tool output. */
export function blenderOperationSignatures(names = null) {
  const detailed = Array.isArray(names) && names.length > 0;
  const selected = detailed ? names.filter(name => OPS.has(name)) : BLENDER_BRIDGE_OPS;
  return selected.map(name => {
    const hint = BLENDER_OPERATION_HINTS[name];
    if (!hint) return name;
    const args = Object.entries(hint.args).map(([key, value]) =>
      (hint.required.includes(key) ? key : key + '?') + (detailed ? ': ' + hintText(value) : ''));
    return name + '(' + args.join(', ') + ')';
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
    next: 'Retry application_invoke with op set to one of validOperations, or choose another authorized construction method if the brief and observations fit it. Isolated scripts may use geom primitives from blender_geom_lib. Joined parts, ground contact and hanging supports still need Blender measurement before those claims can pass.',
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
  if (typeof args.source === 'string' && Buffer.byteLength(args.source, 'utf8') > 24000) {
    throw new Error('BLENDER_SCRIPT_TOO_LARGE');
  }
  if (args.inputs != null && !isRecord(args.inputs)) throw new Error('BLENDER_SCRIPT_INPUTS_INVALID');
  if (args.methodIdentity != null && !/^[a-f0-9]{64}$/.test(args.methodIdentity)) throw new Error('BLENDER_SCRIPT_METHOD_INVALID');
  if (args.selectedDigest != null && !/^[a-f0-9]{64}$/.test(args.selectedDigest)) throw new Error('BLENDER_SCRIPT_METHOD_INVALID');
  if (args.transaction != null && !['apply', 'prepare', 'commit'].includes(args.transaction)) {
    throw new Error('BLENDER_SCRIPT_TRANSACTION_INVALID');
  }
  if (args.transaction === 'commit') {
    if (!/^[a-f0-9]{24}$/.test(args.candidateId ?? '')) throw new Error('BLENDER_CANDIDATE_INVALID');
    if (!/^[a-f0-9]{64}$/.test(args.expectedCandidateSha256 ?? '')) throw new Error('BLENDER_CANDIDATE_INVALID');
    if (!/^[a-f0-9]{64}$/.test(args.expectedBaselineSceneDigest ?? '')) throw new Error('BLENDER_EXPECTED_SCENE_INVALID');
  }
  if (args.expectedBaselineSceneDigest != null && !/^[a-f0-9]{64}$/.test(args.expectedBaselineSceneDigest)) {
    throw new Error('BLENDER_EXPECTED_SCENE_INVALID');
  }
  if (args.preserveObjects != null && (!Array.isArray(args.preserveObjects) ||
      args.preserveObjects.length > 32 ||
      args.preserveObjects.some(name => typeof name !== 'string' || !name || name.length > 63))) {
    throw new Error('BLENDER_SCRIPT_PRESERVATION_FAILED');
  }
  return true;
}

export function blenderResultBoundToRequest(result, { requestId, requestSha256 } = {}) {
  return Boolean(
    result &&
    result.schema === 'nyaninja/blender-bridge-result/v1' &&
    typeof requestId === 'string' && requestId &&
    result.requestId === requestId &&
    typeof requestSha256 === 'string' && /^[a-f0-9]{64}$/.test(requestSha256) &&
    result.requestSha256 === requestSha256
  );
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
