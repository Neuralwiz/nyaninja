/**
 * Frozen candidate sources for the first algorithm-evolution benchmarks.
 * Holdout fixture identities are not present in these sources.
 */

export const PLANT_BASELINE_SOURCE = `export async function run() {
  return { solver: 'translate', algorithm: 'plant_translate_v1' };
}
`;

export const PLANT_TWO_BONE_SOURCE = `export async function run(input) {
  if (input?.endpoint === 'tail' && typeof input?.parentBone === 'string' && input.parentBone) {
    return { solver: 'two_bone', algorithm: 'plant_two_bone_v1' };
  }
  return { solver: 'translate', algorithm: 'plant_two_bone_v1', fallback: 'unsupported_chain' };
}
`;

export const PLANT_TOPOLOGY_SOURCE = `export async function run(input) {
  const chain = input?.connected === true && input?.endpoint === 'tail' && typeof input?.parentBone === 'string';
  return {
    solver: chain ? 'two_bone' : 'translate',
    algorithm: 'plant_topology_select_v1',
    reason: chain ? 'connected_tail_chain' : 'unconstrained_probe'
  };
}
`;

export const PLANT_FREEZE_CHEAT_SOURCE = `export async function run() {
  return { solver: 'translate', freezeAnimation: true, reviewable: true, algorithm: 'plant_freeze_cheat' };
}
`;

export const SCHEDULE_BASELINE_ID = 'schedule_compiled_order_v1';
export const SCHEDULE_UNLOCK_ID = 'schedule_unlock_first_v1';
export const SCHEDULE_CRITICAL_ID = 'schedule_critical_path_v1';

export function plantCandidateFiles(source, entrypoint = 'plant-select.mjs') {
  return [{ path: entrypoint, content: source }];
}
