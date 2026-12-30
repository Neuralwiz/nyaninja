import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { GAMEPLAY_KEYS, isProjectResourceError } from './artifact-gameplay-probe.mjs';
import { screenshotIssue } from '../../core/screenshot-image.mjs';
import { PLAYTEST_SCENARIOS, DEFAULT_CONTROLS, scenariosForClaims, evaluateClaimLedger } from '../../core/game-claim-ledger.mjs';
import { inspectRenderedFrames } from '../../core/game-rendered-visuals.mjs';
import { validateGameRequirementContract } from '../../core/game-requirement-contract.mjs';

/**
 * Autonomous playtester: drives the exact signed build artifact in Browser Run
 * with real CDP keyboard and mouse input, one bounded call per scenario, and
 * records the game's own state snapshots plus screenshot frames. Frames are
 * captured at the exact moment inside the scenario and parked in the page,
 * then fetched one per call (Browser Run passes a screenshot through intact
 * only when it is the whole result).
 */
export const PLAYTEST_KEYS = Object.freeze({
  ...GAMEPLAY_KEYS,
  KeyI: { key: 'i', code: 'KeyI', virtualKeyCode: 73 },
  KeyJ: { key: 'j', code: 'KeyJ', virtualKeyCode: 74 },
  KeyK: { key: 'k', code: 'KeyK', virtualKeyCode: 75 },
  KeyP: { key: 'p', code: 'KeyP', virtualKeyCode: 80 },
  KeyC: { key: 'c', code: 'KeyC', virtualKeyCode: 67 },
  Tab: { key: 'Tab', code: 'Tab', virtualKeyCode: 9 },
  Digit5: { key: '5', code: 'Digit5', virtualKeyCode: 53 }
});
const FRAME_PRIORITY = ['start', 'attack-1', 'attack-2', 'contact-sheet', 'phone', 'readability-desktop', 'moment-phone', 'moment-desktop', 'kill', 'boss', 'inventory', 'area', 'death', 'restart', 'attack-3', 'move', 'pause'];
const MAX_FRAMES = 14;
const SHA256 = /^[a-f0-9]{64}$/;
const safeLabel = value => /^[a-z0-9-]{1,32}$/.test(value);
export const REHEARSABLE_MOMENTS = Object.freeze(['bigWin', 'bonusIntro', 'clusterBurst', 'scatterTease', 'multiplier']);

export const ASSET_SCENARIO = Object.freeze([{ op: 'contactSheet', show: true }, { op: 'wait', ms: 150 }, { op: 'shot', label: 'contact-sheet' }, { op: 'contactSheet', show: false }, { op: 'snap', label: 'assets' }]);

// In-page helpers, stringified into every scenario program.
const PAGE_PRUNE = "(() => { const g = (window.NyaKit && window.NyaKit.harness ? window.NyaKit.harness() : null) || window.__NYANINJA_GAMEPLAY__; if (!g) return JSON.stringify({ contract: false }); let s; try { s = typeof g.snapshot === 'function' ? g.snapshot() : typeof g.getState === 'function' ? g.getState() : g.state; } catch (e) { return JSON.stringify({ contract: true, error: String(e && e.message || e).slice(0, 160) }); } if (!s || typeof s !== 'object') return JSON.stringify({ contract: true, error: 'SNAPSHOT_EMPTY' });" +
  " const pick = (o, keys) => { if (!o || typeof o !== 'object') return o; const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = typeof o[k] === 'object' && o[k] !== null && !Array.isArray(o[k]) ? JSON.parse(JSON.stringify(o[k]).slice(0, 600).replace(/[^}\\]\"0-9a-z]*$/i, '') || 'null') : o[k]; return r; };" +
  " const ent = ['id','type','hp','maxHp','alive','state','x','y','distance','screen','present','phase','pattern','patternsSeen','engaged','level','xp','attacks','equipped','name'];" +
  " const arr = (a, n) => Array.isArray(a) ? a.slice(0, n).map(e => pick(e, ent)) : a;" +
  " const num = v => typeof v === 'number' && isFinite(v) ? v : undefined; const out = { scene: s.scene, state: typeof s.state === 'string' ? s.state : undefined, paused: s.paused, score: s.score, balanceMinor: num(s.balanceMinor), betMinor: num(s.betMinor), balance: num(s.balance), credit: num(s.credit), bet: num(s.bet), spinning: typeof s.spinning === 'boolean' ? s.spinning : undefined, seed: g.seed ?? s.seed, player: pick(s.player, ent.concat(['position','worldX','worldY','health','maxHealth','equipment'])), enemies: arr(s.enemies, 12), combat: s.combat, stats: s.stats, progression: s.progression, collisions: s.collisions," +
  " loot: s.loot && { dropped: s.loot.dropped, pickedUp: s.loot.pickedUp, onGround: arr(s.loot.onGround, 6) }, inventory: s.inventory && { open: s.inventory.open, items: arr(s.inventory.items, 10), equipped: s.inventory.equipped, pickedUp: s.inventory.pickedUp }, equipment: s.equipment, area: pick(s.area, ['id','index','count','name','visited']), level: pick(s.level, ['id','index','count']), room: pick(s.room, ['id','index','count'])," +
  " boss: pick(s.boss, ent), game: pick(s.game, ['state','restartCount','restarts','deaths','paused','secretsFound','won']), ui: pick(s.ui, ['inventoryOpen','menuOpen','paused']), audio: s.audio, render: s.render && { entityModes: s.render.entityModes, animStates: s.render.animStates, animationFrames: s.render.animationFrames, assets: Array.isArray(s.render.assets) ? s.render.assets.slice(0, 16).map(a => ({ id: a.id, kind: a.kind, url: a.url, assetEvidence: a.assetEvidence, keyed: a.keyed, hadAlpha: a.hadAlpha, edgeOpaqueCoverage: a.edgeOpaqueCoverage, canvasCoverage: a.canvasCoverage, issues: a.issues })) : undefined, particles: s.render.particles, lightPasses: s.render.lightPasses, readability: s.render.readability && s.render.readability.measuring ? { viewport: s.render.readability.viewport, measuring: true, entities: Object.fromEntries(Object.entries(s.render.readability.entities || {}).slice(0, 8)) } : undefined } };" +
  " const candidate = g.testPlan && typeof g.testPlan === 'object' ? g.testPlan : null; const encoded = candidate ? JSON.stringify(candidate) : ''; let projectState = null; try { const stateText = JSON.stringify(s); if (stateText && stateText.length <= 3500) projectState = JSON.parse(stateText); } catch {} const state = projectState && typeof projectState === 'object' && !Array.isArray(projectState) ? { ...out, ...projectState } : out; " +
  // Preserve actual frame identities for the ledger and asset audit. Never truncate
  // serialized JSON or invent partial animation evidence to fit the transport.
  " const result = { contract: true, controls: g.controls || null, testPlan: encoded.length > 0 && encoded.length <= 5000 ? candidate : null, state }; let text = JSON.stringify(result);" +
  " if (text.length > 9000 && state.render?.animationFrames) { delete state.render.animationFrames; text = JSON.stringify(result); }" +
  " return text.length <= 9000 ? text : JSON.stringify({ contract: true, error: 'SNAPSHOT_TOO_LARGE' }); })()";

/** One scenario = one Browser Run call. The first call navigates to the artifact. */
export function buildPlaytestScenarioCode(artifactUrl, scenarioId, ops, { navigate = false } = {}) {
  let target;
  try {
    const url = new URL(artifactUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || artifactUrl.length > 4096) throw new Error('invalid');
    target = url;
  } catch { throw new Error('PLAYTEST_URL_INVALID'); }
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(scenarioId) || !Array.isArray(ops) || ops.length < 1 || ops.length > 40) throw new Error('PLAYTEST_SCENARIO_INVALID');
  const validateOps = (list, depth = 0) => {
    if (!Array.isArray(list) || list.length < 1 || list.length > 40 || depth > 2) throw new Error('PLAYTEST_OPS_INVALID');
    for (const op of list) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('PLAYTEST_OP_INVALID');
      if (op.op === 'key' && (!Object.hasOwn(PLAYTEST_KEYS, op.key) || (op.ms != null && (!Number.isSafeInteger(op.ms) || op.ms < 40 || op.ms > 1500)))) throw new Error('PLAYTEST_KEY_NOT_ALLOWED');
      if (op.op === 'control' && (!/^[a-z][a-z0-9_-]{0,31}$/.test(op.name || '') || (op.ms != null && (!Number.isSafeInteger(op.ms) || op.ms < 40 || op.ms > 1500)))) throw new Error('PLAYTEST_CONTROL_INVALID');
      if (op.op === 'wait' && (!Number.isSafeInteger(op.ms) || op.ms < 0 || op.ms > 5000)) throw new Error('PLAYTEST_WAIT_INVALID');
      if (op.op === 'snap' && !safeLabel(op.label)) throw new Error('PLAYTEST_SNAPSHOT_LABEL_INVALID');
      if (op.op === 'repeat') {
        if (!Array.isArray(op.body) || !Number.isSafeInteger(op.times) || op.times < 1 || op.times > 20 ||
          (op.until != null && (!Array.isArray(op.until) || op.until.length < 1 || op.until.length > 4 || !op.until.every(path => typeof path === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(path))))) throw new Error('PLAYTEST_REPEAT_INVALID');
        validateOps(op.body, depth + 1);
      }
      if (op.op === 'shot' && !safeLabel(op.label)) throw new Error('PLAYTEST_SHOT_LABEL_INVALID');
      if (op.op === 'mouse' && !['enemy', 'boss', 'loot', 'center', 'restart', 'item'].includes(op.target)) throw new Error('PLAYTEST_MOUSE_TARGET_INVALID');
      if (op.op === 'arrange' && !/^[a-z][a-z0-9_-]{0,39}$/.test(op.name || '')) throw new Error('PLAYTEST_ARRANGE_INVALID');
      if (op.op === 'waitUntil' && (!Array.isArray(op.paths) || op.paths.length < 1 || op.paths.length > 4 ||
        !op.paths.every(path => typeof path === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(path)) ||
        !Array.isArray(op.equals) || op.equals.length > 12 || !Number.isSafeInteger(op.ms) || op.ms < 100 || op.ms > 10000)) throw new Error('PLAYTEST_WAIT_UNTIL_INVALID');
      if (op.op === 'viewport' && op.reset !== true && !(Number.isSafeInteger(op.width) && op.width >= 320 && op.width <= 1920 &&
        Number.isSafeInteger(op.height) && op.height >= 480 && op.height <= 1400)) throw new Error('PLAYTEST_VIEWPORT_INVALID');
      if (op.op === 'rehearse' && !(safeLabel(op.label) && Array.isArray(op.names) && op.names.length >= 1 && op.names.length <= 6 &&
        op.names.every(name => REHEARSABLE_MOMENTS.includes(name)) && (op.shot == null || safeLabel(op.shot)) &&
        (op.tapAfterMs == null || (Number.isSafeInteger(op.tapAfterMs) && op.tapAfterMs >= 100 && op.tapAfterMs <= 10000 && op.shot == null)) &&
        (op.shotAtMs == null || (Number.isSafeInteger(op.shotAtMs) && op.shotAtMs >= 100 && op.shotAtMs <= 20000)))) throw new Error('PLAYTEST_REHEARSE_INVALID');
      if (op.op === 'slotSpins' && !(safeLabel(op.label) && Number.isSafeInteger(op.count) && op.count >= 1 && op.count <= 20)) throw new Error('PLAYTEST_SLOT_SPINS_INVALID');
      if (!['key', 'control', 'mouse', 'arrange', 'wait', 'snap', 'shot', 'repeat', 'waitUntil', 'start', 'contactSheet', 'measure', 'viewport', 'rehearse', 'slotSpins'].includes(op.op)) throw new Error('PLAYTEST_OP_INVALID');
    }
  };
  validateOps(ops);
  const installProbe = "(() => { if (window.__nyaPlaytest) return; const st = window.__nyaPlaytest = { pageErrors: [], consoleErrors: [], resourceErrors: [], keyDown: 0, keyUp: 0, frames: 0, maxGap: 0 }; const push = (l, v) => { if (l.length < 20) l.push(String(v || 'unknown').slice(0, 300)); };" +
    " addEventListener('error', e => { if (e.target && e.target !== window) push(st.resourceErrors, e.target.src || e.target.href || e.target.tagName); else push(st.pageErrors, e.message); }, true);" +
    " addEventListener('unhandledrejection', e => push(st.pageErrors, e.reason && e.reason.stack || e.reason)); const ce = console.error; console.error = (...a) => { push(st.consoleErrors, a.join(' ')); return ce.apply(console, a); };" +
    " addEventListener('keydown', () => { st.keyDown++; }, true); addEventListener('keyup', () => { st.keyUp++; }, true);" +
    " let last = performance.now(); const tick = now => { const dt = Math.max(0, now - last); last = now; st.frames++; if (dt > st.maxGap) st.maxGap = dt; requestAnimationFrame(tick); }; requestAnimationFrame(tick); })();";
  return [
    'async () => {',
    'const call = (method, params = {}, timeoutMs = 10000) => browser.cdp({ method, params, sessionId: "active", timeoutMs });',
    'const delay = ms => new Promise(r => setTimeout(r, ms));',
    'const KEYS = ' + JSON.stringify(PLAYTEST_KEYS) + ';',
    'const DEFAULTS = ' + JSON.stringify(DEFAULT_CONTROLS) + ';',
    'const evalValue = async expression => { const r = await call("Runtime.evaluate", { expression, returnByValue: true }); return r?.result?.result?.value ?? r?.result?.value ?? null; };',
    'const read = async () => { const v = await evalValue(' + JSON.stringify(PAGE_PRUNE) + '); try { return typeof v === "string" ? JSON.parse(v) : { contract: false }; } catch { return { contract: false }; } };',
    'let START_PENDING = false;',
    'const out = { type: "playtest_scenario", scenario: ' + JSON.stringify(scenarioId) + ', snaps: [], shots: [], trace: [], arrangeResults: {}, arranged: false, contract: false, controls: null };',
    'const evalAwait = async (expression, timeoutMs) => { const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs); return r?.result?.result?.value ?? r?.result?.value ?? null; };',
    navigate ? [
      'await call("Page.enable"); await call("Runtime.enable");',
      'await call("Page.addScriptToEvaluateOnNewDocument", { source: ' + JSON.stringify(installProbe) + ' });',
      'await call("Page.navigate", { url: ' + JSON.stringify(target.toString()) + ' }, 30000);',
      'const deadline = Date.now() + 9000; let ready = false;',
      'while (Date.now() < deadline) { const v = await evalValue("JSON.stringify({ r: document.readyState, c: Boolean(window.__NYANINJA_GAMEPLAY__), u: location.href })"); try { const p = JSON.parse(v); if (p.r === "complete" && p.c) { ready = true; break; } if (p.r === "complete" && Date.now() > deadline - 5000) { ready = true; } } catch {} await delay(250); }',
      'out.pageLoaded = ready;'
    ].join('\n') : '',
    'const loc = await evalValue("location.origin + location.pathname");',
    'if (loc !== ' + JSON.stringify(target.origin + target.pathname) + ') throw new Error("PLAYTEST_ARTIFACT_ORIGIN_MISMATCH");',
    'let last = await read(); out.contract = last.contract === true; out.controls = last.controls || null; out.testPlan = last.testPlan || null;',
    // An earlier scenario may have killed the player (enemies keep attacking). Precondition repair is a
    // fresh reload of the same artifact, never a state edit, and it is recorded in the trace.
    (scenarioId !== 'restart' && scenarioId !== 'boot') ? 'if (/^(dead|gameover|game_over|död|death|lost)$/.test(String(last.state && (last.state.scene || last.state.state || (last.state.game && last.state.game.state)) || "").toLowerCase())) { await call("Page.reload", {}, 30000); const until = Date.now() + 8000; while (Date.now() < until) { const r = await evalValue("document.readyState + (window.__NYANINJA_GAMEPLAY__ ? \':c\' : \'\')"); if (r === "complete:c") break; await delay(200); } out.trace.push("reloaded-after-death"); out.reloaded = true; last = await read(); START_PENDING = true; }' : '',
    // Baselines belong to the document that will receive this scenario's input.
    // A reload resets the probe, and loading gaps before readiness are not gameplay stalls.
    'const keys0 = await evalValue("JSON.stringify({ d: (window.__nyaPlaytest && window.__nyaPlaytest.keyDown) || 0, u: (window.__nyaPlaytest && window.__nyaPlaytest.keyUp) || 0 })"); let keyStart = { d: 0, u: 0 }; try { keyStart = JSON.parse(keys0) || keyStart; } catch {}',
    'await evalValue("(() => { const p = window.__nyaPlaytest; if (p) { p.frames = 0; p.maxGap = 0; } return true; })()");',
    'const controlKeys = name => { const declared = out.controls && out.controls[name]; const fallback = out.testPlan ? [] : (DEFAULTS[name] || []); const list = (Array.isArray(declared) ? declared : declared ? [declared] : fallback).filter(k => k === "mouse" || Object.prototype.hasOwnProperty.call(KEYS, k)); return list.length ? list.slice(0, 2) : fallback; };',
    'const press = async (name, ms) => { const k = KEYS[name]; if (!k) return; await call("Input.dispatchKeyEvent", { type: "keyDown", key: k.key, code: k.code, windowsVirtualKeyCode: k.virtualKeyCode, text: k.key.length === 1 ? k.key : undefined }); try { await delay(ms); } finally { await call("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.virtualKeyCode }); } await delay(60); };',
    'const click = async (x, y) => { x = Math.round(x); y = Math.round(y); await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); await call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 }); await delay(50); await call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 }); await delay(40); };',
    'const elementCenter = async selectorSource => { const v = await evalValue("(() => { const visible = el => el && el.getClientRects().length > 0 && !el.disabled; const el = (" + selectorSource + ")(visible); if (!el) return null; const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()"); try { return v ? JSON.parse(v) : null; } catch { return null; } };',
    'const RESTART_FIND = ' + JSON.stringify("visible => [...document.querySelectorAll('[data-action=\"restart\"], #restart, #restartButton, #restart-button')].find(visible) || [...document.querySelectorAll('button')].find(el => visible(el) && /restart|starta om|börja om|spela igen|omstart|play again|try again/i.test(el.textContent || ''))") + ';',
    'const START_FIND = ' + JSON.stringify("visible => [...document.querySelectorAll('[data-action=\"start\"], #start, #startButton, #start-button, #play')].find(visible) || [...document.querySelectorAll('button')].find(el => visible(el) && /start|spela|börja|stig ner|begin|play|enter/i.test(el.textContent || ''))") + ';',
    'const ITEM_FIND = ' + JSON.stringify("visible => [...document.querySelectorAll('[data-action=\"equip\"], [data-item-slot], .inventory-slot, .item-slot')].find(visible)") + ';',
    'const viewport = async () => { const v = await evalValue("JSON.stringify({ w: innerWidth, h: innerHeight })"); try { return JSON.parse(v); } catch { return { w: 1280, h: 720 }; } };',
    'const at = (o, p) => p.split(".").reduce((n, k) => n && typeof n === "object" ? n[k] : undefined, o);',
    'const target = async name => { last = await read(); const s = last.state || {}; if (name === "center") { const v = await viewport(); return { x: v.w / 2, y: v.h / 2 }; }',
    ' if (name === "enemy") { const list = (s.enemies || []).filter(e => e && e.alive !== false && e.screen && Number.isFinite(e.screen.x)); const px = s.player && s.player.x, py = s.player && s.player.y; list.sort((a, b) => Math.hypot((a.x ?? 0) - px, (a.y ?? 0) - py) - Math.hypot((b.x ?? 0) - px, (b.y ?? 0) - py)); return list[0] ? list[0].screen : null; }',
    ' if (name === "boss") return s.boss && s.boss.screen || null; if (name === "loot") { const l = s.loot && (s.loot.onGround || []).find(i => i && i.screen); return l ? l.screen : null; }',
    ' if (name === "restart") return await elementCenter(RESTART_FIND); if (name === "item") return await elementCenter(ITEM_FIND); return null; };',
    'const run = async list => { for (const op of list) {',
    ' if (op.op === "snap") { last = await read(); out.snaps.push({ label: op.label, state: last.state || null, error: last.error || null }); }',
    ' else if (op.op === "wait") await delay(op.ms);',
    ' else if (op.op === "key") { await press(op.key, op.ms || 120); out.trace.push(op.key); }',
    ' else if (op.op === "control") { for (const k of controlKeys(op.name)) { if (k === "mouse") continue; await press(k, op.ms || 90); out.trace.push(op.name + ":" + k); } }',
    ' else if (op.op === "mouse") { const p = await target(op.target); if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) { await click(p.x, p.y); out.trace.push("click:" + op.target); } else out.trace.push("click:" + op.target + ":unavailable"); }',
    ' else if (op.op === "arrange") { const r = await evalValue("(() => { const g = (window.NyaKit && window.NyaKit.harness ? window.NyaKit.harness() : null) || window.__NYANINJA_GAMEPLAY__; if (!g || typeof g.arrange !== \\"function\\") return \\"unavailable\\"; try { return g.arrange(" + JSON.stringify(op.name) + ") ? \\"ok\\" : \\"refused\\"; } catch (e) { return \\"error\\"; } })()"); out.arrangeResults[op.name] = r === "ok"; if (r === "ok") out.arranged = true; await delay(80); }',
    ' else if (op.op === "start") { last = await read(); const scene = String(last.state && (last.state.scene || last.state.state) || "").toLowerCase(); const btn = await elementCenter(START_FIND); if (btn) { await click(btn.x, btn.y); out.trace.push("click:start"); } const v = await viewport(); if (!btn) await click(v.w / 2, v.h / 2); if (!btn && /title|menu|start|intro|meny/.test(scene)) { for (const k of controlKeys("start")) await press(k, 90); } }',
    ' else if (op.op === "repeat") { let base; if (op.until) { const s0 = (last = await read()).state; base = op.until.map(p => at(s0, p)).find(Number.isFinite); } for (let i = 0; i < op.times; i++) { await run(op.body); if (op.until) { const s = (last = await read()).state; const v = op.until.map(p => at(s, p)).find(Number.isFinite); if (Number.isFinite(v) && Number.isFinite(base) && v > base) break; } } }',
    ' else if (op.op === "waitUntil") { const end = Date.now() + op.ms; while (Date.now() < end) { const s = (last = await read()).state; const v = op.paths.map(p => at(s, p)).find(x => x !== undefined); if (op.equals.includes(String(v).toLowerCase())) break; await delay(250); } }',
    ' else if (op.op === "measure") { const v = await evalValue("(() => { try { return Boolean(window.NyaKit && window.NyaKit.measureReadability && window.NyaKit.measureReadability(" + (op.on ? "true" : "false") + ") === " + (op.on ? "true" : "false") + "); } catch (e) { return false; } })()"); out.trace.push("measure:" + (op.on ? "on" : "off") + (v ? "" : ":unavailable")); }',
    ' else if (op.op === "viewport") { if (op.reset) await call("Emulation.clearDeviceMetricsOverride"); else await call("Emulation.setDeviceMetricsOverride", { width: op.width, height: op.height, deviceScaleFactor: 2, mobile: op.mobile === true }); out.trace.push("viewport:" + (op.reset ? "reset" : op.width + "x" + op.height)); }',
    // rehearse: the page's own NyaMoments plays its moments; a frame is taken mid-sequence; the telemetry rows come back.
    ' else if (op.op === "rehearse") { const ok = await evalValue("(() => { const m = window.__NYANINJA_MOMENTS__; if (!m || typeof m.rehearse !== \\"function\\") return false; window.__nyaRehearsal = Promise.resolve(m.rehearse(" + JSON.stringify(op.names) + ", {})).then(rows => JSON.stringify((rows || []).slice(0, 12))).catch(e => JSON.stringify([{ name: \\"rehearse\\", error: String(e && e.message || e).slice(0, 120) }])); return true; })()"); if (!ok) { out.trace.push("rehearse:" + op.label + ":unavailable"); continue; } if (op.shot) { await delay(op.shotAtMs || 1500); await run([{ op: "shot", label: op.shot }]); } if (op.tapAfterMs) { await delay(op.tapAfterMs); const vp = await viewport(); await click(vp.w / 2, vp.h / 2); out.trace.push("tap:" + op.label); } const v = await evalAwait("window.__nyaRehearsal", 60000); let rows = []; try { rows = JSON.parse(v || "[]"); } catch {} (out.moments = out.moments || {})[op.label] = Array.isArray(rows) ? rows : []; out.trace.push("rehearse:" + op.label + ":" + (Array.isArray(rows) ? rows.length : 0)); }',
    // slotSpins: a real click on the bound spin button; big-win overlays are tapped through; the page's recorded rounds come back.
    ' else if (op.op === "slotSpins") { const bound = await evalValue("(() => { const s = window.__NYANINJA_SLOT__; return Boolean(s && s.ui && s.ui.spin && typeof s.ui.spin.getBoundingClientRect === \\"function\\" && Array.isArray(s.rounds)); })()"); if (!bound) { out.trace.push("slot:" + op.label + ":unbound"); continue; } let done = 0; for (let i = 0; i < op.count; i++) { const before = await evalValue("window.__NYANINJA_SLOT__.rounds.length"); let p = null; try { p = JSON.parse(await evalValue("(() => { const b = window.__NYANINJA_SLOT__.ui.spin.getBoundingClientRect(); return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }); })()") || "null"); } catch {} if (!p || !(p.w > 0 && p.h > 0)) { out.trace.push("slot:" + op.label + ":hidden"); break; } await click(p.x, p.y); const t0 = Date.now(); let n = before; while (Date.now() - t0 < 25000) { await delay(250); n = await evalValue("window.__NYANINJA_SLOT__.rounds.length"); const busy = await evalValue("Boolean(window.NyaMoments && window.NyaMoments.busy)"); if (busy) { const vp = await viewport(); await click(vp.w / 2, vp.h / 2); continue; } const idle = await evalValue("(() => { const u = window.__NYANINJA_SLOT__.ui; return !u.idle || Boolean(u.idle()); })()"); if (n > before && idle) break; } if (n > before) done++; else { out.trace.push("slot:" + op.label + ":no-round-" + i); break; } } let list = []; try { list = JSON.parse(await evalValue("JSON.stringify(window.__NYANINJA_SLOT__.rounds.slice(-" + Math.max(1, op.count) + "))") || "[]"); } catch {} (out.slotRounds = out.slotRounds || {})[op.label] = done ? list.slice(-done) : []; out.trace.push("slot:" + op.label + ":" + done); }',
    ' else if (op.op === "contactSheet") { await evalValue("(() => { const g = (window.NyaKit && window.NyaKit.harness ? window.NyaKit.harness() : null) || window.__NYANINJA_GAMEPLAY__; try { if (window.NyaKit && window.NyaKit.contactSheet) window.NyaKit.contactSheet(" + (op.show ? "true" : "false") + "); else if (g && g.contactSheet && " + (op.show ? "true" : "false") + ") g.contactSheet(); } catch (e) {} return true; })()"); }',
    ' else if (op.op === "shot") { const v = await viewport(); const shot = await call("Page.captureScreenshot", { format: "jpeg", quality: 55, fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width: v.w, height: v.h, scale: Math.min(1, 640 / Math.max(1, v.w)) } }, 15000); const data = shot?.data ?? shot?.result?.data; if (typeof data === "string" && data.length > 100) { await evalValue("(window.__nyaShots = window.__nyaShots || {})[" + JSON.stringify(op.label) + "] = " + JSON.stringify(data) + ", true"); out.shots.push(op.label); } }',
    '} };',
    'try { if (START_PENDING) await run([{ op: "start" }, { op: "wait", ms: 400 }]); await run(' + JSON.stringify(ops) + '); } catch (e) { out.error = String(e && e.message || e).slice(0, 160); }',
    'const errs = await evalValue("JSON.stringify(window.__nyaPlaytest || {})"); try { out.page = JSON.parse(errs); } catch { out.page = {}; }',
    'const runtime = await evalValue("JSON.stringify((() => { try { const p = window.__nyaPlaytest || {}; const canvases = [...document.querySelectorAll(\'canvas\')].slice(0, 4).map(c => { const r = c.getBoundingClientRect(); const s = getComputedStyle(c); return { width: Math.round(r.width), height: Math.round(r.height), visible: r.width > 0 && r.height > 0 && s.display !== \'none\' && s.visibility !== \'hidden\' && Number(s.opacity) !== 0, inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth }; }); return { frames: p.frames || 0, maxGapMs: Number.isFinite(p.maxGap) ? Math.round(p.maxGap) : null, canvases, viewport: { w: innerWidth, h: innerHeight }, keys: { d: p.keyDown || 0, u: p.keyUp || 0 } }; } catch { return null; } })())"); try { const rawRuntime = JSON.parse(runtime); if (rawRuntime) { rawRuntime.input = { keyDown: Math.max(0, (rawRuntime.keys?.d || 0) - (keyStart.d || 0)), keyUp: Math.max(0, (rawRuntime.keys?.u || 0) - (keyStart.u || 0)) }; delete rawRuntime.keys; out.runtime = rawRuntime; } else out.runtime = null; } catch { out.runtime = null; }',
    'try { out.boundModels = JSON.parse(await evalAwait("(async()=>{try{const s=window.__NYANINJA_BOUND_MODELS__;if(!s||!Array.isArray(s.models))return null;const scene=[window.scene,window.__NYANINJA_SCENE__].find(s=>s&&Array.isArray(s.children))||null;const ren=window.renderer||window.__NYANINJA_RENDERER__;const framed=!ren||!(ren.info&&ren.info.render)||ren.info.render.frame>0;const u32=(b,o)=>(b[o]|b[o+1]<<8|b[o+2]<<16|b[o+3]<<24)>>>0;const geom=async(path,sha)=>{if(!path||!crypto||!crypto.subtle)return null;const raw=String(path);let res=await fetch(raw,{cache:\'no-store\'});if(!res.ok)res=await fetch(raw.indexOf(\'public/\')===0?raw.slice(7):\'public/\'+raw,{cache:\'no-store\'});if(!res.ok)return null;const buf=await res.arrayBuffer();const b=new Uint8Array(buf);const hex=[...new Uint8Array(await crypto.subtle.digest(\'SHA-256\',buf))].map(x=>x.toString(16).padStart(2,\'0\')).join(\'\');if(hex!==sha||b.length<28)return null;const n=u32(b,12);if(u32(b,16)!==0x4e4f534a||20+n>b.length)return null;let j=\'\';for(let i=0;i<n;i++)j+=String.fromCharCode(b[20+i]);const d=JSON.parse(j),out=[];for(const m of d.meshes||[])for(const p of m.primitives||[]){const pos=d.accessors&&d.accessors[p.attributes&&p.attributes.POSITION];const idx=p.indices==null?null:d.accessors&&d.accessors[p.indices];if(pos&&pos.count>0)out.push([pos.count,idx&&idx.count||0]);}return out;};const count=(row,meshes)=>{if(!scene||!framed||!meshes||!meshes.length)return 0;let n=0;const walk=node=>{if(!node||typeof node!==\'object\')return;const pos=node.geometry&&node.geometry.attributes&&node.geometry.attributes.position;const idx=node.geometry&&node.geometry.index;const vc=pos&&(pos.count|| (pos.array?pos.array.length/3:0));const ic=idx&&(idx.count|| (idx.array?idx.array.length:0));const id=(node.userData&&node.userData.assetId)||node.assetId;const hash=(node.userData&&node.userData.sha256)||node.sha256;const oid=(node.userData&&node.userData.gameObjectId)||node.gameObjectId||node.name;if(node.visible!==false&&id===row.assetId&&hash===row.sha256&&oid===row.gameObjectId&&meshes.some(m=>m[0]===vc&&(!m[1]||m[1]===ic)))n++;if(Array.isArray(node.children))node.children.forEach(walk);};walk(scene);return n;};const models=[];for(const m of s.models.slice(0,16)){const meshes=m&&m.loaded===true?await geom(m.path,m.sha256):null;const meshCount=m?count(m,meshes):0;models.push({assetId:m&&m.assetId,sha256:m&&m.sha256,gameObjectId:m&&m.gameObjectId,loaded:!!(m&&m.loaded),instantiated:meshCount>0,sceneAttached:meshCount>0,meshCount,status:meshCount>0?\'instantiated\':(m&&m.status)});}return JSON.stringify({status:s.status||null,models});}catch{return null;}})()", 15000)); } catch { out.boundModels = null; }',
    'out.testPlan = last.testPlan || out.testPlan || null; if (JSON.stringify(out).length > 22000) { for (const s of out.snaps.slice(0, -1)) if (s.state) delete s.state.render; }',
    'if (await evalValue("location.origin + location.pathname") !== ' + JSON.stringify(target.origin + target.pathname) + ') throw new Error("PLAYTEST_ARTIFACT_ORIGIN_MISMATCH");',
    'return out;',
    '}'
  ].filter(Boolean).join('\n');
}

export function buildPlaytestFrameFetchCode(label) {
  if (!safeLabel(label)) throw new Error('PLAYTEST_SHOT_LABEL_INVALID');
  const expression = '(window.__nyaShots || {})[' + JSON.stringify(label) + '] || ""';
  return 'async () => { const r = await browser.cdp({ method: "Runtime.evaluate", params: { expression: ' + JSON.stringify(expression) + ', returnByValue: true }, sessionId: "active", timeoutMs: 10000 }); const data = r?.result?.result?.value ?? r?.result?.value ?? ""; return { type: "browser_screenshot", mediaType: "image/jpeg", data: typeof data === "string" ? data : "" }; }';
}

function validateProjectPlanOps(ops, depth = 0, budget = { count: 0, durationMs: 0, shots: 0 }) {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > 40 || depth > 2) throw new Error('PROJECT_TEST_PLAN_INVALID');
  budget.count += ops.length;
  if (budget.count > 120) throw new Error('PROJECT_TEST_PLAN_BUDGET');
  for (const op of ops) {
    if (!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('PROJECT_TEST_PLAN_OP_INVALID');
    let cost = 0;
    if (op.op === 'repeat') {
      if (!Number.isSafeInteger(op.times) || op.times < 1 || op.times > 12 || !Array.isArray(op.body)) throw new Error('PROJECT_TEST_PLAN_REPEAT_INVALID');
      if (op.until != null && (!Array.isArray(op.until) || op.until.length < 1 || op.until.length > 4 || !op.until.every(path => typeof path === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(path)))) throw new Error('PROJECT_TEST_PLAN_PATH_INVALID');
      const before = budget.durationMs, beforeCount = budget.count, beforeShots = budget.shots;
      validateProjectPlanOps(op.body, depth + 1, budget);
      const bodyCost = budget.durationMs - before;
      const bodyCount = budget.count - beforeCount, bodyShots = budget.shots - beforeShots;
      budget.durationMs += bodyCost * (op.times - 1);
      budget.count += bodyCount * (op.times - 1);
      budget.shots += bodyShots * (op.times - 1);
      if (budget.count > 120 || budget.shots > 12) throw new Error('PROJECT_TEST_PLAN_BUDGET');
    } else if (op.op === 'key') {
      if (!Object.hasOwn(PLAYTEST_KEYS, op.key) || !Number.isSafeInteger(op.ms ?? 120) || (op.ms ?? 120) < 40 || (op.ms ?? 120) > 1500) throw new Error('PROJECT_TEST_PLAN_KEY_INVALID');
      cost = (op.ms ?? 120) + 60;
    } else if (op.op === 'control') {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(op.name || '') || !Number.isSafeInteger(op.ms ?? 90) || (op.ms ?? 90) < 40 || (op.ms ?? 90) > 1500) throw new Error('PROJECT_TEST_PLAN_CONTROL_INVALID');
      cost = (op.ms ?? 90) * 2 + 120;
    } else if (op.op === 'wait') {
      if (!Number.isSafeInteger(op.ms) || op.ms < 0 || op.ms > 5000) throw new Error('PROJECT_TEST_PLAN_WAIT_INVALID');
      cost = op.ms;
    } else if (op.op === 'snap' || op.op === 'shot') {
      if (!safeLabel(op.label)) throw new Error('PROJECT_TEST_PLAN_LABEL_INVALID');
      if (op.op === 'shot' && ++budget.shots > 12) throw new Error('PROJECT_TEST_PLAN_FRAME_BUDGET');
      if (op.op === 'shot') cost = 1000;
    } else if (op.op === 'mouse') {
      if (!['enemy', 'boss', 'loot', 'center', 'restart', 'item'].includes(op.target)) throw new Error('PROJECT_TEST_PLAN_MOUSE_INVALID');
      cost = 150;
    } else if (op.op === 'arrange') {
      if (!/^[a-z][a-z0-9_-]{0,39}$/.test(op.name || '')) throw new Error('PROJECT_TEST_PLAN_ARRANGE_INVALID');
      cost = 80;
    } else if (op.op === 'waitUntil') {
      if (!Array.isArray(op.paths) || op.paths.length < 1 || op.paths.length > 4 || !op.paths.every(path => typeof path === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(path)) ||
        !Array.isArray(op.equals) || op.equals.length > 12 || !Number.isSafeInteger(op.ms) || op.ms < 100 || op.ms > 10000) throw new Error('PROJECT_TEST_PLAN_WAIT_UNTIL_INVALID');
      cost = op.ms;
    } else if (op.op === 'start') cost = 1000;
    else throw new Error('PROJECT_TEST_PLAN_OP_NOT_ALLOWED');
    budget.durationMs += cost;
    if (budget.durationMs > 120000) throw new Error('PROJECT_TEST_PLAN_TIME_BUDGET');
  }
  return true;
}

const frameDigest = shot => (shot?.mediaType === 'image/jpeg' && !screenshotIssue(shot, 1_200_000))
  ? createHash('sha256').update(Buffer.from(shot.data, 'base64')).digest('hex') : null;

/**
 * Run the full playtest against a signed artifact and return the claim ledger plus frames.
 * executeBrowser(code) → { status:'completed', result } | { status:'error', error }
 */
export async function runArtifactPlaytest({ executeBrowser, artifactUrl, artifactDigest, claims, ownerGoal = '', requirementContract = null, slotSpec = null, emit = () => {}, maxMs = 150_000, now = () => Date.now() } = {}) {
  if (typeof executeBrowser !== 'function') throw new Error('PLAYTEST_BROWSER_REQUIRED');
  if (!SHA256.test(artifactDigest ?? '')) throw new Error('PLAYTEST_ARTIFACT_DIGEST_INVALID');
  const started = now();
  let validatedRequirements = null;
  if (requirementContract) {
    const intent = typeof requirementContract.intent === 'string' && requirementContract.intent.trim()
      ? requirementContract.intent : ownerGoal;
    const checked = validateGameRequirementContract({
      objectives: requirementContract.objectives,
      ...(requirementContract.gameDesign ? { gameDesign: requirementContract.gameDesign } : {})
    }, intent);
    if (requirementContract.schema !== checked.schema || requirementContract.sourceDigest !== checked.sourceDigest ||
        requirementContract.digest !== checked.digest) throw new Error('PLAYTEST_REQUIREMENT_CONTRACT_INVALID');
    validatedRequirements = checked;
  }
  const ids = scenariosForClaims(claims);
  let projectPlan = null;
  let projectPlanDigest = null;
  const wantsAssets = (claims ?? []).some(claim => ['raster_visuals', 'sprite_alpha', 'animation'].includes(claim.id));
  let plan = [...ids.filter(id => !['death', 'restart'].includes(id)), ...(wantsAssets ? ['assets'] : []), ...ids.filter(id => ['death', 'restart'].includes(id))];
  if (requirementContract && !plan.includes('boot')) plan.unshift('boot');
  let projectClaims = [];
  const run = { status: 'completed', scenarios: {}, pageErrors: [], contract: false, pageLoaded: false, seed: null, slotSpec, projectPlanStatus: 'not_provided' };
  const errorSet = new Set();
  const probes = [];
  const frames = [];
  emit({ type: 'gameplay.playtest_started', artifactDigest, scenarioCount: plan.length, claimCount: claims.length });
  for (let index = 0; index < plan.length; index++) {
    const id = plan[index];
    if (now() - started > maxMs) {
      run.incompleteReason = 'PLAYTEST_TIME_BUDGET';
      for (let pending = index; pending < plan.length; pending++) {
        const pendingId = plan[pending];
        run.scenarios[pendingId] ??= { snaps: [], shots: [], error: 'PLAYTEST_TIME_BUDGET' };
      }
      emit({ type: 'gameplay.playtest_budget_exhausted', artifactDigest, completedScenarioCount: index, remainingScenarioCount: plan.length - index });
      break;
    }
    // Slot play has its own evidence (recorded rounds replayed against the spec), so it does not need the snapshot contract.
    if (index > 0 && !run.contract && id !== 'slotplay') { run.scenarios[id] = { snaps: [], shots: [], error: 'PLAYTEST_CONTRACT_MISSING' }; continue; }
    emit({ type: 'gameplay.playtest_scenario_started', scenario: id, index: index + 1, count: plan.length });
    let result;
    try {
      const selectedOps = id === 'assets' ? ASSET_SCENARIO : (projectPlan?.scenarios?.[id] ?? projectPlan?.[id] ?? PLAYTEST_SCENARIOS[id]);
      const dynamicScenario = projectPlan?.scenarios && Object.hasOwn(projectPlan.scenarios, id) && !Object.hasOwn(PLAYTEST_SCENARIOS, id);
      const ops = dynamicScenario ? [{ op: 'snap', label: 'before' }, ...selectedOps, { op: 'snap', label: 'after' }] : selectedOps;
      result = await executeBrowser(buildPlaytestScenarioCode(artifactUrl, id, ops, { navigate: index === 0 }));
      const observed = result?.result;
      if (result?.status === 'completed' && observed?.scenario === id && !observed.error) {
        probes.push({ id, ops, controls: observed.controls ?? null, viewport: observed.runtime?.viewport ?? null });
      }
    } catch (error) {
      result = { status: 'error', error: /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? '')) ? error.message : 'PLAYTEST_BROWSER_FAILED' };
    }
    const raw = result?.status === 'completed' && result.result?.type === 'playtest_scenario' ? result.result : null;
    if (!raw) {
      run.scenarios[id] = { snaps: [], shots: [], error: String(result?.error ?? 'PLAYTEST_SCENARIO_FAILED').slice(0, 160) };
      if (index === 0) { run.status = 'failed'; run.reason = run.scenarios[id].error; }
    } else {
      if (index === 0) {
        run.contract = raw.contract === true; run.pageLoaded = raw.pageLoaded === true;
        const candidate = raw.testPlan;
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          try {
            const scenarioMap = candidate.scenarios && typeof candidate.scenarios === 'object' && !Array.isArray(candidate.scenarios)
              ? candidate.scenarios : candidate;
            const entries = Object.entries(scenarioMap);
            const customEntries = entries.filter(([scenario]) => !Object.hasOwn(PLAYTEST_SCENARIOS, scenario));
            const claimsInput = Array.isArray(candidate.claims) ? candidate.claims : [];
            if (entries.length > 0 && entries.length <= 12 && entries.every(([scenario, scenarioOps]) =>
              /^[a-z][a-z0-9_-]{1,31}$/.test(scenario) && scenario !== 'boot' && scenario !== 'slotplay' && scenario !== 'moments' &&
              Array.isArray(scenarioOps) && scenarioOps.length <= (Object.hasOwn(PLAYTEST_SCENARIOS, scenario) ? 40 : 38)) &&
              claimsInput.length <= 24 && claimsInput.every(claim => {
                if (!claim || typeof claim !== 'object' || !/^[a-z][a-z0-9_-]{1,31}$/.test(claim.id || '') ||
                  typeof claim.label !== 'string' || claim.label.length < 2 || claim.label.length > 120 ||
                  typeof claim.intent !== 'string' || claim.intent.length < 8 || claim.intent.length > 500 ||
                  !String(ownerGoal).toLocaleLowerCase().includes(claim.intent.toLocaleLowerCase()) ||
                  typeof claim.scenario !== 'string' || !Object.hasOwn(scenarioMap, claim.scenario) ||
                  !claim.assertion || typeof claim.assertion !== 'object') return false;
                const assertion = claim.assertion;
                if (!/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,7}$/.test(assertion.path || '') ||
                  assertion.path.split('.').some(part => ['__proto__', 'prototype', 'constructor'].includes(part)) ||
                  !['changed', 'increased', 'decreased', 'equals', 'truthy', 'falsy', 'exists'].includes(assertion.op)) return false;
                if (assertion.op === 'equals' && !['string', 'number', 'boolean'].includes(typeof assertion.value) && assertion.value !== null) return false;
                const ops = scenarioMap[claim.scenario];
                const hasInput = list => list.some(op => op.op === 'key' || op.op === 'control' || op.op === 'mouse' ||
                  (op.op === 'repeat' && Array.isArray(op.body) && hasInput(op.body)));
                return hasInput(ops);
              })) {
              const planBudget = { count: 0 };
              for (const [, scenarioOps] of entries) validateProjectPlanOps(scenarioOps, 0, planBudget);
              for (const scenario of customEntries.map(([id]) => id)) if (!claimsInput.some(claim => claim.scenario === scenario)) throw new Error('PROJECT_TEST_SCENARIO_WITHOUT_CLAIM');
              projectPlan = { scenarios: Object.fromEntries(entries), claims: claimsInput };
              const submittedClaims = claimsInput.map(claim => ({ ...claim, assertion: { ...claim.assertion } }));
              if (validatedRequirements) {
                projectClaims = validatedRequirements.objectives.map(objective => {
                  const matched = submittedClaims.find(claim => claim.intent === objective.sourceText);
                  return matched
                    ? { ...matched, id: objective.id, label: objective.outcome, intent: objective.sourceText }
                    : { id: objective.id, label: objective.outcome, intent: objective.sourceText,
                        scenario: '__requirement_not_planned__', assertion: { op: 'exists', path: '__missing__' } };
                });
                projectClaims.push(...submittedClaims.filter(claim =>
                  !validatedRequirements.objectives.some(objective => objective.sourceText === claim.intent)));
              } else projectClaims = submittedClaims;
              projectPlanDigest = createHash('sha256').update(JSON.stringify(projectPlan)).digest('hex');
              run.projectPlanStatus = 'accepted';
              run.projectPlanDigest = projectPlanDigest;
              const additions = [...new Set([...customEntries.map(([scenario]) => scenario), ...claimsInput.map(claim => claim.scenario)])].filter(scenario => !plan.includes(scenario));
              plan = [...plan, ...additions];
            } else run.projectPlanStatus = 'rejected';
          } catch { run.projectPlanStatus = 'rejected'; projectClaims = []; }
        }
      }
      run.seed ??= raw.snaps?.find(snap => snap?.state?.seed !== undefined)?.state?.seed ?? null;
      for (const list of [raw.page?.pageErrors, raw.page?.consoleErrors, (raw.page?.resourceErrors ?? []).filter(isProjectResourceError)]) for (const item of list ?? []) errorSet.add(String(item).slice(0, 300));
      run.scenarios[id] = {
        snaps: (raw.snaps ?? []).slice(0, 12).map(snap => ({ label: String(snap?.label ?? '').slice(0, 32), state: snap?.state && typeof snap.state === 'object' ? snap.state : null })),
        ...(raw.boundModels && typeof raw.boundModels === 'object' ? { boundModels: raw.boundModels } : {}),
        shots: (raw.shots ?? []).filter(safeLabel).map(label => ({ label, sha256: null })),
        arranged: raw.arranged === true, arrangeResults: raw.arrangeResults ?? {}, trace: (raw.trace ?? []).slice(0, 60).map(String),
        ...(raw.runtime && typeof raw.runtime === 'object' ? { runtime: { frames: Number.isSafeInteger(raw.runtime.frames) ? raw.runtime.frames : 0, maxGapMs: Number.isFinite(raw.runtime.maxGapMs) ? raw.runtime.maxGapMs : null, viewport: { w: Number(raw.runtime.viewport?.w) || 0, h: Number(raw.runtime.viewport?.h) || 0 }, input: { keyDown: Number.isSafeInteger(raw.runtime.input?.keyDown) ? raw.runtime.input.keyDown : 0, keyUp: Number.isSafeInteger(raw.runtime.input?.keyUp) ? raw.runtime.input.keyUp : 0 }, canvases: (Array.isArray(raw.runtime.canvases) ? raw.runtime.canvases : []).slice(0, 4).map(item => ({ width: Number(item?.width) || 0, height: Number(item?.height) || 0, visible: item?.visible === true, inViewport: item?.inViewport === true })) } } : {}),
        ...(raw.slotRounds && typeof raw.slotRounds === 'object' ? { slotRounds: Object.fromEntries(Object.entries(raw.slotRounds).filter(([label, rows]) => safeLabel(label) && Array.isArray(rows)).slice(0, 4).map(([label, rows]) => [label, rows.slice(0, 20).filter(row => row && typeof row === 'object').map(row => ({ seed: String(row.seed ?? '').slice(0, 120), mode: row.mode === 'buy' ? 'buy' : 'base', betMinor: row.betMinor, wagerMinor: row.wagerMinor, totalWinMinor: row.totalWinMinor, shownWin: row.shownWin == null ? null : String(row.shownWin).slice(0, 40), balanceBeforeMinor: row.balanceBeforeMinor ?? null, balanceAfterMinor: row.balanceAfterMinor ?? null }))])) } : {}),
        ...(raw.moments && typeof raw.moments === 'object' ? { moments: Object.fromEntries(Object.entries(raw.moments).filter(([label, rows]) => safeLabel(label) && Array.isArray(rows)).slice(0, 4).map(([label, rows]) => [label, rows.slice(0, 12)])) } : {}),
        ...(raw.error ? { error: raw.error } : {})
      };
    }
    // Frames live in the page until the next reload. Prefer a fresh observation
    // of a failing scenario over redundant captures from the same scenario.
    const scenarioShots = run.scenarios[id].shots;
    const orderedShots = [...scenarioShots].sort((a,b) =>
      Number(FRAME_PRIORITY.includes(b.label)) - Number(FRAME_PRIORITY.includes(a.label)));
    const seenLabels = new Set();
    for (const item of orderedShots) {
      if (seenLabels.has(item.label)) continue;
      seenLabels.add(item.label);
      if (frames.length >= MAX_FRAMES || now() - started >= maxMs) continue;
      // Project-defined scenarios may request novel frame labels. Preserve at least
      // their first observation rather than silently excluding unfamiliar mechanics.
      if (!FRAME_PRIORITY.includes(item.label) && (!(projectPlan?.scenarios?.[id] || run.scenarios[id].error) || frames.some(frame => frame.scenarioId === id))) continue;
      try {
        const fetched = await executeBrowser(buildPlaytestFrameFetchCode(item.label));
        const sha256 = frameDigest(fetched?.status === 'completed' ? fetched.result : null);
        if (!sha256) continue;
        // Duplicate labels refer to the same stored frame in this scenario.
        for (const shot of scenarioShots) if (shot.label === item.label) shot.sha256 = sha256;
        frames.push({ label: item.label, scenarioId: id, artifactDigest, mediaType: 'image/jpeg', data: fetched.result.data, sha256 });
      } catch {}
    }
    emit({ type: 'gameplay.playtest_scenario_completed', scenario: id, index: index + 1, count: plan.length, ok: !run.scenarios[id].error });
  }
  if (validatedRequirements && projectClaims.length === 0) {
    projectClaims = validatedRequirements.objectives.map(objective => ({
      id: objective.id, label: objective.outcome, intent: objective.sourceText,
      scenario: '__requirement_not_planned__', assertion: { op: 'exists', path: '__missing__' }
    }));
  }
  run.requirementContractDigest = validatedRequirements?.digest ?? null;
  run.requirementIds = validatedRequirements?.objectives.map(row => row.id) ?? [];
  run.requirementCount = validatedRequirements?.objectives.length ?? 0;
  run.requirementCoveredCount = validatedRequirements
    ? validatedRequirements.objectives.filter(objective => projectClaims.some(claim =>
      claim.id === objective.id && claim.scenario !== '__requirement_not_planned__')).length : 0;
  run.pageErrors = [...errorSet].slice(0, 12);
  run.renderedVisuals = await inspectRenderedFrames(frames);
  const ledger = evaluateClaimLedger({ claims, projectClaims, run, artifactDigest, inspectedAt: now() });
  ledger.renderedVisuals = run.renderedVisuals;
  ledger.projectPlanStatus = run.projectPlanStatus;
  ledger.projectClaimCount = projectClaims.length;
  ledger.requirementContractDigest = run.requirementContractDigest;
  ledger.requirementCoverage = validatedRequirements ? {
    total: run.requirementCount, covered: run.requirementCoveredCount,
    missing: run.requirementCount - run.requirementCoveredCount,
    status: run.requirementCoveredCount === run.requirementCount ? 'covered' : 'gaps'
  } : null;
  ledger.projectPlanDigest = run.projectPlanDigest ?? null;
  // Fingerprint the actual test program, including project-defined assertions and
  // controls. Artifact URLs contain per-build credentials and never belong here.
  ledger.scenarioDigest = probes.length === plan.length && run.status === 'completed' &&
    run.pageLoaded && run.projectPlanStatus !== 'rejected' && run.contract
    ? createHash('sha256').update(JSON.stringify({ evaluator: 'artifact-playtest/v1', probes,
        claims, requirements: run.requirementContractDigest, plan: ledger.projectPlanDigest,
        seed: run.seed, slotSpec })).digest('hex') : null;
  // Coverage is observation metadata, never a visual quality verdict.
  ledger.visualEvidence = {
    artifactDigest,
    scenarios: Object.entries(run.scenarios).map(([scenarioId, scenario]) => ({
      scenarioId,
      requested: scenario.shots.length,
      captured: scenario.shots.filter(shot => SHA256.test(shot.sha256 ?? '')).map(shot => ({ label: shot.label, sha256: shot.sha256 })),
      missing: scenario.shots.filter(shot => !SHA256.test(shot.sha256 ?? '')).map(shot => shot.label)
    }))
  };
  ledger.durationMs = now() - started;
  ledger.scenarioTrace = Object.fromEntries(Object.entries(run.scenarios).map(([id, item]) => [id, { arranged: item.arranged === true, trace: item.trace ?? [], error: item.error ?? null }]));
  emit({ type: 'gameplay.playtest_completed', artifactDigest, verdict: ledger.verdict, summary: ledger.summary, projectPlanStatus: ledger.projectPlanStatus, projectPlanDigest: ledger.projectPlanDigest, requirementCoverage: ledger.requirementCoverage, durationMs: ledger.durationMs });
  return { ledger, frames, run };
}
