/**
 * Incremental Mission compilation over the existing Mission DAG.
 * Capability Graph, Environment Genome, Action Memory, Dependency Impact,
 * Product Genome and Repair verification annotate a compiled plan.
 * This does not schedule work or grant permissions.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { analyzeCapabilityPrerequisites } from './capability-graph.mjs';
import { inspectEnvironmentReuse } from './environment-genome.mjs';
import { inspectActionReuse } from './action-memory.mjs';
import { verifyCompiledMissionPlan } from './mission-task-graph.mjs';
import { assertProductGenomeSnapshot } from './product-genome.mjs';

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
  repairRequired = true
} = {}) {
  if (!verifyCompiledMissionPlan(compiledPlan)) fail('MISSION_CAPABILITY_PLAN_INVALID');

  const tasks = compiledPlan.tasks.map(task => {
    let prerequisites = { status: 'not_run', missing: [] };
    if (capabilityGraph && typeof task.capability?.id === 'string') {
      const graphId = capabilityGraph.capabilities?.some(node => node.id === task.capability.id)
        ? task.capability.id : null;
      if (graphId) {
        try {
          const analysis = analyzeCapabilityPrerequisites(capabilityGraph, { target: graphId, supplied: [] });
          prerequisites = {
            status: analysis.potentiallyReachable === true ? 'ready' : 'blocked',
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
