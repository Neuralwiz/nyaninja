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
  assert.equal(scripts.length, 2, 'application script plus the credits widget');
  assert.match(markup, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.match(markup, /<script src="\.\/credits\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[1])).length, 0);
  assert.doesNotThrow(() => new Script(appScript, { filename: "demo/studio/studio.js" }));
});

test("Studio has one token-driven design system and responsive layout contract", () => {
  for (const token of ["--ink-0", "--ink-1", "--ink-2", "--text-1", "--text-3", "--accent", "--ok", "--warn", "--bad", "--radius-md", "--font-sans", "--font-mono", "--studio-header-height", "--operator-panel-width"]) {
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
  for (const selector of [".studio", ".scene", ".operator", ".prompt-shell", ".prompt-meta", ".chat-log", ".chat-message", ".chat-message.user", ".turn-work", ".turn-step", ".prompt-row", ".send", ".studio-header", ".studio-rail", ".mission-library", ".identity", ".toast"]) {
    const baseRules = cssDeclarations.filter(rule => !rule.media && rule.selector === selector);
    assert.equal(baseRules.length, 1, selector + " must have exactly one base rule outside media queries (found " + baseRules.length + ")");
  }
  assert.ok(!/!important/.test(cssSource.replace(/@media \(prefers-reduced-motion: reduce\)[\s\S]*$/, "").replace(/\[hidden\][^{]*\{[^}]*\}/g, "").replace(/\.operator\.mobile-collapsed :is\([^)]*\)\s*\{[^}]*\}/g, "")),
    "!important is reserved for [hidden], collapsed drawer and reduced-motion overrides");
  assert.ok(Buffer.byteLength(cssSource) < 140 * 1024, "stylesheet stays within the 140 KB budget");
});

test("Studio navigation is a chats & projects menu: docked on wide screens, a dismissible drawer elsewhere", () => {
  assert.match(html, /id="studioHeader"/);
  assert.match(html, /id="studioMenuToggle" aria-expanded="false" aria-controls="studioRail"/);
  assert.match(html, /id="studioRail" aria-label="Chattar och projekt" hidden/);
  assert.match(html, /id="studioMenuBackdrop"/);
  assert.match(html, /id="headerOperatorState"/);
  assert.match(html, /id="newMissionButton"/);
  assert.match(html, /id="missionLibrarySearch" type="search"/);
  assert.match(html, /id="missionLibraryList"/);
  assert.match(html, /id="railProjectList"/);
  assert.match(html, /function setStudioMenu/);
  assert.match(html, /const railDockQuery=window\.matchMedia\("\(min-width: 1200px\)"\)/);
  assert.match(html, /\$\("#studio"\)\.classList\.toggle\("rail-docked",open&&docked\)/);
  assert.match(html, /backdrop\.hidden=!open\|\|docked/);
  assert.ok(cssDeclarations.some(rule => rule.selector === ".studio.rail-docked .scene" && rule.props.get("left") === "var(--rail-width)"));
  assert.match(html, /id="gameLibraryToggle"/);
  assert.doesNotMatch(html, /id="missionLibraryToggle"|id="missionLibrary"/, "the history panel inside the chat is replaced by the menu");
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
  assert.match(html, /if\(window\.matchMedia\("\(max-width: 700px\)"\)\.matches\)setMobileChatExpanded\(true\)/);
  assert.equal(decl(".studio-chat-toggle", "display", "(max-width: 700px)"), "inline-flex");
});

test("Each assistant turn reads like a conversation: text, then quiet step groups that fold into one-line summaries", () => {
  assert.match(html, /function createTurn\(item,\{live=true\}=\{\}\)/);
  assert.match(html, /function turnEvent\(item,payload,\{replay=false\}=\{\}\)/);
  assert.match(html, /function newTurnGroup\(turn/);
  assert.match(html, /function freezeNarration\(turn\)/);
  assert.match(html, /function groupSummary\(work\)/);
  assert.match(html, /if\(!replay\)freezeNarration\(turn\)/, "a replayed history never reorders the saved answer");
  assert.match(html, /summary\.setAttribute\("aria-live","off"\)/);
  assert.match(html, /while\(turn\.steps\.children\.length>80\)/);
  assert.match(html, /for\(const item of activity\)turnEvent\(lastAssistant,item,\{replay:true\}\)/);
  assert.doesNotMatch(html, /class="message-status"|"agent-activity"|ARBETSFÖRLOPP/);
  assert.ok(cssDeclarations.some(rule => rule.selector === '.turn-work[data-state="working"] .turn-dot' && /dots/.test(rule.props.get("animation") ?? "")), "a working group shows the three breathing dots");
  assert.ok(!cssDeclarations.some(rule => !rule.media && rule.selector === ".turn-work" && (rule.props.has("background") || rule.props.has("box-shadow"))), "a step group is not a boxed card");
  assert.equal(decl('.turn-work[data-signal="stale"] .turn-meta', "color"), "var(--warn)");
  assert.match(html, /id="progressPanel"/, "the plan and what was used live in Förlopp on the stage");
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
  // Saved games launch their exact pinned artifact; the bare working copy launches by revision.
  assert.match(html, /showProjectPreview\(revision,game\.saved\?game\.artifactUrl:null\)/);
  assert.match(html, /id="recentGames" hidden/);
  assert.match(html, /function renderRecentGames/);
  assert.match(html, /id="closeProjectPreview"/);
  assert.match(html, /function closeProjectPreview/);
  assert.match(html, /about:blank/);
});

test("Studio turns the stage into a live build board only for game work, from streamed events", () => {
  assert.match(html, /const buildBoard=/);
  assert.match(html, /isGameEvent=p=>Boolean\(BOARD_TOOL_STAGE\[p\?\.toolName\]\)/);
  assert.match(html, /buildBoard\.status\(assistant,\{\.\.\.state,label\}\)/);
  assert.match(html, /buildBoard\.ledger\(assistant,payload\)/);
  assert.match(html, /"\/v1\/projects\/"\+encodeURIComponent\(projectId\)\+"\/asset\?path="/);
  assert.doesNotMatch(html.slice(html.indexOf('const buildBoard='), html.indexOf('return {status,ledger,finish}')), /setInterval|Math\.random|progress\s*\+=/);
});

test("Studio Escape handling closes the topmost surface and collapses the mobile chat", () => {
  assert.match(html, /if\(\$\("#projectPreview"\)\.classList\.contains\("active"\)\)\{closeProjectPreview\(\)/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\)/);
  assert.match(html, /if\(!\$\("#studioRail"\)\.hidden&&!railDocked\(\)\)\{setStudioMenu\(false\)/);
  assert.match(html, /if\(mobileChatQuery.matches&&!\$\("#operator"\).classList.contains\("mobile-collapsed"\)\)\{setMobileChatExpanded\(false\)/);
  assert.doesNotMatch(html, /operator\.docked|takeControl|function wake/);
});

test("Studio menu actions transfer focus into the opened surface", () => {
  assert.match(html, /if\(action\.id==="gameLibraryToggle"\)\$\("#gameLibraryClose"\)\.focus\(\)/);
  assert.match(html, /if\(mobileChatQuery\.matches\)setMobileChatExpanded\(true\);\$\("#commandInput"\)\.focus\(\)/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\);\$\("#studioMenuToggle"\)\.focus\(\)/);
});

test("Studio exposes its command input and header status with correct semantics", () => {
  assert.match(html, /<textarea id="commandInput" rows="1" aria-label="Beskriv vad du vill bygga, ändra eller undersöka"/);
  assert.match(html, /if\(e\.key==="Enter"&&!e\.shiftKey&&!e\.isComposing/, "Enter sends, Shift+Enter makes a new line");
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
  assert.equal(decl(".game-library .mission-library-list", "display"), "grid");
  assert.equal(decl(".game-card", "flex-direction"), "column");
  assert.ok(cssDeclarations.some(rule => rule.media === "(max-width: 700px)" && /^\.operator\.mobile-collapsed :is\(.*\.mission-library/.test(rule.selector) && rule.props.get("display") === "none"));
});

test("Studio lists every conversation per project, continues it in place and deletes it for real", () => {
  assert.match(html, /id="missionLibrarySearch" type="search"/);
  assert.match(html, /method:"DELETE"/, "deleting goes to the server, not just out of the list");
  assert.match(html, /Radera för alltid\?/, "a delete asks once, in place, and says it cannot be undone");
  assert.match(html, /response\.status===409/, "a running conversation is not deleted under its feet");
  assert.match(html, /if\(isOpen\)startNewMission\(\{quiet:true\}\)/, "deleting the open conversation leaves an empty new chat");
  assert.match(html, /function openOtherProjectChat/);
  assert.match(html, /function refreshChatMenu/);
  assert.match(html, /\/missions\?limit=30/);
  assert.match(html, /x-nyaninja-project-key/);
  assert.match(html, /function openSavedMission/);
  assert.match(html, /function startNewMission/);
  assert.match(html, /Pausad · väntar på ditt val/);
  assert.doesNotMatch(html, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.match(html, /resumeButton\.textContent="Fortsätt uppdraget"/);
  assert.match(html, /NyaNinja minns fortfarande projektet/);
});


test("Studio conversation uses a quiet editorial transcript and a compact mobile composer", () => {
  assert.equal(decl(".chat-message.user", "align-self"), "flex-end");
  assert.equal(decl(".chat-message.assistant", "align-self"), "stretch");
  assert.ok(!cssDeclarations.some(rule => !rule.media && rule.selector === ".chat-log" && rule.props.has("border")), "the transcript is not boxed inside another card");
  assert.equal(decl(".chat-log", "overflow-y"), "auto");
  assert.ok(cssMedia.has("(max-width: 420px)"));
  assert.match(html, /Beskriv vad du vill bygga, ändra eller undersöka/);
  assert.match(html, /speaker\.textContent=role==="user"\?"Du":"NyaNinja"/);
  assert.doesNotMatch(html, /NYANINJA · OPERATOR/);
  assert.match(html, /createTurn\(lastAssistant,\{live:false\}\)/);
  assert.match(html, /turn\.work\.hidden=state==="success"&&!turn\.steps\.children\.length/);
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
  assert.match(html, /steps\.setAttribute\("aria-label","Steg"\)/);
  assert.match(html, /plan\.setAttribute\("aria-label","Plan"\)/);
  assert.match(html, /li\.setAttribute\("aria-label",item\.title\.slice\(0,160\)\+", "\+labels\[li\.dataset\.status\]\)/);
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
  assert.match(html, /placeholder="Fråga eller be om något…"/);
  assert.equal(decl("#commandInput", "resize"), "none");
  assert.equal(decl("#commandInput", "max-height"), "168px");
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
