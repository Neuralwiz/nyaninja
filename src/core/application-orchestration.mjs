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

export function nextApplicationMissionStep(receipts = [], options = {}) {
  if (Array.isArray(options?.outcomes)) {
    return nextEvidenceBoundApplicationStep(receipts, options);
  }
  const names = new Set((Array.isArray(receipts) ? receipts : [])
    .filter(row => row?.kind === 'tool' && row.status === 'ok')
    .map(row => row.name));
  for (const step of APPLICATION_MISSION_CHAIN) {
    if (step.tool === 'application_invoke') {
      const invokes = (Array.isArray(receipts) ? receipts : []).filter(row => row?.name === 'application_invoke' && row.status === 'ok');
      // Legacy hints must not mistake a successful inspect/save/read for
      // construction, nor two successful calls for an independently measured
      // revision. New missions should use the effect-driven path below.
      const constructed = invokes.some(row =>
        /^[a-f0-9]{64}$/.test(row.output?.sceneDigest ?? '') &&
        /^[a-f0-9]{64}$/.test(row.output?.blendSha256 ?? '') &&
        Array.isArray(row.output?.observation?.objects) && row.output.observation.objects.length > 0 &&
        Array.isArray(row.output?.operationResults) &&
        row.output.operationResults.some(item =>
          typeof item?.op === 'string' &&
          !['inspect', 'measure_geometry', 'sample_motion', 'analyze_topology',
            'save_blend', 'render_views', 'export_glb', 'open_blend'].includes(item.op)));
      const revised = invokes.some(row => {
        const revision = row.output?.structuralRevision;
        return revision?.status === 'improved' && revision.improved === true &&
          /^[a-f0-9]{64}$/.test(revision.beforeSceneDigest ?? '') &&
          /^[a-f0-9]{64}$/.test(revision.afterSceneDigest ?? '') &&
          revision.beforeSceneDigest !== revision.afterSceneDigest &&
          revision.afterSceneDigest === row.output?.sceneDigest;
      });
      if (step.id === 'construct' && !constructed) return step;
      if (step.id === 'render' && !invokes.some(row =>
        /^[a-f0-9]{64}$/.test(row.output?.sceneDigest ?? '') &&
        Array.isArray(row.output?.renders) && row.output.renders.length > 0 &&
        row.output.renders.every(render => /^[a-f0-9]{64}$/.test(render?.sha256 ?? '') && render?.view))) return step;
      if (step.id === 'revise' && !revised) return step;
      if (step.id === 'export' && !invokes.some(row => /^[a-f0-9]{64}$/.test(row.output?.glb?.sha256 ?? ''))) return step;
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

// A goal-driven path is opt-in while older Mission consumers migrate.
// It discovers the required operation from the capability/effect contracts,
// rather than creating a second planner or prescribing a creative sequence.
const SHA256 = /^[a-f0-9]{64}$/;
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9._-]{0,79}$/i.test(value);

/**
 * Pick the next requirement whose dependencies are independently evidenced.
 * Each outcome: {id, effect, dependsOn?}. Each discovered capability:
 * {name, effects}. A tool's success alone NEVER satisfies an outcome.
 *
 * The caller must pass receipts from the trusted execution journal. Their
 * verifiedEffects and verification fields are evidence references, not grants.
 */
export function nextEvidenceBoundApplicationStep(receipts = [], {
  outcomes = [], capabilities = [], sceneDigest = null
} = {}) {
  const blocked = reason => Object.freeze({
    status: 'blocked', reason, tool: null, id: null, evidence: 'not_run'
  });
  if (!Array.isArray(outcomes) || !outcomes.length || outcomes.length > 64 ||
      !outcomes.every(item => validId(item?.id) && validId(item?.effect) &&
        (item.dependsOn === undefined || Array.isArray(item.dependsOn) &&
          item.dependsOn.every(validId))) ||
      new Set(outcomes.map(item => item.id)).size !== outcomes.length ||
      !Array.isArray(capabilities) ||
      (sceneDigest != null && !SHA256.test(sceneDigest))) return blocked('APPLICATION_OUTCOME_CONTRACT_INVALID');

  const byId = new Map(outcomes.map(item => [item.id, item]));
  if (outcomes.some(item => (item.dependsOn ?? []).some(dep => !byId.has(dep) || dep === item.id))) {
    return blocked('APPLICATION_OUTCOME_DEPENDENCY_INVALID');
  }
  const state = new Map();
  function visit(id) {
    if (state.get(id) === 'visiting') return false;
    if (state.get(id) === 'done') return true;
    state.set(id, 'visiting');
    for (const dep of byId.get(id)?.dependsOn ?? []) if (!visit(dep)) return false;
    state.set(id, 'done');
    return true;
  }
  if (outcomes.some(item => !visit(item.id))) return blocked('APPLICATION_OUTCOME_CYCLE');

  const available = capabilities.filter(item => validId(item?.name) &&
    Array.isArray(item.effects) && item.effects.every(validId) && item.available !== false);
  const completed = new Set();
  const checked = Array.isArray(receipts) ? receipts : [];
  function evidenced(effect, name) {
    return checked.some(row => row?.kind === 'tool' && row.status === 'ok' && row.name === name &&
      SHA256.test(row.output?.sceneDigest ?? '') &&
      (sceneDigest == null || row.output.sceneDigest === sceneDigest) &&
      row.output?.verification?.status === 'passed' &&
      row.output.verification.sceneDigest === row.output.sceneDigest &&
      SHA256.test(row.output.verification.evidenceDigest ?? '') &&
      Array.isArray(row.output?.verifiedEffects) &&
      row.output.verifiedEffects.includes(effect));
  }
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const outcome of outcomes) {
      if (completed.has(outcome.id) || !(outcome.dependsOn ?? []).every(dep => completed.has(dep))) continue;
      if (available.some(cap => cap.effects.includes(outcome.effect) && evidenced(outcome.effect, cap.name))) {
        completed.add(outcome.id);
        progressed = true;
      }
    }
  }
  for (const outcome of outcomes) {
    if (completed.has(outcome.id) || !(outcome.dependsOn ?? []).every(dep => completed.has(dep))) continue;
    const tool = available.find(item => item.effects.includes(outcome.effect))?.name ?? null;
    return Object.freeze({
      status: tool ? 'needed' : 'blocked',
      id: outcome.id,
      tool,
      effect: outcome.effect,
      evidence: 'verified_effect',
      reason: tool ? 'OUTCOME_NOT_INDEPENDENTLY_VERIFIED' : 'CAPABILITY_FOR_EFFECT_NOT_DISCOVERED'
    });
  }
  return completed.size === outcomes.length ? null : blocked('APPLICATION_DEPENDENCIES_UNSATISFIED');
}
