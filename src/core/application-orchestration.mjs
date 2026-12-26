/**
 * Mission-step hints for the existing scheduler. This is not a second planner.
 */
export const APPLICATION_MISSION_CHAIN = Object.freeze([
  Object.freeze({ id: 'discover', tool: 'application_discover', evidence: 'computer_observation' }),
  Object.freeze({ id: 'construct', tool: 'application_invoke', evidence: 'scene_observation' }),
  Object.freeze({ id: 'verify_structure', tool: 'application_observe', evidence: 'scene_digest' }),
  Object.freeze({ id: 'render', tool: 'application_invoke', evidence: 'render_hashes' }),
  Object.freeze({ id: 'visual_observe', tool: 'application_visual_observe', evidence: 'pixel_measurement' }),
  Object.freeze({ id: 'revise', tool: 'application_invoke', evidence: 'scene_delta' }),
  Object.freeze({ id: 'export', tool: 'application_invoke', evidence: 'glb_hash' }),
  Object.freeze({ id: 'deliver', tool: 'chat_asset_import_engine_manifest', evidence: 'stored_candidate' }),
  Object.freeze({ id: 'preview', tool: 'chat_asset_render_preview', evidence: 'preview_png' }),
  Object.freeze({ id: 'inspect', tool: 'chat_asset_inspect', evidence: 'doctor_report' })
]);

export function nextApplicationMissionStep(receipts = []) {
  const names = new Set((Array.isArray(receipts) ? receipts : [])
    .filter(row => row?.kind === 'tool' && row.status === 'ok')
    .map(row => row.name));
  for (const step of APPLICATION_MISSION_CHAIN) {
    if (step.tool === 'application_invoke') {
      const invokes = (Array.isArray(receipts) ? receipts : []).filter(row => row?.name === 'application_invoke' && row.status === 'ok');
      if (step.id === 'construct' && invokes.length === 0) return step;
      if (step.id === 'render' && !invokes.some(row => Array.isArray(row.output?.renders) && row.output.renders.length)) return step;
      if (step.id === 'revise' && invokes.length < 2) return step;
      if (step.id === 'export' && !invokes.some(row => row.output?.glb?.sha256)) return step;
      continue;
    }
    if (step.tool === 'application_visual_observe') {
      if (!names.has('application_visual_observe')) return step;
      continue;
    }
    if (!names.has(step.tool)) return step;
  }
  return null;
}
