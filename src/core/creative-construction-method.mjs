/**
 * Choose a permitted construction method from requirements, observed toolchain
 * and authorized budget. This annotates the existing Operator path. It is not
 * a second planner and it does not execute tools.
 */
import { createHash } from 'node:crypto';
import { discoverNeuralGeometryProviders } from './neural-geometry-provider.mjs';
import { deriveCreativeRequirements, deriveStructuralRequirements, projectCreativeProductionIntent, requiresNeuralCreativeProduction } from './creative-identity.mjs';
import { deriveCreativeGeometryStructure, planCreativeConstructionComposition } from './creative-geometry-structure.mjs';
import { BLENDER_BRIDGE_OPS } from './blender-operations.mjs';
import { assessConstructionMethodReuse, compareConstructionPerformance, situationFromMeasurement } from './construction-method-memory.mjs';
import { verifyStructuralRequirements } from './creative-structural-verification.mjs';
import { analyzeCapabilityPrerequisites, createCapabilityGraph } from './capability-graph.mjs';
import { createAlgorithmContract } from './algorithm-contract.mjs';
import { assessAlgorithmCompositionCompatibility, planAlgorithmComposition } from './algorithm-composition.mjs';

const sourceDigest = value => createHash('sha256').update(String(value)).digest('hex');

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const maturity = Object.freeze({
  implementation: 'present',
  integration: 'connected',
  verification: 'not_run',
  deployment: 'not_applicable'
});

const NEED_OPS = Object.freeze({
  geometry: Object.freeze(['add_sdf_mesh', 'add_mesh', 'run_isolated_script', 'build_skeleton', 'add_tube', 'add_loft', 'add_primitive', 'add_curve', 'add_metaball', 'import_mesh', 'geometry_nodes']),
  materials: Object.freeze(['add_material']),
  rig: Object.freeze(['add_armature', 'bind_mesh']),
  animation: Object.freeze(['add_action', 'sample_motion']),
  export: Object.freeze(['export_glb'])
});

function hasAny(ops, names) {
  return names.some(name => ops.has(name));
}

function capability(id, title, inputs, outputs) {
  return Object.freeze({
    id,
    version: '1.0.0',
    domain: 'construction',
    title,
    description: title,
    maturity,
    inputs,
    outputs,
    evidence: Object.freeze([{ kind: 'source', ref: 'src/core/blender-operations.mjs' }])
  });
}

export function createConstructionCapabilityGraph(blenderOperations = BLENDER_BRIDGE_OPS) {
  const ops = new Set(Array.isArray(blenderOperations) ? blenderOperations : []);
  const capabilities = [];
  const connections = [];
  if (hasAny(ops, NEED_OPS.geometry)) {
    capabilities.push(capability(
      'construct_geometry',
      'Construct scene geometry',
      [],
      [{ id: 'mesh', type: 'nyaninja.blender.mesh.v1' }]
    ));
  }
  if (ops.has('add_material') && capabilities.some(node => node.id === 'construct_geometry')) {
    capabilities.push(capability(
      'assign_materials',
      'Assign distinct materials',
      [{ id: 'mesh', type: 'nyaninja.blender.mesh.v1' }],
      [{ id: 'material', type: 'nyaninja.blender.material.v1' }]
    ));
    connections.push({
      from: { capability: 'construct_geometry', port: 'mesh' },
      to: { capability: 'assign_materials', port: 'mesh' },
      evidence: 'add_material'
    });
  }
  if (ops.has('add_armature') && capabilities.some(node => node.id === 'construct_geometry')) {
    capabilities.push(capability(
      'construct_rig',
      'Construct an armature',
      [{ id: 'mesh', type: 'nyaninja.blender.mesh.v1' }],
      [{ id: 'rig', type: 'nyaninja.blender.rig.v1' }]
    ));
    connections.push({
      from: { capability: 'construct_geometry', port: 'mesh' },
      to: { capability: 'construct_rig', port: 'mesh' },
      evidence: 'add_armature'
    });
  }
  if (ops.has('bind_mesh') && capabilities.some(node => node.id === 'construct_rig')) {
    capabilities.push(capability(
      'bind_rig',
      'Bind mesh to armature',
      [
        { id: 'mesh', type: 'nyaninja.blender.mesh.v1' },
        { id: 'rig', type: 'nyaninja.blender.rig.v1' }
      ],
      [{ id: 'bound', type: 'nyaninja.blender.bound-mesh.v1' }]
    ));
    connections.push({
      from: { capability: 'construct_geometry', port: 'mesh' },
      to: { capability: 'bind_rig', port: 'mesh' },
      evidence: 'bind_mesh'
    });
    connections.push({
      from: { capability: 'construct_rig', port: 'rig' },
      to: { capability: 'bind_rig', port: 'rig' },
      evidence: 'bind_mesh'
    });
  }
  if (ops.has('add_action') && capabilities.some(node => node.id === 'construct_rig')) {
    capabilities.push(capability(
      'author_action',
      'Author an action',
      [{ id: 'rig', type: 'nyaninja.blender.rig.v1' }],
      [{ id: 'clip', type: 'nyaninja.blender.clip.v1' }]
    ));
    connections.push({
      from: { capability: 'construct_rig', port: 'rig' },
      to: { capability: 'author_action', port: 'rig' },
      evidence: 'add_action'
    });
  }
  if (ops.has('export_glb') && capabilities.some(node => node.id === 'construct_geometry')) {
    capabilities.push(capability(
      'export_candidate',
      'Export a GLB candidate',
      [{ id: 'mesh', type: 'nyaninja.blender.mesh.v1' }],
      [{ id: 'glb', type: 'nyaninja.product.candidate-glb.v1' }]
    ));
    connections.push({
      from: { capability: 'construct_geometry', port: 'mesh' },
      to: { capability: 'export_candidate', port: 'mesh' },
      evidence: 'export_glb'
    });
  }
  if (!capabilities.length) return null;
  return createCapabilityGraph({ capabilities, connections });
}

export function assessNativeConstructionFeasibility({
  requirements = '',
  blenderAvailable = false,
  blenderOperations = BLENDER_BRIDGE_OPS,
  graphCompilerAvailable = true
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const text = String(requirements ?? '');
  const ops = new Set(Array.isArray(blenderOperations) ? blenderOperations : []);
  const structural = derived.structural;
  const needs = Object.freeze({
    geometry: text.trim().length > 0,
    materials: derived.requested.materials.length > 0 || structural.materials.length > 0 ||
      /\b(?:material|armor|hide|metal|rust|iron|steel)\b/i.test(text),
    rig: derived.requested.limbCount != null || structural.articulations.length > 0 ||
      structural.motions.length > 0 ||
      /\b(?:articulat(?:e|ed|ion)|rig(?:ged|ging)?|joints?|limbs?|stilts?|appendages?|hinged)\b/i.test(text),
    animation: derived.requested.motion.length > 0 || structural.motions.length > 0 ||
      /\b(?:motion|move|moving|walk|stride|sway|scan(?:ning)?|puls(?:e|ing))\b/i.test(text),
    cinematic: /\b(?:photoreal(?:istic)?|cinematic|neural geometry|high[- ]detail organic)\b/i.test(text),
    physicalProof: structural.constraints.some(item =>
      ['ground_contact', 'connected', 'non_penetration', 'suspended', 'elevation'].includes(item.kind))
  });
  const supported = Object.freeze({
    geometry: blenderAvailable === true && hasAny(ops, NEED_OPS.geometry),
    materials: needs.materials !== true || (blenderAvailable === true && hasAny(ops, NEED_OPS.materials)),
    rig: needs.rig !== true || (blenderAvailable === true && NEED_OPS.rig.every(name => ops.has(name))),
    animation: needs.animation !== true || (blenderAvailable === true && NEED_OPS.animation.every(name => ops.has(name))),
    cinematic: false
  });
  const missingOperations = [];
  if (needs.geometry && !supported.geometry) missingOperations.push(...NEED_OPS.geometry.filter(name => !ops.has(name)));
  if (needs.materials && !supported.materials) missingOperations.push('add_material');
  if (needs.rig && !supported.rig) missingOperations.push(...NEED_OPS.rig.filter(name => !ops.has(name)));
  if (needs.animation && !supported.animation) missingOperations.push(...NEED_OPS.animation.filter(name => !ops.has(name)));
  const hardMissing = ['geometry', 'materials', 'rig', 'animation'].filter(key => needs[key] && !supported[key]);
  let feasibility = 'unmet';
  if (blenderAvailable && hardMissing.length === 0 && needs.cinematic) feasibility = 'partial_prototype';
  else if (blenderAvailable && hardMissing.length === 0) feasibility = 'local_construction';
  else if (!blenderAvailable && graphCompilerAvailable && needs.geometry) feasibility = 'partial_prototype';
  const graph = blenderAvailable ? createConstructionCapabilityGraph([...ops]) : null;
  let prerequisites = { status: 'not_run', missing: [], target: null };
  if (graph) {
    const target = needs.animation && graph.capabilities.some(node => node.id === 'author_action')
      ? 'author_action'
      : needs.rig && graph.capabilities.some(node => node.id === 'bind_rig')
        ? 'bind_rig'
        : needs.materials && graph.capabilities.some(node => node.id === 'assign_materials')
          ? 'assign_materials'
          : graph.capabilities.some(node => node.id === 'export_candidate')
            ? 'export_candidate'
            : graph.capabilities[0]?.id ?? null;
    if (target) {
      try {
        const analysis = analyzeCapabilityPrerequisites(graph, { target, supplied: [] });
        prerequisites = {
          status: analysis.unresolvedInputs.length === 0 ? 'ready' : 'blocked',
          missing: analysis.unresolvedInputs ?? [],
          target,
          graphDigest: graph.digest
        };
      } catch (error) {
        prerequisites = { status: 'unknown', missing: [], reason: String(error?.message ?? error).slice(0, 80) };
      }
    }
  }
  return Object.freeze({
    schema: 'nyaninja/native-construction-feasibility/v1',
    requirements: derived,
    needs,
    supported,
    missingOperations: Object.freeze([...new Set(missingOperations)]),
    hardMissing: Object.freeze(hardMissing),
    feasibility,
    cinematicRequirement: needs.cinematic ? 'unmet' : 'not_requested',
    visualQuality: 'not_run',
    physicalValidity: 'not_run',
    prerequisites,
    assumedCapabilities: Object.freeze([]),
    recipeUsed: false
  });
}

function partAlgorithm(part, { blenderAvailable, ops, graphCompilerAvailable, geometryPart }) {
  const modifiers = [...(part.modifiers ?? []), ...(part.materials ?? [])];
  const thinOrTrailing = modifiers.some(item => /^(?:trailing|thin|tunna|tunn|cable|chain)$/.test(item));
  const fusedVolume = modifiers.some(item => /^(?:organic|translucent|soft|fused)$/.test(item));
  if (blenderAvailable && (thinOrTrailing || (geometryPart?.organic && geometryPart?.branching)) && ops.has('add_curve')) {
    return 'add_curve';
  }
  if (blenderAvailable && thinOrTrailing && ops.has('add_tube')) return 'add_tube';
  if (blenderAvailable && (fusedVolume || geometryPart?.organic) && ops.has('add_metaball')) {
    return 'add_metaball';
  }
  if (blenderAvailable && ops.has('add_primitive')) return 'add_primitive';
  if (graphCompilerAvailable) return 'asset_graph_sdf';
  return null;
}

function constructionContract({ algorithmId, inputRequired, outputRequired, preconditions, postconditions }) {
  return createAlgorithmContract({
    algorithmId,
    version: '1.0.0',
    sourceDigest: sourceDigest(algorithmId + ':construction'),
    inputSchema: {
      type: 'object',
      required: inputRequired,
      properties: Object.fromEntries(inputRequired.concat(outputRequired).map(key => [key, { type: 'string' }]))
    },
    outputSchema: {
      type: 'object',
      required: outputRequired,
      properties: Object.fromEntries(outputRequired.map(key => [key, { type: 'string' }]))
    },
    preconditions,
    postconditions,
    verificationStatus: 'not_run',
    status: 'candidate'
  });
}

function publicReusedMethod(record, decision) {
  if (!record || decision?.reusable !== true) return null;
  return Object.freeze({
    identity: record.identity,
    methodId: record.methodId,
    technique: record.technique,
    reason: decision.reason ?? null
  });
}

function declaredMethodOperation(record, ops) {
  const declared = record?.contract?.operation ?? record?.contract?.blenderOperation ?? null;
  if (typeof declared === 'string' && ops.has(declared)) return declared;
  // change_method records repair a measured construction defect with the
  // existing SDF path. The method identity is not a hardcoded recipe name.
  if (record?.technique === 'change_method' && ops.has('add_sdf_mesh')) return 'add_sdf_mesh';
  if (record?.technique === 'local_refine' && ops.has('refine_local')) return 'refine_local';
  if (record?.technique === 'change_params' && ops.has('edit_sdf_mesh')) return 'edit_sdf_mesh';
  return null;
}

function methodReuseReason(record) {
  if (record?.preconditions?.requiresHardTransition === true) return 'VERIFIED_SMOOTH_TRANSITION_METHOD';
  if (record?.preconditions?.requiresPrimitiveFusionCeiling === true) return 'VERIFIED_SWEPT_SKELETON_METHOD';
  if (record?.technique === 'change_method') return 'VERIFIED_FUSED_CONSTRUCTION_METHOD';
  return 'VERIFIED_CONSTRUCTION_METHOD';
}

function pairKey(left, right) {
  return [String(left ?? ''), String(right ?? '')].sort().join('\0');
}

function meshNames(observation) {
  return (Array.isArray(observation?.objects) ? observation.objects : [])
    .filter(item => item?.type === 'MESH' && typeof item.name === 'string' && item.name)
    .map(item => item.name);
}

function measuredContactComponents(observation) {
  const exported = observation?.geometryMeasurements?.connected?.components;
  if (Array.isArray(exported) && exported.length) {
    return exported
      .map(component => (Array.isArray(component) ? component : component?.objects ?? [])
        .filter(name => typeof name === 'string' && name))
      .filter(component => component.length);
  }
  const names = meshNames(observation);
  if (!names.length) return null;
  const pairs = Array.isArray(observation?.geometryMeasurements?.pairs)
    ? observation.geometryMeasurements.pairs.filter(item => item?.kind === 'non_penetration' && item.a && item.b)
    : [];
  if (!pairs.length) return null;
  const gaps = new Set((Array.isArray(observation?.geometryMeasurements?.connected?.gaps)
    ? observation.geometryMeasurements.connected.gaps : [])
    .filter(gap => gap?.a && gap?.b)
    .map(gap => pairKey(gap.a, gap.b)));
  const adjacency = new Map(names.map(name => [name, new Set()]));
  for (const pair of pairs) {
    if (!adjacency.has(pair.a) || !adjacency.has(pair.b)) continue;
    const touching = pair.penetrating === true || pair.touching === true || pair.distance === 0 ||
      (gaps.size > 0 && Number.isFinite(pair.distance) && !gaps.has(pairKey(pair.a, pair.b)));
    if (!touching) continue;
    adjacency.get(pair.a).add(pair.b);
    adjacency.get(pair.b).add(pair.a);
  }
  const seen = new Set();
  const components = [];
  for (const name of names) {
    if (seen.has(name)) continue;
    const stack = [name];
    const component = [];
    while (stack.length) {
      const current = stack.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      component.push(current);
      for (const next of adjacency.get(current) ?? []) stack.push(next);
    }
    components.push(component.sort());
  }
  return components;
}

function mainContactComponent(components, bindings) {
  if (!Array.isArray(components) || !components.length) return null;
  const bound = new Set((bindings ?? []).flatMap(item => item.objects ?? []));
  return [...components].sort((left, right) => {
    const leftBound = left.filter(name => bound.has(name)).length;
    const rightBound = right.filter(name => bound.has(name)).length;
    return rightBound - leftBound || right.length - left.length || left[0].localeCompare(right[0]);
  })[0];
}

export function partSituationsFromMeasuredObservation(requirements, observation) {
  if (!observation || !Array.isArray(observation.objects) || observation.objects.length === 0) return null;
  const verification = verifyStructuralRequirements({ requirements, observation });
  if (!Array.isArray(verification?.bindings) || verification.bindings.length === 0) return null;
  const connected = observation.geometryMeasurements?.connected;
  const hardTransitions = Array.isArray(observation.geometryMeasurements?.transitions?.hardTransitions)
    ? observation.geometryMeasurements.transitions.hardTransitions
    : [];
  const components = measuredContactComponents(observation);
  const main = mainContactComponent(components, verification.bindings);
  const fragmented = Array.isArray(components) && components.length > 1;
  const uniqueMain = fragmented && Array.isArray(main) && main.length > 1;
  const situations = {};
  for (const binding of verification.bindings) {
    const names = Array.isArray(binding.objects) ? binding.objects : [];
    if (!names.length) continue;
    // Localize only from measured contact components. A gap names both ends,
    // so the still-attached body must not inherit the floating part's defect.
    // A fully fragmented assembly has no attached core, so every bound part
    // stays disconnected instead of picking a part by name order.
    const disconnected = uniqueMain
      ? names.some(name => !main.includes(name))
      : fragmented;
    situations[binding.part] = situationFromMeasurement({
      object: names[0],
      disconnected,
      hardTransition: hardTransitions.some(item => names.includes(item?.object) || names.includes(item?.name) || names.includes(item?.a) || names.includes(item?.b))
    });
  }
  if (connected?.status === 'measured' && connected.connected === false) {
    situations.assembly = Object.freeze({
      ...situationFromMeasurement({ object: 'assembly', disconnected: true }),
      scope: 'assembly'
    });
  }
  return Object.keys(situations).length ? situations : null;
}

function partSituation(part, geometryPart, supplied) {
  const measured = supplied && typeof supplied === 'object' ? supplied : {};
  return situationFromMeasurement({
    ...measured,
    object: part.name,
    thinWall: measured.thinWall === true || (part.modifiers ?? []).includes('thin') || (geometryPart?.modifiers ?? []).includes('thin')
  });
}

function decidePartOperation({
  baseline,
  constructionMethods,
  environmentDigest,
  situation,
  blenderAvailable,
  ops
}) {
  const assessments = (Array.isArray(constructionMethods) ? constructionMethods : []).map(record => {
    const verdict = assessConstructionMethodReuse(record, { situation, environmentDigest });
    return { record, verdict };
  });
  const applicable = assessments.filter(({ record, verdict }) => {
    const operation = declaredMethodOperation(record, ops);
    return verdict.reusable === true
      && operation
      && blenderAvailable
      && operation !== baseline;
  }).map(item => ({
    ...item,
    operation: declaredMethodOperation(item.record, ops),
    specificity: [
      item.record?.preconditions?.requiresHardTransition === true && situation?.hardTransition === true,
      item.record?.preconditions?.requiresPrimitiveFusionCeiling === true && situation?.primitiveFusionCeiling === true,
      item.record?.preconditions?.defectClass && item.record.preconditions.defectClass === situation?.defectClass
    ].filter(Boolean).length,
    verifiedCases: Number.isSafeInteger(item.record?.distinctObjects) ? item.record.distinctObjects : (item.record?.verifiedCases ?? []).length,
    storedAt: Date.parse(item.record?.storedAt ?? '') || 0
  }));
  applicable.sort((left, right) =>
    right.specificity - left.specificity ||
    right.verifiedCases - left.verifiedCases ||
    right.storedAt - left.storedAt
  );
  const best = applicable[0] ?? null;
  const tied = best && applicable[1] &&
    applicable[1].specificity === best.specificity &&
    applicable[1].verifiedCases === best.verifiedCases &&
    applicable[1].storedAt === best.storedAt &&
    applicable[1].record.identity !== best.record.identity;
  // Compare only equally specific, already admissible alternatives. Timing
  // evidence cannot override structural applicability or grant execution.
  const peers = applicable.filter(item => item.specificity === best?.specificity);
  const performance = peers.length > 1
    ? compareConstructionPerformance(peers.map(item => item.record), { situation, environmentDigest })
    : null;
  const preferred = performance?.status === 'advisory_preference'
    ? peers.find(item => item.record.identity === performance.identity)
    : null;
  const deciding = preferred ?? (tied ? null : best);
  const operation = deciding?.operation ?? baseline;
  const changed = Boolean(deciding) && operation !== baseline;
  const applicability = deciding
    ? Object.freeze({ reusable: true, reason: deciding.verdict.reason ?? null })
    : Object.freeze({
      reusable: false,
      reason: tied
        ? 'CONSTRUCTION_METHOD_AMBIGUOUS'
        : assessments.find(item => item.verdict.reusable !== true)?.verdict.reason ?? 'CONSTRUCTION_METHOD_NOT_APPLIED'
    });
  return Object.freeze({
    operation,
    reason: changed ? methodReuseReason(deciding.record) : 'STRUCTURAL_PART_FORM',
    methodId: changed ? deciding.record.methodId : null,
    applicability,
    performanceComparison: performance,
    performanceExperiment: performance?.status === 'experiment_required' ? Object.freeze({
      status: 'not_run',
      reason: performance.reason,
      environmentDigest,
      situation,
      alternatives: Object.freeze(peers.map(item => Object.freeze({ identity: item.record.identity, evidenceDigest: item.record.evidenceDigest, operation: item.operation }))),
      requiresIndependentVerification: true,
      grantsPermission: false
    }) : null,
    reusedMethod: changed ? publicReusedMethod(deciding.record, deciding.verdict) : null
  });
}

function publishedReusedMethod(parts) {
  const cited = parts.map(part => part.reusedMethod).filter(Boolean);
  if (!cited.length) return null;
  return cited.every(item => item.identity === cited[0].identity) ? cited[0] : null;
}

export function selectGeometryAlgorithms({
  requirements = '',
  blenderAvailable = false,
  blenderOperations = BLENDER_BRIDGE_OPS,
  graphCompilerAvailable = true,
  constructionMethods = [],
  environmentDigest = null,
  partSituations = null,
  authoredSkeleton = null
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const structural = derived.structural;
  const ops = new Set(Array.isArray(blenderOperations) ? blenderOperations : []);
  const geometry = deriveCreativeGeometryStructure(requirements);
  const authoredSwept = authoredSkeleton != null && blenderAvailable && ops.has('add_sdf_mesh');
  const selected = structural.parts.map(part => {
    const geometryPart = geometry.parts.find(item => item.id === part.id || item.role === part.name);
    const baseline = partAlgorithm(part, { blenderAvailable, ops, graphCompilerAvailable, geometryPart });
    const situation = partSituation(part, geometryPart, partSituations?.[part.name] ?? partSituations?.[part.id] ?? null);
    const decision = authoredSwept ? { operation: 'add_sdf_mesh', reason: 'OPERATOR_AUTHORED_SWEPT_METHOD', methodId: null, applicability: null, reusedMethod: false } : decidePartOperation({
      baseline,
      constructionMethods,
      environmentDigest,
      situation,
      blenderAvailable,
      ops
    });
    return Object.freeze({
      part: part.name,
      count: part.count,
      operation: decision.operation,
      alternatives: Object.freeze(blenderAvailable ? ['add_sdf_mesh', 'add_loft', 'add_tube', 'run_isolated_script'].filter(name => ops.has(name) && name !== decision.operation) : []),
      reason: decision.reason,
      methodId: decision.methodId,
      applicability: decision.applicability,
      performanceComparison: decision.performanceComparison,
      performanceExperiment: decision.performanceExperiment,
      reusedMethod: decision.reusedMethod,
      situation
    });
  }).filter(item => item.operation);
  // Absence of recognized parts is missing construction evidence, not permission
  // to invent a generic cube. Operator must inspect/author a composition.
  const stages = [];
  const geometryOps = [...new Set(selected.map(item => item.operation))];
  for (const operation of geometryOps) {
    stages.push({
      algorithmId: operation === 'asset_graph_sdf' ? 'asset_graph_sdf_v1' : 'blender_' + operation + '_v1',
      operation,
      contract: constructionContract({
        algorithmId: operation === 'asset_graph_sdf' ? 'asset_graph_sdf_v1' : 'blender_' + operation + '_v1',
        inputRequired: [],
        outputRequired: ['mesh'],
        preconditions: [],
        postconditions: ['mesh_present']
      }),
      independentlyVerified: false,
      effects: operation === 'asset_graph_sdf' ? ['workspace.write'] : ['process', 'workspace.write', 'application.mutate']
    });
  }
  if (derived.requested.materials.length || structural.materials.length) {
    stages.push({
      algorithmId: 'blender_add_material_v1',
      operation: blenderAvailable ? 'add_material' : 'asset_graph_sdf',
      contract: constructionContract({
        algorithmId: 'blender_add_material_v1',
        inputRequired: ['mesh'],
        outputRequired: ['mesh', 'material'],
        preconditions: ['mesh_present'],
        postconditions: ['mesh_present', 'material_present']
      }),
      independentlyVerified: false,
      effects: ['process', 'workspace.write', 'application.mutate']
    });
  }
  if (structural.articulations.length || derived.requested.limbCount != null) {
    stages.push({
      algorithmId: 'blender_add_armature_v1',
      operation: blenderAvailable ? 'add_armature' : 'asset_graph_sdf',
      contract: constructionContract({
        algorithmId: 'blender_add_armature_v1',
        inputRequired: ['mesh'],
        outputRequired: ['mesh', 'rig'],
        preconditions: ['mesh_present'],
        postconditions: ['mesh_present', 'rig_present']
      }),
      independentlyVerified: false,
      effects: ['process', 'workspace.write', 'application.mutate']
    });
  }
  const compositionSteps = stages.slice(0, 4);
  const allowedEffects = ['process', 'workspace.write', 'application.mutate'];
  const compatibility = compositionSteps.length >= 2
    ? assessAlgorithmCompositionCompatibility({
      steps: compositionSteps,
      resourceBudget: { timeoutMs: 180_000 },
      allowedEffects
    })
    : Object.freeze({ compatible: compositionSteps.length === 1, reason: compositionSteps.length === 1 ? 'SINGLE_METHOD' : 'NO_METHOD' });
  let composition = Object.freeze({
    status: compatibility.compatible ? 'compatible_unverified' : 'rejected',
    reason: compatibility.reason,
    verification: 'not_run',
    steps: compositionSteps.map(step => step.algorithmId)
  });
  if (compatibility.compatible && compositionSteps.length >= 2) {
    try {
      planAlgorithmComposition({
        steps: compositionSteps,
        resourceBudget: { timeoutMs: 180_000 },
        allowedEffects
      });
    } catch (error) {
      composition = Object.freeze({
        ...composition,
        status: 'compatible_unverified',
        reason: String(error?.message ?? error).slice(0, 80),
        verification: 'not_run'
      });
    }
  }
  return Object.freeze({
    schema: 'nyaninja/geometry-algorithm-selection/v1',
    parts: Object.freeze(selected),
    operations: Object.freeze(geometryOps),
    composition,
    recipeUsed: false
  });
}

function candidateMethods({
  blenderAvailable,
  graphCompilerAvailable,
  imageProviderConfigured,
  paidBudgetAuthorized,
  feasibility,
  priorCandidateValid,
  defects
}) {
  const rows = [];
  if (priorCandidateValid && defects.length) {
    rows.push(Object.freeze({
      method: 'targeted_blender_repair',
      feasible: blenderAvailable === true,
      cost: 'local',
      reason: 'PRESERVE_VERIFIED_UNAFFECTED_WORK'
    }));
  }
  rows.push(Object.freeze({
    method: 'structured_blender',
    feasible: blenderAvailable === true && (feasibility.feasibility === 'local_construction' || feasibility.feasibility === 'partial_prototype'),
    cost: 'local',
    reason: feasibility.feasibility === 'partial_prototype' ? 'NATIVE_PROTOTYPE_WITH_QUALITY_LIMIT' : 'BLENDER_COMPATIBLE'
  }));
  const physicalProofRequired = feasibility.needs?.physicalProof === true;
  rows.push(Object.freeze({
    method: 'asset_graph',
    feasible: graphCompilerAvailable === true && blenderAvailable !== true && physicalProofRequired !== true,
    cost: 'local',
    reason: physicalProofRequired ? 'PHYSICAL_RELATIONS_REQUIRE_MEASUREMENT' : 'BLENDER_UNAVAILABLE'
  }));
  rows.push(Object.freeze({
    method: blenderAvailable ? 'concept_image_then_blender' : 'concept_image_then_graph',
    feasible: imageProviderConfigured === true && paidBudgetAuthorized === true,
    cost: 'xai_concept_optional',
    reason: 'CONCEPT_REFERENCE_OPTIONAL'
  }));
  rows.push(Object.freeze({
    method: 'hybrid_creative_compute_then_blender',
    feasible: false,
    cost: 'unauthorized_external',
    reason: 'PROVIDER_NOT_AUTHORIZED'
  }));
  return Object.freeze(rows);
}

export function selectCreativeConstructionMethod({
  requirements = '',
  blenderAvailable = false,
  graphCompilerAvailable = true,
  creativeComputeAvailable = false,
  observation = null,
  imageProviderConfigured = false,
  paidBudgetAuthorized = false,
  remainingUsd = null,
  falConfigured = false,
  voyagerConfigured = false,
  blenderOperations = BLENDER_BRIDGE_OPS,
  observedVisualDefects = [],
  priorCandidateValid = false,
  algorithmSteps = [],
  constructionMethods = [],
  environmentDigest = null,
  partSituations = null,
  authoredSkeleton = null
} = {}) {
  const text = String(requirements ?? '');
  const intent = projectCreativeProductionIntent({ requirements: text });
  const derived = deriveCreativeRequirements(text);
  const structure = deriveCreativeGeometryStructure(text);
  const neuralRequired = requiresNeuralCreativeProduction(text);
  const neural = discoverNeuralGeometryProviders({
    observation,
    imageProviderConfigured,
    paidBudgetAuthorized,
    remainingUsd,
    falConfigured,
    voyagerConfigured
  });
  const wantsConcept = /\b(?:concept|reference|moodboard|turnaround|multi[- ]view)\b/i.test(text);
  const defects = Array.isArray(observedVisualDefects) ? observedVisualDefects : [];
  const feasibility = assessNativeConstructionFeasibility({
    requirements: text,
    blenderAvailable,
    blenderOperations,
    graphCompilerAvailable
  });
  const geometryAlgorithms = selectGeometryAlgorithms({
    requirements: text,
    blenderAvailable,
    blenderOperations,
    graphCompilerAvailable,
    constructionMethods,
    environmentDigest,
    partSituations,
    authoredSkeleton
  });
  const composition = planCreativeConstructionComposition({
    requirements: text,
    structure,
    blenderOperations,
    algorithmSteps,
    geometryAlgorithms: geometryAlgorithms.parts,
    authoredSkeleton
  });
  const candidates = candidateMethods({
    blenderAvailable,
    graphCompilerAvailable,
    imageProviderConfigured,
    paidBudgetAuthorized,
    feasibility,
    priorCandidateValid,
    defects
  });
  const base = {
    schema: 'nyaninja/creative-construction-method/v1',
    neural,
    intent,
    requirements: derived,
    feasibility,
    structure,
    composition,
    geometryAlgorithms,
    reusedMethod: publishedReusedMethod(geometryAlgorithms.parts),
    candidateMethods: candidates,
    selectedProvider: null,
    unauthorizedProviders: Object.freeze(['fal-ai/trellis-2', 'trellis-turbo', 'meshy', 'tripo']),
    recipeFallback: false,
    primitiveFallback: false,
    visualQuality: 'not_run',
    creativeComputeAvailable: creativeComputeAvailable === true
  };
  if (authoredSkeleton != null && (!blenderAvailable || composition.executableOperations?.status !== 'ready')) {
    return Object.freeze({ ...base, method: null, status: 'not_run', reason: composition.executableOperations?.reason ?? 'AUTHORED_SWEEP_NOT_COMPILED', regenerateEntireAsset: false });
  }
  if (priorCandidateValid && defects.length && blenderAvailable) {
    return Object.freeze({
      ...base,
      method: 'targeted_blender_repair',
      reason: 'PRESERVE_VERIFIED_UNAFFECTED_WORK',
      regenerateEntireAsset: false,
      operatorPath: Object.freeze(['application_visual_observe', 'application_invoke', 'chat_asset_import_engine_manifest'])
    });
  }
  if (wantsConcept && imageProviderConfigured && paidBudgetAuthorized) {
    return Object.freeze({
      ...base,
      method: blenderAvailable ? 'concept_image_then_blender' : 'concept_image_then_graph',
      reason: 'CONCEPT_REFERENCE_AUTHORIZED',
      regenerateEntireAsset: true,
      operatorPath: Object.freeze([
        'game_asset_generate',
        blenderAvailable ? 'application_invoke' : 'chat_asset_compile_graph'
      ])
    });
  }
  if (blenderAvailable && feasibility.hardMissing.length === 0) {
    return Object.freeze({
      ...base,
      method: 'structured_blender',
      status: feasibility.feasibility === 'partial_prototype' ? 'partial' : 'ready',
      reason: feasibility.feasibility === 'partial_prototype'
        ? (neuralRequired || feasibility.needs.cinematic ? 'NATIVE_PROTOTYPE_CINEMATIC_UNMET' : 'NATIVE_PROTOTYPE')
        : 'NATIVE_CONSTRUCTION_FEASIBLE',
      qualityClass: feasibility.feasibility,
      regenerateEntireAsset: !priorCandidateValid,
      operatorPath: Object.freeze([
        'application_discover',
        'application_invoke',
        'application_observe',
        'application_visual_observe',
        'chat_asset_import_engine_manifest'
      ])
    });
  }
  if (blenderAvailable && feasibility.hardMissing.length) {
    return Object.freeze({
      ...base,
      method: null,
      status: 'not_run',
      reason: 'NATIVE_REQUIREMENT_UNMET',
      regenerateEntireAsset: false
    });
  }
  if (!blenderAvailable && graphCompilerAvailable && feasibility.needs.physicalProof !== true) {
    return Object.freeze({
      ...base,
      method: 'asset_graph',
      reason: 'BLENDER_UNAVAILABLE',
      qualityClass: 'partial_prototype',
      regenerateEntireAsset: true
    });
  }
  if (!blenderAvailable && feasibility.needs.physicalProof === true) {
    return Object.freeze({
      ...base,
      method: null,
      status: 'not_run',
      reason: 'PHYSICAL_RELATIONS_REQUIRE_BLENDER',
      regenerateEntireAsset: false
    });
  }
  return Object.freeze({
    ...base,
    method: null,
    status: 'not_run',
    reason: blenderAvailable ? 'NATIVE_REQUIREMENT_UNMET' : 'NO_COMPATIBLE_CONSTRUCTION_METHOD',
    regenerateEntireAsset: false
  });
}

export function constructionMethodUsesRecipe(method) {
  return isRecord(method) && (method.recipeFallback === true || /recipe|preset|humanoid_default|boss_template/i.test(String(method.method ?? '')));
}
