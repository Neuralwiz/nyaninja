/**
 * Deterministic repairs for model-authored construction graphs.
 * These repairs only correct serialization and unit mistakes that the compiler
 * already diagnoses. They do not invent anatomy, substitute a preset, or raise
 * the Mission budget.
 */
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const RADIAN_LIMIT = Math.PI * 2;
const DEGREE_LIMIT = 360;

function numeric(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return value;
}

function integerish(value) {
  const n = numeric(value);
  return typeof n === 'number' && Number.isInteger(n) ? n : value;
}

function triple(value) {
  return Array.isArray(value) ? value.map(numeric) : value;
}

function assignIfPresent(target, key, value) {
  if (value !== undefined) target[key] = value;
}

function looksLikeGraph(value) {
  return isPlainObject(value) && (value.schema === 'nyaninja.asset-graph/v1' ||
    (Array.isArray(value.materials) && Array.isArray(value.primitives)));
}

function parseGraph(value) {
  if (typeof value !== 'string') return { graph: value, parsed: false };
  try {
    const parsed = JSON.parse(value);
    return { graph: parsed, parsed: true };
  } catch {
    return { graph: value, parsed: false };
  }
}

function clipEulerValues(clip) {
  const values = [];
  for (const track of Array.isArray(clip?.tracks) ? clip.tracks : []) {
    for (const key of Array.isArray(track?.euler) ? track.euler : []) {
      if (Array.isArray(key)) for (const n of key) if (typeof n === 'number') values.push(n);
    }
  }
  return values;
}

function convertClipDegreeEulers(clip) {
  const values = clipEulerValues(clip);
  if (!values.length) return false;
  const nonZero = values.filter(n => Math.abs(n) > 1e-6);
  const outsideRadians = nonZero.some(n => Math.abs(n) > RADIAN_LIMIT + 1e-6);
  const withinRadians = nonZero.some(n => Math.abs(n) <= RADIAN_LIMIT + 1e-6);
  const withinDegrees = values.every(n => Math.abs(n) <= DEGREE_LIMIT + 1e-6);
  // Mixed or otherwise ambiguous units must stay unrepaired so the compiler can reject them.
  if (!outsideRadians || withinRadians || !withinDegrees) return false;
  for (const track of Array.isArray(clip?.tracks) ? clip.tracks : []) {
    if (!Array.isArray(track?.euler)) continue;
    track.euler = track.euler.map(key => Array.isArray(key) ? key.map(n => typeof n === 'number' ? n * Math.PI / 180 : n) : key);
  }
  return true;
}

function convertDegreeEulers(graph, repairs) {
  if (!Array.isArray(graph.clips)) return;
  let converted = 0;
  let ambiguous = 0;
  for (const clip of graph.clips) {
    if (!clip || typeof clip !== 'object') continue;
    const values = clipEulerValues(clip);
    const nonZero = values.filter(n => Math.abs(n) > 1e-6);
    const mixed = nonZero.some(n => Math.abs(n) > RADIAN_LIMIT + 1e-6) &&
      nonZero.some(n => Math.abs(n) <= RADIAN_LIMIT + 1e-6);
    if (mixed) {
      ambiguous += 1;
      continue;
    }
    if (convertClipDegreeEulers(clip)) converted += 1;
  }
  if (converted) {
    repairs.push({ kind: 'euler_degrees_to_radians', reason: 'Clip Euler keys exceeded ±2π and fitted a degree range.' });
  }
  if (ambiguous) {
    repairs.push({ kind: 'euler_units_ambiguous', reason: 'Mixed radian-range and degree-range Euler keys were left unchanged.' });
  }
}

export function normalizeCompileGraphArguments(input) {
  const repairs = [];
  let args = input;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); repairs.push({ kind: 'parsed_arguments_json' }); }
    catch { return { arguments: input, repairs }; }
  }
  if (!isPlainObject(args)) return { arguments: input, repairs };

  let graph = args.graph;
  if (graph === undefined && looksLikeGraph(args)) {
    graph = { ...args };
    delete graph.baselineId;
    args = { graph, ...(typeof args.baselineId === 'string' ? { baselineId: args.baselineId } : {}) };
    repairs.push({ kind: 'wrapped_flat_graph' });
  }

  const parsed = parseGraph(graph);
  graph = parsed.graph;
  if (parsed.parsed) repairs.push({ kind: 'parsed_graph_json' });
  if (!isPlainObject(graph)) return { arguments: { ...args, graph }, repairs };

  const next = structuredClone(graph);
  if (typeof next.cell !== 'undefined') next.cell = numeric(next.cell);
  if (!Array.isArray(next.clips)) {
    next.clips = [];
    repairs.push({ kind: 'default_empty_clips' });
  }
  if (Array.isArray(next.materials)) {
    next.materials = next.materials.map(material => isPlainObject(material) ? {
      ...material,
      color: triple(material.color),
      metallic: numeric(material.metallic),
      roughness: numeric(material.roughness)
    } : material);
  }
  if (Array.isArray(next.joints)) {
    next.joints = next.joints.map(joint => isPlainObject(joint) ? {
      ...joint,
      head: triple(joint.head),
      parent: integerish(joint.parent)
    } : joint);
  }
  if (Array.isArray(next.primitives)) {
    next.primitives = next.primitives.map(primitive => {
      if (!isPlainObject(primitive)) return primitive;
      const repaired = {
        ...primitive,
        joint: integerish(primitive.joint),
        material: integerish(primitive.material),
        k: primitive.k === undefined ? 0 : numeric(primitive.k)
      };
      assignIfPresent(repaired, 'a', triple(primitive.a));
      assignIfPresent(repaired, 'b', triple(primitive.b));
      assignIfPresent(repaired, 'c', triple(primitive.c));
      assignIfPresent(repaired, 'r', triple(primitive.r));
      assignIfPresent(repaired, 'h', triple(primitive.h));
      assignIfPresent(repaired, 'ra', numeric(primitive.ra));
      assignIfPresent(repaired, 'rb', numeric(primitive.rb));
      assignIfPresent(repaired, 'round', numeric(primitive.round));
      if (Array.isArray(primitive.q) && primitive.q.length === 4 && primitive.q.every(value => typeof value === 'number' && Number.isFinite(value))) {
        const length = Math.hypot(...primitive.q);
        if (length > 0 && Number.isFinite(length) && Math.abs(length - 1) > 1e-6) {
          repaired.q = primitive.q.map(value => value / length);
          repairs.push({ kind: 'quaternion_normalized', component: 'primitives', field: 'q' });
        }
      }
      return repaired;
    });
    if (graph.primitives.some(primitive => isPlainObject(primitive) && primitive.k === undefined)) {
      repairs.push({ kind: 'default_primitive_k', value: 0 });
    }
  }
  if (Array.isArray(next.clips)) {
    next.clips = next.clips.map(clip => {
      if (!isPlainObject(clip)) return clip;
      return {
        ...clip,
        duration: numeric(clip.duration),
        tracks: Array.isArray(clip.tracks) ? clip.tracks.map(track => isPlainObject(track) ? {
          ...track,
          joint: integerish(track.joint),
          euler: Array.isArray(track.euler) ? track.euler.map(triple) : track.euler
        } : track) : clip.tracks
      };
    });
  }
  convertDegreeEulers(next, repairs);
  return {
    arguments: {
      graph: next,
      ...(typeof args.baselineId === 'string' && args.baselineId ? { baselineId: args.baselineId } : {})
    },
    repairs
  };
}

export function voxelBudgetSuggestion(message) {
  const match = /set cell to ([0-9.]+) for /.exec(String(message ?? ''));
  if (!match) return null;
  const cell = Number(match[1]);
  return Number.isFinite(cell) && cell >= 0.025 && cell <= 0.25 ? cell : null;
}

export function compactConstructionCapabilityNote(focusLine) {
  return [
    'CHAT 3D CONSTRUCTION CONTRACT.',
    'Deliver a stored original candidate as soon as the brief is sufficient. Do not ask permission to start work the owner already requested.',
    'Graph path: chat_asset_compile_graph with schema nyaninja.asset-graph/v1, name, cell 0.025-0.25, materials[{name,color RGB 0-1,metallic,roughness}], joints[{name,head XYZ,parent -1 for the first joint}], primitives[{kind capsule|ellipsoid|box, joint, material, k 0-0.06, plus kind fields}], clips[{name,duration,tracks[{joint,euler radians}]}]. Empty clips are allowed. Indices are zero-based. No fixed anatomy.',
    'Euler keys are radians in [-2π,2π]. A clip is treated as degrees only when every non-zero key is outside the radian range and every key is within ±360. Mixed or ambiguous units are left unchanged.',
    'Stay within 128 primitives, 96 joints, 32 materials and 400000 voxels. Start coarse and treat a coarse compile as provisional. Refine only the regions the objective and current observation require. The graph compiler uses one cell for the whole bound; when only part of a form needs more resolution, curves, modifiers or local construction on the existing Linux Blender computer are the general path. If compilation reports a cell suggestion, the compiler may raise cell once and disclose provisional fidelity.',
    'A rejected graph has no asset ID. Repair it with chat_asset_repair_draft using the returned draft hash, or resubmit a corrected graph. Omit baselineId for a new asset. Revise a stored asset with chat_asset_read_graph then chat_asset_revise_graph, keeping the same identity.',
    'If the graph envelope cannot express the brief, discover Blender with application_discover and construct through application_invoke allowlisted batches. Isolated generated scripts may run only through run_isolated_script under assets/application/scripts/. Then observe with application_visual_observe, repair measured defects, export GLB, package with /usr/local/bin/engine-export-glb.py, and import through chat_asset_import_engine_manifest. Reuse computer_observe or a capability snapshot instead of repeating version checks.',
    'Never substitute a generic humanoid or factory preset when general construction fails. Structural success is not visual proof. Inspect the stored revision, render that exact stored GLB with chat_asset_render_preview, and verify the published pixels with chat_asset_render_evidence before claiming appearance. Do not regenerate the model merely to obtain a preview.',
    'Studio already presents a stored GLB with animation selection. Do not invent a second viewer.',
    focusLine
  ].join(' ');
}
