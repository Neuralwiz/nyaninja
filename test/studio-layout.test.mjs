import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const markup = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
const appScript = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const html = markup + "\n" + await readFile(new URL("../demo/studio/studio.css", import.meta.url), "utf8") + "\n" + appScript;
const cssSource = await readFile(new URL("../demo/studio/studio.css", import.meta.url), "utf8");

// Minimal CSS reader: lists rules with their (optional) @media condition so
// layout contracts are checked by rule and value, not by source formatting.
function readCssRules(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const media = new Set();
  const splitSelectors = prelude => {
    const parts = []; let depth = 0, current = "";
    for (const ch of prelude) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(current); current = ""; } else current += ch;
    }
    parts.push(current);
    return parts.map(part => part.trim().replace(/\s+/g, " ")).filter(Boolean);
  };
  const walk = (body, condition) => {
    let index = 0;
    while (index < body.length) {
      const open = body.indexOf("{", index);
      if (open === -1) break;
      const prelude = body.slice(index, open).trim();
      let depth = 1, cursor = open + 1;
      while (depth && cursor < body.length) { if (body[cursor] === "{") depth++; else if (body[cursor] === "}") depth--; cursor++; }
      const inner = body.slice(open + 1, cursor - 1);
      if (prelude.startsWith("@media")) {
        const query = prelude.slice(6).trim().replace(/\s+/g, " ");
        media.add(query);
        walk(inner, query);
      } else if (!prelude.startsWith("@")) {
        const props = new Map();
        for (const declaration of inner.split(";")) {
          const colon = declaration.indexOf(":");
          if (colon === -1) continue;
          props.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).replace(/!important/, "").trim().replace(/\s+/g, " "));
        }
        for (const selector of splitSelectors(prelude)) rules.push({ selector, media: condition, props });
      }
      index = cursor;
    }
  };
  walk(text, null);
  return { rules, media };
}
const { rules: cssDeclarations, media: cssMedia } = readCssRules(cssSource);
function decl(selector, property, media = null) {
  const matches = cssDeclarations.filter(rule => rule.selector === selector && rule.media === media && rule.props.has(property));
  return matches.length ? matches.at(-1).props.get(property) : undefined;
}

test("Studio loads its deferred application script as a separate asset", () => {
  const scripts = [...markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(markup, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[1])).length, 0);
  assert.doesNotThrow(() => new Script(appScript, { filename: "demo/studio/studio.js" }));
});

test("Studio has one token-driven design system and responsive layout contract", () => {
  for (const token of ["--ink-0", "--ink-1", "--ink-2", "--text-1", "--text-3", "--copper", "--ok", "--warn", "--bad", "--radius-md", "--font-sans", "--font-mono", "--studio-header-height", "--operator-panel-width"]) {
    assert.ok(decl(":root", token), "missing design token " + token);
  }
  assert.ok(cssDeclarations.some(rule => rule.selector === ":root" && rule.props.get("--studio-safe-bottom") === "env(safe-area-inset-bottom, 0px)"));
  assert.ok(cssDeclarations.some(rule => !rule.media && rule.selector === ".studio" && rule.props.get("height") === "100dvh"));
  assert.equal(decl(".studio", "min-height"), "100svh");
  for (const query of ["(max-width: 700px)", "(max-width: 420px)", "(min-width: 701px) and (max-width: 920px)", "(min-width: 701px) and (max-height: 560px) and (orientation: landscape)", "(prefers-reduced-motion: reduce)"]) {
    assert.ok(cssMedia.has(query), "missing media query " + query);
  }
  assert.ok(cssDeclarations.some(rule => !rule.media && /:focus-visible/.test(rule.selector) && /button/.test(rule.selector) && /input/.test(rule.selector) && rule.props.has("outline")));
});

test("Studio components are defined once, never layered with overriding passes", () => {
  for (const selector of [".studio", ".scene", ".operator", ".prompt-shell", ".prompt-meta", ".chat-log", ".chat-message", ".chat-message.user", ".agent-activity", ".prompt-row", ".send", ".studio-header", ".studio-rail", ".mission-library", ".run-progress", ".identity", ".toast"]) {
    const baseRules = cssDeclarations.filter(rule => !rule.media && rule.selector === selector);
    assert.equal(baseRules.length, 1, selector + " must have exactly one base rule outside media queries (found " + baseRules.length + ")");
  }
  assert.ok(!/!important/.test(cssSource.replace(/@media \(prefers-reduced-motion: reduce\)[\s\S]*$/, "").replace(/\[hidden\][^{]*\{[^}]*\}/g, "").replace(/\.operator\.mobile-collapsed :is\([^)]*\)\s*\{[^}]*\}/g, "")),
    "!important is reserved for [hidden], collapsed drawer and reduced-motion overrides");
  assert.ok(Buffer.byteLength(cssSource) < 140 * 1024, "stylesheet stays within the 140 KB budget");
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
  assert.ok(cssDeclarations.some(rule => rule.selector === ".studio-rail button:focus-visible" && rule.props.has("outline")));
  assert.equal(decl(".studio-header", "height"), "var(--studio-header-height)");
  assert.equal(decl(".studio-menu-backdrop", "position"), "absolute");
  assert.equal(decl(".operator", "top"), "var(--studio-header-height)");
  assert.equal(decl(".operator", "bottom"), "0");
  assert.equal(decl(".chat-log", "flex"), "1 1 auto");
  assert.equal(decl(".chat-log", "min-height"), "0");
  assert.equal(decl(".chat-log", "max-height"), "none");
  assert.ok(cssDeclarations.some(rule => rule.media === "(max-width: 700px)" && rule.selector === ".studio:has(.operator:not(.mobile-collapsed)) .identity" && rule.props.get("opacity") === "0"));
});

test("Desktop Operator width matches the exact space reserved beside the game canvas", () => {
  assert.equal(decl(".operator", "left"), "auto");
  assert.equal(decl(".operator", "right"), "0");
  assert.equal(decl(".operator", "width"), "var(--operator-panel-width)");
  assert.equal(decl(".operator", "max-width"), "var(--operator-panel-width)");
  assert.equal(decl(".scene", "inset"), "var(--studio-header-height) var(--operator-panel-width) 0 0");
  assert.doesNotMatch(html, /\.room-view/);
});

test("Studio keeps the game canvas visible beside a dedicated Operator workspace", () => {
  assert.match(decl(":root", "--operator-panel-width"), /^clamp\(/);
  assert.equal(decl(".studio", "width"), "100%");
  assert.equal(decl(".studio", "max-width"), "100%");
  assert.equal(decl(".studio", "min-width"), "0");
  assert.equal(decl(".operator", "position"), "absolute");
  assert.equal(decl(".operator", "z-index"), "12");
  assert.ok(!cssDeclarations.some(rule => !rule.media && /#chatLog\.active\)? \.identity|chat-log\.active\) \.identity/.test(rule.selector)), "desktop identity must stay visible beside the Operator");
  assert.match(html, /id="studioChatToggle" aria-expanded="false" aria-controls="operator"/);
  assert.match(html, /function setMobileChatExpanded/);
  assert.equal(decl(".operator.mobile-collapsed", "height", "(max-width: 700px)"), "62px");
  assert.match(html, /setMobileChatExpanded\(true\);const form=/);
  assert.equal(decl(".studio-chat-toggle", "display", "(max-width: 700px)"), "inline-flex");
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
  assert.ok(cssDeclarations.some(rule => rule.selector === '.agent-activity[data-state="active"] > summary::before' && /pulse/.test(rule.props.get("animation") ?? "")), "active work trace must pulse");
});

test("Studio shows a live server heartbeat and stale-connection warning during long tool calls", () => {
  assert.match(markup, /id="runHeartbeat" class="run-heartbeat" data-state="waiting"/);
  assert.match(appScript, /onHeartbeat:\(\)=>noteRunHeartbeat\(\)/);
  assert.match(appScript, /age>35_000\?"stale":"active"/);
  assert.equal(decl(".run-heartbeat[data-state=\"stale\"]", "color"), "var(--warn)");
  assert.equal(decl(".run-heartbeat[data-state=\"active\"]", "color"), "var(--ok)");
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
  assert.match(decl(".operator", "bottom", "(max-width: 700px)"), /var\(--studio-safe-bottom\)/);
  assert.match(decl(".operator", "padding"), /var\(--studio-safe-bottom\)/);
  assert.match(html, /closeProjectPreview\(\);\$\("#studioChatToggle"\)\.focus\(\)/);
  assert.equal(decl(".chat-log", "overscroll-behavior"), "contain");
  assert.equal(decl(".mission-library-list", "overscroll-behavior"), "contain");
  assert.ok(cssMedia.has("(prefers-reduced-motion: reduce)"));
});

test("Launching a saved game collapses the mobile Operator drawer to reveal gameplay", () => {
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(false\);\s*\$\("#projectPreview"\)\.classList\.add\("active"\)/);
});

test("Studio reveals both project libraries on mobile and keeps game launch controls horizontal", () => {
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(true\)/);
  assert.equal(decl(".game-entry", "flex-direction"), "row");
  assert.equal(decl(".game-entry", "align-items"), "center");
  assert.ok(cssDeclarations.some(rule => rule.media === "(max-width: 700px)" && /^\.operator\.mobile-collapsed :is\(.*\.mission-library/.test(rule.selector) && rule.props.get("display") === "none"));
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


test("Studio conversation uses a quiet editorial transcript and a compact mobile composer", () => {
  assert.equal(decl(".chat-message.user", "align-self"), "flex-end");
  assert.equal(decl(".chat-message.assistant", "align-self"), "stretch");
  assert.ok(!cssDeclarations.some(rule => !rule.media && rule.selector === ".chat-log" && rule.props.has("border")), "the transcript is not boxed inside another card");
  assert.equal(decl(".chat-log", "overflow-y"), "auto");
  assert.ok(cssMedia.has("(max-width: 420px)"));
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
  assert.match(decl(":root", "--operator-panel-width"), /^clamp\(/);
  for (const selector of [".operator", ".prompt-shell", ".chat-log", ".chat-message", ".prompt-row"]) {
    assert.equal(decl(selector, "min-width"), "0", selector + " must allow shrinking");
  }
  for (const selector of [".prompt-shell", ".chat-log", ".chat-message", ".prompt-row"]) {
    assert.equal(decl(selector, "max-width"), "100%", selector + " must stay inside the Operator");
  }
  assert.ok(cssMedia.has("(min-width: 701px) and (max-width: 920px)"));
  assert.ok(cssMedia.has("(min-width: 701px) and (max-height: 560px) and (orientation: landscape)"));
  assert.match(decl(":root", "--operator-panel-width", "(min-width: 701px) and (max-width: 920px)"), /^clamp\(/);
  assert.doesNotMatch(html, /\.operator\.docked/);
  assert.equal(decl(".chat-message", "overflow-wrap"), "anywhere");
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
  assert.equal(decl(".send", "white-space"), "nowrap");
  assert.equal(decl(".send", "flex"), "0 0 auto");
  assert.ok(parseFloat(decl(".send", "min-width")) >= 70);
  assert.match(html, /placeholder="Beskriv vad du vill skapa…"/);
  assert.equal(decl("#commandInput", "text-overflow"), "ellipsis");
  assert.equal(decl(".identity", "align-self"), "safe center");
  assert.match(decl(".ninja-emblem", "width", "(min-width: 701px) and (max-height: 560px) and (orientation: landscape)"), /^clamp\(/);
});
test("Studio accessibility labels are Swedish and describe the actual preview controls", () => {
  for (const label of ["Liveförhandsvisning av projekt","Spelförhandsvisning i NyaNinja","NyaNinja-symbol","Ninjamask","Förhandsvisning av skärmbild","Ta bort skärmbild"]) {
    assert.ok(html.includes(label), "missing Swedish accessible label: " + label);
  }
  assert.doesNotMatch(html, /aria-label="(?:Live project preview|NyaNinja emblem|Ninja mask|Remove screenshot)"/);
});

test("The identity mark always sits below the fixed header", () => {
  assert.match(decl(".scene", "inset"), /^var\(--studio-header-height\)/);
  assert.match(decl(".scene", "inset", "(max-width: 700px)"), /^var\(--studio-header-height\)/);
});
