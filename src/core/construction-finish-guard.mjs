import { productPrerequisiteState, productPrerequisiteToolHints } from './product-capability-prerequisites.mjs';
import {
  constructionCapabilitiesForFeedback,
  constructionOutcomesForFeedback,
  nextEvidenceBoundApplicationStep,
  projectConstructionEvidenceReceipts
} from './application-orchestration.mjs';
import { assessConstructionMethodReuse, situationFromMeasurement } from './construction-method-memory.mjs';
import { creativeStructureDigest, structureRequiresObservation } from './creative-geometry-structure.mjs';
import { lastPreviewFailure, previewFailureStillApplies } from './preview-failure-scope.mjs';
import { PREVIEW_IMPLEMENTATION_ID } from './execution-identity.mjs';
// Scope to explicit model deliverables, not arbitrary simulations or code tasks.
export function isModelDeliveryRequest(goal = '') {
  const value = String(goal ?? '');
  // Owner delivery requests include animation and stored assets, not only GLB nouns.
  // A how-to question is not a request to produce the artifact in this turn.
  if (/\b(?:hur skapar|how (?:do|does|can|to)|what is|vad är)\b/i.test(value)) return false;
  return /\b(?:skapa|bygg|konstruera|modellera|generate|create|construct|build|make)\b/i.test(value) &&
    /\b(?:3d[- ]?(?:modell\w*|model\w*)|glb|gltf|riggad modell|rigged model|animated model|animerad modell|mesh|animation(?:en|er)?|animering(?:en|ar)?|sprite(?:n|s)?|asset(?:s|et)?|boss|creature|character|morphology|anatomy)\b/i.test(value);
}
export function isCreativeRevisionRequest(goal = '') {
  const value = String(goal ?? '');
  if (/\b(?:hur skapar|how (?:do|does|can|to)|what is|vad är)\b/i.test(value)) return false;
  return /\b(?:make|improve|refine|revise|ändra|förbättra|gör)\b/i.test(value) &&
    /\b(?:silhouette|limb|animation|material|surface|organic|attack|anatomy|morphology|silhuett)\b/i.test(value);
}
// Explicit visual ambitions require actual pixels, not just structural validity.
export function requiresVisualReview(goal = '') {
  return /\b(?:AAA|world[- ]class|high[- ]end|photorealistic|fotorealistisk\w*|världsklass|visuell\w*|visual\w*|render\w*|snygg\w*|detaljrik\w*|cinematic|filmisk\w*)\b/iu.test(String(goal ?? ''));
}
function suppliedVisualInputs(state) {
  return Array.isArray(state.render?.suppliedViewIds) && state.render.suppliedViewIds.length > 0;
}
const deliveryTools = new Set(['chat_asset_compile_graph','chat_asset_import_candidate','chat_asset_import_chunks','chat_asset_import_engine_manifest','chat_asset_revise_graph','chat_asset_repair_draft']);
const READ_ONLY_APPLICATION_OPS = new Set([
  'inspect', 'measure_geometry', 'sample_motion', 'analyze_topology',
  'save_blend', 'render_views', 'export_glb', 'open_blend'
]);
function revisedStoredAsset(row) {
  if (row?.kind !== 'tool' || row.status !== 'ok') return false;
  if (row.name === 'chat_asset_revise_graph' || row.name === 'chat_asset_import_engine_manifest') {
    return row.output?.status === 'candidate_stored' || row.output?.status === 'ok';
  }
  if (row.name !== 'application_invoke' || (row.output?.status != null && row.output.status !== 'ok')) return false;
  const operations = Array.isArray(row.input?.operations) ? row.input.operations
    : Array.isArray(row.output?.operationResults) ? row.output.operationResults : [];
  return operations.some(item => typeof item?.op === 'string' && !READ_ONLY_APPLICATION_OPS.has(item.op));
}
// Project only trusted tool receipts; a new revision invalidates prior inspection.
export function constructionState(rows = []) {
  const state = productPrerequisiteState(rows);
  return {
    candidate: state.candidate,
    inspection: state.inspection,
    render: state.render,
    publishedViews: state.publishedViews,
    publishedRaster: state.publishedRaster,
    visualQuality: 'not_verified',
    physicalValidity: 'not_verified'
  };
}

/**
 * Receipt-derived product picture for the existing Operator loop.
 * Bound to the current stored asset identity and SHA-256. A later revision
 * drops earlier inspection and render evidence. This is not a memory store,
 * not permission and not proof of visual or physical quality.
 */
export function constructionProductUnderstanding(rows = []) {
  const state = constructionState(rows);
  if (!state.candidate) return null;
  const structural = state.inspection?.structuralEvidence && typeof state.inspection.structuralEvidence === 'object'
    ? state.inspection.structuralEvidence : null;
  const motion = state.inspection?.motionEvidence && typeof state.inspection.motionEvidence === 'object'
    ? state.inspection.motionEvidence : null;
  const visualInputs = Array.isArray(state.render?.suppliedViewIds) && state.render.suppliedViewIds.length > 0;
  const publishedRaster = state.publishedRaster === true || state.render?.inputEvidence === 'verified';
  const structuralStatus = typeof structural?.status === 'string' ? structural.status
    : state.inspection ? 'unknown' : 'not_run';
  const motionStatus = motion?.status === 'measured' ? 'measured' : (state.inspection ? 'not_run' : 'not_run');
  return Object.freeze({
    schema: 'nyaninja/construction-product-understanding/v1',
    assetId: state.candidate.assetId,
    sha256: state.candidate.sha256,
    parentId: state.candidate.parentId ?? null,
    graphSha256: state.candidate.graphSha256 ?? null,
    version: Number.isSafeInteger(state.candidate.version) ? state.candidate.version : null,
    inspection: state.inspection ? 'observed' : 'not_run',
    structuralStatus,
    structuralErrors: Object.freeze(Array.isArray(structural?.errors) ? structural.errors.slice(0, 8) : []),
    visualInputs: visualInputs ? 'supplied' : 'not_supplied',
    publishedRaster: publishedRaster ? 'published' : 'not_published',
    motion: motionStatus,
    visualQuality: 'not_verified',
    physicalValidity: 'not_verified',
    next: !state.inspection ? 'inspect_current_revision'
      : structuralStatus === 'failed' ? 'repair_structural_defects'
      : !publishedRaster ? 'produce_current_revision_raster'
      : !visualInputs ? 'obtain_current_revision_visual_inputs'
      : 'evaluate_remaining_owner_requirements',
    authority: Object.freeze({ claimsSuccess: false, authorizesTools: false })
  });
}

export function formatConstructionProductUnderstanding(product) {
  if (!product || product.schema !== 'nyaninja/construction-product-understanding/v1') return null;
  return 'PRODUCT UNDERSTANDING (revision-bound; not permission and not proof): asset ' +
    product.assetId + ' sha256 ' + String(product.sha256).slice(0, 12) +
    '; inspection ' + product.inspection +
    '; structure ' + product.structuralStatus +
    (product.structuralErrors.length ? ' (' + product.structuralErrors.join(', ') + ')' : '') +
    '; raster ' + (product.publishedRaster ?? 'not_published') +
    '; visual inputs ' + product.visualInputs +
    (product.parentId ? '; parent ' + product.parentId : '') +
    (product.graphSha256 ? '; graph ' + String(product.graphSha256).slice(0, 12) : '') +
    (product.version ? '; version ' + product.version : '') +
    '; motion ' + product.motion +
    '; visual quality ' + product.visualQuality +
    '; physical validity ' + product.physicalValidity +
    '. Next: ' + product.next +
    '. Structural validity is not visual quality or physical plausibility.';
}
/** Latest Blender construction evidence, kept across context rebasing and resume. */
export function formatConstructionObservation(rows = []) {
  const tools = (Array.isArray(rows) ? rows : []).filter(row => row?.kind === 'tool' && row.status === 'ok' && row.output);
  const digestOf = output => output.sceneDigest ?? output.constructionSummary?.sceneDigest ?? output.applicationState?.sceneDigest;
  const latest = tools.findLast(row => ['application_invoke', 'application_observe', 'application_visual_observe'].includes(row.name) &&
    row.output.isolateVerification !== true && sha256Of(digestOf(row.output)));
  if (!latest) return null;
  const current = digestOf(latest.output);
  const list = value => Array.isArray(value) ? value : [];
  const visual = tools.findLast(row => row.name === 'application_visual_observe' && sha256Of(row.output.sceneDigest))?.output;
  const rejected = tools.filter(row => row.name === 'application_invoke' && row.output.status === 'rolled_back').slice(-3)
    .map(row => ({ reason: row.output.reason ?? null, operations: list(row.input?.operations).slice(0, 4).map(op => op?.op + ':' + (op?.args?.name ?? '')) }));
  const summary = {
    currentSceneDigest: current,
    observedSceneDigest: visual?.sceneDigest ?? null,
    observationCurrent: visual ? visual.sceneDigest === current : false,
    rejected,
    failed: tools.filter(row => row.name === 'application_invoke' && ['failed', 'blocked'].includes(row.output.status)).slice(-3)
      .map(row => ({ reason: row.output.reason ?? null, operation: row.output.failedOperation?.op ?? null })),
    methods: [...new Map(tools.flatMap(row => {
      const method = row.name === 'algorithm_method_reuse' && row.output.status === 'passed' ? row.output
        : row.name === 'algorithm_evaluate' && row.output.storedMethod?.status === 'stored' ? { ...row.output.storedMethod, algorithmId: row.output.algorithmId } : null;
      return method?.identity ? [[method.identity, { identity: method.identity, algorithmId: method.algorithmId ?? null }]] : [];
    })).values()].slice(-4),
    defects: list(visual?.grounded?.defects).slice(0, 6).map(item => ({ kind: item?.kind ?? null, object: item?.object ?? null, view: item?.view ?? null })),
    repair: list(visual?.repair?.operations).slice(0, 4),
    comparison: visual?.visualComparison ? {
      status: visual.visualComparison.status ?? null,
      previousSceneDigest: visual.visualComparison.previousSceneDigest ?? null,
      regressed: visual.visualComparison.regressed ?? null
    } : null,
    revisionJudgment: visual?.revisionJudgment?.decision ?? null,
    visualQuality: visual?.visualQuality ?? 'not_run',
    geometry: tools.flatMap(row => {
      if (row.name !== 'application_invoke') return [];
      return (Array.isArray(row.output?.operationResults) ? row.output.operationResults : []).flatMap(item => {
        if (!['add_sdf_mesh', 'edit_sdf_mesh', 'measure_coverage', 'measure_features'].includes(item?.op)) return [];
        const output = item.output ?? {};
        if (typeof output.name !== 'string') return [];
        return [{
          object: output.name,
          coveragePercent: Number.isFinite(output.coverage?.percent) ? output.coverage.percent : null,
          lostFeatures: Array.isArray(output.featureReport?.lostFeatures) ? output.featureReport.lostFeatures.slice(0, 6) : [],
          preserved: output.featureReport?.preserved ?? null
        }];
      });
    }).slice(-4)
  };
  return 'CONSTRUCTION OBSERVATION (receipt-bound; not permission and not visual quality): ' + JSON.stringify(summary).slice(0, 2400);
}
function sha256Of(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function boundRenderEvidence(rows = [], state = constructionState(rows), { workspaceRevision = null, missionId = null } = {}) {
  const candidateSha = state?.candidate?.sha256 ?? null;
  if (!candidateSha) return null;
  for (let index = (Array.isArray(rows) ? rows : []).length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const output = row.output ?? {};
    if (row.name === 'chat_asset_render_preview' && output.candidateSha256 === candidateSha &&
        sha256Of(output.sha256) && typeof output.view === 'string') {
      const laterMutation = rows.slice(index + 1).some(later =>
        later?.kind === 'tool' && later.status === 'ok' &&
        ['chat_asset_repair_draft', 'chat_asset_compile_graph', 'chat_asset_revise_graph', 'application_invoke'].includes(later.name) &&
        (later.output?.chatAsset?.sha256 && later.output.chatAsset.sha256 !== candidateSha ||
          later.output?.importedSha256 && later.output.importedSha256 !== candidateSha));
      if (laterMutation) continue;
      if (Number.isSafeInteger(workspaceRevision) && Number.isSafeInteger(output.workspaceRevision) &&
          output.workspaceRevision !== workspaceRevision) continue;
      return Object.freeze({
        source: row.name,
        candidateSha256: candidateSha,
        renderArtifactHash: output.sha256,
        renderConfig: Object.freeze({ view: output.view, width: output.width ?? null, height: output.height ?? null }),
        sceneDigest: output.sceneDigest ?? null,
        workspaceRevision: output.workspaceRevision ?? workspaceRevision ?? null,
        missionId: output.mission?.missionId ?? missionId ?? null
      });
    }
    if (row.name === 'application_visual_observe' && Array.isArray(output.renders) && output.renders.length &&
        (output.glbSha256 === candidateSha || output.candidateSha256 === candidateSha ||
          output.requirementSatisfaction?.glbSha256 === candidateSha) &&
        typeof output.sceneDigest === 'string' &&
        typeof output.contentDigest === 'string' &&
        output.exportContentDigest === output.contentDigest) {
      const hashes = Array.isArray(output.renderArtifactHashes)
        ? output.renderArtifactHashes.filter(hash => sha256Of(hash) &&
          output.renders.some(render => render.sha256 === hash &&
            output.renderConfig?.views?.includes(render.view) &&
            output.visual?.views?.some(view => view.status === 'measured' &&
              view.view === render.view && view.sha256 === hash && view.sceneDigest === output.sceneDigest)))
        : [];
      if (!hashes.length || !sha256Of(output.sceneDigest) || !output.renderConfig) continue;
      if (Number.isSafeInteger(workspaceRevision) && Number.isSafeInteger(output.workspaceRevision) &&
          output.workspaceRevision !== workspaceRevision) continue;
      const laterMutation = rows.slice(index + 1).some(later =>
        later?.kind === 'tool' && later.status === 'ok' && later.name === 'application_invoke' &&
        later.output?.isolateVerification !== true);
      if (laterMutation) continue;
      return Object.freeze({
        source: row.name,
        candidateSha256: candidateSha,
        renderArtifactHash: hashes[0],
        renderConfig: output.renderConfig,
        sceneDigest: output.sceneDigest,
        workspaceRevision: output.workspaceRevision ?? null,
        missionId: output.mission?.missionId ?? missionId ?? null
      });
    }
    if (row.name === 'chat_asset_render_evidence' && output.model?.sha256 === candidateSha &&
        output.inputEvidence === 'verified' && Array.isArray(output.suppliedViewIds) && output.suppliedViewIds.length > 0) {
      return Object.freeze({
        source: row.name,
        candidateSha256: candidateSha,
        renderArtifactHash: output.views?.[0]?.sha256 ?? output.sha256 ?? null,
        renderConfig: output.renderConfig ?? null,
        sceneDigest: output.sceneDigest ?? null,
        workspaceRevision: output.workspaceRevision ?? null,
        missionId: output.missionId ?? missionId ?? null
      });
    }
  }
  return null;
}

function verifiedBuiltArtifact(rows = []) {
  const build = [...(Array.isArray(rows) ? rows : [])].reverse().find(row =>
    row?.kind === 'tool' && row.name === 'project_build' && row.status === 'ok' &&
    row.output?.schema === 'nyaninja/project-build-result/v1' && row.output?.status === 'commands_passed');
  const digest = build?.output?.artifactManifest?.artifactDigest;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) &&
    build.output?.browserStatus === 'inspected' && build.output?.artifactStatus === 'captured' &&
    build.output?.browserEvidence?.status === 'inspected' &&
    build.output?.browserEvidence?.artifactDigest === digest;
}

function packagedApplicationDelivery(rows = []) {
  for (let index = (Array.isArray(rows) ? rows : []).length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind !== 'tool' || row.name !== 'application_invoke' || row.status !== 'ok') continue;
    const packaged = row.output?.packaged ?? row.output?.delivery;
    if (packaged?.manifestPath && packaged?.manifestSha256) return packaged;
  }
  return null;
}

// One evidence selector for scheduling, completion projection and the finish guard.
export function constructionStructuralEvidence(rows = [], goal = '', state = constructionState(rows)) {
  const sha = state.candidate?.sha256;
  if (!sha256Of(sha)) return null;
  const digest = creativeStructureDigest(goal);
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const satisfaction = row.output?.requirementSatisfaction;
    if (['application_observe', 'application_visual_observe', 'application_invoke'].includes(row.name) &&
        satisfaction?.glbSha256 === sha &&
        ['passed', 'failed', 'not_run', 'unsupported'].includes(satisfaction.status) &&
        (!digest || !satisfaction.structureDigest || satisfaction.structureDigest === digest)) return satisfaction;
    // A changed construction scene invalidates earlier scene evidence, but an
    // isolated observation of a different brief is not a construction mutation.
    if (row.name === 'application_invoke' && row.output?.isolateVerification !== true &&
        row.input?.isolateVerification !== true) return null;
  }
  return null;
}

export function constructionCompletionLevels(rows = [], { goal = '' } = {}) {
  const state = constructionState(rows);
  const satisfaction = constructionStructuralEvidence(rows, goal, state);
  const boundRender = boundRenderEvidence(rows, state);
  const rendered = Boolean(boundRender);
  return Object.freeze({
    constructionAttempted: rows.some(row => row?.kind === 'tool' &&
      ['chat_asset_compile_graph', 'chat_asset_repair_draft', 'application_invoke'].includes(row.name)),
    candidateCreated: Boolean(state.candidate),
    technicalArtifactValid: state.candidate ? (state.inspection ? 'observed' : 'not_run') : 'not_run',
    structuralRequirements: satisfaction?.status ?? (structureRequiresObservation(goal) ? 'not_run' : 'not_required'),
    requestedRender: rendered ? 'produced' : (requiresVisualReview(goal) || /\b(?:preview|render\w*|förhands\w*|rendera)\b/i.test(String(goal ?? '')) ? 'not_run' : 'not_required'),
    visualQuality: 'not_run',
    independentVerification: 'not_run',
    deliveryComplete: false,
    missionComplete: false,
    boundRender
  });
}

export function constructionFinishGuard(rows = [], {goal = '', available = false, implementationId = PREVIEW_IMPLEMENTATION_ID, environmentDigest = null, workspaceRevision = null, missionId = null} = {}) {
  const state = constructionState(rows);
  const packaged = packagedApplicationDelivery(rows);
  const requested = isModelDeliveryRequest(goal) || isCreativeRevisionRequest(goal) || requiresVisualReview(goal) ||
    /\b(?:preview|render\w*|förhands\w*|rendera)\b/i.test(String(goal ?? ''));
  if (!requested && !state.candidate && !packaged) return null;
  if (state.candidate) {
    if (isCreativeRevisionRequest(goal)) {
      const visual = rows.filter(row => row?.kind === 'tool' && row.name === 'application_visual_observe' && row.status === 'ok').at(-1);
      const revised = rows.filter(revisedStoredAsset).at(-1);
      if (!visual) return {reason:'MODEL_VISUAL_EVIDENCE_INCOMPLETE',message:'Revise the existing stored asset. Observe the current revision with application_visual_observe or chat_asset_render_preview before claiming the requested improvement.'};
      if (!revised || rows.indexOf(revised) < rows.indexOf(visual))
        return {reason:'MODEL_DELIVERY_INCOMPLETE',message:'The owner asked to improve the existing asset. Apply a targeted revision to that same asset and store the new revision. Do not replace it with a new identity unless asked.'};
    }
    if (/\b(?:inspektera|inspect|granska|analyze|analyse|analysera)\b/i.test(goal) && !state.inspection)
      return {reason:'MODEL_INSPECTION_INCOMPLETE',message:'A candidate is stored. Inspect its exact asset ID with chat_asset_inspect before concluding; prior revision evidence does not apply. Report any remaining visual or physical verification gaps.'};
    if (requiresVisualReview(goal) && !state.inspection)
      return {reason:'MODEL_INSPECTION_INCOMPLETE',message:'Inspect the exact candidate before evaluating visual quality. Structural validity alone does not establish artistic quality.'};
    const satisfaction = constructionStructuralEvidence(rows, goal, state);
    const needsStructure = structureRequiresObservation(goal) || Boolean(satisfaction);
    if (needsStructure) {
      if (!satisfaction) {
        return {reason:'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE',message:'The stored candidate still needs measured structural observation. Observe the current scene and compare those structures with the description. A stored or valid GLB is not requirement satisfaction.'};
      }
      if (satisfaction.status === 'failed') {
        return {reason:'MODEL_REQUIREMENT_UNSATISFIED',blocked:false,message:'The observed geometry does not yet match the requested parts or relations (' +
          [...(satisfaction.missing ?? []), ...(satisfaction.failedRelations ?? [])].slice(0, 6).join(', ') +
          '). Repair the existing asset. Do not treat a valid GLB as the finished brief.'};
      }
      if (satisfaction.status !== 'passed') {
        return {reason:'MODEL_STRUCTURE_EVIDENCE_INCOMPLETE',message:'Structural requirements are unchecked or unverified. Missing measurements stay not_run. A stored GLB is not mission completion.'};
      }
    }
    const renderRequested = requiresVisualReview(goal) || /\b(?:preview|render\w*|förhands\w*|rendera)\b/i.test(String(goal ?? ''));
    const boundRender = boundRenderEvidence(rows, state, { workspaceRevision, missionId });
    if (renderRequested && !suppliedVisualInputs(state) && !boundRender) {
      if (previewFailureStillApplies(rows, { candidateSha256: state.candidate.sha256, implementationId, environmentDigest })) {
        const failure = lastPreviewFailure(rows, state.candidate.sha256);
        return {
          reason: 'MODEL_PREVIEW_BLOCKED',
          blocked: true,
          message: 'Preview of the stored candidate failed under unchanged execution conditions (' +
            (failure?.reason ?? 'GLB_PREVIEW_FAILED') +
            '). Publication, visual quality and independent verification remain incomplete. Do not regenerate the model or spend another model round describing the same blocker.'
        };
      }
      return {reason:'MODEL_VISUAL_EVIDENCE_INCOMPLETE',message:'The requested visual ambition requires rendered pixels of the current candidate. Render the stored revision with chat_asset_render_preview, then verify those exact views with chat_asset_render_evidence. If unavailable or over budget, report the candidate as visually unverified. Do not claim AAA quality from geometry statistics.'};
    }
    return null;
  }
  if (packaged) {
    return {reason:'MODEL_DELIVERY_INCOMPLETE',message:'A Blender GLB is packaged at ' + packaged.manifestPath + '. Import that exact manifest with chat_asset_import_engine_manifest so Studio can inspect, rotate and play the stored asset. Packaging is not Studio delivery.'};
  }
  if (verifiedBuiltArtifact(rows)) return null;
  return {reason:'MODEL_DELIVERY_INCOMPLETE',message: available
    ? 'The owner requested an actual stored model, animation or asset, not a plan. No verified stored candidate exists in this run. Use an authorized construction tool now, correcting any returned diagnostic or changing method. If budget or capability prevents delivery, explicitly report the blocker and incomplete result. Never claim a deliverable exists without a receipt.'
    : 'Model delivery is incomplete: the construction tool is unavailable. Report the actual capability blocker; do not claim delivery.'};
}

const INTERNAL_STEERING = /(?:The owner requested an actual stored model|Use an authorized construction tool now|NOT FINISHED:|correcting any returned diagnostic or changing method|Never claim a deliverable exists without a receipt|A Blender GLB is packaged at|Import that exact manifest with chat_asset_import_engine_manifest)/i;

export function looksLikeInternalSteering(text) {
  return INTERNAL_STEERING.test(String(text ?? ''));
}

function swedishGoal(goal) {
  return /[åäö]/i.test(String(goal ?? '')) || /\b(?:bygg|skapa|och|ska|inte|modell)\b/i.test(String(goal ?? ''));
}

export function userFacingConstructionBlocker({ reason = '', goal = '', receipts = [] } = {}) {
  const lastFail = [...(Array.isArray(receipts) ? receipts : [])].reverse().find(row =>
    row?.kind === 'tool' && ['failed', 'blocked'].includes(row.status));
  const code = String(lastFail?.output?.failureCode ?? lastFail?.output?.reason ?? lastFail?.output?.error ?? reason ?? 'MODEL_DELIVERY_INCOMPLETE').slice(0, 80);
  if (swedishGoal(goal)) {
    return 'Jag kunde inte leverera en verifierad 3D-modell i den här körningen. Inget lagrat och kontrollerat modellunderlag finns ännu. Senaste blockeraren: ' +
      code + '. Konstruktionen är ofullständig. Skriv fortsätt i samma uppdrag om du vill att jag tar vid.';
  }
  return 'I could not deliver a verified 3D model in this run. No stored, inspected candidate exists yet. Last blocker: ' +
    code + '. Construction is incomplete. Ask me to continue in the same mission if you want me to resume.';
}

export function sanitizeOwnerFacingAnswer(answer, { status = '', reason = '', goal = '', receipts = [] } = {}) {
  const text = typeof answer === 'string' ? answer : '';
  if (looksLikeInternalSteering(text) || (status === 'blocked' && /^MODEL_/.test(String(reason ?? '')) && looksLikeInternalSteering(text))) {
    return userFacingConstructionBlocker({ reason, goal, receipts });
  }
  if (status === 'blocked' && /^MODEL_/.test(String(reason ?? '')) && !text.trim()) {
    return userFacingConstructionBlocker({ reason, goal, receipts });
  }
  return text;
}

function measuredDefectSamples(rows = []) {
  const samples = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.kind !== 'tool' || row.name !== 'application_invoke' || row.status !== 'ok') continue;
    if (row.output?.status && row.output.status !== 'ok') continue;
    const operations = Array.isArray(row.input?.operations) ? row.input.operations : [];
    const results = Array.isArray(row.output?.operationResults) ? row.output.operationResults : [];
    for (const item of results) {
      if (!['add_sdf_mesh', 'edit_sdf_mesh', 'analyze_topology'].includes(item?.op)) continue;
      const output = item.output ?? {};
      if (typeof output.name !== 'string' || !output.name) continue;
      const requested = operations.find(operation => operation?.args?.name === output.name);
      const sampling = Number.isFinite(output.meshingResolution) ? output.meshingResolution
        : Number.isFinite(output.resolution) ? output.resolution
          : Number.isFinite(requested?.args?.resolution) ? requested.args.resolution
            : Number.isFinite(output.vertices) ? output.vertices : null;
      const nonManifoldEdges = Number.isFinite(output.nonManifoldEdges) ? output.nonManifoldEdges : null;
      if (sampling == null || (nonManifoldEdges == null && typeof output.closed !== 'boolean')) continue;
      samples.push({
        object: output.name,
        sampling,
        vertices: Number.isFinite(output.vertices) ? output.vertices : null,
        nonManifoldEdges,
        closed: typeof output.closed === 'boolean' ? output.closed : null
      });
    }
  }
  return samples;
}

function defectPersists(sample) {
  return (Number.isFinite(sample?.nonManifoldEdges) && sample.nonManifoldEdges > 0) || sample?.closed === false;
}

function measuredFeatureSamples(rows) {
  const samples = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.kind !== 'tool' || row.name !== 'application_invoke' || row.status !== 'ok') continue;
    if (row.output?.status && row.output.status !== 'ok') continue;
    const operations = Array.isArray(row.input?.operations) ? row.input.operations : [];
    const results = Array.isArray(row.output?.operationResults) ? row.output.operationResults : [];
    for (const item of results) {
      if (!['add_sdf_mesh', 'edit_sdf_mesh', 'measure_coverage', 'measure_features'].includes(item?.op)) continue;
      const output = item.output ?? {};
      if (typeof output.name !== 'string' || !output.name) continue;
      const requested = operations.find(operation => operation?.args?.name === output.name);
      const sampling = Number.isFinite(output.meshingResolution) ? output.meshingResolution
        : Number.isFinite(output.resolution) ? output.resolution
          : Number.isFinite(requested?.args?.resolution) ? requested.args.resolution
            : Number.isFinite(output.vertices) ? output.vertices : null;
      const coveragePercent = Number.isFinite(output.coverage?.percent) ? output.coverage.percent : null;
      const lostFeatures = Array.isArray(output.featureReport?.lostFeatures) ? output.featureReport.lostFeatures : [];
      if (coveragePercent == null && !lostFeatures.length && output.featureReport?.preserved !== false) continue;
      const vertices = Number.isFinite(output.vertices) ? output.vertices : null;
      const maxVertices = Number.isFinite(output.tradeoff?.maxVertices) ? output.tradeoff.maxVertices
        : Number.isFinite(requested?.args?.maxVertices) ? requested.args.maxVertices : null;
      samples.push({
        object: output.name,
        sampling,
        vertices,
        maxVertices,
        peakMemoryBytes: Number.isFinite(output.peakMemoryBytes) ? output.peakMemoryBytes
          : Number.isFinite(output.tradeoff?.peakMemoryBytes) ? output.tradeoff.peakMemoryBytes : null,
        coveragePercent,
        lostFeatures,
        thinWall: output.featureReport?.thinWalls?.lost === true || Number.isFinite(output.featureReport?.thinWalls?.fieldMinThickness),
        cavity: output.featureReport?.cavities?.lostCavity === true || (output.featureReport?.cavities?.enclosedCavitySamples ?? 0) > 0,
        preserved: output.featureReport?.preserved !== false && lostFeatures.length === 0 && !(coveragePercent != null && coveragePercent < 95)
      });
    }
  }
  return samples;
}

function featureLossPersists(sample) {
  return sample?.preserved === false || (Number.isFinite(sample?.coveragePercent) && sample.coveragePercent < 95) ||
    (Array.isArray(sample?.lostFeatures) && sample.lostFeatures.length > 0);
}

function scoreFeatureActions(sample, persisted) {
  const lost = sample?.lostFeatures ?? [];
  const remaining = Number.isFinite(sample?.maxVertices) && Number.isFinite(sample?.vertices)
    ? Math.max(0, sample.maxVertices - sample.vertices) : null;
  const tightBudget = remaining != null && remaining < 128;
  const coverageMiss = Number.isFinite(sample?.coveragePercent) && sample.coveragePercent < 95;
  const structural = lost.includes('lost_cavity') || lost.includes('volume_mismatch') || lost.includes('lost_thin_wall') || coverageMiss;
  const sampling = lost.includes('lost_sharp_edges') || lost.includes('small_details_below_sampling');
  const candidates = [
    {
      action: 'observe_more',
      expectedGain: sampling || coverageMiss ? 1 : 0.5,
      cost: 1,
      regressionRisk: 0,
      uncertainty: sample?.coveragePercent == null || !lost.length ? 0.8 : 0.2
    },
    {
      action: 'local_refine_or_change_params',
      expectedGain: sampling && !tightBudget ? 3 : 1,
      cost: tightBudget ? 4 : 2,
      regressionRisk: 0.4,
      uncertainty: 0.3
    },
    {
      action: 'change_params_or_resolve_missing_prerequisite',
      expectedGain: structural ? 3 : 1.5,
      cost: 3,
      regressionRisk: 0.6,
      uncertainty: 0.4
    },
    {
      action: 'change_method_or_resolve_missing_prerequisite',
      expectedGain: persisted ? 4 : 1,
      cost: 4,
      regressionRisk: 0.8,
      uncertainty: 0.5
    }
  ].map(item => Object.freeze({
    ...item,
    score: Number((item.expectedGain - item.cost * 0.4 - item.regressionRisk - item.uncertainty).toFixed(3))
  })).sort((left, right) => right.score - left.score || left.action.localeCompare(right.action));
  return Object.freeze(candidates);
}

function nextFeatureAction(sample, persisted) {
  return scoreFeatureActions(sample, persisted)[0]?.action ?? 'local_refine_or_change_params';
}

/** Detect missed coverage or lost source features. Does not name a replacement method. */
function reusedConstructionMethod(sample, methods, environmentDigest) {
  const situation = situationFromMeasurement(sample);
  for (const record of Array.isArray(methods) ? methods : []) {
    const decision = assessConstructionMethodReuse(record, { situation, environmentDigest });
    if (decision.reusable) return decision;
  }
  return null;
}

export function measuredFeatureLoss(rows = [], { constructionMethods = [], environmentDigest = null } = {}) {
  const byObject = new Map();
  for (const sample of measuredFeatureSamples(rows)) {
    const list = byObject.get(sample.object) ?? [];
    list.push(sample);
    byObject.set(sample.object, list);
  }
  for (const [object, samples] of byObject) {
    const latest = samples.at(-1);
    if (!featureLossPersists(latest)) continue;
    const distinct = [];
    for (const sample of samples) {
      if (sample.sampling == null) continue;
      if (!distinct.some(item => item.sampling === sample.sampling)) distinct.push(sample);
      else distinct[distinct.findIndex(item => item.sampling === sample.sampling)] = sample;
    }
    const persisted = distinct.length >= 2 && featureLossPersists(distinct.at(-2)) && featureLossPersists(distinct.at(-1));
    const coverageMiss = Number.isFinite(latest.coveragePercent) && latest.coveragePercent < 95;
    const reused = reusedConstructionMethod(latest, constructionMethods, environmentDigest);
    return Object.freeze({
      reason: persisted
        ? (coverageMiss ? 'COVERAGE_MISS_PERSISTS_ACROSS_SAMPLING' : 'FEATURE_LOSS_PERSISTS_ACROSS_SAMPLING')
        : (coverageMiss && !(latest.lostFeatures ?? []).length ? 'COVERAGE_MISS_MEASURED' : 'FEATURE_LOSS_MEASURED'),
      object,
      nextAction: reused?.nextAction ?? nextFeatureAction(latest, persisted),
      reusedMethod: reused ? Object.freeze({
        identity: reused.identity,
        technique: reused.technique,
        verifiedCases: reused.verifiedCases,
        grantsPermission: false
      }) : null,
      candidates: scoreFeatureActions(latest, persisted),
      measurements: Object.freeze({
        sampling: latest.sampling,
        vertices: latest.vertices,
        maxVertices: latest.maxVertices,
        peakMemoryBytes: latest.peakMemoryBytes,
        coveragePercent: latest.coveragePercent,
        lostFeatures: Object.freeze([...(latest.lostFeatures ?? [])])
      }),
      guidance: persisted
        ? 'The measured coverage miss or lost feature remained after a sampling change. A different geometric method is required. This is not visual quality.'
        : 'The mesh is missing source coverage or intended features. Local refinement or a parameter change is required before treating the surface as complete. This is not visual quality.'
    });
  }
  return null;
}

/** Detect a measured geometric defect that survived a sampling change. Does not name a replacement method. */
export function persistentGeometricDefect(rows = []) {
  const byObject = new Map();
  for (const sample of measuredDefectSamples(rows)) {
    const list = byObject.get(sample.object) ?? [];
    list.push(sample);
    byObject.set(sample.object, list);
  }
  for (const [object, samples] of byObject) {
    const distinct = [];
    for (const sample of samples) {
      if (!distinct.some(item => item.sampling === sample.sampling)) distinct.push(sample);
      else distinct[distinct.findIndex(item => item.sampling === sample.sampling)] = sample;
    }
    if (distinct.length < 2) continue;
    const previous = distinct.at(-2);
    const latest = distinct.at(-1);
    if (defectPersists(previous) && defectPersists(latest)) {
      return Object.freeze({
        reason: 'DEFECT_PERSISTS_ACROSS_SAMPLING',
        object,
        measurements: Object.freeze([previous, latest].map(item => Object.freeze({
          sampling: item.sampling,
          vertices: item.vertices,
          nonManifoldEdges: item.nonManifoldEdges,
          closed: item.closed
        }))),
        guidance: 'The measured defect remained after a sampling change. A different geometric method is required. This is not visual quality.'
      });
    }
  }
  return null;
}

/** Bounded feedback for the existing Operator loop, not a second planner. */
function recordedConstructionTarget(target) {
  if (!target || typeof target.assetId !== 'string' || !target.assetId ||
      typeof target.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(target.sha256) ||
      typeof target.status !== 'string' || !target.status) return null;
  return Object.freeze({
    assetId: target.assetId,
    sha256: target.sha256,
    gameObjectId: typeof target.gameObjectId === 'string' ? target.gameObjectId : null,
    status: target.status,
    artifactDigest: typeof target.artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(target.artifactDigest)
      ? target.artifactDigest : null
  });
}

function evidenceBoundNextStep(rows, goal, availableTools, { candidate = false } = {}) {
  const outcomes = constructionOutcomesForFeedback({
    physical: structureRequiresObservation(goal) || isModelDeliveryRequest(goal),
    visual: requiresVisualReview(goal) || /\b(?:preview|render\w*|förhands\w*|rendera)\b/i.test(String(goal ?? '')),
    revision: isCreativeRevisionRequest(goal),
    candidate
  });
  if (!outcomes.length) return null;
  return nextEvidenceBoundApplicationStep(projectConstructionEvidenceReceipts(rows), {
    outcomes,
    capabilities: constructionCapabilitiesForFeedback(availableTools)
  });
}

function evidenceBoundConstructionHints(rows, goal, availableTools, { candidate = false, revision = false } = {}) {
  const next = evidenceBoundNextStep(rows, goal, availableTools, { candidate });
  const fallback = revision
    ? ['application_visual_observe', 'application_invoke', 'chat_asset_import_engine_manifest', 'chat_asset_inspect']
    : ['application_discover', 'application_invoke', 'application_observe', 'application_visual_observe', 'chat_asset_import_engine_manifest', 'chat_asset_strategy_review'];
  return next?.tool ? [next.tool, ...fallback.filter(name => name !== next.tool)] : fallback;
}

export function constructionFeedback(rows = [], goal = '', availableTools = [], { remainingUsd = null, constructionMethods = [], environmentDigest = null, constructionTarget = null } = {}) {
  const target = recordedConstructionTarget(constructionTarget);
  if (!isModelDeliveryRequest(goal) && !isCreativeRevisionRequest(goal) && !target) return null;
  const state = constructionState(rows);
  const constrained = Number.isFinite(remainingUsd) && remainingUsd <= 1;
  const candidate = state.candidate;
  const lastAttempt = rows.filter(r => r?.kind === 'tool' && (deliveryTools.has(r.name) || r.name === 'application_invoke')).at(-1);
  const invokeFailed = row => row?.name === 'application_invoke' &&
    (['failed', 'blocked'].includes(row.status) || ['failed', 'blocked', 'rolled_back'].includes(row.output?.status));
  const blenderInvokeFailed = invokeFailed(lastAttempt);
  const deliveryFailed = lastAttempt && deliveryTools.has(lastAttempt.name) && lastAttempt.output?.status !== 'candidate_stored';
  const failure = blenderInvokeFailed || deliveryFailed
    ? {tool:lastAttempt.name, reason:String(lastAttempt.output?.failureCode ?? lastAttempt.output?.reason ?? lastAttempt.status ?? 'unknown').slice(0,160),
       diagnostic:String(lastAttempt.output?.diagnostic ?? lastAttempt.output?.error ?? '').slice(-500),
       ...(lastAttempt.output?.failedOperation?.op ? {operation:lastAttempt.output.failedOperation.op} : {})} : null;
  const available = new Set(availableTools);
  const revisions = new Map();
  for (const row of rows) {
    const asset = row.output?.chatAsset;
    if (row.kind === 'tool' && row.status === 'ok' && deliveryTools.has(row.name) &&
        row.output.status === 'candidate_stored' && asset?.assetId && /^[a-f0-9]{64}$/.test(asset.sha256 ?? ''))
      revisions.set(asset.assetId, asset.sha256);
  }
  const measured = rows.filter(row => row.kind === 'tool' && row.status === 'ok' &&
    row.name === 'chat_asset_measure_revisions' && row.output?.measurementVerification === 'direct_byte_observation' &&
    row.output.measurements?.some(m => m.assetId === candidate?.assetId && m.sha256 === candidate?.sha256)).at(-1);
  const schedule = rows.filter(row => row.kind === 'tool' && row.status === 'ok' &&
    row.name === 'chat_asset_evolution_schedule' && row.output?.status === 'passed').at(-1);
  const evolution = {revisionCount:revisions.size, measuredCurrent:Boolean(measured),
    scheduled:Math.min(24,schedule?.output?.selected?.length ?? 0),
    estimatedSpendMicros:schedule?.output?.estimatedSpendMicros ?? null,
    executionAuthorized:false};
  const attempts = rows.filter(r => r?.kind === 'tool' && (deliveryTools.has(r.name) || r.name === 'application_invoke')).slice(-3);
  const repeatedFailure = Boolean(failure && attempts.length >= 2 &&
    attempts.slice(-2).every(r => r.name === failure.tool &&
      (r.name === 'application_invoke' ? invokeFailed(r) : r.output?.status !== 'candidate_stored') &&
      String(r.output?.failureCode ?? r.output?.reason ?? r.status ?? 'unknown').slice(0,160) === failure.reason));
  const hasSuppliedViews = suppliedVisualInputs(state);
  const prerequisiteHints = productPrerequisiteToolHints(rows, availableTools, {
    physicalProof: structureRequiresObservation(goal)
  });
  const preferred = failure
    ? failure.tool === 'application_invoke'
      ? ['application_discover','application_invoke','application_observe','application_visual_observe','chat_asset_import_engine_manifest']
      : repeatedFailure ? ['chat_asset_strategy_review','engine_runtime_probe','chat_asset_repair_draft']
      : failure.reason === 'ASSET_GRAPH_INVALID' || /ASSET_GRAPH_INVALID/.test(failure.diagnostic)
        ? ['chat_asset_repair_draft',failure.tool,'chat_asset_compile_graph']
        : failure.reason === 'CHAT_ASSET_BASELINE_NOT_FOUND' ? ['chat_asset_compile_graph']
        : ['chat_asset_read_graph',failure.tool,'chat_asset_strategy_review']
    : !candidate && packagedApplicationDelivery(rows) ? ['chat_asset_import_engine_manifest','application_visual_observe']
    : !candidate ? (structureRequiresObservation(goal) && available.has('application_invoke')
        ? evidenceBoundConstructionHints(rows, goal, availableTools, { candidate: false })
        : ['application_discover','application_invoke','chat_asset_strategy_review','chat_asset_compile_graph','engine_runtime_probe'])
    : isCreativeRevisionRequest(goal) ? evidenceBoundConstructionHints(rows, goal, availableTools, { candidate: true, revision: true })
    : !state.inspection ? ['chat_asset_inspect','application_visual_observe']
    : !hasSuppliedViews && (state.publishedRaster || state.render?.inputEvidence === 'verified')
      ? ['chat_asset_render_evidence']
    : !hasSuppliedViews && (requiresVisualReview(goal) || /\b(?:preview|render\w*|förhands\w*)\b/i.test(goal))
      ? prerequisiteHints
    : constrained ? ['chat_asset_inspect']
    : [...((candidate.parentId || revisions.size > 1) ? (measured ? ['chat_asset_design_frontier','chat_asset_experiment_delta','chat_asset_evolution_schedule'] : ['chat_asset_measure_revisions']) : []), 'chat_asset_revision_brief'];
  const methodEscalation = persistentGeometricDefect(rows) ?? measuredFeatureLoss(rows, { constructionMethods, environmentDigest });
  const laboratory = !candidate && !constrained && (repeatedFailure || methodEscalation || structureRequiresObservation(goal))
    ? ['algorithm_method_reuse', 'algorithm_evaluate'] : [];
  const hints = [...(methodEscalation ? ['application_discover', 'application_invoke'] : []), ...preferred, ...laboratory];
  const targetHints = target && available.has('chat_asset_revision_brief')
    ? ['chat_asset_revision_brief', ...hints] : hints;
  const evidenceBoundNext = evidenceBoundNextStep(rows, goal, availableTools, { candidate: Boolean(candidate) });
  return {schema:'nyaninja/construction-feedback/v1',
    toolHints:targetHints.filter((name,index) => available.has(name) && targetHints.indexOf(name) === index),
    evidenceBoundNext,
    ...(target ? {
      constructionTarget: target,
      observations: [
        'Playtest recorded ' + target.status + ' for asset ' + target.assetId +
        ' sha256 ' + target.sha256 +
        (target.gameObjectId ? ' on ' + target.gameObjectId : '') +
        (target.artifactDigest ? ' artifact ' + target.artifactDigest : '') + '.'
      ]
    } : {}),
    repeatedFailure,
    methodEscalation,
    evolution,
    selectionPolicy:'Hints are advisory only. The model chooses the next authorized tool from owner requirements, actual inputs, tool contracts and budget. Do not repeat an unchanged failed call.',
    candidate:candidate ? {assetId:candidate.assetId,sha256:candidate.sha256,parentId:candidate.parentId ?? null} : null,
    inspection:state.inspection ? 'observed' : 'not_run',
    renderInputs:state.render ? 'verified' : 'not_run',
    visualReviewRequired:requiresVisualReview(goal),
    visualReviewGuidance:requiresVisualReview(goal) ? 'Assess silhouette, proportion, coherent forms, surface detail, materials and presentation against the owner brief using current rendered views. Identify localized defects and compare revisions under comparable viewing conditions. Supplied pixels do not establish rendering provenance or AAA quality.' : null,
    visualInputs:hasSuppliedViews ? 'supplied' : 'not_supplied',
    publishedRaster:state.publishedRaster || state.render?.inputEvidence === 'verified' ? 'published' : 'not_published',
    visualQuality:state.visualQuality,physicalValidity:state.physicalValidity,
    lastFailure:failure,
    next:failure ? (repeatedFailure ? 'change_method_or_resolve_missing_prerequisite' : 'resolve_diagnostic_or_change_method') : methodEscalation ? (methodEscalation.nextAction ?? 'change_method_or_resolve_missing_prerequisite') : !candidate ? 'construct_candidate' :
      !state.inspection ? 'inspect_current_revision' : !hasSuppliedViews && !(state.publishedRaster || state.render?.inputEvidence === 'verified') ? 'produce_current_revision_raster' :
      requiresVisualReview(goal) && !hasSuppliedViews ? 'obtain_current_revision_visual_inputs' : 'evaluate_remaining_owner_requirements'};
}
