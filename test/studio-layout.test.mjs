import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const markup = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
const appScript = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const html = markup + "\n" + await readFile(new URL("../demo/studio/studio.css", import.meta.url), "utf8") + "\n" + appScript;

test("Studio loads its deferred application script as a separate asset", () => {
  const scripts = [...markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(markup, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[1])).length, 0);
  assert.doesNotThrow(() => new Script(appScript, { filename: "demo/studio/studio.js" }));
});

test("Studio has one explicit responsive layout normalization contract", () => {
  assert.match(html, /NyaNinja layout normalization — one responsive sizing contract/);
  assert.match(html, /height: 100dvh/);
  assert.match(html, /min-height: 100svh/);
  assert.match(html, /env\(safe-area-inset-bottom, 0px\)/);
  assert.match(html, /width: min\(720px, calc\(100vw - 2 \* var\(--studio-gutter\)\)\)/);
  assert.match(html, /max-height: min\(38dvh, 360px\)/);
  assert.match(html, /@media \(max-width: 760px\)/);
  assert.match(html, /@media \(max-width: 420px\)/);
  assert.match(html, /@media \(max-height: 560px\) and \(orientation: landscape\)/);
  assert.match(html, /@media \(max-height: 620px\)/);
  assert.match(html, /button:focus-visible, input:focus-visible/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
});

test("Studio navigation lives in an accessible top header with a dismissible side menu", () => {
  assert.match(html, /id="studioHeader"/);
  assert.match(html, /id="studioMenuToggle" aria-expanded="false" aria-controls="studioRail"/);
  assert.match(html, /id="studioRail" aria-label="Projektmeny" hidden/);
  assert.match(html, /id="studioMenuBackdrop"/);
  assert.match(html, /id="headerOperatorState"/);
  assert.match(html, /id="missionLibraryToggle"/);
  assert.match(html, /id="newMissionButton"/);
  assert.match(html, /function setStudioMenu/);
  assert.match(html, /studio-rail-heading">PROJEKT/);
  assert.match(html, /id="gameLibraryToggle"/);
  assert.match(html, /id="missionLibraryToggle"/);
  assert.doesNotMatch(html, /data-room=/);
  assert.doesNotMatch(html, /id="(?:realityRoom|codeRoom|worldRoom)"/);
  assert.doesNotMatch(html, /function runCommand/);
  assert.doesNotMatch(html, /demo command router|Mission #042 restored|illustrative diff/);
  assert.doesNotMatch(html, /id="takeover"|function takeControl/);
  assert.match(html, /\.studio-rail button:focus-visible/);
  assert.match(html, /\.studio-header\{/);
  assert.match(html, /\.studio-menu-backdrop/);
  assert.match(html, /\.operator\{top:62px;bottom:0/);
  assert.match(html, /\.chat-log\{flex:1 1 auto;min-height:0;max-height:none!important/);
  assert.match(html, /\.studio:has\(#chatLog.active\) \.identity/);
});

test("Desktop Operator width matches the exact space reserved beside the game canvas", () => {
  assert.match(html, /\.operator\{left:auto;right:0;width:var\(--operator-panel-width\);max-width:var\(--operator-panel-width\);transform:none\}/);
  assert.match(html, /\.scene\{inset:0 var\(--operator-panel-width\) 0 0/);
  assert.doesNotMatch(html, /\.room-view/);
});

test("Studio keeps the game canvas visible beside a dedicated Operator workspace", () => {
  assert.match(html, /--operator-panel-width:clamp\(300px,30vw,400px\)/);
  assert.match(html, /\.studio\{width:100%;max-width:100%;min-width:0\}/);
  assert.match(html, /\.scene\{inset:0 var\(--operator-panel-width\) 0 0/);
  assert.match(html, /\.operator\{position:absolute;z-index:12;top:var\(--studio-header-height\);right:0;bottom:0;left:auto;width:var\(--operator-panel-width\)/);
  assert.match(html, /\.studio:has\(#chatLog\.active\) \.identity\{opacity:1;pointer-events:auto\}/);
  assert.match(html, /id="studioChatToggle" aria-expanded="false" aria-controls="operator"/);
  assert.match(html, /function setMobileChatExpanded/);
  assert.match(html, /\.operator\.mobile-collapsed/);
  assert.match(html, /setMobileChatExpanded\(true\);const form=/);
  assert.match(html, /@media\(max-width:700px\)/);
});

test("Chat exposes a live engineering activity timeline backed by streamed activity events", () => {
  assert.match(html, /feed\.classList\.add\("agent-activity"\)/);
  assert.match(html, /event==="activity"/);
  assert.match(html, /function renderAgentActivity/);
  assert.match(html, /ARBETAR · /);
  assert.match(html, /TÄNKER · INVÄNTAR MODELLSVAR/);
  assert.match(html, /assistant\._activeModelActivity=item/);
  assert.match(html, /kind==="model_started"\|\|kind==="agent\.model_started"/);
  assert.match(html, /"model_progress","model_output_progress","model_completed"/);
  assert.match(html, /assistant\._activityFeed\.dataset\.state="active"/);
  assert.match(html, /SPARAT ARBETSFLÖDE · VISA DETALJER/);
  assert.doesNotMatch(html, /"Orsak: "\+details\.reason\.slice\(0,100\)/);
  assert.match(html, /const states=\{inspected:"inspekterad",failed:"fel upptäckta"/);
  assert.match(html, /details\.sourceMutationCount\+" källändringar"/);
  assert.match(html, /details\.elapsedMs\/1000\)\.toFixed\(1\)/);
  assert.match(html, /details\.artifactDigest\.slice\(0,12\)/);
  assert.match(html, /KLART · VISA ARBETSFLÖDET/);
  assert.match(html, /KLART MED FÖRBEHÅLL · VISA DETALJER/);
  assert.match(html, /STOPPAT · VISA ORSAK/);
  assert.match(html, /while\(list\.children\.length>24\)/);
  assert.match(html, /const eventId=typeof payload\.id==="string"&&payload\.id\.length<=200\?payload\.id:null/);
  assert.match(html, /assistant\._activityIds\.has\(eventId\)\)return/);
  assert.match(html, /while\(assistant\._activityIds\.size>160\)/);
  assert.match(html, /item\.dataset\.eventId=eventId/);
  assert.doesNotMatch(html, /AGENT ACTIVITY · .*EVENTS SAVED/);
  assert.match(html, /\.agent-activity\[data-state="active"\]>/);
});

test("Chat stays screenshot-capable without a dedicated screenshot button", () => {
  assert.doesNotMatch(html, /id="attachScreenshot"/);
  assert.doesNotMatch(html, /id="screenshotInput"/);
  assert.doesNotMatch(html, /Think clearly\. Build relentlessly\./);
  assert.match(html, /clipboardData\?\.items/);
  assert.match(html, /dataTransfer\?\.files/);
  assert.match(html, /function compressScreenshot/);
});


test("Studio exposes an owner-scoped My Games shelf with a real preview launch and exit", () => {
  assert.match(html, /id="gameLibraryToggle" aria-expanded="false" aria-controls="gameLibrary"/);
  assert.match(html, /id="gameLibrary" hidden/);
  assert.match(html, /\/games/);
  assert.match(html, /function loadGameLibrary/);
  assert.match(html, /function startSavedGame/);
  assert.match(html, /game\.launchable===true/);
  assert.match(html, /showProjectPreview\(game\.revision\)/);
  assert.match(html, /id="closeProjectPreview"/);
  assert.match(html, /function closeProjectPreview/);
  assert.match(html, /about:blank/);
});

test("Studio Escape handling closes the topmost surface and collapses the mobile chat", () => {
  assert.match(html, /if\(\$\("#projectPreview"\)\.classList\.contains\("active"\)\)\{closeProjectPreview\(\)/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\)/);
  assert.match(html, /if\(!\$\("#missionLibrary"\)\.hidden\)\{setMissionLibraryOpen\(false\)/);
  assert.match(html, /if\(!\$\("#studioRail"\)\.hidden\)\{setStudioMenu\(false\)/);
  assert.match(html, /if\(mobileChatQuery.matches&&!\$\("#operator"\).classList.contains\("mobile-collapsed"\)\)\{setMobileChatExpanded\(false\)/);
  assert.doesNotMatch(html, /docked|takeControl|function wake/);
});

test("Studio menu actions transfer focus into the opened surface", () => {
  assert.match(html, /if\(action\.id==="gameLibraryToggle"\)\$\("#gameLibraryClose"\)\.focus\(\)/);
  assert.match(html, /else if\(action\.id==="missionLibraryToggle"\)\$\("#missionLibrarySearch"\)\.focus\(\)/);
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(true\);\$\("#commandInput"\)\.focus\(\)/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\);\$\("#studioMenuToggle"\)\.focus\(\)/);
  assert.match(html, /if\(!\$\("#missionLibrary"\)\.hidden\)\{setMissionLibraryOpen\(false\);\$\("#studioMenuToggle"\)\.focus\(\)/);
});

test("Studio exposes its command input and header status with correct semantics", () => {
  assert.match(html, /id="commandInput" type="text" aria-label="Beskriv vad du vill bygga, ändra eller undersöka"/);
  assert.match(html, /id="headerOperatorState" role="status" aria-live="polite"/);
  assert.doesNotMatch(html, /<button[^>]*id="headerOperatorState"/);
});

test("Studio restores menu focus and accounts for mobile safe-area insets", () => {
  assert.ok(html.includes('menu.querySelector("button:not([disabled])")?.focus()'));
  assert.match(html, /\.operator\{bottom:9px;padding-bottom:max\(10px,var\(--studio-safe-bottom\)\)\}/);
  assert.match(html, /\.operator\.mobile-collapsed\{bottom:max\(9px,var\(--studio-safe-bottom\)\);padding-bottom:5px\}/);
  assert.match(html, /closeProjectPreview\(\);\$\("#studioChatToggle"\)\.focus\(\)/);
  assert.match(html, /overscroll-behavior:contain/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)/);
});

test("Launching a saved game collapses the mobile Operator drawer to reveal gameplay", () => {
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(false\);\s*\$\("#projectPreview"\)\.classList\.add\("active"\)/);
});

test("Studio reveals both project libraries on mobile and keeps game launch controls horizontal", () => {
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(true\)/);
  assert.match(html, /\.game-entry\{display:flex;flex-direction:row;align-items:center;justify-content:space-between/);
  assert.match(html, /\.operator\.mobile-collapsed \.mission-library/);
});

test("Studio exposes an owner-scoped Mission Library and an explicit new-session action", () => {
  assert.match(html, /id="missionLibraryToggle" aria-expanded="false" aria-controls="missionLibrary"/);
  assert.match(html, /id="missionLibrary" hidden/);
  assert.match(html, /id="missionLibrarySearch" type="search"/);
  assert.match(html, /\/missions\?limit=30/);
  assert.match(html, /x-nyaninja-project-key/);
  assert.match(html, /function openSavedMission/);
  assert.match(html, /function startNewMission/);
  assert.match(html, /ÅTERUPPTAR AUTOMATISKT/);
  assert.match(html, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.doesNotMatch(html, /textContent="Återuppta körning"/);
  assert.match(html, /projektminnet följer med automatiskt/);
});


test("Studio conversation uses a premium contained card and a compact mobile composer", () => {
  assert.match(html, /NyaNinja conversation surface — editorial hierarchy, quiet contrast, clear live state/);
  assert.match(html, /linear-gradient\(155deg, rgba\(20,19,22,.94\), rgba\(8,9,12,.91\)\)/);
  assert.match(html, /\.chat-message\.assistant \{/);
  assert.match(html, /max-height: min\(46dvh, 480px\)/);
  assert.match(html, /@media \(max-width: 420px\)/);
  assert.match(html, /Beskriv vad du vill bygga, ändra eller undersöka/);
  assert.match(html, /speaker\.textContent=role==="user"\?"DU":"NYANINJA"/);
  assert.doesNotMatch(html, /NYANINJA · OPERATOR/);
  assert.match(html, /SPARAT ARBETSFLÖDE · VISA DETALJER/);
  assert.match(html, /tidigare uppdrag/);
});


test("Studio skips stale unconfirmed mission IDs so initial page load does not issue a guaranteed chat 404", () => {
  assert.match(html, /const missionConfirmationKey=missionStorageKey\+":confirmed"/);
  assert.match(html, /confirmed===prior/);
  assert.match(html, /localStorage\.removeItem\(missionStorageKey\);localStorage\.removeItem\(missionConfirmationKey\)/);
  assert.match(html, /if\(!activeMissionId\)return false/);
  assert.match(html, /localStorage\.setItem\(missionConfirmationKey,activeMissionId\)/);
});

test("Chat history restoration replaces the transcript and rejects stale concurrent restores", () => {
  assert.match(html, /let chatRestoreGeneration=0/);
  assert.match(html, /const generation=\+\+chatRestoreGeneration/);
  assert.match(html, /const restoringMissionId=activeMissionId/);
  assert.match(html, /generation!==chatRestoreGeneration\|\|activeMissionId!==restoringMissionId/);
  assert.match(html, /log\.replaceChildren\(\);log\.classList\.remove\("active"\);chatHistory\.length=0/);
  assert.match(html, /const restoredMessageIds=new Set\(\)/);
  assert.match(html, /restoredMessageIds\.has\(stableId\)/);
  assert.match(html, /item\.dataset\.messageId=stableId/);
});

test("Operator and transcript widths remain bounded across desktop, tablet and mobile layouts", () => {
  assert.match(html, /--operator-panel-width:clamp\(300px,30vw,400px\)/);
  assert.match(html, /\.operator,\.prompt-shell,\.chat-log,\.chat-message,\.prompt-row\{min-width:0;max-width:100%\}/);
  assert.match(html, /@media \(min-width: 701px\) and \(max-width: 920px\)/);
  assert.match(html, /@media \(min-width: 701px\) and \(max-height: 560px\) and \(orientation: landscape\)/);
  assert.match(html, /--operator-panel-width: clamp\(292px, 33vw, 320px\)/);
  assert.doesNotMatch(html, /\.operator\.docked/);
  assert.match(html, /\.chat-message\{overflow-wrap:anywhere\}/);
});

test("Studio separates its stylesheet and keeps the transcript and progress accessible", () => {
  assert.match(html, /<link rel="stylesheet" href="\.\/studio\.css">/);
  assert.match(html, /id="chatLog" role="log" aria-live="polite" aria-relevant="additions text" aria-atomic="false"/);
  assert.match(html, /id="runProgress" hidden role="region" aria-label="Arbetssteg"/);
  assert.match(html, /item\.setAttribute\("aria-current","step"\)/);
  assert.match(html, /item\.setAttribute\("aria-label",item\.textContent\.trim\(\)/);
  assert.match(html, /aria-label="Förfluten tid" aria-live="off"/);
});
test("The primary workspace never changes modes from an accidental background click", () => {
  assert.doesNotMatch(html, /\$\("#gameRoom"\)\.addEventListener\("click"/);
  assert.doesNotMatch(html, /takeControl|function wake|\.operator\.docked/);
  assert.match(html, /if\(\(e\.metaKey\|\|e\.ctrlKey\)&&e\.key\.toLowerCase\(\)==="k"\)\{e\.preventDefault\(\);if\(mobileChatQuery\.matches\)setMobileChatExpanded\(true\);\$\("#commandInput"\)\.focus\(\)/);
});

test("Narrow composers keep the send action on one line and keep the prompt readable", () => {
  assert.match(html, /\.send \{ width: auto; min-width: 70px; flex: 0 0 auto; white-space: nowrap; \}/);
  assert.match(html, /placeholder="Beskriv vad du vill skapa…"/);
  assert.match(html, /text-overflow: ellipsis/);
  assert.match(html, /\.identity \{ top: 55%; \}/);
  assert.match(html, /width: clamp\(88px, 24vh, 112px\)/);
});
test("Studio accessibility labels are Swedish and describe the actual preview controls", () => {
  for (const label of ["Liveförhandsvisning av projekt","Spelförhandsvisning i NyaNinja","NyaNinja-symbol","Ninjamask","Förhandsvisning av skärmbild","Ta bort skärmbild"]) {
    assert.ok(html.includes(label), "missing Swedish accessible label: " + label);
  }
  assert.doesNotMatch(html, /aria-label="(?:Live project preview|NyaNinja emblem|Ninja mask|Remove screenshot)"/);
});

test("Compact phones keep the full identity mark below the fixed header", () => {
  assert.match(html, /@media \(max-width: 420px\)\s*\{\s*\.identity \{ top: 41%; \}/);
});
