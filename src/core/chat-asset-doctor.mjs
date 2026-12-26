/**
 * Asset Doctor for chat-produced GLBs.
 * Adapts the inspection invariants from Neuralwiz/Ninja asset-doctor-core and asset-glb-core:
 * real bytes, skin, clips and finite geometry. A failed check is not a preview.
 *
 * Quality checks inspect the exported bytes: topology, normals, UVs, materials,
 * bone weights, frozen animation, mesh deformation and export compatibility.
 */
import { parseGlb } from '../assets/factory/asset-glb-core.js';
import { readGlb, readAccessor } from '../../demo/studio/asset3d/asset-gltf-core.js';
import { prepareSkinnedModel, skinFrame } from '../assets/factory/asset-skin-core.js';

const WEIGHT_SUM_EPSILON = 0.08;
const DEGENERATE_AREA = 1e-12;
const DEFORM_EPSILON = 1e-5;

function asBytes(bytes) {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function triangleArea(positions, ia, ib, ic) {
  const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
  const bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2];
  const cx = positions[ic * 3], cy = positions[ic * 3 + 1], cz = positions[ic * 3 + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  return Math.hypot(nx, ny, nz) * 0.5;
}

function inspectQuality(bytes, { profile }) {
  const errors = [];
  const warnings = [];
  let parsed;
  try {
    parsed = readGlb(asBytes(bytes));
  } catch (error) {
    errors.push(String(error?.message || 'GLB_INVALID'));
    return { errors, warnings, checks: { exportCompatibility: 'failed' } };
  }
  const { doc, bin } = parsed;
  const checks = {
    topology: 'passed',
    normals: 'passed',
    uv: 'passed',
    materials: 'passed',
    boneWeights: 'not_applicable',
    frozenAnimation: 'not_applicable',
    meshDeformation: 'not_applicable',
    exportCompatibility: 'passed'
  };

  if (doc.asset?.version !== '2.0') {
    errors.push('EXPORT_INCOMPATIBLE');
    checks.exportCompatibility = 'failed';
  }

  const skins = Array.isArray(doc.skins) ? doc.skins : [];
  let sawSkinnedPrimitive = false;
  for (const mesh of doc.meshes || []) {
    for (const primitive of mesh.primitives || []) {
      const attributes = primitive.attributes || {};
      if (attributes.POSITION === undefined) continue;
      let positions;
      try { positions = readAccessor(doc, bin, attributes.POSITION); }
      catch { errors.push('EXPORT_INCOMPATIBLE'); checks.exportCompatibility = 'failed'; continue; }
      const vertexCount = positions.length / 3;
      let indices;
      try {
        indices = primitive.indices === undefined
          ? Uint32Array.from({ length: vertexCount }, (_, index) => index)
          : Uint32Array.from(readAccessor(doc, bin, primitive.indices));
      } catch {
        errors.push('EXPORT_INCOMPATIBLE');
        checks.exportCompatibility = 'failed';
        continue;
      }

      let degenerate = 0;
      const edgeUse = new Map();
      for (let i = 0; i + 2 < indices.length; i += 3) {
        const a = indices[i], b = indices[i + 1], c = indices[i + 2];
        if (a === b || b === c || a === c || a >= vertexCount || b >= vertexCount || c >= vertexCount) {
          degenerate += 1;
          continue;
        }
        if (triangleArea(positions, a, b, c) <= DEGENERATE_AREA) degenerate += 1;
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
          const key = u < v ? u + ':' + v : v + ':' + u;
          edgeUse.set(key, (edgeUse.get(key) || 0) + 1);
        }
      }
      if (degenerate > 0) {
        errors.push('TOPOLOGY_DEGENERATE');
        checks.topology = 'failed';
      }
      const nonManifold = [...edgeUse.values()].some(count => count > 2);
      if (nonManifold) {
        warnings.push('TOPOLOGY_NON_MANIFOLD');
        if (checks.topology === 'passed') checks.topology = 'warning';
      }

      if (attributes.NORMAL === undefined) {
        if (profile === 'rigged-character') {
          errors.push('NORMAL_MISSING');
          checks.normals = 'failed';
        } else {
          warnings.push('NORMAL_MISSING');
          if (checks.normals === 'passed') checks.normals = 'warning';
        }
      } else {
        try {
          const normals = readAccessor(doc, bin, attributes.NORMAL);
          let bad = 0;
          for (let i = 0; i < normals.length; i += 3) {
            const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
            if (!Number.isFinite(length) || length < 1e-6) bad += 1;
          }
          if (bad > 0) {
            errors.push('NORMAL_INVALID');
            checks.normals = 'failed';
          }
        } catch {
          errors.push('NORMAL_INVALID');
          checks.normals = 'failed';
        }
      }

      if (attributes.TEXCOORD_0 === undefined) {
        warnings.push('UV_MISSING');
        if (checks.uv === 'passed') checks.uv = 'warning';
      } else {
        try {
          const uvs = readAccessor(doc, bin, attributes.TEXCOORD_0);
          let invalid = 0;
          let outside = 0;
          for (let i = 0; i < uvs.length; i += 2) {
            if (!Number.isFinite(uvs[i]) || !Number.isFinite(uvs[i + 1])) invalid += 1;
            else if (uvs[i] < -0.01 || uvs[i] > 1.01 || uvs[i + 1] < -0.01 || uvs[i + 1] > 1.01) outside += 1;
          }
          if (invalid > 0) {
            errors.push('UV_INVALID');
            checks.uv = 'failed';
          } else if (outside > 0) {
            warnings.push('UV_OUT_OF_RANGE');
            if (checks.uv === 'passed') checks.uv = 'warning';
          }
        } catch {
          errors.push('UV_INVALID');
          checks.uv = 'failed';
        }
      }

      if (primitive.material === undefined || primitive.material === null) {
        warnings.push('MATERIAL_MISSING');
        if (checks.materials === 'passed') checks.materials = 'warning';
      } else if (!doc.materials?.[primitive.material]) {
        errors.push('MATERIAL_EXPORT_INVALID');
        checks.materials = 'failed';
      }

      const skinned = skins.length > 0;
      if (skinned) {
        sawSkinnedPrimitive = true;
        checks.boneWeights = checks.boneWeights === 'not_applicable' ? 'passed' : checks.boneWeights;
        if (attributes.JOINTS_0 === undefined || attributes.WEIGHTS_0 === undefined) {
          errors.push('WEIGHT_MISSING');
          checks.boneWeights = 'failed';
        } else {
          try {
            const joints = readAccessor(doc, bin, attributes.JOINTS_0);
            const weights = readAccessor(doc, bin, attributes.WEIGHTS_0);
            const jointLimit = skins[0]?.joints?.length || 0;
            let unweighted = 0;
            let unnormalized = 0;
            let badJoint = 0;
            for (let v = 0; v < vertexCount; v++) {
              let sum = 0;
              for (let k = 0; k < 4; k++) {
                const weight = weights[v * 4 + k];
                const joint = joints[v * 4 + k];
                if (!Number.isFinite(weight) || weight < 0) unnormalized += 1;
                sum += Number.isFinite(weight) ? weight : 0;
                if (weight > 0 && (!Number.isInteger(joint) || joint < 0 || joint >= jointLimit)) badJoint += 1;
              }
              if (sum <= 1e-6) unweighted += 1;
              else if (Math.abs(sum - 1) > WEIGHT_SUM_EPSILON) unnormalized += 1;
            }
            if (unweighted > 0) {
              errors.push('WEIGHT_UNASSIGNED');
              checks.boneWeights = 'failed';
            }
            if (unnormalized > 0) {
              errors.push('WEIGHT_UNNORMALIZED');
              checks.boneWeights = 'failed';
            }
            if (badJoint > 0) {
              errors.push('WEIGHT_JOINT_INVALID');
              checks.boneWeights = 'failed';
            }
          } catch {
            errors.push('WEIGHT_MISSING');
            checks.boneWeights = 'failed';
          }
        }
      }
    }
  }

  if ((doc.materials || []).some(material => material?.pbrMetallicRoughness == null && material?.extensions == null)) {
    warnings.push('MATERIAL_PBR_MISSING');
    if (checks.materials === 'passed') checks.materials = 'warning';
  }

  const animations = Array.isArray(doc.animations) ? doc.animations : [];
  if (animations.length) {
    checks.frozenAnimation = 'passed';
    let moving = false;
    for (const animation of animations) {
      for (const sampler of animation.samplers || []) {
        try {
          const output = readAccessor(doc, bin, sampler.output);
          const stride = output.length / (doc.accessors[sampler.output]?.count || 1);
          if (!Number.isFinite(stride) || stride < 1) continue;
          const first = output.slice(0, stride);
          for (let i = stride; i < output.length; i += stride) {
            for (let k = 0; k < stride; k++) {
              if (Math.abs(output[i + k] - first[k]) > 1e-6) moving = true;
            }
          }
        } catch {
          errors.push('EXPORT_INCOMPATIBLE');
          checks.exportCompatibility = 'failed';
        }
      }
    }
    if (!moving) {
      errors.push('ANIMATION_FROZEN');
      checks.frozenAnimation = 'failed';
    }
  }

  if (sawSkinnedPrimitive && animations.length && checks.boneWeights !== 'failed' && checks.frozenAnimation !== 'failed') {
    checks.meshDeformation = 'passed';
    try {
      const model = prepareSkinnedModel(asBytes(bytes));
      let measured = 0;
      let movingClips = 0;
      for (const clip of model.clips) {
        if (!(clip.duration > 0)) continue;
        skinFrame(model, clip.index, 0);
        const start = model.prims.map(prim => Float32Array.from(prim.out.positions));
        skinFrame(model, clip.index, clip.duration / 2);
        let maxDelta = 0;
        model.prims.forEach((prim, index) => {
          const before = start[index];
          const after = prim.out.positions;
          for (let i = 0; i < after.length; i++) maxDelta = Math.max(maxDelta, Math.abs(after[i] - before[i]));
        });
        measured += 1;
        if (maxDelta > DEFORM_EPSILON) movingClips += 1;
      }
      if (measured > 0 && movingClips === 0) {
        errors.push('MESH_DEFORMATION_FROZEN');
        checks.meshDeformation = 'failed';
      } else if (measured > 0 && movingClips < measured) {
        warnings.push('MESH_DEFORMATION_PARTIAL');
        if (checks.meshDeformation === 'passed') checks.meshDeformation = 'warning';
      }
    } catch {
      warnings.push('MESH_DEFORMATION_UNMEASURED');
      checks.meshDeformation = 'not_run';
    }
  }

  return { errors, warnings, checks };
}

export function inspectChatAssetGlb(bytes, { category = 'character', profile = 'rigged-character' } = {}) {
  const errors = [];
  const warnings = [];
  let report;
  try {
    const view = asBytes(bytes);
    report = parseGlb(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
  catch (error) {
    return { status: 'failed', errors: [String(error?.message || 'GLB_INVALID')], warnings, clips: [], joints: 0, triangles: 0 };
  }
  for (const item of report.diagnostics || []) {
    if (item.severity === 'error') errors.push(item.code);
    else warnings.push(item.code);
  }
  const triangles = (report.meshes || []).reduce((sum, mesh) => sum + mesh.primitives.reduce((inner, prim) => inner + Math.floor((prim.indices || 0) / 3), 0), 0);
  const joints = report.counts?.joints || report.skins?.[0]?.joints || 0;
  const clips = (report.animations || []).map(clip => clip.name);
  if (profile === 'rigged-character') {
    if (!joints) errors.push('RIG_MISSING');
    if (!clips.includes('Idle')) errors.push('IDLE_CLIP_MISSING');
    if (clips.length < 2) errors.push('ANIMATION_CLIPS_MISSING');
  }
  const budget = category === 'boss' ? 220000 : 150000;
  if (profile === 'rigged-character') {
    if (triangles < 500) errors.push('MESH_TOO_SMALL');
    if (triangles > budget) errors.push('TRIANGLE_BUDGET');
  } else {
    if (!report.meshes?.length) errors.push('MESH_MISSING');
    if (triangles > budget) warnings.push('TRIANGLE_BUDGET');
  }
  const quality = inspectQuality(bytes, { profile });
  for (const code of quality.errors) if (!errors.includes(code)) errors.push(code);
  for (const code of quality.warnings) if (!warnings.includes(code)) warnings.push(code);
  return {
    status: errors.length ? 'failed' : 'passed',
    errors,
    warnings,
    clips,
    joints,
    triangles,
    profile,
    heightHint: null,
    checks: quality.checks
  };
}
