/**
 * Glue between the proof-carrying game ledger and the one Mission Core:
 * the finish guard, the answer policy, studio labels and the NyaKit installer.
 * Nothing here runs its own loop or journal; it reads receipts the agent loop
 * already wrote and returns decisions for it.
 */
import { extractGameClaims, unprovenClaimsInAnswer, ledgerAnswerSection } from '../core/game-claim-ledger.mjs';
import { createHash } from 'node:crypto';
import { gameRuntimeKitSource, GAME_RUNTIME_KIT_PATH, GAME_RUNTIME_KIT_VERSION } from '../core/game-runtime-kit.mjs';
import { gameMomentsSource, GAME_MOMENTS_PATH, GAME_MOMENTS_VERSION } from '../core/game-moments.mjs';

const WRITE_TOOLS = new Set(['workspace_write_file', 'workspace_append_file', 'workspace_restore_file', 'workspace_delete_file', 'workspace_edit_file', 'game_install_runtime_kit', 'game_install_moments']);
const isOkTool = (receipt, name) => receipt?.kind === 'tool' && receipt.status === 'ok' && (!name || receipt.name === name);
const mutated = receipt => {
  if (!isOkTool(receipt)) return false;
  if (WRITE_TOOLS.has(receipt.name)) return true;
  if (receipt.name === 'terminal_exec') {
    const sync = receipt.output?.workspaceSync;
    return Boolean(sync && ((sync.saved?.length ?? 0) || (sync.deleted?.length ?? 0)));
  }
  return false;
};

/** Latest project_build receipt index and its ledger (if it carried one). */
export function latestBuildLedger(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    if (isOkTool(rows[index], 'project_build') && rows[index].output?.schema === 'nyaninja/project-build-result/v1' && rows[index].output?.mode !== 'blocked') {
      return { index, build: rows[index].output, ledger: rows[index].output?.claimLedger ?? null, changedAfter: rows.slice(index + 1).some(mutated), closingRetest: rows[index].closingRetest === true };
    }
  }
  return { index: -1, build: null, ledger: null, changedAfter: rows.some(mutated) };
}

/**
 * Finish guard for game missions: the run may not end while the newest source
 * was never built and playtested, and gets one chance to repair failed claims
 * while build budget remains.
 */
export function createGameFinishGuard({ goal, buildsRemaining }) {
  const claims = extractGameClaims(goal);
  if (!claims.length) return null;
  let repairNudged = false;
  return receipts => {
    const latest = latestBuildLedger(receipts);
    const remaining = typeof buildsRemaining === 'function' ? buildsRemaining() : 0;
    const wroteAnything = (Array.isArray(receipts) ? receipts : []).some(mutated);
    if (!wroteAnything) return null;
    if (remaining <= 0) return null;
    if (latest.index < 0) {
      return { reason: 'GAME_NEVER_BUILT', message: 'You wrote game files but never ran project_build. Build now: the build runs the automatic playtest against your prompt claims. Only then answer, and only claim features the ledger proves.' };
    }
    if (latest.changedAfter) {
      return { reason: 'GAME_CHANGED_AFTER_BUILD', message: 'You changed files after the last project_build, so the final version was never built or playtested. Run project_build once more now (the playtest runs automatically), then answer from its ledger.' };
    }
    const ledger = latest.ledger;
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
export function needsClosingRetest(receipts, goal) {
  if (!extractGameClaims(goal).length) return false;
  const rows = Array.isArray(receipts) ? receipts : [];
  if (!rows.some(mutated)) return false;
  const latest = latestBuildLedger(rows);
  return latest.index < 0 || latest.changedAfter;
}

/** The receipt the closing retest appends; shaped like any other project_build receipt. */
export function closingRetestReceipt(output) {
  return { kind: 'tool', name: 'project_build', status: 'ok', output, closingRetest: true };
}

/** Wrap the chat answer policy: unproven game features may not be presented as working. */
export function withGameLedgerAnswerPolicy(basePolicy) {
  const ledgerOf = receipts => latestBuildLedger(receipts).ledger;
  return {
    async validate(text, receipts) {
      const base = await basePolicy.validate(text, receipts);
      const ledger = ledgerOf(receipts);
      const violations = ledger ? unprovenClaimsInAnswer(text, ledger) : [];
      if (!violations.length) return base;
      return { ok: false, violations: [...(base?.violations ?? []), ...violations,
        'GAME_LEDGER: only these features are proven: ' + ledger.claims.filter(row => row.status === 'proven').map(row => row.id).join(', ') + '. Describe the rest as not working yet.'] };
    },
    strip: (text, receipts, violations) => basePolicy.strip(text, receipts, (violations ?? []).filter(item => !/^(UNPROVEN_GAME_CLAIM|GAME_LEDGER)/.test(item)))
  };
}

/** Deterministic owner-facing protocol appended to the final answer when a ledger exists. */
export function appendLedgerToAnswer(answer, receipts) {
  const latest = latestBuildLedger(receipts);
  if (!latest.ledger) return answer;
  const section = ledgerAnswerSection(latest.ledger);
  const note = latest.changedAfter ? '\n\n_Obs: filer ändrades efter sista bygget, så protokollet gäller versionen före de ändringarna._'
    : latest.closingRetest ? '\n\n_Slutkontroll: NyaNinja byggde och speltestade den sista versionen automatiskt innan körningen stoppade. Protokollet ovan gäller den versionen och väger tyngre än texten före det._' : '';
  return String(answer ?? '').trimEnd() + '\n\n' + section + note;
}

const SCENARIO_TEXT = {
  boot: 'startar spelet', move: 'går runt med WASD', chase: 'ser om fienderna jagar', attack: 'attackerar en fiende', kill: 'försöker besegra en fiende',
  pickup: 'plockar upp loot', inventory: 'öppnar inventariet', equip: 'tar på utrustning', area: 'går till nästa område', boss: 'möter bossen',
  pause: 'pausar spelet', assets: 'granskar grafiken', readability: 'mäter grafiken på dator och mobil', moments: 'spelar upp de stora stunderna', death: 'låter spelaren dö', restart: 'startar om'
};
export function playtestStatusLabel(event) {
  if (event?.type === 'gameplay.playtest_started') return 'Speltestaren spelar bygget · ' + (event.claimCount ?? 0) + ' funktioner att bevisa';
  if (event?.type === 'gameplay.playtest_scenario_started') return 'Speltestaren ' + (SCENARIO_TEXT[event.scenario] ?? 'spelar') + ' · ' + event.index + '/' + event.count;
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

/** Install NyaMoments (big win, bonus intro, cluster, tease, multiplier, count-up) through the same hashed write path. */
export function createGameMomentsTool({ projectCoordinator, emit = () => {} }) {
  return {
    name: 'game_install_moments',
    description: 'Install or update NyaMoments (' + GAME_MOMENTS_VERSION + ') as ' + GAME_MOMENTS_PATH + ' (or a given folder). NyaMoments draws the memorable moments of a slot or arcade game on its own overlay, with studio timing built in: tiered big win (BIG → MEGA → EPIC → LEGENDARY) that counts to the exact amount, free-spins intro, cluster burst, scatter tease, flying multiplier, symbol land and win count-up; tap always skips, turbo halves, reduced motion is respected, and every moment records telemetry the playtester measures. Required for every slot game and for any game with big reward moments.',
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
    configure: "NyaMoments.configure({ locale: 'sv-SE', currency: 'kr', stage: boardElement, tiers: [{ id: 'big', label: 'BIG WIN', x: 10, color: '#ffcf3f' }, ...], labels: { freeSpins: 'FREE SPINS', tapToStart: 'TAP TO START' } }) — set turbo: true when the player turns turbo on. Keep tier labels short (phone titles must stay ≥ 34 px).",
    moments: "await NyaMoments.bigWin({ amount: settledWin, bet }) when settledWin/bet reaches the first tier (returns null below it; then use NyaMoments.winCountUp(el, { to: settledWin, bet })). await NyaMoments.bonusIntro({ count: spins }). NyaMoments.clusterBurst(cellsOrRects), NyaMoments.scatterTease(reelOrRect) while the last reel lingers, NyaMoments.multiplier(fromEl, toEl, { value }), NyaMoments.symbolLand(cells, { heavy }). Targets may be DOM elements or viewport rects.",
    rules: 'Always pass the exact settled win from the round result (never an animation-side value). Do not start the next spin while NyaMoments.busy is true. Never block pointer events above the overlay. The playtester rehearses the moments at desktop and 390 × 844 and checks pacing, skip latency, title size, frame times and that the final amount equals the win.'
  };
}

function kitUsage(path) {
  return {
          load: '<script src="' + path + '"></script> before the game script (or copy into public/ for bundlers).',
          sprites: "await NyaKit.loadSprite('hero', 'assets/hero.jpg', { height: 96 }); // removes flat background, trims, foot anchor. Tiles: { kind: 'tile' } (seams fixed). Poses: await NyaKit.loadAnimation('hero', { idle: [...], walk: [...], attack: [...] }, { height: 96 }).",
          draw: "NyaKit.draw(ctx, 'hero', x, y, { type: 'player', state: 'walk'|'attack'|'hit'|'death'|'idle', flip, scale, flash }); type names the entity ('enemy:ghoul', 'boss', 'loot:sword'). Never draw named entities as plain arcs/rects; if you must, call NyaKit.drawShapeEntity(type) so the playtest reports it.",
          effects: 'NyaKit.particles.emit/update/draw, NyaKit.lighting(ctx,w,h,lights), NyaKit.fog(ctx,w,h), NyaKit.juice.shake/number/update/draw/applyShake, NyaKit.sfx("swing"|"hit"|"kill"|"pickup"|"levelup"|"hurt"|"death"|"step"|"boss"|"door"|"ui"), NyaKit.pattern(ctx, tileId).',
          contract: 'NyaKit.contract({ seed, canvas, worldToCanvas: (x,y)=>({x,y}), controls: { attack: "mouse"|"Space", interact: "KeyE", inventory: "KeyI", pause: "Escape", restart: "KeyR" }, snapshot: () => state, arrange: name => bool }) — see game production guidance for the state shape and arrange names.'
        };
}
