/**
 * Fail-closed finish guard for substantial engineering Missions.
 * Model prose cannot replace a registered contract, committed plan,
 * independent verification or journal-bound requirement proof.
 */

const NEXT_TOOL = Object.freeze({
  register_requirements: 'project_register_requirements',
  commit_requirement_mapped_plan: 'mission_commit_plan',
  execute_committed_mission: 'mission_execute_committed',
  inspect_blocked_tasks: 'mission_requirement_status',
  repair_requirement_mapping: 'mission_commit_plan',
  reconcile_mission_before_execution: 'mission_requirement_status',
  inspect_requirement_proof_gap: 'mission_requirement_status',
  await_owner_input: 'ask_owner',
  await_owner_approval: 'mission_requirement_status'
});

export function requirementProofFinishGuard(control) {
  if (!control || typeof control !== 'object') {
    return {
      reason: 'MISSION_REQUIREMENT_CONTROL_UNAVAILABLE',
      message: 'Requirement proof could not be read. Do not claim the engineering Mission is verified. Re-read mission_requirement_status and keep missing evidence as not_run.'
    };
  }
  if (control.recommendation === 'no_requirement_work_remaining' &&
      control.reason === 'ALL_REQUIREMENTS_VERIFIED' &&
      control.summary?.remaining === 0 &&
      control.journalIntegrity === 'verified') {
    return null;
  }
  const recommendation = typeof control.recommendation === 'string' ? control.recommendation : 'register_requirements';
  const nextTool = NEXT_TOOL[recommendation] ?? 'mission_requirement_status';
  const reason = typeof control.reason === 'string' ? control.reason : 'MISSION_REQUIREMENT_PROOF_INCOMPLETE';
  return {
    reason,
    nextTool,
    recommendation,
    message: 'Substantial engineering is not verified. Follow the authoritative Mission recommendation `' +
      recommendation + '` with `' + nextTool + '`. Register exact owner requirements, commit a plan that maps every objective, execute only ready tasks, and wait for independent verification plus journal-bound proof. A finished but unverified product is not verified delivery.'
  };
}
