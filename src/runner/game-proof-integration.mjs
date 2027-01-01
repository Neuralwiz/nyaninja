/**
 * Glue between the proof-carrying game ledger and the one Mission Core:
 * the finish guard, the answer policy, studio labels and the NyaKit installer.
 * Nothing here runs its own loop or journal; it reads receipts the agent loop
 * already wrote and returns decisions for it.
 */
import { extractGameClaims, unprovenClaimsInAnswer, ledgerAnswerSection } from '../core/game-claim-ledger.mjs';
import { buildGameplayRealityFeedback, compareGameplayRealityRuns } from '../reality/gameplay-reality-feedback.mjs';
import { createHash } from 'node:crypto';
import { gameRuntimeKitSource, GAME_RUNTIME_KIT_PATH, GAME_RUNTIME_KIT_VERSION } from '../core/game-runtime-kit.mjs';
import { gameMomentsSource, GAME_MOMENTS_PATH, GAME_MOMENTS_VERSION } from '../core/game-moments.mjs';
import { gameSlotEngineSource, nyaSlot, GAME_SLOT_ENGINE_PATH, GAME_SLOT_ENGINE_VERSION, GAME_SLOT_SPEC_PATH } from '../core/game-slot-engine.mjs';
import { tuneSlotSpec, verifySlotSpec, validateSlotQualityProfile } from '../core/game-slot-math.mjs';
import { isGameWorkIntent, isStandaloneImageRequest } from '../core/game-requirement-contract.mjs';
import { boundGameLedger, latestProjectBuild, mutationsNeedProjectBuild, projectMutation, summarizeProjectOutcome } from './project-outcome.mjs';
import { compactObservation } from '../core/observation-chain.mjs';

/** Latest project_build receipt index and its ledger (if it carried one). */
export function latestBuildLedger(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const index = latestProjectBuild(rows);
  const receipt = rows[index];
  const build = receipt?.status === 'ok' && receipt.output?.schema === 'nyaninja/project-build-result/v1'
    ? receipt.output : null;
  const ledger = build && !['blocked', 'failed', 'error'].includes(build.status) ? boundGameLedger(build) : null;
  return { index, build, ledger, changedAfter: rows.slice(index + 1).some(projectMutation),
    closingRetest: receipt?.closingRetest === true };
}

function unavailableGodotRuntime(attempt) {
  return attempt.failed && attempt.receipt.output?.engine === 'godot' &&
    ['GODOT_CONFORMANCE_RECEIPT_MISSING', 'GODOT_PRODUCTION_BOUNDARIES_UNAVAILABLE'].includes(attempt.reason);
}

/** Latest build attempt, including failures and explicit blocks; a failed build is not "never built". */
function latestBuildAttempt(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const receipt = rows[index];
    if (receipt?.kind === 'tool' && receipt.name === 'project_build' && receipt.status !== 'duplicate') {
      const output = receipt.output ?? {};
      const stage = Array.isArray(output.stages) ? output.stages.find(item => item?.status === 'failed') : null;
      const reason = String(output.reason ?? output.error ?? stage?.stderr ?? stage?.id ?? receipt.status ?? 'BUILD_FAILED')
        .replace(/\s+/g, ' ').slice(0, 240);
      return { index, receipt, reason, failed: receipt.status !== 'ok' || output.mode === 'blocked' ||
        ['failed', 'error', 'blocked'].includes(String(output.status ?? '').toLowerCase()) };
    }
  }
  return { index: -1, receipt: null, reason: null, failed: false };
}

/**
 * Finish guard for game missions: the run may not end while the newest source
 * was never built and playtested, and gets one chance to repair failed claims
 * while build budget remains.
 */
export function createGameFinishGuard({ goal, buildsRemaining }) {
  if (isStandaloneImageRequest(goal) || (!isGameWorkIntent(goal) && !extractGameClaims(goal).length)) return null;
  let repairNudged = false;
  let assetNudged = false;
  let lastBuildFailureNudge = null;
  return receipts => {
    const rows = Array.isArray(receipts) ? receipts : [];
    const latest = latestBuildLedger(rows);
    const attempt = latestBuildAttempt(rows);
    const remaining = typeof buildsRemaining === 'function' ? buildsRemaining() : 0;
    if (rows.slice(latest.index + 1).some(row => row?.status === 'unknown' && projectMutation(row))) return null;
    const wroteAnything = rows.some(row => row?.name !== 'game_register_requirements' && projectMutation(row));
    if (unavailableGodotRuntime(attempt)) {
      return { reason: 'GAME_RUNTIME_UNAVAILABLE', blocked: true,
        message: 'Godot-exporten är blockerad (' + attempt.reason + '). Spelbarheten är inte verifierad. En ändring i spelkoden löser inte det här miljöfelet.' };
    }
    if (!wroteAnything) return null;
    if (remaining <= 0) return null;
    if (attempt.failed) {
      const changedAfterFailure = rows.slice(attempt.index + 1).some(projectMutation);
      const signature = attempt.index + ':' + attempt.reason + ':' + changedAfterFailure;
      if (signature === lastBuildFailureNudge) return null;
      lastBuildFailureNudge = signature;
      if (!changedAfterFailure) return {
        reason: 'GAME_BUILD_FAILED',
        message: 'The latest project_build attempt failed or was blocked (' + attempt.reason + '). Do not call project_build again on the unchanged workspace. Inspect the reported failing stage, make one targeted source/configuration correction, and only then rebuild. If the failure is an unavailable preview, sandbox, or browser service rather than a source defect, stop and report that blocker instead of repeating the same build.'
      };
      return {
        reason: 'GAME_SOURCE_CHANGED_AFTER_FAILED_BUILD',
        message: 'The workspace changed after the failed project_build attempt (' + attempt.reason + '). Run project_build once now against this changed workspace, then use its exact artifact and playtest ledger. If it fails again, diagnose the new failure; do not replay the same correction.'
      };
    }
    if (latest.index < 0) {
      return { reason: 'GAME_NEVER_BUILT', message: 'You wrote game files but never ran project_build. Build now: the build runs the automatic playtest against your prompt claims. Only then answer, and only claim features the ledger proves.' };
    }
    if (latest.changedAfter) {
      return { reason: 'GAME_CHANGED_AFTER_BUILD', message: 'You changed files after the last project_build, so the final version was never built or playtested. Run project_build once more now (the playtest runs automatically), then answer from its ledger.' };
    }
    if (latest.build?.assetAudit?.status === 'failed' && !assetNudged && remaining >= 1) {
      assetNudged = true;
      const failed = (latest.build.assetAudit.items ?? []).filter(item =>
        ['keyed_sprite_drawn_raw', 'game_object_not_found', 'unbound', 'sprite_quality_failed', 'missing_from_build', 'browser_load_failed', 'invalid_animation_binding', 'animation_not_observed', 'animation_provenance_mismatch'].includes(item?.status)
      ).slice(0, 6);
      const detail = failed.length
        ? failed.map(item => (item.assetId ?? item.path ?? 'asset') + ' (' + item.status + ')').join(', ')
        : 'asset audit failed';
      return {
        reason: 'GAME_ASSET_DELIVERY_FAILED',
        message: 'The latest build failed asset delivery: ' + detail + '. Trace each reported asset to its exact source binding and packaged artifact. For keyed sprites use the transparent delivery PNG or NyaKit.loadSprite; for animation faults inspect the bound object, clip/frame mapping and actual runtime playback; for missing or failed loads inspect packaging and runtime paths. Make a targeted correction, then run project_build once on the changed workspace. Do not present the game as finished while the asset audit is failed.'
      };
    }
    const ledger = latest.ledger;
    const quality = latest.build?.qualityFeedback;
    if (ledger && quality?.regressions?.length && !rows.slice(latest.index + 1).some(row =>
        row.kind === 'mission' && row.name === 'finish_guard' && row.output?.reason === 'GAME_REGRESSION')) {
      return { reason: 'GAME_REGRESSION', message: 'A matched playtest regressed on ' +
        quality.regressions.slice(0,6).join(', ') + ' since revision ' + quality.baselineRevision +
        '. Preserve the baseline. Trace the changed input and source path, test a different hypothesis and rebuild after a targeted correction.' };
    }
    const selectedTool = typeof quality?.selected?.tool === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(quality.selected.tool)
      ? quality.selected.tool : null;
    if (ledger && selectedTool && !latest.changedAfter &&
        !rows.slice(latest.index + 1).some(row => row?.kind === 'tool' && row.name === selectedTool && row.status !== 'duplicate') &&
        !rows.slice(latest.index + 1).some(row => row.kind === 'mission' && row.name === 'finish_guard' &&
          row.output?.reason === 'GAME_QUALITY_ACTION_PENDING')) {
      return {
        reason: 'GAME_QUALITY_ACTION_PENDING',
        message: 'The quality decision recommended ' + selectedTool +
          ' for the current playtested revision. That recommendation is advisory and does not authorize the tool. Call ' +
          selectedTool + ' through the normal Operator policy if it is available, then use the resulting receipt. Do not treat the quality decision as a completed action.'
      };
    }
    if (ledger && !repairNudged && ['partial', 'unplayable'].includes(ledger.verdict) && remaining >= 1) {
      const open = ledger.claims.filter(row => row.status === 'failed' || row.status === 'not_implemented').slice(0, 8);
      if (open.length) {
        repairNudged = true;
        return { reason: 'GAME_CLAIMS_UNPROVEN', message: 'The playtest ledger still refutes ' + open.length + ' requested feature(s): ' + open.map(row => row.id + ' (' + (row.reason ?? row.status) + ')').join(', ') + '. You have ' + remaining + ' build(s) left. Fix the highest-value ones in the simulation, rebuild once, then answer honestly from the new ledger. If a feature cannot be done in this run, say so plainly instead.' };
      }
    }
    return null;
  };
}

/**
 * True when a game mission is about to stop with source the playtester never saw:
 * files were written after the newest real build (or nothing was ever built).
 * The run then spends its reserved build on one last build + playtest itself,
 * so "repair → retest" closes even when the model forgot or ran out of builds.
 */
export function createProjectFinishGuard({ goal, buildsRemaining }) {
  const gameGuard = createGameFinishGuard({ goal, buildsRemaining });
  if (typeof gameGuard === 'function') return gameGuard;
  return receipts => {
    const rows = Array.isArray(receipts) ? receipts : [];
    const remaining = typeof buildsRemaining === 'function' ? buildsRemaining() : 0;
    if (rows.some(row => row?.status === 'unknown' && projectMutation(row))) return null;
    if (!rows.some(projectMutation)) return null;
    if (!mutationsNeedProjectBuild(rows)) return null;
    if (remaining <= 0) return null;
    const attempt = latestBuildAttempt(rows);
    if (attempt.failed) {
      const changedAfterFailure = rows.slice(attempt.index + 1).some(projectMutation);
      if (!changedAfterFailure) return {
        reason: 'PROJECT_BUILD_FAILED',
        message: 'The latest project_build attempt failed or was blocked (' + attempt.reason + '). Do not call project_build again on the unchanged workspace. Inspect the reported failing stage, make one targeted source/configuration correction, and only then rebuild.'
      };
      return {
        reason: 'PROJECT_SOURCE_CHANGED_AFTER_FAILED_BUILD',
        message: 'The workspace changed after the failed project_build attempt (' + attempt.reason + '). Run project_build once now against this changed workspace, then answer from that exact result.'
      };
    }
    const latest = latestBuildLedger(rows);
    if (latest.index < 0) {
      return { reason: 'PROJECT_NEVER_BUILT', message: 'You wrote project files but never ran project_build. Build the current revision before finishing, then answer from that exact artifact and its evidence.' };
    }
    if (latest.changedAfter) {
      return { reason: 'PROJECT_CHANGED_AFTER_BUILD', message: 'You changed files after the last project_build, so the final version was never built. Run project_build once more now, then answer from the new result.' };
    }
    return null;
  };
}

export function needsClosingRetest(receipts, goal) {
  if (isStandaloneImageRequest(goal) || (!isGameWorkIntent(goal) && !extractGameClaims(goal).length)) return false;
  const rows = Array.isArray(receipts) ? receipts : [];
  if (!rows.some(row => row?.name !== 'game_register_requirements' && projectMutation(row))) return false;
  // A failed/blocked build is still an attempt. Do not spend the reserved closing
  // build on the exact same workspace: that only repeats the failure. A source
  // mutation after the failure is new work and may receive one closing retest.
  const attempt = latestBuildAttempt(rows);
  // An ambiguous write invalidates prior evidence, but must not trigger more work by itself.
  const subsequent = rows.slice(attempt.index + 1);
  if (subsequent.some(row => row?.status === 'unknown' && projectMutation(row))) return false;
  if (unavailableGodotRuntime(attempt)) return false;
  if (attempt.failed) return subsequent.some(projectMutation);
  const latest = latestBuildLedger(rows);
  return latest.index < 0 || latest.changedAfter;
}

/** The receipt the closing retest appends; shaped like any other project_build receipt. */
export function closingRetestReceipt(output) {
  return { kind: 'tool', name: 'project_build', status: 'ok', output, closingRetest: true };
}

/** Wrap the chat answer policy: unproven game features may not be presented as working. */
export function withGameLedgerAnswerPolicy(basePolicy) {
  return {
    async validate(text, receipts) {
      const base = await basePolicy.validate(text, receipts);
      const latest = latestBuildLedger(receipts);
      // Earlier ledgers can identify which claims to challenge, never prove the new version.
      const previous = (Array.isArray(receipts) ? receipts : []).findLast(row => row?.kind === 'tool' && row.name === 'project_build' &&
        Array.isArray(row.output?.claimLedger?.claims))?.output.claimLedger;
      if (!previous) return base;
      const outcome = summarizeProjectOutcome(receipts, 'game');
      const ledger = latest.ledger && outcome.claimLedger && !outcome.claimLedgerStale ? latest.ledger : {
        claims: previous.claims.slice(0, 64).filter(row => typeof row?.id === 'string')
          .map(row => ({ ...row, status: 'not_run' }))
      };
      const violations = unprovenClaimsInAnswer(text, ledger);
      if (!violations.length) return base;
      return { ok: false, violations: [...(base?.violations ?? []), ...violations,
        'GAME_LEDGER: only these features are proven: ' + ledger.claims.filter(row => row.status === 'proven').map(row => row.id).join(', ') + '. Describe the rest as not working yet.'] };
    },
    strip: (text, receipts, violations) => basePolicy.strip(text, receipts, (violations ?? []).filter(item => !/^(UNPROVEN_GAME_CLAIM|GAME_LEDGER)/.test(item)))
  };
}

/** Deterministic owner-facing protocol appended to the final answer when a ledger exists. */
export function appendLedgerToAnswer(answer, receipts, outcome = null) {
  // An explicitly non-applicable project outcome must not inherit an unrelated game ledger.
  if (outcome?.status === 'not_applicable' && outcome.gameRequired === false) return answer;
  const latest = latestBuildLedger(receipts);
  if (outcome?.reason === 'PROJECT_CHANGED_AFTER_BUILD') {
    return 'Projektet ändrades efter bygget. Den aktuella versionen behöver byggas om och testas igen.';
  }
  if (outcome?.gameRequired && outcome.reason === 'GAMEPLAY_CONTRACT_FAILED') {
    return 'Det senaste speltestet misslyckades. Den här versionen är inte verifierad.';
  }
  if (outcome?.gameRequired && !outcome.claimLedger && outcome.status !== 'passed' &&
      (latest.closingRetest || latest.build?.claimLedger)) {
    return 'Jag kunde inte verifiera speltestet för den senaste versionen.';
  }
  if (!latest.ledger) return answer;
  const section = ledgerAnswerSection(latest.ledger);
  if (latest.closingRetest && latest.ledger.verdict !== 'proven') {
    return 'Slutkontrollen kunde inte bekräfta alla spelfunktioner.\n\n' + section;
  }
  const note = latest.changedAfter ? '\n\n_Obs: filer ändrades efter sista bygget, så protokollet gäller versionen före de ändringarna._'
    : latest.closingRetest ? '\n\n_Slutkontroll: NyaNinja byggde och speltestade den sista versionen automatiskt innan körningen stoppade. Protokollet ovan gäller den versionen och väger tyngre än texten före det._' : '';
  return String(answer ?? '').trimEnd() + '\n\n' + section + note;
}

const SCENARIO_TEXT = {
  boot: 'startar spelet', move: 'går runt med WASD', chase: 'ser om fienderna jagar', attack: 'attackerar en fiende', kill: 'försöker besegra en fiende',
  pickup: 'plockar upp loot', inventory: 'öppnar inventariet', equip: 'tar på utrustning', area: 'går till nästa område', boss: 'möter bossen',
  pause: 'pausar spelet', assets: 'granskar grafiken', readability: 'mäter grafiken på dator och mobil', moments: 'spelar upp de stora stunderna', slotplay: 'snurrar och räknar om varje runda', death: 'låter spelaren dö', restart: 'startar om'
};
export function playtestStatusLabel(event) {
  if (event?.type === 'gameplay.playtest_started') return 'Speltestaren spelar bygget · ' + (event.claimCount ?? 0) + ' funktioner att bevisa';
  if (event?.type === 'gameplay.playtest_scenario_started') return 'Speltestaren ' + (SCENARIO_TEXT[event.scenario] ?? 'spelar') + ' · ' + event.index + '/' + event.count;
  if (event?.type === 'gameplay.playtest_budget_exhausted') return 'Speltest pausat · tidsbudgeten tog slut, återstående funktioner är ej testade';
  if (event?.type === 'gameplay.playtest_completed') return 'Speltest klart · ' + (event.summary?.proven ?? 0) + ' av ' + (event.summary?.total ?? 0) + ' funktioner bevisade';
  return null;
}

/** Install NyaKit into the project workspace through the normal hashed write path. */
export function createGameRuntimeKitTool({ projectCoordinator, emit = () => {} }) {
  return {
    name: 'game_install_runtime_kit',
    description: 'Install or update NyaKit (' + GAME_RUNTIME_KIT_VERSION + ') as ' + GAME_RUNTIME_KIT_PATH + ' (or a given folder) in the project workspace. NyaKit removes generated sprite backgrounds and anchors sprites, turns pose variants into animations with procedural motion for single images, provides particles, light, fog, screen shake, damage numbers and WebAudio sound effects, and exposes the playtest contract via NyaKit.contract(...). Load it with a plain <script src> before the game code. Required for every new or materially changed game so the automatic playtest can prove visuals and gameplay.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: { type: 'object', properties: { directory: { type: 'string', pattern: '^(?:[A-Za-z0-9_-]+/){0,3}$', maxLength: 80 } }, additionalProperties: false },
    execute: async ({ directory = '' } = {}) => {
      const path = (directory || '') + GAME_RUNTIME_KIT_PATH;
      const content = gameRuntimeKitSource();
      let current = null;
      try { current = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 200 }); } catch { current = null; }
      const digest = createHash('sha256').update(content, 'utf8').digest('hex');
      if (current?.sha256 === digest) return { path, sha256: digest, version: GAME_RUNTIME_KIT_VERSION, unchanged: true, usage: kitUsage(path) };
      emit({ type: 'workspace.write_started', path, mode: current?.sha256 ? 'replace' : 'create' });
      const result = await projectCoordinator.writeWorkspaceFile({ path, content, mode: current?.sha256 ? 'replace' : 'create', expectedSha256: current?.sha256 ?? null });
      emit({ type: 'workspace.write_completed', path, sha256: result.sha256, version: result.version });
      return {
        path, sha256: result.sha256, version: GAME_RUNTIME_KIT_VERSION,
        usage: kitUsage(path)
      };
    }
  };
}

async function writeIfChanged(projectCoordinator, emit, path, content) {
  let current = null;
  try { current = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 200 }); } catch { current = null; }
  const digest = createHash('sha256').update(content, 'utf8').digest('hex');
  if (current?.sha256 === digest) return { path, sha256: digest, unchanged: true };
  emit({ type: 'workspace.write_started', path, mode: current?.sha256 ? 'replace' : 'create' });
  const result = await projectCoordinator.writeWorkspaceFile({ path, content, mode: current?.sha256 ? 'replace' : 'create', expectedSha256: current?.sha256 ?? null });
  emit({ type: 'workspace.write_completed', path, sha256: result.sha256, version: result.version });
  return { path, sha256: result.sha256 };
}

const pct = v => (Math.round(v * 10000) / 100).toFixed(2) + ' %';

/**
 * The slot Mathematician as a tool: validate a NyaSlot spec, tune its paytable to the target RTP,
 * price the feature buy, verify on a separate sample, and write slot-math.json (spec + report)
 * plus the NyaSlot engine into the project. The model designs the game; the engine owns the maths.
 */
export function createSlotDesignMathTool({ projectCoordinator, emit = () => {} }) {
  return {
    name: 'slot_design_math',
    description: 'Design-time maths for a slot NyaNinja builds. Pass a NyaSlot spec (schema "nyaslot/v1": grid {reels, rows}; money {currency, minorPerMajor, bets [minor units], defaultBet}; pays "lines" | "ways" | "cluster" | "anywhere" (+ lines for paylines, minCluster for clusters); tumble; symbols [{id, kind: high|low|wild|scatter|multiplier, weight (number or per reel), freeWeight?, pays {count: bet multiple}}]; freeSpins {trigger, spins, retrigger?}; multipliers {values [[value, weight]], in ["free"|"base"], accumulate}; maxWinMultiple; buy {cost}; targetRtp). The tool tunes only the paytable to the target RTP, prices the feature buy so it returns the same RTP, verifies on a separate sample and writes ' + GAME_SLOT_SPEC_PATH + ' and ' + GAME_SLOT_ENGINE_PATH + ' (' + GAME_SLOT_ENGINE_VERSION + '). Returns RTP with a 95 % interval, hit rate, feature frequency, volatility, max win and findings with fixes. Pass qualityProfile derived from this game’s creative contract when judging intended hit rate, feature pacing, top-end potential or buy return; omitted expectations are reported as measurements, never failed against universal studio thresholds. Never write slot maths by hand.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object' },
        targetRtp: { type: 'number', minimum: 0.8, maximum: 0.995 },
        directory: { type: 'string', pattern: '^(?:[A-Za-z0-9_-]+/){0,3}$', maxLength: 80 },
        tune: { type: 'boolean', description: 'false = only verify the spec as given (no paytable change).' },
        qualityProfile: {
          type: 'object',
          description: 'Optional game-specific expectations derived from the creative contract. Only supplied ranges are judged; never copy generic genre-wide targets.',
          properties: {
            rationale: { type: 'string', minLength: 1, maxLength: 500 },
            hitRateRange: { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 2, maxItems: 2 },
            featureIntervalSpins: { type: 'array', items: { type: 'number', minimum: 1 }, minItems: 2, maxItems: 2 },
            maxWinMultipleRange: { type: 'array', items: { type: 'number', minimum: 1 }, minItems: 2, maxItems: 2 },
            buyRtpRange: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 2, maxItems: 2 }
          },
          required: ['rationale'],
          additionalProperties: false
        }
      },
      required: ['spec'], additionalProperties: false
    },
    execute: async ({ spec, targetRtp, directory = '', tune = true, qualityProfile } = {}) => {
      try {
        nyaSlot().validate(spec);
        if (qualityProfile !== undefined) validateSlotQualityProfile(qualityProfile);
      } catch (error) {
        return { ok: false, error: error.code || 'NYASLOT_SPEC_INVALID', detail: String(error.message).slice(0, 200), hint: 'Fix the spec or game-specific quality profile and call slot_design_math again; nothing was written.' };
      }
      emit({ type: 'slot.math_started', game: spec.id, targetRtp: targetRtp ?? spec.targetRtp ?? null });
      // Budget sized for one Worker request (~12 s CPU); CI and offline proofs use larger samples.
      const budget = { rounds: 100000, featureRounds: 30000 };
      const { spec: finalSpec, report } = tune ? tuneSlotSpec(spec, { targetRtp, ...budget, seed: 'design:' + spec.id, qualityProfile })
        : { spec, report: verifySlotSpec(spec, { ...budget, seed: 'verify:' + spec.id, qualityProfile }) };
      const files = [
        await writeIfChanged(projectCoordinator, emit, directory + GAME_SLOT_SPEC_PATH, JSON.stringify({ spec: finalSpec, report }, null, 2) + '\n'),
        await writeIfChanged(projectCoordinator, emit, directory + GAME_SLOT_ENGINE_PATH, gameSlotEngineSource())
      ];
      emit({ type: 'slot.math_completed', game: finalSpec.id, rtp: report.rtp.estimate, ok: report.findings.ok, hitRate: report.base.hitRate,
        featureEvery: report.base.featureEvery, volatility: report.base.volatility, maxWinMultiple: report.base.maxWinMultiple, buyCost: report.buy?.cost ?? null });
      const b = report.base;
      return {
        ok: report.findings.ok, files: files.map(f => f.path),
        summary: {
          rtp: pct(report.rtp.estimate) + ' (95 %: ' + pct(report.rtp.ci95[0]) + '–' + pct(report.rtp.ci95[1]) + ', target ' + pct(report.targetRtp ?? report.rtp.estimate) + ')',
          hitRate: pct(b.hitRate), freeSpinsEvery: b.featureEvery ? '1 in ' + b.featureEvery : 'never', volatility: b.volatility,
          maxWinSeen: Math.round(b.maxWinMultiple) + '×', buy: report.buy ? report.buy.cost + '× bet, returns ' + pct(report.buy.rtp) : null,
          split: 'base ' + pct(report.rtp.baseComponent) + ' + feature ' + pct(report.rtp.estimate - report.rtp.baseComponent)
        },
        findings: report.findings.issues, fixes: report.findings.fixes,
        usage: {
          load: '<script src="' + directory + GAME_SLOT_ENGINE_PATH + '"></script>, then fetch("' + directory + GAME_SLOT_SPEC_PATH + '") and const engine = NyaSlot.create(json.spec).',
          spin: 'const round = engine.spin({ betMinor }) (or { betMinor, mode: "buy" }). Present round.base.steps (grid, wins with cells, tumbles), round.base.multipliers, round.free[] spin by spin, and round.totalWinMinor. Never compute a win in the client.',
          record: 'After presenting, call __NYANINJA_SLOT__.record(round, { win: winElement.textContent, balanceBeforeMinor, balanceAfterMinor, balance: balanceElement.textContent }) and once at start __NYANINJA_SLOT__.bind({ spin: spinButton, win: winElement, balance: balanceElement, idle: () => !spinning }). The playtester clicks spin for real and replays every recorded round against slot-math.json.',
          money: 'All amounts are integer minor units; show them with engine.format(minor, locale). Big wins: NyaMoments.bigWin({ amount: round.totalWinMinor / minorPerMajor, bet: betMinor / minorPerMajor }).'
        },
        certification: report.certification
      };
    }
  };
}

/** Install NyaMoments (big win, bonus intro, cluster, tease, multiplier, count-up) through the same hashed write path. */
export function createGameMomentsTool({ projectCoordinator, emit = () => {} }) {
  return {
    name: 'game_install_moments',
    description: 'Install or update NyaMoments (' + GAME_MOMENTS_VERSION + ') as ' + GAME_MOMENTS_PATH + ' (or a given folder). NyaMoments adds optional, game-specific milestone and action feedback on its own overlay: configurable achievement tiers, bonus/phase intro, area burst, anticipation cue, multiplier, impact and count-up. Choose only moments and vocabulary that exist in the owner-defined game; never invent mechanics to justify an effect. Configure labels, colours, thresholds, timing and locale from the game design; tap always skips, turbo and reduced-motion settings are respected, and every moment records telemetry the playtester measures. Use only for games that genuinely benefit from these effects.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: { type: 'object', properties: { directory: { type: 'string', pattern: '^(?:[A-Za-z0-9_-]+/){0,3}$', maxLength: 80 } }, additionalProperties: false },
    execute: async ({ directory = '' } = {}) => {
      const path = (directory || '') + GAME_MOMENTS_PATH;
      const content = gameMomentsSource();
      let current = null;
      try { current = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 200 }); } catch { current = null; }
      const digest = createHash('sha256').update(content, 'utf8').digest('hex');
      if (current?.sha256 === digest) return { path, sha256: digest, version: GAME_MOMENTS_VERSION, unchanged: true, usage: momentsUsage(path) };
      emit({ type: 'workspace.write_started', path, mode: current?.sha256 ? 'replace' : 'create' });
      const result = await projectCoordinator.writeWorkspaceFile({ path, content, mode: current?.sha256 ? 'replace' : 'create', expectedSha256: current?.sha256 ?? null });
      emit({ type: 'workspace.write_completed', path, sha256: result.sha256, version: result.version });
      return { path, sha256: result.sha256, version: GAME_MOMENTS_VERSION, usage: momentsUsage(path) };
    }
  };
}

function momentsUsage(path) {
  return {
    load: '<script src="' + path + '"></script> after nyaninja-kit.js and before the game script.',
    configure: "NyaMoments.configure({ locale: gameLocale, stage: gameStage, tiers: gameSpecificAchievementTiers, labels: gameSpecificLabels }) — derive every label, colour and threshold from the owner-defined game; omit currency unless the game has one. Set turbo only when the game exposes a turbo option. Keep titles readable on phone-sized screens.",
    moments: "Use NyaMoments.bigWin({ amount: settledReward, bet: rewardUnit }) only when the game has a real threshold-based reward; otherwise use NyaMoments.winCountUp(el, { to: progressValue, bet: progressUnit }) or a game-appropriate action cue. Use NyaMoments.bonusIntro({ count }) only for an actual bonus/phase transition, clusterBurst(cellsOrRects) for a real area clear, scatterTease(reelOrRect) only for an actual anticipation mechanic, multiplier(fromEl, toEl, { value }) only when the simulation applies a multiplier, and symbolLand(cells, { heavy }) for meaningful impacts. Never invent mechanics to justify an effect.",
    rules: 'Pass values from the authoritative game state, never from animation-side guesses. Do not start a new phase while a moment that blocks gameplay is busy. Never block pointer events above the overlay. The playtester checks the moments that the game actually uses at desktop and phone sizes; unused moment types remain unused.'
  };
}

function kitUsage(path) {
  return {
          load: '<script src="' + path + '"></script> before the game script (or copy into public/ for bundlers).',
          sprites: "await NyaKit.loadSprite('hero', 'assets/hero.jpg', { height: 96 }); // removes flat background, trims, foot anchor. Tiles: { kind: 'tile' } (seams fixed). Prefer the verified game_asset_sequence descriptor directly: await NyaKit.loadAnimation('hero', { walk: sequenceDescriptor, attack: attackDescriptor }, { height: 96 }); each descriptor carries frames, its own fps, loop and optional normalized pivot. Keep each compiled frame's assetId and sha256 fields intact: NyaKit carries those exact identities into render.animationFrames when that frame is actually drawn, so Browser Run can connect the immutable asset record to observed gameplay use. One-shot attacks/deaths set loop:false; idle/walk usually loop:true. Legacy URL arrays remain supported but cannot provide hash-bound asset provenance unless assetEvidence is supplied to loadSprite.",
          draw: "NyaKit.draw(ctx, 'hero', x, y, { type: 'player', state: 'walk'|'attack'|'hit'|'death'|'idle', animationId: entity.id, flip, scale, flash }); type names the entity ('enemy:ghoul', 'boss', 'loot:sword'). Never draw named entities as plain arcs/rects; if you must, call NyaKit.drawShapeEntity(type) so the playtest reports it.",
          effects: 'NyaKit.particles.emit/update/draw, NyaKit.lighting(ctx,w,h,lights), NyaKit.fog(ctx,w,h), NyaKit.juice.shake/number/update/draw/applyShake, NyaKit.sfx("swing"|"hit"|"kill"|"pickup"|"levelup"|"hurt"|"death"|"step"|"boss"|"door"|"ui"), NyaKit.pattern(ctx, tileId).',
          contract: 'NyaKit.contract({ seed, canvas, worldToCanvas: (x,y)=>({x,y}), controls: { attack: "mouse"|"Space", interact: "KeyE", inventory: "KeyI", pause: "Escape", restart: "KeyR" }, snapshot: () => state, arrange: name => bool }) — see game production guidance for the state shape and arrange names.',
          play: 'Optional, only when this game needs them: NyaKit.createControls({ move: { left:["KeyA","ArrowLeft"], right:["KeyD","ArrowRight"], up:["KeyW","ArrowUp"], down:["KeyS","ArrowDown"] }, actions: { strike: { keys:["Space"], label: "the game’s own verb" } }, touch: true }), NyaKit.createCamera({ lerp, deadzone, bounds }), NyaKit.createActionClock({ windupMs, activeMs, recoveryMs }). Timings, labels and keys come from this game. Do not mount touch controls or a default action HUD unless the game contract requires them.'
        };
}

const ASSET_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function boundModelIdentity(row) {
  return Boolean(row && typeof row.assetId === 'string' && ASSET_ID.test(row.assetId) &&
    typeof row.sha256 === 'string' && DIGEST.test(row.sha256));
}

function boundModelRowsFromBuild(build) {
  const sources = [
    build?.assetAudit?.boundModelEvidence,
    build?.browserEvidence?.boundModels,
    build?.claimLedger?.boundModels,
    build?.boundModels
  ];
  for (const rows of sources) {
    if (!Array.isArray(rows) || !rows.length) continue;
    const models = rows.filter(boundModelIdentity)
      .slice(0, 64)
      .map(row => ({
        assetId: row.assetId, sha256: row.sha256,
        loaded: row.loaded === true,
        instantiated: row.instantiated === true,
        sceneAttached: row.sceneAttached === true,
        meshCount: Number(row.meshCount) || 0,
        ...(typeof row.gameObjectId === 'string' ? { gameObjectId: row.gameObjectId } : {})
      }));
    if (models.length) return models;
  }
  return [];
}

function artifactDigestOf(row) {
  return row?.artifactDigest ?? row?.artifactManifest?.artifactDigest ?? row?.input?.evidence?.digests?.artifact ?? null;
}

function buildForArtifact({ artifactDigest, build, journal, previous }) {
  if (typeof artifactDigest !== 'string' || !DIGEST.test(artifactDigest)) return null;
  if (build?.artifactManifest?.artifactDigest === artifactDigest) return build;
  const rows = [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(journal?.entries) ? journal.entries : [])];
  for (const row of rows.slice(-32).reverse()) {
    const output = row?.output;
    if (output?.schema === 'nyaninja/project-build-result/v1' && output.artifactManifest?.artifactDigest === artifactDigest) {
      return output;
    }
  }
  return null;
}

function sceneIdForArtifact(args) {
  const found = buildForArtifact(args);
  const sceneId = found?.claimLedger?.sceneId ?? found?.browserEvidence?.sceneId ?? found?.sceneId ?? null;
  return typeof sceneId === 'string' && sceneId.length > 0 ? sceneId : null;
}

function verifiedReceiptIds({ journal, previous }) {
  const rows = [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(journal?.entries) ? journal.entries : [])];
  const ids = [];
  for (const row of rows.slice(-64)) {
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    for (const value of [row.attemptId, row.output?.attemptId, row.output?.buildAttemptId, row.output?.correctionId, row.id, row.hash]) {
      if (typeof value === 'string' && value.length >= 2 && value.length <= 160) ids.push(value);
    }
  }
  return ids;
}

function boundModelsForObservation({ artifactDigest, build, journal, previous }) {
  const exact = buildForArtifact({ artifactDigest, build, journal, previous });
  if (exact) {
    const current = boundModelRowsFromBuild(exact);
    if (current.length) return current;
  }
  const rows = [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(journal?.entries) ? journal.entries : [])];
  for (const row of rows.slice(-32).reverse()) {
    if (!Array.isArray(row?.boundModels) || !row.boundModels.length) continue;
    if (artifactDigestOf(row) !== artifactDigest) continue;
    const models = boundModelRowsFromBuild({ boundModels: row.boundModels });
    if (models.length) return models;
  }
  return [];
}

async function readWorkspaceJson(coordinator, path) {
  if (typeof coordinator?.readWorkspaceFile !== 'function') return null;
  let offset = 0;
  let content = '';
  let sha256 = null;
  for (;;) {
    let file = null;
    try { file = await coordinator.readWorkspaceFile({ path, offset, maxChars: 24000 }); }
    catch { return null; }
    if (!file || typeof file.content !== 'string') return null;
    if (sha256 && file.sha256 !== sha256) return null;
    sha256 = file.sha256;
    content += file.content;
    if (file.nextOffset == null) break;
    offset = file.nextOffset;
  }
  try { return JSON.parse(content); }
  catch { return null; }
}

function recordedParentDigest(revision) {
  return typeof revision?.parentSha256 === 'string' && DIGEST.test(revision.parentSha256) ? revision.parentSha256
    : typeof revision?.previousSha256 === 'string' && DIGEST.test(revision.previousSha256) ? revision.previousSha256
      : null;
}

function productionReceiptForDigest({ journal, previous, assetId, sha256 }) {
  const rows = [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(journal?.entries) ? journal.entries : [])];
  for (const row of rows.slice(-64).reverse()) {
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const output = row.output && typeof row.output === 'object' ? row.output : {};
    const digest = [output.sha256, output.glbSha256, output.chatAsset?.sha256, output.assetRevision?.glbSha256]
      .find(value => typeof value === 'string' && DIGEST.test(value));
    const id = output.assetId ?? output.chatAsset?.assetId ?? output.assetRevision?.assetId ?? null;
    if (digest !== sha256 || id !== assetId) continue;
    const receipt = [row.attemptId, output.attemptId, output.buildAttemptId, output.correctionId, row.id, row.hash]
      .find(value => typeof value === 'string' && value.length >= 2 && value.length <= 160);
    if (receipt) return receipt;
  }
  return null;
}

async function dnaParentDigest({ coordinator, assetId, sha256 }) {
  const pointer = await readWorkspaceJson(coordinator, 'assets/construction/dna/by-asset/' + assetId + '.json');
  const versionId = typeof pointer?.versionId === 'string' && DIGEST.test(pointer.versionId) ? pointer.versionId : null;
  if (!versionId || pointer?.glbSha256 !== sha256) return null;
  const sidecar = await readWorkspaceJson(coordinator, 'assets/construction/dna/' + versionId + '.json');
  if (sidecar?.revision?.glbSha256 !== sha256) return null;
  const parentVersionId = typeof sidecar?.revision?.parentVersionId === 'string' && DIGEST.test(sidecar.revision.parentVersionId)
    ? sidecar.revision.parentVersionId : null;
  if (!parentVersionId) return null;
  const parent = await readWorkspaceJson(coordinator, 'assets/construction/dna/' + parentVersionId + '.json');
  return typeof parent?.revision?.glbSha256 === 'string' && DIGEST.test(parent.revision.glbSha256)
    ? parent.revision.glbSha256
    : typeof parent?.glbSha256 === 'string' && DIGEST.test(parent.glbSha256) ? parent.glbSha256 : null;
}

async function assetRevisionLineageFromStore({ coordinator, projectId, assetIds, journal, previous }) {
  const lineage = [];
  if (!projectId || typeof coordinator?.getProjectAsset !== 'function' ||
      typeof coordinator?.getProjectAssetRevision !== 'function') return lineage;
  for (const assetId of [...new Set(assetIds)].slice(0, 32)) {
    let current = null;
    try { current = await coordinator.getProjectAsset({ projectId, assetId }); }
    catch { current = null; }
    const version = Number(current?.version);
    if (!Number.isSafeInteger(version) || version < 1) continue;
    for (let next = 1; next <= Math.min(version, 64); next++) {
      let revision = null;
      try { revision = await coordinator.getProjectAssetRevision({ projectId, assetId, version: next }); }
      catch { revision = null; }
      const sha256 = typeof revision?.sha256 === 'string' && DIGEST.test(revision.sha256) ? revision.sha256
        : typeof revision?.glbSha256 === 'string' && DIGEST.test(revision.glbSha256) ? revision.glbSha256
          : null;
      if (!sha256) continue;
      const previousSha256 = recordedParentDigest(revision) ?? await dnaParentDigest({ coordinator, assetId, sha256 });
      const receiptId = productionReceiptForDigest({ journal, previous, assetId, sha256 });
      if (previousSha256 && receiptId) lineage.push({ assetId, sha256, previousSha256, receiptId });
    }
  }
  return lineage;
}

/** One signed evidence entry per real playtest. Historical entries can be
 * baselines only, never evidence of the current revision. */
export async function observeGameBuild({ build, contract, fence, journal, coordinator, previous = [],
  rollbackRetestBaseline = null, currentAssetDigest, isAvailable, emit }) {
  const ledger = boundGameLedger(build);
  const manifest = build.artifactManifest;
  const revision = build.workspaceRevision;
  if (!fence || build.schema !== 'nyaninja/project-build-result/v1' || !ledger?.scenarioDigest || !ledger.contractPresent || !contract?.digest ||
      ledger.requirementContractDigest !== contract.digest || !ledger.claims.length ||
      build.status !== 'commands_passed' || build.workspaceIntegrityStatus !== 'verified' ||
      build.artifactStatus !== 'captured' || manifest.workspaceRevision !== revision ||
      manifest.planDigest !== build.planDigest || build.browserEvidence?.artifactDigest !== manifest.artifactDigest ||
      build.browserEvidence.status !== 'inspected' || build.browserStatus !== 'inspected' ||
      !['verified','not_applicable'].includes(build.assetAudit?.status) ||
      build.artifactPreview?.status !== 'available' || !Number.isFinite(build.artifactPreview.expiresAt) || build.artifactPreview.expiresAt <= Date.now() ||
      typeof coordinator.attestGameplayObservation !== 'function' ||
      await currentAssetDigest() !== build.assetInventoryDigest) return null;
  const claims = ledger.claims.map(({ id, status }) => ({ id, status }));
  const boundModelRuntimeDigest = Number(build.assetAudit?.boundModelEvidenceCount) > 0 &&
    typeof build.assetAudit?.boundModelRuntimeDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(build.assetAudit.boundModelRuntimeDigest)
    ? build.assetAudit.boundModelRuntimeDigest : null;
  const observationEnvironmentDigest = boundModelRuntimeDigest
    ? createHash('sha256').update(build.assetInventoryDigest + ':' + boundModelRuntimeDigest).digest('hex')
    : build.assetInventoryDigest;
  const entry = await coordinator.attestGameplayObservation({
    fence, revision, artifactDigest: manifest.artifactDigest, planDigest: build.planDigest,
    assetInventoryDigest: observationEnvironmentDigest, scenarioDigest: ledger.scenarioDigest, contractDigest: contract.digest, claims
  });
  const receipt = await journal.append(entry);
  const read = async row => {
    const evidence = row.input?.evidence;
    if (row.kind !== 'evidence' || evidence?.subject?.type !== 'artifact_playtest' ||
        row.projectId !== fence.projectId || evidence.projectId !== row.projectId ||
        evidence.missionId !== row.missionId || evidence.runId !== row.runId ||
        evidence.digests?.evaluator !== ledger.scenarioDigest || evidence.references?.[0]?.digest !== contract.digest ||
        await coordinator.verifyGameplayObservation(row) !== true) return null;
    return {
      schema: ledger.schema, projectId: row.projectId, revision: Number(evidence.subject.id),
      artifactDigest: evidence.digests.artifact, scenarioDigest: evidence.digests.evaluator,
      environmentDigest: evidence.digests.environment,
      sceneId: sceneIdForArtifact({ artifactDigest: evidence.digests.artifact, build, journal, previous }),
      status: 'observed', claims: evidence.references.map(ref => ({id:ref.id, status:ref.kind})),
      boundModels: boundModelsForObservation({
        artifactDigest: evidence.digests.artifact, build, journal, previous
      })
    };
  };
  const candidate = await read(receipt);
  if (!candidate || receipt.runId !== fence.runId || receipt.missionId !== fence.missionId || candidate.revision !== revision || candidate.artifactDigest !== ledger.artifactDigest ||
      JSON.stringify(candidate.claims) !== JSON.stringify(claims) ||
      entry.input.evidence.digests.source !== build.planDigest ||
      entry.input.evidence.digests.environment !== observationEnvironmentDigest) return null;
  candidate.boundModels = boundModelRowsFromBuild(build);
  candidate.environmentDigest = entry.input.evidence.digests.environment;
  candidate.sceneId = sceneIdForArtifact({ artifactDigest: candidate.artifactDigest, build, journal, previous });

  // Prefer the last fully proven control. A regression must not become the
  // new standard just because the next build follows it chronologically.
  const history = [...previous, ...journal.entries].filter(row => row.kind === 'evidence' &&
    row.input?.evidence?.subject?.type === 'artifact_playtest' && row.hash !== receipt.hash);
  let baseline = null;
  for (const row of history.slice(-16).reverse()) {
    const prior = await read(row);
    if (!prior || prior.revision >= revision || prior.artifactDigest === candidate.artifactDigest) continue;
    // A restore must be judged against the authenticated control it restored.
    // Never fall back to the rejected experiment when that control is absent.
    if (rollbackRetestBaseline) {
      if (prior.revision !== rollbackRetestBaseline.revision ||
          prior.artifactDigest !== rollbackRetestBaseline.artifactDigest) continue;
      baseline = prior;
      break;
    }
    if (prior.claims.every(c => c.status === 'proven')) { baseline = prior; break; }
    baseline ??= prior;
  }
  const lineage = baseline ? await assetRevisionLineageFromStore({
    coordinator, projectId: fence.projectId, journal, previous,
    assetIds: [...(baseline.boundModels ?? []), ...(candidate.boundModels ?? [])].map(row => row.assetId)
  }) : [];
  const comparison = baseline ? compareGameplayRealityRuns({
    baseline, candidate, lineage, verifiedReceipts: verifiedReceiptIds({ journal, previous })
  }) : null;
  const regressions = comparison?.regressions.map(row => row.id) ?? [];
  const objectives = contract.objectives;
  const bindings = objectives.map(objective => ({
    objectiveId: objective.id, claimIds: ['project:' + objective.id], impact: 1
  }));
  const actions = bindings.flatMap(({objectiveId, claimIds:[id]}, index) => {
    const claim = claims.find(row => row.id === id);
    if (claim?.status === 'proven') return [];
    const regression = regressions.includes(id);
    const tool = claim?.status === 'failed' ? 'workspace_search' : 'game_inspect_project';
    return [{ id: 'inspect.' + index, type: 'inspect', tool, objectiveId,
      description: 'Trace the source and input path for ' + objectiveId,
      rationale: regression ? 'Previously proven behavior regressed.' : 'The playtest did not prove this objective.',
      confidence: 1, expectedGain: regression ? 1 : 0.6, cost: 0.2, dependenciesReady: isAvailable(tool),
      evidenceRefs: ['playtest:' + candidate.artifactDigest + ':' + id] }];
  });
  const {decision, fidelity} = buildGameplayRealityFeedback({ ledger, contract: {intent:contract.intent.slice(0,4000),objectives}, bindings, actions });
  const recommendation = regressions.length ? 'retain_baseline'
    : !comparison || decision.status !== 'no_open_evidence_gaps' || ledger.verdict !== 'proven' || fidelity.unproven.length
      ? 'collect_evidence' : comparison.recommendation;
  emit({type:'gameplay.quality_decision_recorded',qualityDecision:decision,status:decision.status,
    name:decision.selected?.tool ?? 'game_quality_director',action:decision.selected?.id ?? decision.status});
  return {
    observation: receipt.id, revision, artifactDigest: candidate.artifactDigest,
    scenarioDigest: candidate.scenarioDigest, baselineDigest: baseline?.artifactDigest ?? null,
    baselineRevision: baseline?.revision ?? null, recommendation, regressions,
    comparisonStatus: comparison?.status ?? null,
    baselineClaims: baseline?.claims ?? null,
    assetComparison: comparison?.assetComparison ?? null,
    improvements: comparison?.improvements.map(row => row.id) ?? [],
    unresolved: comparison?.unresolved.map(row => row.id) ?? [],
    selected: decision.selected, fidelity, promotionAuthorized:false
  };
}

const QUALITY_TOOL = /^[a-z][a-z0-9_]{1,63}$/;

function qualityActionAttempted(rows, index, tool) {
  return rows.slice(index + 1).some(row => row?.kind === 'tool' && row.name === tool && row.status !== 'duplicate');
}

/** Advisory projection of a bound quality decision. Never authorizes the selected tool. */
function projectQualityFeedback(quality, rows, index, revision) {
  const selectedTool = typeof quality?.selected?.tool === 'string' && QUALITY_TOOL.test(quality.selected.tool)
    ? quality.selected.tool : null;
  const attempted = selectedTool ? qualityActionAttempted(rows, index, selectedTool) : false;
  return {
    ...quality,
    revision: Number.isSafeInteger(quality?.revision) ? quality.revision : revision,
    authority: 'advisory_only',
    promotionAuthorized: false,
    toolHints: selectedTool && !attempted ? [selectedTool] : [],
    selectedActionReceipt: selectedTool ? (attempted ? 'recorded' : 'not_run') : 'not_applicable'
  };
}

const BOUND_MODEL_DEFECTS = new Set([
  'bound_model_not_instantiated', 'bound_model_hash_mismatch', 'bound_model_provenance_mismatch'
]);

export function constructionTargetFromBuild(build) {
  const artifactDigest = build?.artifactManifest?.artifactDigest ?? build?.claimLedger?.artifactDigest ?? null;
  const items = Array.isArray(build?.assetAudit?.items) ? build.assetAudit.items : [];
  const defect = items.find(item => BOUND_MODEL_DEFECTS.has(item?.status) &&
    typeof item.assetId === 'string' && item.assetId &&
    typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256));
  if (!defect || typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) return null;
  return Object.freeze({
    assetId: defect.assetId,
    sha256: defect.sha256,
    gameObjectId: typeof defect.gameObjectId === 'string' ? defect.gameObjectId : null,
    status: defect.status,
    artifactDigest
  });
}

export function gameFeedback(rows, revision, prior, contractDigest) {
  const { build, ledger, index, changedAfter } = latestBuildLedger(rows);
  const constructionTarget = !changedAfter && revision === build?.workspaceRevision
    ? constructionTargetFromBuild(build) : null;
  const withTarget = value => constructionTarget
    ? { ...(value ?? { revision }), constructionTarget }
    : value;
  const chain = build?.observationChain && !changedAfter && revision === build.workspaceRevision
    ? compactObservation(build.observationChain) : null;
  const artifactDigest = build?.artifactManifest?.artifactDigest;
  const spatial = !changedAfter && revision === build?.workspaceRevision && /^[a-f0-9]{64}$/.test(artifactDigest ?? '')
    ? rows.slice(index + 1).findLast(row => row?.kind === 'tool' && row.name === 'gameplay_probe_artifact' &&
        row.status === 'ok' && row.output?.artifactDigest === artifactDigest &&
        row.output?.scope !== 'exploration_only' && row.output?.spatialObservation?.status === 'observed')?.output.spatialObservation
    : null;
  const withChain = value => chain || spatial ? { ...(value ?? { revision }),
    ...(chain ? { observationChain: chain } : {}),
    ...(spatial ? { spatialDiagnostic: { artifactDigest, causalVerification: 'not_run',
      comparisons: spatial.comparisons?.slice(0, 12) ?? [] } } : {}) } : value;
  if ((changedAfter && rows.slice(index + 1).some(row => row.name !== 'game_register_requirements' && projectMutation(row))) ||
      (build?.qualityFeedback && (changedAfter || revision !== build.workspaceRevision))) {
    return {revision, next:'verify_changed_source'};
  }
  if (index >= 0) {
    if (!ledger || ledger.requirementContractDigest !== contractDigest || !build.qualityFeedback) return withTarget(withChain(null));
    if (build.qualityFeedback.revision != null && build.qualityFeedback.revision !== revision) {
      return { revision, next: 'verify_changed_source' };
    }
    if (build.qualityFeedback.artifactDigest && build.qualityFeedback.artifactDigest !== ledger.artifactDigest) {
      return withTarget(withChain(null));
    }
    return withTarget(withChain(projectQualityFeedback(build.qualityFeedback, rows, index, revision)));
  }
  // The coordinator returned authenticated history for the same project and
  // contract. A new run must build again to prove its current state.
  const history = prior?.input?.evidence;
  if (!history || history.references[0]?.digest !== contractDigest) return null;
  return { revision, next:'inspect_prior_findings', historicalOnly:true,
    previousRevision:Number(history.subject.id), previousArtifact:history.digests.artifact,
    unresolved:history.references.filter(row => row.kind !== 'proven').map(row => row.id) };
}
