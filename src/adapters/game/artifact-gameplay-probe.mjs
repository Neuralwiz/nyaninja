import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { screenshotIssue } from "../../core/screenshot-image.mjs";
import { verifyGameplayContract } from '../../core/gameplay-contract.mjs';

export const GAMEPLAY_KEYS = Object.freeze({
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", virtualKeyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", virtualKeyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", virtualKeyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", virtualKeyCode: 40 },
  Space: { key: " ", code: "Space", virtualKeyCode: 32 },
  Enter: { key: "Enter", code: "Enter", virtualKeyCode: 13 },
  Escape: { key: "Escape", code: "Escape", virtualKeyCode: 27 },
  ShiftLeft: { key: "Shift", code: "ShiftLeft", virtualKeyCode: 16 },
  KeyW: { key: "w", code: "KeyW", virtualKeyCode: 87 },
  KeyA: { key: "a", code: "KeyA", virtualKeyCode: 65 },
  KeyS: { key: "s", code: "KeyS", virtualKeyCode: 83 },
  KeyD: { key: "d", code: "KeyD", virtualKeyCode: 68 },
  KeyE: { key: "e", code: "KeyE", virtualKeyCode: 69 },
  KeyQ: { key: "q", code: "KeyQ", virtualKeyCode: 81 },
  KeyR: { key: "r", code: "KeyR", virtualKeyCode: 82 },
  KeyF: { key: "f", code: "KeyF", virtualKeyCode: 70 },
  Digit1: { key: "1", code: "Digit1", virtualKeyCode: 49 },
  Digit2: { key: "2", code: "Digit2", virtualKeyCode: 50 },
  Digit3: { key: "3", code: "Digit3", virtualKeyCode: 51 },
  Digit4: { key: "4", code: "Digit4", virtualKeyCode: 52 }
});
const SHA256 = /^[a-f0-9]{64}$/;
// Resources the hosting platform injects (Cloudflare Web Analytics) are not the project's failures.
const PLATFORM_INJECTED = /^https:\/\/static\.cloudflareinsights\.com\//i;
export const isProjectResourceError = value => !PLATFORM_INJECTED.test(String(value ?? ''));
// Built with JSON.stringify so the nested quotes can never break the generated program.
const RESTART_EXPRESSION = "(() => { const visible = el => el instanceof HTMLButtonElement && !el.disabled && el.getClientRects().length > 0;" +
  " const button = [...document.querySelectorAll('[data-action=\"restart\"], #restart, #restartButton, #restart-button')].find(visible) ||" +
  " [...document.querySelectorAll('button')].find(el => visible(el) && /restart|starta om|börja om|spela igen|omstart|play again|try again/i.test(el.textContent || ''));" +
  " if (!button) return { clicked: false }; button.click(); return { clicked: true }; })()";

export function buildArtifactGameplayProbeCode(artifactUrl, steps) {
  let target;
  try {
    const url = new URL(artifactUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || artifactUrl.length > 4096) throw new Error("invalid");
    target = url.toString();
  } catch { throw new Error("BUILD_GAMEPLAY_PROBE_URL_INVALID"); }
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > 20) throw new Error("BUILD_GAMEPLAY_PROBE_STEPS_INVALID");
  let totalMs = 0;
  const actions = steps.map(step => {
    if (!step || typeof step !== "object" || Array.isArray(step)) throw new Error("BUILD_GAMEPLAY_PROBE_STEP_INVALID");
    if (step.type === "press" && Object.hasOwn(GAMEPLAY_KEYS, step.key)) {
      const durationMs = step.durationMs ?? 180;
      if (!Number.isSafeInteger(durationMs) || durationMs < 40 || durationMs > 1200) throw new Error("BUILD_GAMEPLAY_PROBE_DURATION_INVALID");
      totalMs += durationMs + 120;
      return { type: "press", key: step.key, ...GAMEPLAY_KEYS[step.key], durationMs };
    }
    if (step.type === "wait") {
      const durationMs = step.durationMs ?? 250;
      if (!Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 2500) throw new Error("BUILD_GAMEPLAY_PROBE_DURATION_INVALID");
      totalMs += durationMs;
      return { type: "wait", durationMs };
    }
    if (step.type === "click" && step.target === "restart") {
      totalMs += 120;
      return { type: "click", target: "restart" };
    }
    throw new Error("BUILD_GAMEPLAY_PROBE_STEP_INVALID");
  });
  if (!actions.some(action => action.type === "press")) throw new Error("BUILD_GAMEPLAY_PROBE_INPUT_REQUIRED");
  if (totalMs > 20_000) throw new Error("BUILD_GAMEPLAY_PROBE_BUDGET_EXCEEDED");
  const installProbe = [
    "(() => {",
    "if (window.__nyaninjaGameplayProbeInstalled) return;",
    "window.__nyaninjaGameplayProbeInstalled = true;",
    "const state = window.__nyaninjaGameplayProbe = { pageErrors: [], consoleErrors: [], resourceErrors: [] };",
    "const push = (list, value) => { if (list.length < 20) list.push(String(value || \"unknown\").slice(0, 400)); };",
    "addEventListener(\"error\", event => { if (event.target && event.target !== window) push(state.resourceErrors, event.target.src || event.target.href || event.target.tagName); else push(state.pageErrors, [event.message, event.filename, event.lineno].filter(Boolean).join(\" @ \")); }, true);",
    "addEventListener(\"unhandledrejection\", event => push(state.pageErrors, event.reason?.stack || event.reason));",
    "const originalError = console.error; console.error = function(...args) { push(state.consoleErrors, args.join(\" \")); return originalError.apply(this, args); };",
    "})();"
  ].join("");
  const inspectExpression = [
    "JSON.stringify((() => {",
    "const probe = window.__nyaninjaGameplayProbe || {};",
    "const canvases = [...document.querySelectorAll(\"canvas\")].slice(0, 8).map(canvas => { const rect = canvas.getBoundingClientRect(); return { width: canvas.width, height: canvas.height, visible: rect.width > 0 && rect.height > 0 }; });",
    "const images = [...document.images]; const visible = el => { const rect = el.getBoundingClientRect(), style = getComputedStyle(el); return rect.width >= 2 && rect.height >= 2 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0; }; const visibleControls = [...document.querySelectorAll('button, input, select, textarea, [role=button]')].filter(visible).slice(0, 40).map(el => ({ tag:el.tagName.toLowerCase(), role:el.getAttribute('role'), label:String(el.getAttribute('aria-label') || el.innerText || el.value || el.title || '').trim().slice(0,100), disabled:Boolean(el.disabled) })); const gameSurfaces = [...document.querySelectorAll('canvas, [role=application], main, [data-game], #game, #game-board, .game, .game-board, .game-container')].filter(visible).slice(0, 20).map(el => ({ tag:el.tagName.toLowerCase(), id:el.id || null, role:el.getAttribute('role'), width:Math.round(el.getBoundingClientRect().width), height:Math.round(el.getBoundingClientRect().height) })); const gameplayApi = window.__NYANINJA_GAMEPLAY__; let gameplayState = null; try { const state = typeof gameplayApi?.snapshot === 'function' ? gameplayApi.snapshot() : typeof gameplayApi?.getState === 'function' ? gameplayApi.getState() : gameplayApi?.state; if (state && typeof state === 'object') gameplayState = JSON.parse(JSON.stringify(state)); } catch {}",
    "return { readyState: document.readyState, title: document.title || \"\", bodyText: (document.body?.innerText || \"\").slice(0, 1200), url: location.href, canvasCount: document.querySelectorAll(\"canvas\").length, canvases, visibleControls, gameSurfaces, imageCount: images.length, failedImages: images.filter(image => image.complete && image.naturalWidth === 0).slice(0, 8).map(image => image.currentSrc || image.src), pageErrors: probe.pageErrors || [], consoleErrors: probe.consoleErrors || [], resourceErrors: probe.resourceErrors || [], gameplayState };",
    "})())"
  ].join("");
  return [
    "async () => {",
    "const call = (method, params = {}, timeoutMs = 10000) => browser.cdp({ method, params, sessionId: \"active\", timeoutMs });",
    "const delay = ms => new Promise(resolve => setTimeout(resolve, ms));",
    "await call(\"Page.enable\"); await call(\"Runtime.enable\");",
    "await call(\"Page.addScriptToEvaluateOnNewDocument\", { source: " + JSON.stringify(installProbe) + " });",
    "await call(\"Page.navigate\", { url: " + JSON.stringify(target) + " }, 30000);",
    "const waitForArtifactReady = async () => { const deadline = Date.now() + 12000; let lastError; while (Date.now() < deadline) { try { const snapshot = await inspect(); const current = new URL(snapshot.url); if (current.origin === " + JSON.stringify(new URL(target).origin) + " && current.pathname === " + JSON.stringify(new URL(target).pathname) + " && ['interactive', 'complete'].includes(snapshot.readyState)) return snapshot; } catch (error) { lastError = error; } await delay(150); } throw new Error(lastError ? 'GAMEPLAY_PROBE_DOCUMENT_NOT_READY' : 'GAMEPLAY_PROBE_ARTIFACT_NAVIGATION_TIMEOUT'); };",
    "const assertArtifactLocation = snapshot => { const current = new URL(snapshot.url); if (current.origin !== " + JSON.stringify(new URL(target).origin) + " || current.pathname !== " + JSON.stringify(new URL(target).pathname) + ") throw new Error('GAMEPLAY_PROBE_ARTIFACT_ORIGIN_MISMATCH'); };",
    "const inspect = async () => { const response = await call(\"Runtime.evaluate\", { expression: " + JSON.stringify(inspectExpression) + ", returnByValue: true }); const value = response?.result?.result?.value ?? response?.result?.value ?? null; if (typeof value !== \"string\") throw new Error(\"GAMEPLAY_PROBE_INSPECTION_UNAVAILABLE\"); try { return JSON.parse(value); } catch { throw new Error(\"GAMEPLAY_PROBE_INSPECTION_INVALID\"); } };",
    "const actions = " + JSON.stringify(actions) + "; const initialInspection = await waitForArtifactReady(); assertArtifactLocation(initialInspection); const actionTrace = [], stateTrace = [];",
    "for (let index = 0; index < actions.length; index++) { const action = actions[index]; const beforeAction = await inspect(); assertArtifactLocation(beforeAction); if (action.type === \"wait\") { await delay(action.durationMs); const observed = await inspect(); assertArtifactLocation(observed); stateTrace.push({ index, gameplayState: observed.gameplayState, beforeState: beforeAction.gameplayState, actionType: action.type, durationMs: action.durationMs ?? null }); actionTrace.push({ index, type: \"wait\", durationMs: action.durationMs, executed: true }); continue; }",
    "if (action.type === \"click\") { const response = await call(\"Runtime.evaluate\", { expression: " + JSON.stringify(RESTART_EXPRESSION) + ", returnByValue: true }); const value = response?.result?.result?.value ?? response?.result?.value ?? null; if (value?.clicked !== true) throw new Error(\"GAMEPLAY_PROBE_RESTART_CONTROL_NOT_FOUND\"); await delay(120); const observed = await inspect(); assertArtifactLocation(observed); stateTrace.push({ index, gameplayState: observed.gameplayState, beforeState: beforeAction.gameplayState, actionType: action.type, durationMs: action.durationMs ?? null }); actionTrace.push({ index, type: \"click\", target: \"restart\", executed: true }); continue; }",
    "const key = action.key === \"Space\" ? \" \" : action.key;",
    "await call(\"Input.dispatchKeyEvent\", { type: \"keyDown\", key, code: action.code, windowsVirtualKeyCode: action.virtualKeyCode }); try { await delay(action.durationMs); } finally { await call(\"Input.dispatchKeyEvent\", { type: \"keyUp\", key, code: action.code, windowsVirtualKeyCode: action.virtualKeyCode }); } await delay(120);",
    "const observed = await inspect(); assertArtifactLocation(observed); stateTrace.push({ index, gameplayState: observed.gameplayState, beforeState: beforeAction.gameplayState, actionType: action.type, durationMs: action.durationMs ?? null }); actionTrace.push({ index, type: \"press\", key: action.key, durationMs: action.durationMs, executed: true }); }",
    "const finalInspection = await inspect(); assertArtifactLocation(finalInspection);",
    "return { type: \"artifact_gameplay_probe\", initialInspection, finalInspection, actionTrace, stateTrace };",
    "}"
  ].join("\n");
}
export function summarizeArtifactGameplayProbe(result, artifactDigest, inspectedAt = Date.now(), mechanics = null) {
  const validDigest = SHA256.test(artifactDigest ?? "");
  const raw = result?.status === "completed" && result.result?.type === "artifact_gameplay_probe" ? result.result : null;
  if (!validDigest || !raw || !raw.initialInspection || !raw.finalInspection || !Array.isArray(raw.actionTrace) || raw.actionTrace.length < 1) {
    return { schema: "nyaninja/artifact-gameplay-observation/v1", status: "not_run", verification: "not_run", artifactDigest: validDigest ? artifactDigest : null, reason: result?.error ? String(result.error).slice(0, 180) : "GAMEPLAY_PROBE_EVIDENCE_UNAVAILABLE", inspectedAt };
  }
  const screenshotDigest = screenshot => {
    if (screenshot?.mediaType !== "image/jpeg" || screenshotIssue(screenshot, 1200000)) return null;
    return createHash("sha256").update(Buffer.from(screenshot.data, "base64")).digest("hex");
  };
  const initialScreenshotSha256 = screenshotDigest(raw.initialScreenshot);
  const finalScreenshotSha256 = screenshotDigest(raw.finalScreenshot);
  const initial = raw.initialInspection, final = raw.finalInspection;
  const errors = [...new Set([...(Array.isArray(initial.pageErrors) ? initial.pageErrors : []), ...(Array.isArray(initial.consoleErrors) ? initial.consoleErrors : []), ...(Array.isArray(initial.resourceErrors) ? initial.resourceErrors.filter(isProjectResourceError) : []), ...(Array.isArray(initial.failedImages) ? initial.failedImages : []), ...(Array.isArray(final.pageErrors) ? final.pageErrors : []), ...(Array.isArray(final.consoleErrors) ? final.consoleErrors : []), ...(Array.isArray(final.resourceErrors) ? final.resourceErrors.filter(isProjectResourceError) : []), ...(Array.isArray(final.failedImages) ? final.failedImages : [])])].slice(0, 30);
  const actionsExecuted = raw.actionTrace.filter(action => action?.executed === true).length;
  const inputsExecuted = raw.actionTrace.filter(action => action?.type === "press" && action?.executed === true).length;
  const evidenceComplete = inputsExecuted > 0 && Boolean(initialScreenshotSha256 && finalScreenshotSha256);
  const stateTrace = Array.isArray(raw.stateTrace) ? raw.stateTrace.slice(0, 20) : [];
  // Diagnostic only: source-owned telemetry is not independent causal proof.
  const spatialTrials = stateTrace.flatMap(item => {
    if (!Number.isSafeInteger(item?.index)) return [];
    const action = raw.actionTrace.find(row => row?.index === item.index && row.executed === true);
    if (!action || !['wait','press'].includes(action.type) || !Number.isFinite(action.durationMs) || action.durationMs <= 0) return [];
    const read = state => {
      const p = state?.player;
      if (!p) return null;
      const v = Array.isArray(p.world) ? p.world : [p.position?.x ?? p.x ?? p.worldX, p.position?.y ?? p.y ?? p.worldY, p.position?.z ?? p.z ?? p.worldZ];
      return v.length === 3 && v.every(Number.isFinite) ? v : null;
    };
    const before = read(item.beforeState), after = read(item.gameplayState);
    if (!before || !after) return [];
    const distance = Math.hypot(...after.map((v,i)=>v-before[i]));
    return Number.isFinite(distance) ? [{index:item.index,type:action.type,durationMs:action.durationMs,distance}] : [];
  });
  const spatialComparisons = spatialTrials.filter(row=>row.type==='press').flatMap(input =>
    spatialTrials.filter(row=>row.type==='wait' && row.durationMs===input.durationMs+120).map(idle =>
      ({inputIndex:input.index,idleIndex:idle.index,inputDistance:input.distance,idleDistance:idle.distance,excessDistance:input.distance-idle.distance})));
  const restartAction = raw.actionTrace.find(action => action?.type === 'click' && action?.target === 'restart' && action?.executed === true);
  // Only states observed before the actual restart click can establish that gameplay
  // changed during the run. Post-restart movement must never satisfy this prerequisite.
  const preRestartSnapshots = restartAction
    ? stateTrace.filter(item => Number.isSafeInteger(item?.index) && item.index < restartAction.index)
    : [];
  const postRestartObservation = restartAction
    ? stateTrace.find(item => item?.index === restartAction.index && item?.gameplayState && typeof item.gameplayState === 'object')
    : null;
  const contractSnapshots = Array.isArray(mechanics) && mechanics.includes('restart')
    ? preRestartSnapshots.map(item => item?.gameplayState).filter(Boolean)
    : stateTrace.map(item => item?.gameplayState).filter(Boolean);
  let gameplayContract = Array.isArray(mechanics) && mechanics.length
    ? verifyGameplayContract({ before: initial.gameplayState, after: final.gameplayState, restartAfter: postRestartObservation?.gameplayState ?? null, snapshots: contractSnapshots, mechanics, artifactDigest })
    : null;
  if (gameplayContract && !evidenceComplete && gameplayContract.status === 'passed') {
    gameplayContract = { ...gameplayContract, status:'not_run', verification:'not_run', reason:'GAMEPLAY_PROBE_EVIDENCE_INCOMPLETE' };
  }
  const status = errors.length ? "failed" : gameplayContract ? gameplayContract.status
    : evidenceComplete ? "observed" : "not_run";
  return {
    schema: "nyaninja/artifact-gameplay-observation/v1",
    status,
    ...(!errors.length && !evidenceComplete ? { reason: "GAMEPLAY_PROBE_EVIDENCE_INCOMPLETE" } : {}),
    verification: gameplayContract ? status : "not_run",
    gameplayContract,
    scope: gameplayContract ? "signed-artifact-gameplay-contract" : "bounded-browser-input-observation-not-gameplay-contract-proof",
    artifactDigest, inspectedAt,
    initial: { title: String(initial.title ?? "").slice(0, 180), canvasCount: Number.isSafeInteger(initial.canvasCount) ? initial.canvasCount : 0, canvases: Array.isArray(initial.canvases) ? initial.canvases.slice(0, 8) : [], visibleControls: Array.isArray(initial.visibleControls) ? initial.visibleControls.slice(0, 40) : [], gameSurfaces: Array.isArray(initial.gameSurfaces) ? initial.gameSurfaces.slice(0, 20) : [], bodyText: String(initial.bodyText ?? "").slice(0, 1200), screenshotSha256: initialScreenshotSha256 },
    final: { title: String(final.title ?? "").slice(0, 180), canvasCount: Number.isSafeInteger(final.canvasCount) ? final.canvasCount : 0, canvases: Array.isArray(final.canvases) ? final.canvases.slice(0, 8) : [], visibleControls: Array.isArray(final.visibleControls) ? final.visibleControls.slice(0, 40) : [], gameSurfaces: Array.isArray(final.gameSurfaces) ? final.gameSurfaces.slice(0, 20) : [], bodyText: String(final.bodyText ?? "").slice(0, 1200), screenshotSha256: finalScreenshotSha256 },
    actionTrace: raw.actionTrace.slice(0, 20), actionsExecuted, inputsExecuted,
    spatialObservation: { status: spatialComparisons.length ? 'observed' : 'not_run', trials: spatialTrials, comparisons: spatialComparisons, comparisonBasis: 'nominal-input-plus-release-settle-window', causalVerification: 'not_run' },
    visualFrameChanged: Boolean(initialScreenshotSha256 && finalScreenshotSha256 && initialScreenshotSha256 !== finalScreenshotSha256),
    screenshotCaptured: Boolean(initialScreenshotSha256 && finalScreenshotSha256),
    screenshotIssues: [["initial", raw.initialScreenshot], ["final", raw.finalScreenshot]].map(([label, shot]) => { const issue = screenshotIssue(shot, 1200000); return issue ? label + ":" + issue : null; }).filter(Boolean), errors
  };
}
