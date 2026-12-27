import { MISSION_ACTIVITY_DETAIL_KEYS } from '../core/mission-state.mjs';
import { redactSensitiveText } from '../core/secret-redaction.mjs';

const CHAT_AGENT_ACTIVITY_TYPES = new Set([
  'agent.step_started', 'agent.model_started', 'agent.model_progress', 'agent.model_output_progress', 'agent.model_completed', 'agent.model_retry',
  'agent.model_failed', 'agent.answer_repair_started', 'agent.answer_repair_completed',
  'agent.answer_repair_unavailable', 'agent.answer_ready', 'agent.tool_started',
  'agent.tool_blocked', 'agent.tool_reused', 'agent.tool_completed', 'agent.tool_failed',
  'agent.cancelled', 'agent.run_budget_exhausted',
  'workspace.snapshot_started', 'workspace.snapshot_ready', 'workspace.snapshot_unknown',
  'workspace.sync_started', 'workspace.sync_completed', 'workspace.write_started',
  'workspace.asset_generation_started', 'workspace.asset_generation_completed', 'workspace.asset_generation_failed',
  'workspace.asset_edit_started', 'workspace.asset_edit_completed', 'workspace.asset_edit_failed',
  'workspace.asset_deleted',
  'workspace.asset_set_started', 'workspace.asset_set_item_started', 'workspace.asset_set_item_completed', 'workspace.asset_set_item_reused', 'workspace.asset_set_item_failed', 'workspace.asset_set_item_skipped', 'workspace.asset_set_completed',
  'workspace.asset_budget_reservation_started', 'workspace.asset_budget_updated',
  'workspace.art_bible_created', 'workspace.art_bible_reused', 'workspace.art_bible_restyled', 'workspace.art_bible_anchor_set',
  'slot.math_started', 'slot.math_completed', 'game.saved',
  'workspace.write_completed', 'workspace.append_started', 'workspace.restore_started',
  'execution.terminal_started', 'execution.terminal_output', 'execution.terminal_completed',
  'execution.computer_observe_started', 'execution.computer_observe_completed',
  'execution.browser_started', 'execution.browser_completed', 'browser.handoff',
  'build.plan_ready', 'build.command_started', 'build.command_completed', 'build.plan_started', 'build.genre_gate_blocked', 'build.genre_gate_passed',
  'build.plan_completed', 'build.artifact_capture_started', 'build.artifact_capture_completed',
  'build.artifact_preview_completed', 'build.project_build_completed',
  'build.browser_started', 'build.browser_completed', 'build.project_asset_audit_completed',
  'gameplay.probe_started', 'gameplay.probe_completed', 'gameplay.exploration_started', 'gameplay.exploration_completed', 'gameplay.playtest_started', 'gameplay.playtest_completed', 'gameplay.quality_decision_recorded', 'gameplay.requirements_contract_registered', 'project.requirements_contract_registered',
  'repair.context_ready', 'repair.action_decided', 'repair.agent_started', 'repair.agent_completed', 'repair.agent_failed', 'repair.agent_skipped',
  'repair.snapshot_started', 'repair.snapshot_ready',
  'repair.attempt_started', 'repair.attempt_failed', 'repair.progress_classified', 'repair.retry_scheduled',
  'repair.retry_stopped', 'repair.attempt_completed', 'repair.candidate_started', 'repair.candidate_rejected',
  'repair.candidate_skipped', 'repair.candidate_finished', 'repair.candidate_selected',
  'repair.model_started', 'repair.model_completed', 'repair.diagnostic_started', 'repair.diagnostic_completed',
  'repair.baseline_diagnostic_started', 'repair.baseline_diagnostic_completed',
  'repair.evaluation_started', 'repair.evaluation_completed', 'repair.evidence_hypotheses_ready',
  'repair.fresh_holdout_completed', 'repair.selection_completed', 'repair.capsule_started',
  'repair.completed', 'repair.cancelled', 'repair.loop_completed',
  'project.memory_loaded', 'project.memory_unavailable', 'project.memory_updated'
]);

function safeChatActivityText(value, maxLength = 180) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

const OWNER_TERMINAL_TEXT_LIMITS = Object.freeze({ command: 2000, stdout: 8000, stderr: 4000 });

function boundOwnerTerminalText(value, key) {
  if (typeof value !== 'string' || !value) return null;
  const limit = OWNER_TERMINAL_TEXT_LIMITS[key] ?? 120;
  const text = redactSensitiveText(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (!text) return null;
  return text.length > limit ? text.slice(-limit) : text;
}

function attachOwnerTerminalDetails(details, event) {
  for (const key of ['command', 'stdout', 'stderr']) {
    const text = boundOwnerTerminalText(event?.[key], key);
    if (text) details[key] = text;
  }
}

export function projectChatAgentActivityFromEvent(event, {
  assetFailureText = {},
  isUserProjectWorkspacePath = () => false,
  swedishToolLabel = name => name,
  explorationStatusLabel = () => null,
  playtestStatusLabel = () => null,
  toolOutcomeTone = () => 'warning'
} = {}) {
  const type = event?.type;
  if (!CHAT_AGENT_ACTIVITY_TYPES.has(type)) return null;
  const safeToolNames = (Array.isArray(event.toolNames) ? event.toolNames : [])
    .map(value => safeChatActivityText(value, 80))
    .filter(value => value && /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(value))
    .slice(0, 4);
  const requestedToolName = safeChatActivityText(event.name ?? event.toolName, 80);
  const toolName = requestedToolName && /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(requestedToolName)
    ? requestedToolName : safeToolNames[0] ?? null;
  const stageCandidate = safeChatActivityText(event.stage, 48);
  const stage = stageCandidate && /^[A-Za-z][A-Za-z0-9_.:-]{0,47}$/.test(stageCandidate)
    ? stageCandidate : null;
  const details = {};
  const numericFields = ['step', 'attempt', 'maxAttempts', 'maxRetries', 'nextAttempt', 'index', 'total', 'hypothesisCount', 'fileCount', 'revision',
    'exitCode', 'sourceMutationCount', 'errorCount', 'canvasCount', 'missionCount', 'messageCount', 'elapsedMs', 'stepCount', 'actionsExecuted', 'inputsExecuted', 'observedChanges', 'generationNumber', 'generationLimit', 'frameIndex', 'missingReferenceCount', 'passedMechanics', 'failedMechanics', 'notRunMechanics', 'candidateCount'];
  for (const key of ['budgetUsd', 'spentUsd', 'reservedUsd', 'remainingUsd', 'costUsd', 'budgetReservationUsd']) {
    if (typeof event[key] === 'number' && Number.isFinite(event[key]) && event[key] >= 0) details[key] = Math.round(event[key] * 1e6) / 1e6;
  }
  if (event.costSource === 'provider' || event.costSource === 'conservative_estimate') details.costSource = event.costSource;
  for (const key of numericFields) if (Number.isSafeInteger(event[key])) details[key] = event[key];
  if (toolName) details.toolName = toolName;
  if (safeToolNames.length) details.toolNames = safeToolNames;
  const subject = safeChatActivityText(event.subject, 120);
  if (subject) details.subject = subject;
  if (typeof event.path === 'string' && isUserProjectWorkspacePath(event.path)) details.path = event.path.slice(0, 240);
  for (const key of ['assetId','gameObjectId','animationState','sequenceId']) {
    const value = safeChatActivityText(event[key], 64);
    if (value) details[key] = value;
  }
  const provider = safeChatActivityText(event.provider, 48);
  const model = safeChatActivityText(event.model, 80);
  const status = safeChatActivityText(event.status, 64);
  const reason = typeof event.reason === 'string' && /^[A-Z0-9_.:-]{1,100}$/.test(event.reason)
    ? event.reason : null;
  if (provider) details.provider = provider;
  if (model) details.model = model;
  if (status) details.status = status;
  if (stage) details.stage = stage;
  if (reason) details.reason = reason;
  for (const key of ['action','reviewStatus','selectedCandidateId']) {
    const value = safeChatActivityText(event[key], 48);
    if (value) details[key] = value;
  }
  if (typeof event.backfillComplete === 'boolean') details.memoryBackfillComplete = event.backfillComplete;
  if (typeof event.visualFrameChanged === 'boolean') details.visualFrameChanged = event.visualFrameChanged;
  if (typeof event.verification === 'string') details.verification = safeChatActivityText(event.verification, 48);
  if (typeof event.hypothesisId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(event.hypothesisId)) details.hypothesisId = event.hypothesisId;
  if (typeof event.kind === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(event.kind)) details.diagnosticKind = event.kind;
  if (['supports_hypothesis', 'refutes_hypothesis', 'inconclusive'].includes(event.outcome)) details.outcome = event.outcome;
  if (typeof event.evidenceSha256 === 'string' && /^[a-f0-9]{64}$/.test(event.evidenceSha256)) details.evidenceSha256 = event.evidenceSha256;
  if (typeof event.experimentSha256 === 'string' && /^[a-f0-9]{64}$/.test(event.experimentSha256)) details.experimentSha256 = event.experimentSha256;
  if (typeof event.targetDigest === 'string' && /^[a-f0-9]{64}$/.test(event.targetDigest)) details.targetDigest = event.targetDigest;
  if (typeof event.evaluatorSha256 === 'string' && /^[a-f0-9]{64}$/.test(event.evaluatorSha256)) details.evaluatorSha256 = event.evaluatorSha256;
  if (typeof event.evidenceGraphFingerprint === 'string' && /^[a-f0-9]{64}$/.test(event.evidenceGraphFingerprint)) details.evidenceGraphFingerprint = event.evidenceGraphFingerprint;
  if (typeof event.rootCause === 'string') details.rootCause = safeChatActivityText(event.rootCause, 120);
  if (['RESOLVED', 'SHIFTED', 'PROGRESSED', 'STAGNATED', 'REGRESSED', 'unknown'].includes(event.transition)) details.transition = event.transition;
  if (typeof event.progressed === 'boolean') details.progressed = event.progressed;
  if (typeof event.repeated === 'boolean') details.repeated = event.repeated;
  if (Array.isArray(event.mechanicResults)) {
    details.mechanicResults = event.mechanicResults
      .filter(item => item && ['movement','combat','collision','progression','score','restart'].includes(item.mechanic) &&
        ['passed','failed','not_run'].includes(item.status))
      .slice(0, 6)
      .map(item => ({ mechanic: item.mechanic, status: item.status,
        reason: typeof item.reason === 'string' && /^[A-Z0-9_.:-]{1,100}$/.test(item.reason) ? item.reason : null }));
  }
  if (type === 'build.project_asset_audit_completed') {
    details.assetAudit = {
      status: ['verified','failed','inconclusive','not_run','not_applicable'].includes(event.status) ? event.status : 'not_run',
      checked: Number.isSafeInteger(event.checked) ? Math.max(0, event.checked) : 0,
      verified: Number.isSafeInteger(event.verified) ? Math.max(0, event.verified) : 0,
      failed: Number.isSafeInteger(event.failed) ? Math.max(0, event.failed) : 0,
      omittedCount: Number.isSafeInteger(event.omittedCount) ? Math.max(0, event.omittedCount) : 0,
      missingReferenceCount: Number.isSafeInteger(event.missingReferenceCount) ? Math.max(0, event.missingReferenceCount) : 0,
      unboundCount: Number.isSafeInteger(event.auditSummary?.unboundCount) ? Math.max(0, event.auditSummary.unboundCount) : 0,
      gameObjectNotFoundCount: Number.isSafeInteger(event.auditSummary?.gameObjectNotFoundCount) ? Math.max(0, event.auditSummary.gameObjectNotFoundCount) : 0,
      unreferencedCount: Number.isSafeInteger(event.auditSummary?.unreferencedCount) ? Math.max(0, event.auditSummary.unreferencedCount) : 0,
      invalidAnimationBindingCount: Number.isSafeInteger(event.auditSummary?.invalidAnimationBindingCount) ? Math.max(0, event.auditSummary.invalidAnimationBindingCount) : 0,
      missingFromBuildCount: Number.isSafeInteger(event.auditSummary?.missingFromBuildCount) ? Math.max(0, event.auditSummary.missingFromBuildCount) : 0,
      browserLoadFailureCount: Number.isSafeInteger(event.auditSummary?.browserLoadFailureCount) ? Math.max(0, event.auditSummary.browserLoadFailureCount) : 0,
      animationNotObservedCount: Number.isSafeInteger(event.auditSummary?.animationNotObservedCount) ? Math.max(0, event.auditSummary.animationNotObservedCount) : 0,
      animationProvenanceMismatchCount: Number.isSafeInteger(event.auditSummary?.animationProvenanceMismatchCount) ? Math.max(0, event.auditSummary.animationProvenanceMismatchCount) : 0
    };
  }
  if (typeof event.exitCode === 'number' && Number.isSafeInteger(event.exitCode)) {
    if (typeof event.stdout === 'string') details.stdoutBytes = event.stdout.length;
    if (typeof event.stderr === 'string') details.stderrBytes = event.stderr.length;
    if (event.outputTruncated === true) details.outputTruncated = true;
  }
  if (type === 'execution.terminal_output' || type === 'execution.terminal_completed') {
    attachOwnerTerminalDetails(details, event);
  }
  if (typeof event.artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(event.artifactDigest)) {
    details.artifactDigest = event.artifactDigest;
  }
  if (typeof event.browserStatus === 'string') details.browserStatus = safeChatActivityText(event.browserStatus, 48);
  if (['gameplay.requirements_contract_registered', 'project.requirements_contract_registered'].includes(type) && Array.isArray(event.objectives)) {
    details.requirementContract = {
      schema: type === 'project.requirements_contract_registered' ? 'nyaninja/requirement-contract/v1' : 'nyaninja/game-requirement-contract/v1',
      intent: typeof event.intent === 'string' ? event.intent.slice(0, 12000) : '',
      digest: typeof event.contractDigest === 'string' && /^[a-f0-9]{64}$/.test(event.contractDigest) ? event.contractDigest : null,
      sourceDigest: typeof event.sourceDigest === 'string' && /^[a-f0-9]{64}$/.test(event.sourceDigest) ? event.sourceDigest : null,
      objectives: event.objectives.slice(0, 24).filter(row => row && typeof row === 'object' &&
        typeof row.id === 'string' && typeof row.sourceText === 'string' &&
        typeof row.outcome === 'string' && typeof row.importance === 'number')
        .map(row => ({ id: row.id.slice(0, 64), sourceText: row.sourceText.slice(0, 500),
          outcome: row.outcome.slice(0, 600), importance: row.importance })),
      ...(event.requirementContract?.gameDesign && typeof event.requirementContract.gameDesign === 'object'
        ? { gameDesign: {
            genre: event.requirementContract.gameDesign.genre,
            genreEvidence: event.requirementContract.gameDesign.genreEvidence ?? null,
            certainty: ['explicit','inferred','open'].includes(event.requirementContract.gameDesign.certainty)
              ? event.requirementContract.gameDesign.certainty : 'inferred',
            coreLoop: event.requirementContract.gameDesign.coreLoop,
            coreLoopEvidence: event.requirementContract.gameDesign.coreLoopEvidence,
            visualDirection: event.requirementContract.gameDesign.visualDirection ?? null,
            constraints: Array.isArray(event.requirementContract.gameDesign.constraints)
              ? event.requirementContract.gameDesign.constraints.slice(0, 12) : [],
            forbiddenPatterns: Array.isArray(event.requirementContract.gameDesign.forbiddenPatterns)
              ? event.requirementContract.gameDesign.forbiddenPatterns.slice(0, 12) : [],
            readiness: ['ready','needs_clarification'].includes(event.requirementContract.gameDesign.readiness)
              ? event.requirementContract.gameDesign.readiness : 'needs_clarification',
            blockingQuestion: event.requirementContract.gameDesign.blockingQuestion == null
              ? null : safeChatActivityText(event.requirementContract.gameDesign.blockingQuestion, 300)
          } } : {})
    };
  }
  if (type === 'gameplay.quality_decision_recorded' && event.qualityDecision?.schema === 'nyaninja/game-quality-decision/v1') {
    const decision = event.qualityDecision;
    details.gameQualityDecision = {
      schema: decision.schema,
      status: decision.status,
      selected: decision.selected ? {
        id: decision.selected.id, objectiveId: decision.selected.objectiveId,
        type: decision.selected.type, tool: decision.selected.tool,
        relativePriority: decision.selected.relativePriority,
        evidenceRefs: Array.isArray(decision.selected.evidenceRefs) ? decision.selected.evidenceRefs.slice(0, 4) : []
      } : null,
      missingEvidence: Array.isArray(decision.missingEvidence) ? decision.missingEvidence.slice(0, 32) : [],
      objectiveStates: Array.isArray(decision.objectiveStates) ? decision.objectiveStates.slice(0, 32).map(row => ({
        id: row.id, status: row.status, importance: row.importance,
        evidenceCount: row.evidenceCount,
        evidenceRefs: Array.isArray(row.evidenceRefs) ? row.evidenceRefs.slice(0, 1) : []
      })) : [],
      rankedActions: Array.isArray(decision.rankedActions) ? decision.rankedActions.slice(0, 8).map(row => ({
        id: row.id, objectiveId: row.objectiveId, type: row.type, tool: row.tool,
        relativePriority: row.relativePriority, blocked: row.blocked
      })) : []
    };
  }

  let label = 'Agentaktivitet';
  let tone = 'working';
  switch (type) {
    case 'agent.step_started': label = 'Nästa steg'; break;
    case 'agent.model_started': label = 'Tänker igenom nästa steg'; break;
    case 'agent.model_progress': label = event.phase === 'reasoning' ? 'Analyserar och väger information' : event.phase === 'web_search' ? 'Söker och bearbetar webbkällor' : 'Bearbetar nästa steg'; break;
    case 'agent.model_output_progress': label = 'Skriver'; break;
    case 'agent.model_completed':
      label = safeToolNames.length
        ? 'Nästa steg: ' + [...new Set(safeToolNames.map(swedishToolLabel))].join(' · ')
        : 'Modellsvar mottaget · kontrollerar resultatet';
      break;
    case 'agent.model_retry': label = 'Modellanslutningen tillfälligt avbruten · försöker igen'; tone = 'warning'; break;
    case 'agent.model_failed': label = 'Modellanropet misslyckades'; tone = 'error'; break;
    case 'agent.answer_repair_started': label = 'Kontrollerar svaret mot utförda åtgärder'; tone = 'warning'; break;
    case 'agent.answer_repair_completed': label = 'Svarskontrollen är klar'; tone = 'success'; break;
    case 'agent.answer_repair_unavailable': label = 'Svarskontrollen kunde inte slutföras'; tone = 'warning'; break;
    case 'agent.answer_ready': label = 'Agenten har ett svar att lämna'; tone = 'success'; break;
    case 'agent.tool_started': label = swedishToolLabel(toolName); break;
    case 'agent.tool_blocked': label = 'Verktyget stoppades' + (toolName ? ': ' + toolName : ''); tone = 'warning'; break;
    case 'agent.tool_reused': label = 'Återanvänder ett resultat från tidigare i körningen'; tone = 'success'; break;
    case 'agent.tool_completed': {
      const outcome = event.output ? toolOutcomeTone(event.output) : 'success';
      tone = outcome === 'error' ? 'error' : outcome === 'warning' ? 'warning' : 'success';
      label = swedishToolLabel(toolName) + (tone === 'success' ? ' · klart' : tone === 'error' ? ' · misslyckades' : ' · gav inte avsett resultat');
      break;
    }
    case 'agent.tool_failed': label = 'Verktyget misslyckades' + (toolName ? ': ' + toolName : ''); tone = 'error'; break;
    case 'agent.cancelled': label = 'Agentkörningen avbröts'; tone = 'warning'; break;
    case 'agent.run_budget_exhausted': label = 'Körningens tidsbudget tog slut'; tone = 'warning'; break;
    case 'workspace.snapshot_started': label = 'Läser projektets filer'; break;
    case 'workspace.snapshot_ready': label = 'Projektets arbetsyta är inläst'; tone = 'success'; break;
    case 'workspace.snapshot_unknown': label = 'Kunde inte läsa projektets senaste version'; tone = 'warning'; break;
    case 'workspace.sync_started': label = 'Synkar tillåtna ändringar till projektet'; break;
    case 'workspace.sync_completed': label = 'Ändringar synkade till projektet'; tone = 'success'; break;
    case 'workspace.write_started': label = 'Skriver projektfil'; break;
    case 'workspace.write_completed': label = 'Projektfil sparad'; tone = 'success'; break;
    case 'workspace.append_started': label = 'Uppdaterar projektfil'; break;
    case 'workspace.asset_generation_started': label = event.scope === 'product' ? 'Skapar produktens visuella tillgång' : 'Skapar ny spelgrafik'; break;
    case 'workspace.asset_generation_completed': label = event.scope === 'product' ? 'Bilden är sparad i projektet' : 'Ny spelgrafik sparad'; tone = 'success'; break;
    case 'workspace.asset_generation_failed': label = 'Bildgenereringen misslyckades'; tone = 'error'; break;
    case 'workspace.asset_edit_started': label = 'Bearbetar befintlig spelgrafik med visuell referens'; break;
    case 'workspace.asset_edit_completed': label = 'Ny variant av grafiken sparad'; tone = 'success'; break;
    case 'workspace.asset_edit_failed': label = 'Bearbetning av spelgrafik misslyckades'; tone = 'error'; break;
    case 'workspace.asset_deleted': label = 'Tillgången togs bort ur projektets aktiva inventering; historiken bevaras'; tone = 'success'; break;
    case 'workspace.asset_set_started': label = 'Skapar ' + String(Number.isSafeInteger(event.count) ? event.count : 0) + ' bilder i samma stil'; break;
    case 'workspace.asset_set_item_started': label = 'Skapar bild ' + String(Number.isSafeInteger(event.index) ? event.index : '?') + '/' + String(Number.isSafeInteger(event.count) ? event.count : '?') + (safeChatActivityText(event.assetId, 48) ? ' · ' + safeChatActivityText(event.assetId, 48) : ''); break;
    case 'workspace.asset_set_item_completed': label = 'Bild ' + (Number.isSafeInteger(event.index) && Number.isSafeInteger(event.count) ? event.index + '/' + event.count + ' ' : '') + 'klar · ' + (safeChatActivityText(event.assetId, 48) ?? 'resurs') + (Number.isFinite(event.elapsedMs) ? ' · ' + Math.max(1, Math.round(event.elapsedMs / 1000)) + ' s' : ''); tone = 'success'; break;
    case 'workspace.asset_set_item_reused': label = 'Återanvänder bild ' + (Number.isSafeInteger(event.index) && Number.isSafeInteger(event.count) ? event.index + '/' + event.count + ' ' : '') + '· ' + (safeChatActivityText(event.assetId, 48) ?? 'resurs'); tone = 'success'; break;
    case 'workspace.asset_set_item_failed': label = 'Bilden misslyckades · ' + (safeChatActivityText(event.assetId, 48) ?? 'resurs') + (assetFailureText[String(event.reason ?? '').split(':')[0]] ? ' · ' + assetFailureText[String(event.reason).split(':')[0]] : ''); tone = 'error'; break;
    case 'workspace.asset_set_item_skipped': label = 'Bilden hoppades över'; tone = 'warning'; break;
    case 'workspace.asset_set_completed': {
      const created = Number.isSafeInteger(event.created) ? event.created : 0;
      const reused = Number.isSafeInteger(event.reused) ? event.reused : 0;
      label = 'Bildserien klara · ' + created + ' skapade' + (reused ? ' · ' + reused + ' återanvända' : '');
      tone = event.status === 'completed' ? 'success' : event.status === 'failed' ? 'error' : 'warning';
      break;
    }
    case 'game.saved': label = (event.kind === 'slot' ? 'Slotspelet' : 'Spelet') + ' sparat i Mina spel' + (safeChatActivityText(event.title, 60) ? ' · ' + safeChatActivityText(event.title, 60) : ''); tone = 'success'; break;
    case 'gameplay.requirements_contract_registered': label = 'Spelkraven är registrerade'; tone = 'success'; break;
    case 'project.requirements_contract_registered': label = 'Projektkraven är registrerade'; tone = 'success'; break;
    case 'gameplay.quality_decision_recorded': label = event.qualityDecision?.selected ? 'Kvalitetsledaren valde nästa förbättring · ' + safeChatActivityText(event.qualityDecision.selected.id, 64) : 'Kvalitetsledaren granskade spelbevisen'; tone = event.qualityDecision?.status === 'action_selected' ? 'success' : 'warning'; break;
    case 'slot.math_started': label = 'Räknar slotmatematiken' + (Number.isFinite(event.targetRtp) ? ' mot ' + (Math.round(event.targetRtp * 1000) / 10) + ' % RTP' : ''); break;
    case 'slot.math_completed': label = 'Matematiken klar' + (Number.isFinite(event.rtp) ? ' · RTP ' + (Math.round(event.rtp * 1000) / 10) + ' %' : ''); tone = event.ok ? 'success' : 'warning'; break;
    case 'workspace.art_bible_created': label = 'Stilen låst för spelet · ' + (safeChatActivityText(event.styleId, 64) ?? 'stil'); tone = 'success'; break;
    case 'workspace.art_bible_reused': label = 'Följer spelets låsta stil · ' + (safeChatActivityText(event.styleId, 64) ?? 'stil'); tone = 'success'; break;
    case 'workspace.art_bible_restyled': label = 'Ny stil för spelet · ' + (safeChatActivityText(event.styleId, 64) ?? 'stil'); tone = 'warning'; break;
    case 'workspace.art_bible_anchor_set': label = 'Stilankare valt · ' + (safeChatActivityText(event.assetId, 64) ?? 'figur'); tone = 'success'; break;
    case 'workspace.asset_budget_reservation_started': label = 'Kontrollerar bildbudgeten'; break;
    case 'workspace.asset_budget_updated': label = 'Bildbudgeten uppdaterad'; tone = 'success'; break;
    case 'workspace.restore_started': label = 'Återställer en tidigare filversion'; tone = 'warning'; break;
    case 'execution.terminal_started': label = 'Kör ett kommando'; break;
    case 'execution.computer_observe_started': label = event.restoredFromSnapshot === true ? 'Återställer Linux-datorn' : 'Läser av Linux-datorn'; break;
    case 'execution.computer_observe_completed': label = event.toolchainReused === true ? 'Linux-datorn är redan känd · återanvänder verifierad verktygskedja' : 'Linux-datorn är avläst'; tone = 'success'; break;
    case 'execution.terminal_output':
    case 'execution.terminal_completed':
      label = 'Linux-steget avslutat' + (Number.isSafeInteger(event.exitCode) ? ' · exit ' + event.exitCode : '');
      tone = event.exitCode === 0 ? 'success' : 'error';
      break;
    case 'execution.browser_started': label = 'Arbetar i webbläsaren'; break;
    case 'execution.browser_completed':
      tone = event.status === 'inspected' ? 'success' : toolOutcomeTone({ status: event.status });
      label = tone === 'success' ? 'Webbsteget klart' : tone === 'error' ? 'Webbsteget misslyckades' : 'Webbsteget gav inte avsett resultat';
      break;
    case 'browser.handoff': label = 'Webbläsaren lämnas över till dig'; break;
    case 'project.memory_loaded':
      label = 'Projektminne laddat · ' + String(Number.isSafeInteger(event.missionCount) ? event.missionCount : 0) + ' tidigare projekt-sessioner' +
        (event.backfillComplete === false ? ' · historikindex fylls fortfarande på' : '');
      tone = event.backfillComplete === false ? 'warning' : 'success';
      break;
    case 'project.memory_unavailable':
      label = 'Tidigare projektminne kunde inte hämtas'; tone = 'warning'; break;
    case 'project.memory_updated':
      label = event.action === 'forget' ? 'Glömde en minnesanteckning' : event.action === 'resolve' ? 'Markerade en öppen fråga som löst' : 'Sparade i projektminnet';
      tone = 'success'; break;
    case 'build.plan_ready': label = 'Byggplan klar'; tone = 'success'; break;
    case 'build.genre_gate_blocked': label = 'Spelriktningen behöver förtydligas'; tone = 'warning'; break;
    case 'build.genre_gate_passed': label = 'Spelriktningen är fastställd'; tone = 'success'; break;
    case 'build.plan_started': label = 'Bygger spelet'; break;
    case 'build.command_started': label = 'Byggsteg' + (stage ? ': ' + stage : ''); break;
    case 'build.command_completed':
      label = 'Byggsteg klart' + (stage ? ': ' + stage : '');
      tone = event.status === 'passed' ? 'success' : event.status === 'failed' ? 'error' : 'warning';
      break;
    case 'build.plan_completed':
      label = event.status === 'commands_passed' ? 'Bygget gick igenom' : 'Bygget gick inte igenom';
      tone = event.status === 'commands_passed' && event.workspaceIntegrityStatus === 'verified' ? 'success' : 'warning';
      break;
    case 'build.artifact_capture_started': label = 'Sparar det byggda spelet'; break;
    case 'build.artifact_capture_completed':
      label = event.status === 'captured' ? 'Det byggda spelet är sparat' : 'Det byggda spelet kunde inte sparas';
      tone = event.status === 'captured' ? 'success' : 'warning';
      break;
    case 'build.artifact_preview_completed':
      label = event.status === 'available' ? 'Förhandsvisningen är klar' : 'Förhandsvisningen kunde inte skapas';
      tone = event.status === 'available' ? 'success' : 'warning';
      break;
    case 'build.project_build_completed':
      label = event.browserStatus === 'inspected' ? 'Bygget är klart och öppnat i webbläsaren' : 'Bygget blev klart men kunde inte kontrolleras helt';
      tone = event.buildStatus === 'failed' || event.browserStatus === 'failed' ? 'error' : event.browserStatus === 'inspected' ? 'success' : 'warning';
      break;
    case 'build.project_asset_audit_completed':
      label = event.status === 'verified' ? 'All grafik laddas i spelet'
        : event.status === 'failed' ? 'Viss grafik saknas eller används inte'
        : 'Grafikkontrollen blev inte klar';
      tone = event.status === 'verified' ? 'success' : event.status === 'failed' ? 'error' : 'warning';
      break;
    case 'build.browser_started': label = 'Öppnar spelet i webbläsaren'; break;
    case 'build.browser_completed': label = 'Spelet är öppnat och kontrollerat i webbläsaren'; tone = event.status === 'inspected' ? 'success' : event.status === 'failed' ? 'error' : 'warning'; break;
    case 'gameplay.probe_started': label = 'Testar spelets kontroller'; break;
    case 'gameplay.exploration_started':
    case 'gameplay.exploration_completed':
      label = explorationStatusLabel(event) ?? 'Provar spelet utan att godkänna det';
      tone = event.type === 'gameplay.exploration_completed' ? 'warning' : 'working';
      break;
    case 'gameplay.playtest_started': case 'gameplay.playtest_completed': label = playtestStatusLabel(event) ?? 'Speltest'; tone = event.type === 'gameplay.playtest_completed' ? (event.verdict === 'proven' ? 'success' : 'warning') : 'working'; break;
    case 'gameplay.probe_completed':
      label = event.status === 'passed' ? 'Kontrollerna fungerar · ' + String(event.passedMechanics ?? 0) + ' bevisade'
        : event.status === 'failed' ? 'Speltestet hittade ett fel'
        : 'Speltestet kunde inte läsa spelets läge';
      tone = event.status === 'passed' ? 'success' : event.status === 'failed' ? 'error' : 'warning';
      break;
    case 'repair.context_ready': label = 'Samlar felinformation för lagning'; break;
    case 'repair.action_decided':
      label = event.action === 'chat_agent_repair' ? 'Lagar felet' : 'Ingen automatisk lagning behövs';
      tone = event.action === 'chat_agent_repair' ? 'warning' : 'success';
      break;
    case 'repair.agent_started': label = 'Lagningsagenten analyserar felet'; break;
    case 'repair.agent_completed':
      label = event.reviewStatus === 'pending_review' ? 'Ett lagningsförslag väntar på din granskning' : 'Lagningsagenten hittade ingen säker lagning';
      // A reviewable proposal is not an applied or independently verified repair.
      tone = 'warning';
      break;
    case 'repair.agent_failed': label = 'Lagningsagenten misslyckades'; tone = 'error'; break;
    case 'repair.agent_skipped': label = 'Lagningsagenten kunde inte starta'; tone = 'warning'; break;
    case 'repair.snapshot_started': label = 'Fryser projektversionen för reparation'; break;
    case 'repair.snapshot_ready': label = 'Reparationsunderlaget är låst'; tone = 'success'; break;
    case 'repair.attempt_started': label = 'Repair startar försök ' + String(event.attempt ?? '') + (Number.isSafeInteger(event.maxAttempts) ? '/' + event.maxAttempts : ''); break;
    case 'repair.model_started': label = 'Tar fram reparationshypoteser'; break;
    case 'repair.model_completed': label = 'Reparationsförslag framtagna'; tone = 'success'; break;
    case 'repair.evidence_hypotheses_ready':
      label = 'Felorsaker jämförda mot insamlade bevis' + (Number.isSafeInteger(event.hypothesisCount) ? ' · ' + event.hypothesisCount + ' hypoteser' : '');
      tone = 'working';
      break;
    case 'repair.diagnostic_started': label = 'Kontrollerar den misstänkta felorsaken'; break;
    case 'repair.diagnostic_completed':
      label = event.outcome === 'supports_hypothesis' ? 'Testet stöder den misstänkta felorsaken'
        : event.outcome === 'refutes_hypothesis' ? 'Testet motsäger den misstänkta felorsaken'
        : event.outcome === 'inconclusive' ? 'Testet kunde inte avgöra felorsaken'
        : 'Felkontrollen gav inget säkert svar';
      // A diagnostic result describes a hypothesis, never a successful repair.
      tone = 'warning';
      break;
    case 'repair.baseline_diagnostic_started': label = 'Kontrollerar utgångsläget före ändringen'; break;
    case 'repair.baseline_diagnostic_completed': label = 'Utgångslägets testresultat sparat'; tone = event.status === 'completed' && event.testsPassed === true ? 'success' : 'warning'; break;
    case 'repair.candidate_started': label = 'Granskar reparationskandidat ' + String(event.index ?? '') + (Number.isSafeInteger(event.total) ? '/' + event.total : ''); break;
    case 'repair.candidate_rejected': label = 'Reparationskandidat avvisad'; tone = 'warning'; break;
    case 'repair.candidate_skipped': label = 'Identisk reparationskandidat hoppas över'; tone = 'warning'; break;
    case 'repair.evaluation_started': label = 'Bygger och testar ändringen isolerat'; break;
    case 'repair.evaluation_completed':
      label = event.status === 'completed' && event.testsPassed === true && event.evaluatorTrusted === true
        ? 'Kandidatens isolerade tester godkända'
        : event.status === 'unknown' ? 'Kandidatens testresultat är oklart' : 'Kandidatens verifiering misslyckades';
      tone = event.status === 'completed' && event.testsPassed === true && event.evaluatorTrusted === true ? 'success' : 'warning';
      break;
    case 'repair.candidate_finished': label = event.eligible === true ? 'Kandidaten klarade verifieringskraven' : 'Kandidaten klarade inte verifieringskraven'; tone = event.eligible === true ? 'success' : 'warning'; break;
    case 'repair.fresh_holdout_completed': label = 'Oberoende kontroll mot färska testfall avslutad'; tone = event.status === 'passed' ? 'success' : 'warning'; break;
    case 'repair.selection_completed': label = event.selectedCandidateId ? 'Bästa verifierade kandidat vald' : 'Ingen kandidat klarade urvalet'; tone = event.selectedCandidateId ? 'success' : 'warning'; break;
    case 'repair.capsule_started': label = 'Binder ändring och bevis i Change Capsule'; break;
    case 'repair.completed':
      label = event.status === 'candidate_selected_pending_review'
        ? 'Ändringen väntar på ägargranskning · inte publicerad' : 'Reparationskörningen avslutad';
      // Completion of the repair loop alone does not prove that a change was applied.
      tone = 'warning';
      break;
    case 'repair.cancelled': label = 'Reparationskörningen avbröts'; tone = 'warning'; break;
    case 'repair.progress_classified':
      label = 'Repair bedömer framsteg: ' + String(event.transition ?? 'unknown');
      tone = event.transition === 'RESOLVED' ? 'success' : event.transition === 'REGRESSED' ? 'error'
        : ['STAGNATED', 'unknown'].includes(event.transition) ? 'warning' : 'working';
      break;
    case 'repair.attempt_failed': label = 'Reparationsförsöket hittade fortfarande ett fel'; tone = 'warning'; break;
    case 'repair.retry_scheduled': label = 'Nytt reparationsförsök planerat'; break;
    case 'repair.retry_stopped': label = 'Repair stoppade upprepade försök'; tone = 'warning'; break;
    case 'repair.attempt_completed': label = 'Reparationsförsöket är klart'; tone = 'success'; break;
    case 'repair.candidate_selected': label = 'En reparationskandidat valdes för granskning'; tone = 'success'; break;
    case 'repair.loop_completed': label = 'Repair-loopen är klar'; tone = 'success'; break;
  }
  for (const key of Object.keys(details)) if (!MISSION_ACTIVITY_DETAIL_KEYS.has(key)) delete details[key];
  return { activityType: type, label: label.slice(0, 220), tone, details };
}

export const CHAT_ACTIVITY_PAGE_SIZE = 120;
export const CHAT_ACTIVITY_PAGE_LIMIT_MAX = 160;
export const CHAT_AGENT_ACTIVITY_PAGE_SIZE = 256;

function boundedActivityPageLimit(limit) {
  return Number.isSafeInteger(limit) ? Math.max(1, Math.min(CHAT_ACTIVITY_PAGE_LIMIT_MAX, limit)) : CHAT_ACTIVITY_PAGE_SIZE;
}

function activityCursorValue(value, fallback = 0) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function isAfterActivityCursor(item, { afterSeq = 0, afterIndex = 0, afterId = null } = {}) {
  if (typeof afterId === 'string' && afterId && item?.id === afterId) return false;
  const seq = Number.isSafeInteger(item?.seq) ? item.seq : 0;
  const index = Number.isSafeInteger(item?.index) ? item.index : 0;
  if (seq > afterSeq) return true;
  if (seq < afterSeq) return false;
  if (index > afterIndex) return true;
  if (index < afterIndex) return false;
  return typeof afterId === 'string' && afterId ? item?.id !== afterId && String(item?.id || '') > afterId : afterSeq === 0 && afterIndex === 0;
}

/** Collect every sanitized activity item for a run, oldest first. */
export function collectChatActivityFromEvents(events, filter = {}) {
  const projected = [];
  for (const event of Array.isArray(events) ? events : []) {
    // Runner task settlements are durable Mission events, not agent-activity
    // batches. Project only the verified settlement contract and bind it to
    // the requested run/attempt so old or unrelated Runner work cannot leak
    // into the currently displayed chat activity.
    if (event?.type === 'mission.task_activity') {
      const runnerPayload = event.payload ?? {};
      const fence = runnerPayload.missionRunFence;
      if (runnerPayload.activity !== 'task_completed' ||
          !fence || typeof fence !== 'object' ||
          typeof fence.runId !== 'string' || typeof fence.attemptId !== 'string') continue;
      if (typeof filter.runId === 'string' && fence.runId !== filter.runId) continue;
      if (typeof filter.attemptId === 'string' && fence.attemptId !== filter.attemptId) continue;
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(runnerPayload.taskId ?? '') ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(runnerPayload.runnerJobId ?? '') ||
          !/^[a-f0-9]{64}$/.test(runnerPayload.planDigest ?? '') ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(runnerPayload.claimId ?? '') ||
          !/^[a-f0-9]{64}$/.test(runnerPayload.resultDigest ?? '') ||
          !/^[a-f0-9]{64}$/.test(runnerPayload.receiptDigest ?? '') ||
          !['passed', 'failed'].includes(runnerPayload.verificationStatus)) continue;
      const verified = runnerPayload.verificationStatus === 'passed';
      const details = {
        taskId: runnerPayload.taskId,
        runnerJobId: runnerPayload.runnerJobId,
        planDigest: runnerPayload.planDigest,
        claimId: runnerPayload.claimId,
        resultDigest: runnerPayload.resultDigest,
        receiptDigest: runnerPayload.receiptDigest,
        verificationStatus: runnerPayload.verificationStatus
      };
      if (typeof runnerPayload.artifactDigest === 'string' && /^[a-f0-9]{64}$/.test(runnerPayload.artifactDigest)) {
        details.artifactDigest = runnerPayload.artifactDigest;
      }
      if (typeof runnerPayload.verifierId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(runnerPayload.verifierId)) {
        details.verifierId = runnerPayload.verifierId;
      }
      for (const key of ['evaluatorSha256', 'evidenceDigest', 'verifierProfileDigest',
        'implementationSha256', 'environmentSha256', 'challengeDigest', 'attestationDigest']) {
        if (typeof runnerPayload[key] === 'string' && /^[a-f0-9]{64}$/.test(runnerPayload[key])) {
          details[key] = runnerPayload[key];
        }
      }
      if (runnerPayload.attestationRequired === true) details.attestationRequired = true;
      projected.push({
        id: String(event.eventId ?? 'runner-task-' + String(event.seq ?? projected.length)) + ':runner-task',
        seq: Number.isSafeInteger(event.seq) ? event.seq : 0,
        index: 0,
        kind: 'mission.task_completed',
        tone: verified ? 'success' : 'error',
        label: verified ? 'Bakgrundsuppgift verifierad' : 'Bakgrundsuppgift klar · verifieringen misslyckades',
        occurredAt: event.occurredAt ?? null,
        details
      });
      continue;
    }
    if (event?.type !== 'mission.agent_activity') continue;
    const payload = event.payload ?? {};
    if (typeof filter.runId === 'string' && payload.runId !== filter.runId) continue;
    if (typeof filter.attemptId === 'string' && payload.attemptId !== filter.attemptId) continue;
    for (const item of Array.isArray(payload.items) ? payload.items : []) {
      if (!Number.isSafeInteger(item?.index) || typeof item?.activityType !== 'string' ||
          !CHAT_AGENT_ACTIVITY_TYPES.has(item.activityType) || typeof item.label !== 'string') continue;
      const details = {};
      for (const key of ['step', 'missionCount', 'messageCount', 'toolName', 'toolNames', 'subject', 'toolPurpose', 'path', 'provider', 'model', 'status', 'stage',
        'reason', 'action', 'reviewStatus', 'transition', 'progressed', 'repeated', 'selectedCandidateId', 'candidateCount', 'maxAttempts', 'index', 'total', 'hypothesisCount', 'fileCount', 'revision', 'exitCode', 'memoryBackfillComplete',
        'hypothesisId', 'diagnosticKind', 'outcome', 'evidenceSha256', 'experimentSha256', 'targetDigest', 'evaluatorSha256', 'evidenceGraphFingerprint', 'rootCause', 'sourceMutationCount', 'stdoutBytes',
        'stderrBytes', 'outputTruncated', 'attempt', 'maxRetries', 'nextAttempt', 'errorCount',
        'canvasCount', 'artifactDigest', 'browserStatus', 'responsiveStatus', 'elapsedMs', 'assetId', 'gameObjectId', 'animationState', 'sequenceId', 'frameIndex', 'missingReferenceCount', 'passedMechanics', 'failedMechanics', 'notRunMechanics']) {
        const value = item.details?.[key];
        if (typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value)) {
          details[key] = typeof value === 'string' ? value.slice(0, key === 'toolPurpose' ? 180 : 120) : value;
        }
      }
      if (item.activityType === 'execution.terminal_output' || item.activityType === 'execution.terminal_completed') {
        attachOwnerTerminalDetails(details, item.details);
      }
      if (item.details?.responsiveCoverage && typeof item.details.responsiveCoverage === 'object') {
        const coverage = item.details.responsiveCoverage;
        if (['observed', 'partial', 'unavailable'].includes(coverage.status)) {
          details.responsiveCoverage = { status: coverage.status };
          for (const key of ['discoveredBreakpointCount', 'testedWidthCount', 'inaccessibleStylesheets']) {
            if (Number.isSafeInteger(coverage[key]) && coverage[key] >= 0) details.responsiveCoverage[key] = coverage[key];
          }
        }
      }
      if (item.details?.responsiveProbe && typeof item.details.responsiveProbe === 'object') {
        const probe = item.details.responsiveProbe;
        if (probe.source === 'rendered-stylesheet-media-queries') {
          details.responsiveProbe = {
            source: probe.source,
            discoveredBreakpoints: Array.isArray(probe.discoveredBreakpoints)
              ? probe.discoveredBreakpoints.filter(value => Number.isSafeInteger(value) && value >= 320 && value <= 1920).slice(0, 40) : [],
            testedWidths: Array.isArray(probe.testedWidths)
              ? probe.testedWidths.filter(value => Number.isSafeInteger(value) && value >= 320 && value <= 1920).slice(0, 9) : [],
            inaccessibleStylesheets: Number.isSafeInteger(probe.inaccessibleStylesheets) && probe.inaccessibleStylesheets >= 0
              ? probe.inaccessibleStylesheets : null
          };
        }
      }
      if (Array.isArray(item.details?.viewportAudits)) {
        details.viewportAudits = item.details.viewportAudits.slice(0, 9).filter(sample =>
          sample && Number.isSafeInteger(sample.width) && Number.isSafeInteger(sample.height) &&
          typeof sample.horizontalOverflow === 'boolean'
        ).map(sample => ({
          profile: typeof sample.profile === 'string' ? sample.profile.slice(0, 48) : 'unknown',
          width: sample.width, height: sample.height,
          horizontalOverflow: sample.horizontalOverflow,
          ...(Number.isSafeInteger(sample.documentWidth) ? { documentWidth: sample.documentWidth } : {}),
          ...(Number.isSafeInteger(sample.breakpoint) ? { breakpoint: sample.breakpoint } : {}),
          ...(sample.edge === 'below' || sample.edge === 'above' ? { edge: sample.edge } : {})
        }));
      }
      if (Array.isArray(item.details?.mechanicResults)) {
        details.mechanicResults = item.details.mechanicResults
          .filter(value => value && ['movement','combat','collision','progression','score','restart'].includes(value.mechanic) &&
            ['passed','failed','not_run'].includes(value.status))
          .slice(0, 6)
          .map(value => ({ mechanic: value.mechanic, status: value.status,
            reason: typeof value.reason === 'string' ? value.reason.slice(0, 100) : null }));
      }
      if (item.details?.assetAudit && typeof item.details.assetAudit === 'object') {
        const audit = item.details.assetAudit;
        if (['verified','failed','inconclusive','not_run','not_applicable'].includes(audit.status)) {
          details.assetAudit = { status: audit.status };
          for (const key of ['checked','verified','failed','omittedCount','missingReferenceCount','unboundCount',
            'gameObjectNotFoundCount','unreferencedCount','invalidAnimationBindingCount','missingFromBuildCount','browserLoadFailureCount',
            'animationNotObservedCount','animationProvenanceMismatchCount']) {
            if (Number.isSafeInteger(audit[key]) && audit[key] >= 0) details.assetAudit[key] = audit[key];
          }
        }
      }
      projected.push({
        id: String(event.eventId ?? 'activity-' + String(event.seq ?? projected.length)) + ':' + item.index,
        seq: Number.isSafeInteger(event.seq) ? event.seq : 0,
        index: item.index,
        kind: item.activityType,
        tone: ['success', 'warning', 'error'].includes(item.tone) ? item.tone : 'working',
        label: item.label.slice(0, 220),
        occurredAt: event.occurredAt ?? null,
        details
      });
    }
  }
  return projected;
}

/** A bounded, owner-scoped replay of sanitized run activity; raw events are never returned. */
export function projectChatActivityFromEvents(events, limit = 120, filter = {}) {
  const projected = collectChatActivityFromEvents(events, filter);
  return projected.slice(-boundedActivityPageLimit(limit));
}

/**
 * Forward page over the same sanitized activity. `afterSeq`/`afterIndex`/`afterId`
 * continue from the last rendered item so Studio can load more than one page
 * without gaps or duplicates. The persist window stays 256; this cursor is the
 * continuation, not a larger cap.
 */
export function pageChatActivityFromEvents(events, {
  limit = CHAT_ACTIVITY_PAGE_SIZE,
  afterSeq = 0,
  afterIndex = 0,
  afterId = null,
  runId = undefined,
  attemptId = undefined
} = {}) {
  const projected = collectChatActivityFromEvents(events, { runId, attemptId });
  const cursor = {
    afterSeq: activityCursorValue(afterSeq, 0),
    afterIndex: activityCursorValue(afterIndex, 0),
    afterId: typeof afterId === 'string' && afterId.length > 0 && afterId.length <= 240 ? afterId : null
  };
  const start = cursor.afterSeq === 0 && cursor.afterIndex === 0 && !cursor.afterId
    ? 0
    : projected.findIndex(item => isAfterActivityCursor(item, cursor));
  const from = start < 0 ? projected.length : start;
  const pageSize = boundedActivityPageLimit(limit);
  const items = projected.slice(from, from + pageSize);
  const last = items.at(-1) ?? null;
  return {
    items,
    total: projected.length,
    hasMore: from + items.length < projected.length,
    nextAfterSeq: last && Number.isSafeInteger(last.seq) ? last.seq : cursor.afterSeq,
    nextAfterIndex: last && Number.isSafeInteger(last.index) ? last.index : cursor.afterIndex,
    nextAfterId: last && typeof last.id === 'string' ? last.id : cursor.afterId
  };
}
