import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const markup = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
const appScript = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const creditsScript = await readFile(new URL("../demo/studio/credits.js", import.meta.url), "utf8");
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
  assert.equal(scripts.length, 2, 'only the application and credits scripts are loaded');
  assert.doesNotMatch(markup, /creative-studio\.js|creativeStudio|Skapa visuellt/);
  assert.doesNotMatch(cssSource, /\.creative-studio|\.creative-open|\.creative-workspace/);
  assert.match(markup, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.match(markup, /<script src="\.\/credits\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[1])).length, 0);
  assert.doesNotThrow(() => new Script(appScript, { filename: "demo/studio/studio.js" }));
});

test("Visual assets are delivered inside chat with a larger single-image preview", () => {
  const start = appScript.indexOf("function renderAssetPack(");
  const end = appScript.indexOf("\nfunction openLedgerFrame(", start);
  assert.ok(start >= 0 && end > start, "chat asset renderer exists");
  const renderer = appScript.slice(start, end);
  assert.match(renderer, /assistant\.querySelector\("\.message-body"\)/, "visuals attach to the assistant message");
  assert.match(renderer, /if\(!items\.length\)return/, "a visual does not depend on a ZIP bundle");
  assert.match(renderer, /items\.length===1\?" single":""/, "a single image receives the large preview class");
  assert.match(renderer, /if\(zip\)\{const main=/, "ZIP download is optional");
  assert.match(cssSource, /\.asset-pack-grid \{[\s\S]*minmax\(112px/);
  assert.match(cssSource, /\.asset-pack\.single \.asset-pack-grid/);
  assert.match(cssSource, /\.asset-pack\.single \.asset-pack-frame/);
});

test("Studio SSE framing preserves multi-line data and ignores comments", () => {
  const start = appScript.indexOf("function parseSseFrame(");
  const end = appScript.indexOf("\nasync function streamChat(", start);
  assert.ok(start >= 0 && end > start, "the browser stream parser is present");
  const sandbox = {};
  new Script(appScript.slice(start, end) + "\nglobalThis.parseSseFrame = parseSseFrame;").runInNewContext(sandbox);
  const parsed = sandbox.parseSseFrame(": keepalive\r\n\r\nevent: delta\r\ndata: {\"text\":\"chunked\",\r\ndata: \"seq\":7}\r\n\r\n");
  assert.equal(parsed.event, "delta");
  assert.deepEqual(JSON.parse(parsed.data), { text: "chunked", seq: 7 });
  assert.equal(sandbox.parseSseFrame("data: first\ndata: second").data, "first\nsecond");
  assert.equal(sandbox.parseSseFrame(": heartbeat\r\rdata: value").data, "value");
  assert.match(appScript, /if\(payload\.seq<=lastSequence\)return/);
  assert.match(appScript, /if\(payload\.seq!==lastSequence\+1\)throw new Error\("XAI_STREAM_SEQUENCE_GAP"\)/);
});

test("Studio has one token-driven design system and responsive layout contract", () => {
  for (const token of ["--ink-0", "--ink-1", "--ink-2", "--text-1", "--text-3", "--accent", "--ok", "--warn", "--bad", "--radius-md", "--font-sans", "--font-mono", "--studio-header-height", "--studio-panel-width", "--chat-max"]) {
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
  assert.ok(!/!important/.test(cssSource.replace(/@media \(prefers-reduced-motion: reduce\)[\s\S]*$/, "").replace(/\[hidden\][^{]*\{[^}]*\}/g, "")),
    "!important is reserved for [hidden], collapsed drawer and reduced-motion overrides");
  assert.ok(Buffer.byteLength(cssSource) < 140 * 1024, "stylesheet stays within the 140 KB budget");
});

test("Game-library clearing waits for all projects and reports partial results", () => {
  const start = appScript.indexOf("async function clearGameLibrary()");
  const end = appScript.indexOf("\nfunction setGameLibraryOpen(", start);
  assert.ok(start >= 0 && end > start, "game-library clear handler exists");
  assert.match(handler, /if\\(gameLibraryLoading\\)\\{toast/);
  const handler = appScript.slice(start, end);
  assert.match(handler, /await Promise\.all\(projects\.map\(async item=>/);
  assert.match(handler, /return \{id:item\.id,ok:true\}/);
  assert.match(handler, /return \{id:item\.id,ok:false,error:/);
  assert.match(handler, /const cleared=results\.filter\(item=>item\.ok\)\.length/);
  assert.match(handler, /await loadGameLibrary\(\)/);
  assert.match(handler, /Delvis rensat:/);
  assert.doesNotMatch(handler, /catch\{\s*await loadGameLibrary/);
});

test("Studio navigation is a deliberate overlay drawer at every viewport size", () => {
  assert.match(html, /id="studioHeader"/);
  assert.match(html, /id="studioMenuToggle" aria-expanded="false" aria-controls="studioRail"/);
  assert.match(html, /id="studioRail" aria-label="Chattar och projekt" hidden/);
  assert.match(html, /id="studioMenuBackdrop"/);
  assert.match(html, /id="headerOperatorState"/);
  assert.match(html, /id="newMissionButton"/);
  assert.match(html, /id="missionLibrarySearch" type="search"/);
  assert.match(html, /id="missionLibraryList"/);
  assert.match(html, /id="railProjectList"/);
  assert.match(html, /class="rail-tools"/);
  assert.match(html, /<summary aria-label="Visa projektverktyg">/);
  assert.match(html, /id="connectionsLink"/);
  assert.match(html, /id="importGameButton"/);
  assert.match(html, /id="memoryToggle"/);
  assert.match(html, /id="newProjectButton"/);
  assert.match(html, /function setStudioMenu/);
  assert.match(html, /menu\.hidden=!open;backdrop\.hidden=!open/);
  assert.match(html, /\$\("#studio"\)\.classList\.remove\("rail-docked"\)/);
  assert.match(html, /const RAIL_PREF_KEY="nyaninja\.rail\.v2"/);
  assert.match(html, /function railPreferredOpen\(\)\{try\{return localStorage\.getItem\(RAIL_PREF_KEY\)==="open";\}/);
  assert.doesNotMatch(html, /railDocked\(\)|railDockQuery/);
  assert.ok(cssDeclarations.some(rule => rule.selector === ".studio .studio-rail" && rule.props.get("position") === "absolute"), "the menu is a floating overlay, not a permanent chat column");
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
});

test("The conversation is the only primary surface; preview and build output live in assistant turns", () => {
  assert.equal(decl(".chat-only .operator", "left"), "0");
  assert.equal(decl(".chat-only .operator", "right"), "0");
  assert.equal(decl(".chat-only .scene", "display"), "none");
  assert.equal(decl(".chat-only .studio-toggle", "display"), "none");
  assert.equal(decl(".chat-only .chat-message .project-preview", "position"), "relative");
  assert.equal(decl(".project-preview.preview-expanded", "position"), "fixed");
  assert.match(appScript, /(?:const|let) assistant=\[\.\.\.\$\("#chatLog"\)\.children\]\.reverse\(\)\.find/);
  assert.match(appScript, /if\(assistant&&preview\.parentElement!==assistant\)/);
  assert.match(appScript, /const host=turn\|\|\$\("#chatLog"\)\.lastElementChild\|\|\$\("#chatLog"\)/);
  assert.doesNotMatch(html, /\.room-view/);
});

test("Game and build activity no longer opens a separate Studio surface", () => {
  assert.match(html, /<main class="studio chat-only" id="studio">/);
  assert.equal(decl(".chat-only .scene", "display"), "none");
  assert.equal(decl(".chat-only .studio-toggle", "display"), "none");
  const previewStart = appScript.indexOf("function showProjectPreview(");
  const previewEnd = appScript.indexOf("\nwindow.addEventListener(\"message\"", previewStart);
  const preview = appScript.slice(previewStart, previewEnd);
  assert.ok(previewStart >= 0 && previewEnd > previewStart);
  assert.doesNotMatch(preview, /setStudioOpen\(true\)/);
  assert.match(preview, /\$\("#chatLog"\)\.classList\.add\("active"\)/);
  const inspectStart=appScript.indexOf("function inspectPreview(");
  const inspectEnd=appScript.indexOf("\\nconst projectId",inspectStart);
  const inspection=appScript.slice(inspectStart,inspectEnd);
  assert.match(inspection, /if\(activeChatController&&!activeChatController\.signal\.aborted\)/);
  assert.doesNotMatch(inspection, /previewInspectionRevision===revision\|\|form\.classList\.contains\("busy"\)\)return/);
  assert.match(preview, /preview\.parentElement!==assistant/);
  const newsStart = appScript.indexOf("function studioHasNews()");
  const newsEnd = appScript.indexOf("function studioHasQuietNews()", newsStart);
  assert.ok(newsStart >= 0 && newsEnd > newsStart);
  assert.doesNotMatch(appScript.slice(newsStart, newsEnd), /setStudioOpen\(true\)/);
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


test("My Games launches its exact saved artifact as an inline preview in the conversation", () => {
  assert.match(html, /id="gameLibraryToggle" aria-expanded="false" aria-controls="gameLibrary"/);
  assert.match(html, /id="gameLibrary" hidden/);
  assert.match(html, /function loadGameLibrary/);
  const clearStart = appScript.indexOf("async function clearGameLibrary(");
  const clearEnd = appScript.indexOf("function setGameLibraryOpen", clearStart);
  const clear = appScript.slice(clearStart, clearEnd);
  assert.match(clear, /activeChatController&&!activeChatController\.signal\.aborted/);
  assert.match(clear, /window\.confirm\(/);
  assert.match(clear, /method:"DELETE"/);
  assert.match(html, /function startSavedGame/);
  assert.match(html, /game\.launchable===true/);
  assert.match(appScript, /if\(!assistant\)assistant=addChatMessage\("assistant","Startar spelet…"/);
  assert.match(appScript, /addChatMessage\("assistant","Startar "\+String\(game\.title/);
  assert.match(html, /showProjectPreview\(revision,game\.saved\?game\.artifactUrl:null\)/);
  const start = appScript.indexOf("function showProjectPreview(");
  const end = appScript.indexOf("\nwindow.addEventListener(\"message\"", start);
  const preview = appScript.slice(start, end);
  assert.match(preview, /preview\.parentElement!==assistant/);
  assert.doesNotMatch(preview, /setStudioOpen\(true\)/);
  assert.match(html, /id="closeProjectPreview"/);
  assert.match(html, /function closeProjectPreview/);
  assert.match(html, /about:blank/);
});

test("The live build board is created only for game work and is owned by its assistant turn", () => {
  assert.match(html, /const buildBoard=/);
  assert.match(html, /isGameEvent=p=>Boolean\(BOARD_TOOL_STAGE\[p\?\.toolName\]\)/);
  assert.match(html, /buildBoard\.status\(assistant,\{\.\.\.state,label\}\)/);
  assert.match(html, /buildBoard\.ledger\(assistant,payload\)/);
  assert.match(html, /"\/v1\/projects\/"\+encodeURIComponent\(projectId\)\+"\/asset\?path="/);
  assert.doesNotMatch(html.slice(html.indexOf('const buildBoard='), html.indexOf('return {status,ledger,finish,clear}')), /setInterval|Math\.random|progress\s*\+=/);
  assert.match(html, /const host=turn\|\|\$\("#chatLog"\)\.lastElementChild\|\|\$\("#chatLog"\)/);
  assert.match(html, /if\(assistant&&el\.parentElement!==assistant\)/);
  assert.doesNotMatch(html, /\$\("#gameRoom"\)\.append\(el\)/);
});

test("Studio Escape handling closes the topmost surface, Studio included", () => {
  assert.match(html, /if\(\$\("#projectPreview"\)\.classList\.contains\("active"\)\)\{closeProjectPreview\(\)/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\)/);
  assert.match(html, /if\(!\$\("#studioRail"\)\.hidden\)\{setStudioMenu\(false\)/);
  assert.match(html, /if\(studioOpen\(\)\)\{setStudioOpen\(false\);\$\("#studioToggle"\)\.focus\(\)/);
  assert.doesNotMatch(html, /operator\.docked|takeControl|function wake/);
});

test("Studio menu actions transfer focus into the opened surface", () => {
  assert.match(html, /if\(action\.id==="gameLibraryToggle"\)\$\("#gameLibraryClose"\)\.focus\(\)/);
  assert.match(html, /else\{showChatSurface\(\);\$\("#commandInput"\)\.focus\(\);\}/);
  assert.match(html, /if\(!\$\("#gameLibrary"\)\.hidden\)\{setGameLibraryOpen\(false\);\$\("#studioMenuToggle"\)\.focus\(\)/);
});

test("Studio exposes its command input and header status with correct semantics", () => {
  assert.match(html, /<textarea id="commandInput" rows="1" aria-label="Beskriv vad du vill bygga, ändra eller undersöka"/);
  assert.match(html, /if\(e\.key==="Enter"&&!e\.shiftKey&&!e\.isComposing/, "Enter sends, Shift+Enter makes a new line");
  assert.match(html, /id="headerOperatorState" role="status" aria-live="polite"/);
  assert.doesNotMatch(html, /<button[^>]*id="headerOperatorState"/);
});

test("Studio restores menu focus and accounts for mobile safe-area insets", () => {
  assert.ok(html.includes('menu.querySelector("button:not([disabled]),a:not([hidden])")?.focus()'));
  assert.match(decl(".operator", "padding-bottom", "(max-width: 700px)"), /var\(--studio-safe-bottom\)/);
  assert.equal(decl(".operator", "bottom", "(max-width: 700px)"), "var(--kb)", "the phone chat ends on the keyboard");
  assert.match(decl(".operator", "padding"), /var\(--studio-safe-bottom\)/);
  assert.match(html, /closeProjectPreview\(\);\$\("#studioToggle"\)\.focus\(\)/);
  assert.match(html, /let layoutHeight=Math\.max\(window\.innerHeight,document\.documentElement\.clientHeight\)/, "keyboard geometry is measured against the pre-focus layout height");
  assert.match(html, /const kb=Math\.max\(0,Math\.round\(layoutHeight-visibleBottom\)\)/, "the keyboard gap remains correct when Safari also resizes innerHeight");
  assert.match(html, /const open=focusedEditable&&kb>80/, "keyboard mode is only active while an editable control has focus");
  assert.equal(decl(".chat-log", "overscroll-behavior"), "contain");
  assert.equal(decl(".mission-library-list", "overscroll-behavior"), "contain");
  assert.ok(cssMedia.has("(prefers-reduced-motion: reduce)"));
});

test("Launching a saved game inserts its preview into the same conversation and closing it returns to chat", () => {
  const start = appScript.indexOf("function showProjectPreview(");
  const end = appScript.indexOf("\nwindow.addEventListener(\"message\"", start);
  const preview = appScript.slice(start, end);
  assert.match(preview, /preview\.parentElement!==assistant/);
  assert.doesNotMatch(preview, /setStudioOpen\(true\)/);
  assert.match(appScript, /\$\("#projectPreview"\)\.classList\.remove\("active"\);\$\("#studioEmpty"\)\.hidden=studioHasContent\(\);showChatSurface\(\)/);
});

test("Studio reveals both project libraries on mobile and keeps game launch controls horizontal", () => {
  assert.match(html, /if\(open\)\{setGameLibraryOpen\(false\);showChatSurface\(\);loadMemory\(\);\}/);
  assert.equal(decl(".game-library .mission-library-list", "display"), "grid");
  assert.equal(decl(".game-card", "flex-direction"), "column");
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
  assert.match(html, /resumeButton\.textContent=needsImage\?"Fortsätt i en ny chatt":"Fortsätt uppdraget"/);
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
  assert.match(decl(":root", "--studio-panel-width"), /^clamp\(/);
  for (const selector of [".operator", ".prompt-shell", ".chat-log", ".chat-message", ".prompt-row"]) {
    assert.equal(decl(selector, "min-width"), "0", selector + " must allow shrinking");
  }
  for (const selector of [".prompt-shell", ".chat-log", ".chat-message", ".prompt-row"]) {
    assert.equal(decl(selector, "max-width"), "100%", selector + " must stay inside the Operator");
  }
  assert.ok(cssMedia.has("(min-width: 701px) and (max-width: 920px)"));
  assert.ok(cssMedia.has("(min-width: 701px) and (max-height: 560px) and (orientation: landscape)"));
  assert.match(decl(":root", "--studio-panel-width", "(min-width: 701px) and (max-width: 920px)"), /^clamp\(/);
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
  assert.match(html, /if\(\(e\.metaKey\|\|e\.ctrlKey\)&&e\.key\.toLowerCase\(\)==="k"\)\{e\.preventDefault\(\);showChatSurface\(\);\$\("#commandInput"\)\.focus\(\)/);
});

test("Narrow composers keep a round send control and a one-line prompt", () => {
  assert.equal(decl(".send", "white-space"), "nowrap");
  assert.equal(decl(".send", "flex"), "0 0 auto");
  assert.ok(parseFloat(decl(".send", "min-width")) >= 38, "the send control keeps its size beside a long message");
  assert.equal(decl(".send", "border-radius"), "50%");
  assert.match(markup, /<button class="send" type="submit" aria-label="Skicka"><span class="send-label">Skicka<\/span>/, "the action keeps its words for screen readers");
  assert.match(html, /function setSendLabel\(button,label\)\{let text=button\.querySelector\("\.send-label"\)/, "mode changes rename the label, not the icon");
  assert.match(markup, /placeholder="Fråga NyaNinja…"/, "a short placeholder that never wraps on a phone");
  assert.match(decl("#commandInput::placeholder", "white-space"), /nowrap/);
  assert.equal(decl("#commandInput", "resize"), "none");
  assert.equal(decl("#commandInput", "max-height"), "168px");
  assert.equal(decl(".identity", "align-self"), "safe center");
  assert.match(decl(".ninja-emblem", "width", "(min-width: 701px) and (max-height: 560px) and (orientation: landscape)"), /^clamp\(/);
});
test("Studio accessibility labels are Swedish and describe the actual preview controls", () => {
  for (const label of ["Liveförhandsvisning av projekt","Interaktiv förhandsvisning i NyaNinja","NyaNinja-symbol","Ninjamask","Förhandsvisning av skärmbild","Ta bort skärmbild"]) {
    assert.ok(html.includes(label), "missing Swedish accessible label: " + label);
  }
  assert.doesNotMatch(html, /aria-label="(?:Live project preview|NyaNinja emblem|Ninja mask|Remove screenshot)"/);
});

test("Studio and the chat always sit below the fixed header", () => {
  assert.match(decl(".scene", "inset"), /^var\(--studio-header-height\)/);
  assert.match(decl(".scene", "inset", "(max-width: 700px)"), /^var\(--studio-header-height\)/);
  assert.equal(decl(".operator", "top"), "var(--studio-header-height)");
  assert.equal(decl(".operator", "top", "(max-width: 700px)"), undefined, "the phone chat keeps the header offset");
  assert.match(decl(".keyboard-open .operator", "top", "(max-width: 700px)"), /var\(--vvtop/, "a Safari pan never hides the top of the chat");
});

test("Assistant HTML fences become polished, isolated design previews instead of raw code blocks", () => {
  assert.match(html, /\["html","htm","html-preview"\]/);
  assert.match(html, /function createHtmlPreview\(container,source,\{draft=false\}=\{\}\)/);
  assert.match(html, /frame\.setAttribute\("sandbox","allow-scripts"\)/, "the preview permits local scripts only, without same-origin, forms, popups or top-navigation");
  assert.match(html, /frame\.setAttribute\("referrerpolicy","no-referrer"\)/);
  assert.match(html, /default-src 'none'; script-src 'unsafe-inline'; img-src data: blob: https:; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; media-src 'none'/, "preview CSP denies external scripts, network connections, forms and nested frames");
  assert.match(html, /source\.length<=48000/, "preview source is bounded");
  assert.match(html, /container\.classList\.contains\("is-draft"\)/, "streaming drafts show a lightweight placeholder instead of repeatedly reloading an iframe");
  assert.match(html, /toggle\.textContent=open\?"Dölj kod":"Visa kod"/, "the original HTML remains inspectable");
  assert.match(html, /Kopiera HTML/);
  assert.ok(cssDeclarations.some(rule => rule.selector === ".html-preview-card" && rule.props.has("border-radius")));
  assert.ok(cssDeclarations.some(rule => rule.selector === ".html-preview-frame" && rule.props.has("height")));
  assert.ok(cssMedia.has("(max-width: 700px)"));
});


test("Every owner-started chat or preview inspection has a durable Mission identity before the model request", () => {
  assert.match(appScript, /function ensureActiveMissionId\(\)/);
  assert.match(appScript, /function ensureActiveMissionId\(\)[\s\S]*?localStorage\.setItem\(missionStorageKey,activeMissionId\)/);
  const streamStart = appScript.indexOf("async function streamChat(");
  const streamEnd = appScript.indexOf("\n}", streamStart);
  assert.ok(streamStart >= 0 && streamEnd > streamStart, "streamChat is present");
  const stream = appScript.slice(streamStart, streamEnd);
  assert.match(stream, /if\(!attach\)ensureActiveMissionId\(\)/,
    "a first owner-triggered run creates its Mission before issuing a model request");
  assert.match(stream, /const missionId=activeMissionId;\s*if\(!missionId\)throw new Error\("MISSION_ID_REQUIRED"\)/,
    "the request cannot silently proceed without Mission identity");
  assert.match(stream, /JSON\.stringify\(\{message,history,images:image\?\[image\]:\[\],webSearch,stream:true,projectId,missionId,clientMessageId:clientMessageId\|\|crypto\.randomUUID\(\)\}\)/,
    "the owner request carries project, Mission and unique message identity");
  assert.match(appScript, /async function inspectPreview\([\s\S]*?await streamChat\(/,
    "the explicit preview-inspection action uses the same guarded Mission-aware path");
});


test("Studio uses a restrained graphite and warm-lantern product visual system", () => {
  assert.match(cssSource, /--ink-0: #090a0b/);
  assert.match(cssSource, /--accent: #d98b52/);
  assert.match(cssSource, /--chat-max: 860px/);
  assert.match(cssSource, /\.studio \.prompt-row \{[\s\S]*?background: #151718;[\s\S]*?backdrop-filter: blur\(16px\)/, "a quiet, stable composer surface");
  assert.match(cssSource, /\.studio \.send \{[\s\S]*?background: var\(--accent\)/, "the one warm primary control");
  assert.match(cssSource, /#commandForm\[data-mode="idle"\]\[data-empty="true"\] \.send \{ background: var\(--ink-3\)/, "quiet until there is something to send");
  assert.match(cssSource, /\.starters \{ display: flex; flex-wrap: wrap; justify-content: center/);
  assert.match(markup, /Vad bygger vi idag\?/);
  assert.match(markup, /Bygg, undersök och förbättra – och se vad som faktiskt blev klart\./);
  // A desktop tool, not a page: breadcrumb, grouped history and one deliberate tools disclosure.
  assert.match(markup, /<span class="studio-crumb-chat" id="headerChatTitle"><\/span>/);
  assert.match(appScript, /Boolean\(chat&&project\)&&chat===project/, "only identical project and chat names collapse into one breadcrumb");
  assert.doesNotMatch(appScript, /chat\.startsWith\(project\)|project\.startsWith\(chat\)/, "prefix matches must not hide a distinct title");
  assert.equal(decl(".prompt-meta", "display"), "none");
  assert.match(html, /function chatGroup\(iso\)/);
  assert.match(markup, /<div class="rail-foot" role="toolbar" aria-label="Projektverktyg">/);
  assert.match(markup, /class="rail-tools"/);
  assert.match(markup, /<summary aria-label="Visa projektverktyg">/);
  assert.equal((markup.match(/class="rail-action-label"/g) || []).length, 1, "the game library remains a single named destination; other tools live in one group");
  assert.match(cssSource, /\.studio \.studio-rail \{[\s\S]*?position: absolute;[\s\S]*?border-radius: 18px/);
  assert.match(appScript, /menu\.hidden=!open;backdrop\.hidden=!open/);
  assert.doesNotMatch(markup, /Slotspel i premiumklass|Plattformsspel/);
});

test("Preview inspection is represented as an owner-visible Mission turn and can be retried after failure", () => {
  const start = appScript.indexOf("async function inspectPreview(");
  const end = appScript.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start);
  const inspect = appScript.slice(start, end);
  assert.match(inspect, /const requestMessage="Undersök förhandsvisningen/);
  assert.match(inspect, /addChatMessage\("user",requestMessage,\{image:image\|\|null\}\)/);
  assert.match(inspect, /chatHistory\.push\(\{role:"user",content:requestMessage\}\)/);
  assert.match(inspect, /clientMessageId:crypto\.randomUUID\(\)/);
  assert.match(inspect, /if\(!inspectionFinished\)previewInspectionRevision=null/);
});


test("The project WebView is directly interactive and supports common login flows without same-origin access", () => {
  assert.match(markup, /sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"/);
  assert.match(markup, /allow="autoplay; fullscreen; gamepad; clipboard-read; clipboard-write" allowfullscreen/);
  assert.ok(cssSource.includes(".project-preview iframe { display: block; width: 100%; height: 100%; min-height: 0; border: 0; background: var(--ink-0); pointer-events: auto; touch-action: auto; }"));
  assert.match(appScript, /function setPreviewExpanded\(expanded\)/);
  assert.match(appScript, /expandProjectPreview/);
  assert.match(appScript, /setPreviewExpanded\(false\);\$\("#projectPreview"\)\.classList\.remove\("active"\)/);
});

test("The inline project preview expands over the conversation only when the owner asks", () => {
  assert.equal(decl(".chat-only .chat-message .project-preview", "position"), "relative");
  assert.equal(decl(".chat-only .chat-message .project-preview.preview-expanded", "position"), "fixed");
  assert.match(appScript, /preview\.classList\.toggle\("preview-expanded",expanded\)/);
  assert.match(appScript, /\$\("#studio"\)\.classList\.toggle\("preview-expanded",expanded\)/);
  assert.match(appScript, /event\.key==="Escape"&&\$\("#projectPreview"\)\.classList\.contains\("preview-expanded"\)/);
  assert.match(html, /id="expandProjectPreview" aria-pressed="false"/);
});


test("Usage details are removed from the global header and live with project tools", () => {
  assert.match(creditsScript, /document\.querySelector\("#studioRail \.rail-foot"\)/);
  assert.match(creditsScript, /aria-label="Visa förbrukning"/);
  assert.match(creditsScript, /header\.insertBefore\(stop,document\.getElementById\("headerOperatorState"\)\|\|null\)/);
  assert.doesNotMatch(markup, /id="creditsChip"/);
});

test("Browser handoff is a calm owner action with a concise destination and same-Mission return", () => {
  assert.match(appScript, /Din tur i webbläsaren/);
  assert.match(appScript, /Logga in eller slutför steget i webbläsaren/);
  assert.match(appScript, /new URL\(payload\.pageUrl\|\|liveUrl\.href\)\.hostname/);
  assert.match(appScript, /liveUrl\.pathname="\/ui\/view";liveUrl\.searchParams\.set\("mode","tab"\)/, "handoff opens the clean, full-page interactive Live View instead of DevTools panels");
  assert.match(appScript, /releaseHandoff\("Klar"\)/);
  assert.match(appScript, /Avbryt uppdraget/);
  assert.match(cssSource, /\.browser-handoff \{[\s\S]*?border-radius: var\(--radius-lg\)/);
  assert.match(cssSource, /\.browser-handoff \.handoff-actions \{ align-items: center/);
});

test("Studio chat and live stream keep a calm reading rhythm without nested crowding", () => {
  assert.equal(decl(".studio .chat-log.active", "gap"), "clamp(22px, 3.2vh, 30px)", "conversation turns keep a measured, consistent rhythm");
  assert.equal(decl(".studio .chat-log", "padding-top"), "clamp(28px, 5vh, 52px)", "the transcript has breathing room without losing usable height");
  assert.equal(decl(".studio .chat-message.user", "max-width"), "min(76%, 620px)", "user bubbles stay compact and readable");
  assert.equal(decl(".studio .chat-message.assistant", "max-width"), "min(100%, 84ch)", "assistant answers keep an editorial reading width");
  assert.equal(decl(".studio .message-body.markdown", "line-height"), "1.68", "long answers remain comfortable without looking loose");
  assert.equal(decl(".turn-panel", "max-height"), "min(34dvh, 320px)", "the live timeline cannot dominate the transcript");
  assert.equal(decl(".turn-panel", "max-height", "(max-width: 700px)"), "30dvh", "the timeline yields more space to the conversation on phones");
  assert.equal(decl(".turn-step", "min-height"), "28px", "timeline rows remain compact");
  assert.equal(decl('.turn-work[data-state="working"] .turn-label', "color"), "var(--text-1)");
  assert.equal(decl('.turn-work[data-state="working"] .turn-label', "animation"), undefined, "the active label does not shimmer or compete with the answer");
});

test("Live stream additions follow the transcript unless the owner has scrolled away", () => {
  const stepStart = appScript.indexOf("function addTurnStep(");
  const stepEnd = appScript.indexOf("\nfunction closeTurnSteps(", stepStart);
  assert.ok(stepStart >= 0 && stepEnd > stepStart);
  assert.match(appScript.slice(stepStart, stepEnd), /turn\.steps\.append\(li\)[\s\S]*?followChat\(\)/,
    "new timeline events keep the latest activity in view");
  const planStart = appScript.indexOf("function renderMissionPlan(");
  const planEnd = appScript.indexOf("\nfunction renderTerminalOutput(", planStart);
  assert.match(appScript.slice(planStart, planEnd), /renderProgressPanel\(\);followChat\(\)/,
    "plan updates stay visible while the owner is following the stream");
  const terminalStart = appScript.indexOf("function renderTerminalOutput(");
  const terminalEnd = appScript.indexOf("\nfunction renderAgentScreenshot(", terminalStart);
  assert.match(appScript.slice(terminalStart, terminalEnd), /followChat\(\)/,
    "terminal output does not silently grow below the visible transcript");
  assert.match(appScript, /if\(force\|\|log\._pinned!==false\)\{log\.scrollTop=log\.scrollHeight/,
    "manual scroll position is still respected");
});


test("The active assistant stream has a restrained visual rail instead of another status card", () => {
  assert.match(cssSource, /\.chat-message\.assistant:has\(\.turn-work\[data-state="working"\]\)::before/);
  assert.match(cssSource, /\.chat-message\.assistant:has\(\.message-body\.is-draft\)::before/);
  assert.match(cssSource, /background: linear-gradient\(180deg, var\(--accent\), var\(--accent-line\) 72%, transparent\)/);
});
