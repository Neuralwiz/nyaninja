/**
 * Incremental Mission compilation over the existing Mission DAG.
 * Capability Graph, Environment Genome, Action Memory, Dependency Impact,
 * Product Genome and Repair verification annotate a compiled plan.
 * This does not schedule work or grant permissions.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { analyzeCapabilityPrerequisites } from './capability-graph.mjs';
import { composeEnvironmentGenome, inspectEnvironmentReuse } from './environment-genome.mjs';
import { inspectActionReuse } from './action-memory.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { assertProductGenomeSnapshot } from './product-genome.mjs';
import { constructionProductUnderstanding } from './construction-finish-guard.mjs';
import { createProductCapabilityGraph, productPrerequisiteState } from './product-capability-prerequisites.mjs';

export const MISSION_CAPABILITY_COMPILE_SCHEMA = 'nyaninja/mission-capability-compile/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function compileMissionCapabilities({
  compiledPlan,
  capabilityGraph = null,
  environmentGenome = null,
  previousGenome = null,
  actionMemory = null,
  dependencyImpact = null,
  productGenome = null,
  repairRequired = true,
  receipts = []
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('MISSION_CAPABILITY_PLAN_INVALID');
  const productGraph = createProductCapabilityGraph();
  const productState = productPrerequisiteState(receipts);

  const tasks = compiledPlan.tasks.map(task => {
    let prerequisites = { status: 'not_run', missing: [] };
    if (typeof task.capability?.id === 'string' && (capabilityGraph || productGraph.capabilities.some(node => node.id === task.capability.id))) {
      const runtimeGraphId = capabilityGraph?.capabilities?.some(node => node.id === task.capability.id)
        ? task.capability.id : null;
      const productGraphId = productGraph.capabilities.some(node => node.id === task.capability.id)
        ? task.capability.id : null;
      const graphId = runtimeGraphId ?? productGraphId;
      const graph = runtimeGraphId ? capabilityGraph : productGraphId ? productGraph : null;
      if (graphId && graph) {
        try {
          const supplied = [];
          if (productGraphId && productState.candidate) {
            for (const node of productGraph.capabilities) {
              if (node.inputs.some(port => port.id === 'candidate')) {
                supplied.push({ capability: node.id, port: 'candidate' });
              }
            }
          }
          if (productGraphId && (productState.publishedRaster || productState.render?.inputEvidence === 'verified')) {
            supplied.push({ capability: 'chat_asset_render_evidence', port: 'raster' });
          }
          const analysis = analyzeCapabilityPrerequisites(graph, {
            target: graphId,
            supplied: productGraphId ? supplied.filter(item => item.capability === graphId) : []
          });
          prerequisites = {
            status: analysis.unresolvedInputs.length === 0 && (productGraphId || analysis.potentiallyReachable === true) ? 'ready' : 'blocked',
            missing: analysis.unresolvedInputs ?? [],
            blockers: (analysis.blockers ?? []).map(item => item.capability)
          };
        } catch (error) {
          prerequisites = { status: 'unknown', missing: [], reason: String(error?.message ?? error).slice(0, 80) };
        }
      } else {
        prerequisites = { status: 'unmapped', missing: [] };
      }
    }

    let compatibility = { status: 'not_run' };
    if (environmentGenome && previousGenome) {
      const reuse = inspectEnvironmentReuse(previousGenome, environmentGenome);
      compatibility = { status: reuse.reuse === true ? 'compatible' : 'incompatible', reason: reuse.reason };
    } else if (environmentGenome) {
      compatibility = {
        status: environmentGenome.reuseEligible === true ? 'compatible' : 'incomplete',
        reason: environmentGenome.reuseBlockedReason ?? null
      };
    }

    let reuse = { status: 'not_run' };
    if (actionMemory?.record && actionMemory?.identity) {
      const inspected = inspectActionReuse(actionMemory.record, actionMemory.identity, {
        artifacts: actionMemory.artifacts ?? null,
        expectedProjectId: compiledPlan.projectId
      });
      reuse = { status: inspected.reuse === true ? 'eligible' : 'ineligible', reason: inspected.reason };
    }

    const deterministic = task.risk === 'read' && (task.capability?.id === 'code' || task.permissions?.includes('workspace.read'));
    return Object.freeze({
      taskId: task.id,
      capability: task.capability,
      prerequisites,
      compatibility,
      reuse,
      modelCallRequired: deterministic ? false : task.risk !== 'read',
      repairVerificationRequired: repairRequired === true && task.risk !== 'read'
    });
  });

  let product = { status: 'not_supplied' };
  if (productGenome) {
    try {
      assertProductGenomeSnapshot(productGenome, {
        missionId: compiledPlan.missionId,
        planDigest: compiledPlan.planDigest
      });
      product = { status: 'bound', genomeDigest: productGenome.genomeDigest };
    } catch (error) {
      product = { status: 'mismatch', reason: String(error?.message ?? error).slice(0, 80) };
    }
  }

  const invalidation = dependencyImpact && isRecord(dependencyImpact)
    ? {
      status: 'computed',
      blastRadius: dependencyImpact.blastRadius ?? 0,
      affectedTests: dependencyImpact.affectedTests ?? [],
      digest: dependencyImpact.digest ?? null
    }
    : { status: 'not_run' };

  const body = {
    schema: MISSION_CAPABILITY_COMPILE_SCHEMA,
    missionId: compiledPlan.missionId,
    projectId: compiledPlan.projectId,
    planDigest: compiledPlan.planDigest,
    tasks,
    productGenome: product,
    invalidation,
    scheduler: 'existing_mission_task_scheduler',
    modelCalls: 0,
    authority: 'annotation_only',
    grantsPermission: false
  };
  return Object.freeze({ ...body, compileDigest: digest(body) });
}

function latestComputerObservation(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind === 'tool' && row.name === 'computer_observe' && row.status === 'ok' &&
        row.output?.schema === 'nyaninja/linux-computer-observation/v1') {
      return row;
    }
  }
  return null;
}

function genomeFromObservation(observation) {
  if (!observation) return null;
  try {
    return composeEnvironmentGenome({ observation });
  } catch {
    return null;
  }
}

const ENVIRONMENT_MUTATING_TOOLS = new Set([
  'terminal_exec', 'project_build', 'workspace_write_file', 'workspace_append_file',
  'workspace_delete_file', 'chat_asset_compile_graph', 'chat_asset_revise_graph', 'application_invoke'
]);

function environmentObservationStale(rows, observation) {
  if (!observation) return false;
  const index = rows.lastIndexOf(observation);
  if (index < 0) return false;
  return rows.slice(index + 1).some(row =>
    row?.kind === 'tool' && row.status === 'ok' && ENVIRONMENT_MUTATING_TOOLS.has(row.name));
}

/**
 * Compact capability view for ordinary chat. This annotates the existing
 * Operator path. It is not a second planner, not permission and not proof.
 * Full genome, memory and skill objects stay out of model context.
 */
export function composeChatCapabilityView({
  receipts = [],
  compiledPlan = null,
  capabilityGraph = null,
  projectId = null,
  missionId = null,
  goal = ''
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const observation = latestComputerObservation(rows);
  const genome = genomeFromObservation(observation?.output);
  const snapshot = observation?.output?.capabilitySnapshot;
  const blender = snapshot?.rendering?.blender === true ||
    (Array.isArray(observation?.output?.toolchain) && observation.output.toolchain.some(tool => tool?.name === 'blender' && tool.available === true));
  const mujoco = snapshot?.physics?.mujoco === true ||
    (Array.isArray(observation?.output?.toolchain) && observation.output.toolchain.some(tool => tool?.name === 'mujoco' && tool.available === true));
  const lastBuild = [...rows].reverse().find(row => row?.kind === 'tool' && row.name === 'project_build' && row.status === 'ok');
  const reusedStages = Array.isArray(lastBuild?.output?.stages)
    ? lastBuild.output.stages.filter(stage => stage?.reused === true).map(stage => stage.id ?? stage.name ?? 'stage').slice(0, 8)
    : [];
  const lastTerminalReuse = [...rows].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'terminal_exec' && row.status === 'ok' && row.output?.reused === true);
  const product = constructionProductUnderstanding(rows);
  const skillReceipt = [...rows].reverse().find(row => row?.kind === 'cognition' && row.name === 'skill.retrieval' && row.status === 'ok');
  const skillIds = Array.isArray(skillReceipt?.output?.skillIds) ? skillReceipt.output.skillIds.slice(0, 4) : [];
  const compositionReceipt = [...rows].reverse().find(row => row?.kind === 'cognition' && row.name === 'skill.composition');
  const staleEnvironment = environmentObservationStale(rows, observation);
  let compiled = null;
  if (compiledPlan) {
    try {
      compiled = compileMissionCapabilities({
        compiledPlan,
        capabilityGraph,
        environmentGenome: genome,
        receipts: rows
      });
    } catch (error) {
      compiled = { status: 'not_run', reason: String(error?.message ?? 'CAPABILITY_COMPILE_UNAVAILABLE').slice(0, 80) };
    }
  }
  const constructionGoal = /\b(?:3d|glb|gltf|modell|model|rig|animation|animering)\b/i.test(String(goal ?? ''));
  const body = {
    schema: 'nyaninja/chat-capability-view/v1',
    projectId: typeof projectId === 'string' ? projectId : null,
    missionId: typeof missionId === 'string' ? missionId : null,
    environment: genome ? {
      status: staleEnvironment ? 'stale' : genome.reuseEligible === true ? 'compatible' : 'incomplete',
      environmentDigest: genome.compatibilityDigest ?? genome.digest ?? null,
      blender: blender === true,
      mujoco: mujoco === true,
      reuseEligible: staleEnvironment ? false : genome.reuseEligible === true,
      reason: staleEnvironment ? 'ENVIRONMENT_OBSERVATION_STALE' : (genome.reuseBlockedReason ?? null),
      observationReceiptId: observation?.id ?? null
    } : { status: 'not_run', reason: 'COMPUTER_OBSERVATION_MISSING', blender: null, mujoco: null },
    actionReuse: lastTerminalReuse ? {
      status: 'reused',
      cacheHit: true,
      reusedStages: [lastTerminalReuse.output?.reuseKind ?? 'terminal'],
      independentVerification: false
    } : lastBuild ? {
      status: lastBuild.output?.cacheHit === true || reusedStages.length ? 'reused' : 'observed',
      cacheHit: lastBuild.output?.cacheHit === true,
      reusedStages,
      independentVerification: false
    } : { status: 'not_run', reason: 'NO_BUILD_RECEIPT' },
    product: product ? {
      status: 'bound',
      assetId: product.assetId,
      sha256: product.sha256,
      parentId: product.parentId ?? null,
      graphSha256: product.graphSha256 ?? null,
      version: product.version ?? null,
      inspection: product.inspection,
      structuralStatus: product.structuralStatus,
      visualQuality: 'not_verified',
      physicalValidity: 'not_verified',
      next: product.next
    } : { status: 'not_run', reason: 'NO_CURRENT_PRODUCT_CANDIDATE' },
    skills: {
      status: skillIds.length ? 'reference_only' : 'not_run',
      skillIds,
      composition: compositionReceipt?.status === 'ok' ? 'reference_only' : compositionReceipt ? 'not_run' : 'not_run',
      authority: 'reference_only',
      grantsPermission: false,
      inheritedVerification: false
    },
    requiredTools: constructionGoal ? {
      blender: observation ? (blender === true ? 'available' : 'unavailable') : 'not_run'
    } : { blender: 'not_required' },
    compiledPlan: compiled ? {
      status: compiled.status ?? 'annotated',
      compileDigest: compiled.compileDigest ?? null,
      taskCount: Array.isArray(compiled.tasks) ? compiled.tasks.length : 0
    } : { status: 'not_run' },
    authority: { grantsPermission: false, claimsSuccess: false }
  };
  return Object.freeze({ ...body, digest: digest(body), environmentGenome: genome });
}

export function formatChatCapabilityView(view) {
  if (!view || view.schema !== 'nyaninja/chat-capability-view/v1') return null;
  return 'CAPABILITY VIEW (evidence-bound; not permission and not proof): environment ' +
    view.environment.status +
    (view.environment.environmentDigest ? ' ' + String(view.environment.environmentDigest).slice(0, 12) : '') +
    '; blender ' + (view.environment.blender === true ? 'available' : view.environment.blender === false ? 'unavailable' : 'not_run') +
    '; mujoco ' + (view.environment.mujoco === true ? 'available' : view.environment.mujoco === false ? 'unavailable' : 'not_run') +
    '; action reuse ' + view.actionReuse.status +
    '; product ' + view.product.status +
    (view.product.sha256 ? ' ' + String(view.product.sha256).slice(0, 12) : '') +
    '; skills ' + view.skills.status +
    (view.skills.composition === 'reference_only' ? '; composition reference_only' : '') +
    '. Missing or stale evidence stays not_run. An observed install is not proof that a full workload will succeed.';
}

export function environmentGenomeFromReceipts(receipts = []) {
  const view = composeChatCapabilityView({ receipts });
  if (view.environment.status === 'stale') return null;
  return view.environmentGenome ?? null;
}

/**
 * Capability compile reads journal-shaped receipts. Mission activity events
 * are not computer_observe rows and must not be treated as environment evidence.
 */
export function journalReceiptsForCapabilityCompile({ journalEntries = [], priorReceipts = [] } = {}) {
  const rows = [
    ...(Array.isArray(priorReceipts) ? priorReceipts : []),
    ...(Array.isArray(journalEntries) ? journalEntries : [])
  ];
  return rows.filter(row => row && (
    row.kind === 'tool' || row.kind === 'cognition' || row.kind === 'verification' ||
    (row.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(row.name))
  ));
}
