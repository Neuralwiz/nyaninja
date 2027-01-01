import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const markup = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
const appScript = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
const mobileViewportScript = await readFile(new URL("../demo/studio/mobile-viewport.js", import.meta.url), "utf8");
const creditsScript = await readFile(new URL("../demo/studio/credits.js", import.meta.url), "utf8");
const chatCssSource = await readFile(new URL("../demo/studio/chat/chat.css", import.meta.url), "utf8");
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

test("standalone pages keep the Studio palette even when packaged without the shell", async () => {
  const tokens = ["--ink-0", "--ink-1", "--ink-2", "--ink-3", "--line-1", "--line-2", "--line-3",
    "--text-1", "--text-2", "--text-3", "--text-4", "--primary", "--accent"];
  for (const file of ["connections.css", "robot/robot.css", "robot/lab/lab.css"]) {
    const { rules } = readCssRules(await readFile(new URL(`../demo/studio/${file}`, import.meta.url), "utf8"));
    const root = rules.find(rule => rule.selector === ":root" && !rule.media);
    for (const token of tokens) {
      assert.equal(root.props.get(token), decl(":root", token), `${file}: ${token}`);
    }
  }
});

test("Studio loads its deferred application script as a separate asset", () => {
  const scripts = [...markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 7, 'Sonic, workspace sync, journal progress, application, finance, Asset Library and credits scripts are loaded');
  assert.match(markup, /<script type="module" src="\.\/sonic\.js"><\/script>/);
  assert.doesNotMatch(markup, /mission-replay\.js/, 'Replay is not loaded into the visible Studio interface');
  assert.doesNotMatch(markup, /creative-studio\.js|creativeStudio|Skapa visuellt/);
  assert.doesNotMatch(markup, /studio-brand-mark|studio-brand-name/, "the top bar carries no logo or product wordmark");
  assert.doesNotMatch(markup, /class="studio-panel-title"|>Arbetsyta</, "the preview has no redundant workspace heading");
  assert.doesNotMatch(cssSource, /\.creative-studio|\.creative-open|\.creative-workspace/);
  assert.match(markup, /<script src="\.\/workspace-sync\.js" defer><\/script>/);
  assert.match(markup, /<script src="\.\/studio-journal-progress\.js" defer><\/script>/);
  assert.match(markup, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.match(markup, /<script src="\.\/finance\.js" defer><\/script>/);
  assert.match(markup, /id="financeToggle"/);
  assert.match(markup, /<script type="module" src="\.\/assets\.js"><\/script>/);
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

test("Assistant answers stream in calm batches and render safe, attributed inline visuals", () => {
  assert.match(appScript, /setTimeout\(\(\)=>\{/);
  assert.match(appScript, /\},64\);/, "provider token bursts are coalesced before Markdown is rebuilt");
  assert.match(appScript, /function safeChatImageHref\(/);
  assert.match(appScript, /img\.loading="lazy"/);
  assert.match(appScript, /img\.referrerPolicy="no-referrer"/);
  assert.match(appScript, /Math\.min\(4,heading\[1\]\.length\+1\)/, "Markdown headings keep a restrained chat hierarchy");
  assert.match(cssSource, /\.chat-inline-image/);
  assert.match(cssSource, /72ch/);
  assert.match(cssSource, /\.message-body\.markdown h2/);
});

test("chat image embeds accept only first-party or Wikimedia media hosts", () => {
  const start = appScript.indexOf("function safeChatHref(");
  const end = appScript.indexOf("function appendInlineMarkdown(", start);
  assert.ok(start >= 0 && end > start);
  const sandbox = { URL, location: { origin: "https://nyaninja.cryptchat.chat" }, projectId: "project" };
  new Script(appScript.slice(start, end) + "\nglobalThis.safeChatImageHref = safeChatImageHref;").runInNewContext(sandbox);
  assert.equal(sandbox.safeChatImageHref("https://upload.wikimedia.org/wikipedia/commons/image.jpg"), "https://upload.wikimedia.org/wikipedia/commons/image.jpg");
  assert.equal(sandbox.safeChatImageHref("https://tracker.example/pixel.png"), null);
  assert.equal(sandbox.safeChatImageHref("http://upload.wikimedia.org/image.jpg"), null);
  assert.equal(sandbox.safeChatImageHref("https://nyaninja.cryptchat.chat/v1/projects/project/asset-packs/a.png"), "https://nyaninja.cryptchat.chat/v1/projects/project/asset-packs/a.png");
  assert.match(appScript, /clearTimeout\(body\._renderTimer\)/, "the final answer cancels a pending draft render");
});

test("Studio SSE framing preserves multi-line data and ignores comments", async () => {
  const { parseSseFrame } = await import("../demo/studio/chat-stream.js");
  assert.ok(appScript.includes('await import("./chat-stream.js")'), "the browser uses the shared stream parser");
  const sandbox = { parseSseFrame };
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
  const mediaQueries = [...cssSource.matchAll(/@media[^{]+/g)].map(match => match[0]);
  assert.match(mediaQueries.at(-1), /prefers-reduced-motion:\s*reduce/, "reduced motion stays last in the cascade");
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

test("Studio navigation docks on wide screens and remains a compact drawer", () => {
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
  assert.match(html, /<summary aria-label="Visa bibliotek och inställningar">/);
  assert.match(html, /id="connectionsLink"/);
  assert.match(html, /id="importGameButton"/);
  assert.match(html, /id="memoryToggle"/);
  assert.match(html, /id="newProjectButton"/);
  assert.match(html, /function setStudioMenu/);
  assert.match(html, /menu\.hidden=!open;\s*syncRailPresentation\(\)/);
  assert.match(html, /classList\.toggle\("rail-docked",docked\)/);
  assert.match(html, /const RAIL_PREF_KEY="nyaninja\.rail\.v2"/);
  assert.match(html, /function railPreferredOpen\(\)\{try\{return localStorage\.getItem\(RAIL_PREF_KEY\)==="open";\}/);
  assert.match(html, /railDockQuery=matchMedia\("\(min-width: 1100px\)"\)/);
  assert.ok(cssDeclarations.some(rule => rule.selector === ".studio .studio-rail" && rule.props.get("position") === "absolute"), "the navigation surface uses explicit positioning");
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

test("The chat is the main surface between the menu and Studio, at a reading width", () => {
  assert.equal(decl(".operator", "left"), "var(--rail-offset)");
  assert.equal(decl(".operator", "right"), "var(--studio-offset)");
  assert.equal(decl(".operator", "--chat-gutter"), "max(var(--panel-pad), calc((100% - var(--chat-max)) / 2))");
  for (const [selector, property] of [[".chat-log", "padding"], [".prompt-meta", "padding"], [".prompt-row", "margin"], [".operator-empty", "padding"]]) {
    assert.match(decl(selector, property), /var\(--chat-gutter\)/, selector + " keeps the reading width");
  }
  assert.equal(decl(".studio.studio-open", "--studio-offset"), "var(--studio-panel-width)");
  assert.equal(decl(".scene", "inset"), "var(--studio-header-height) 0 0 auto");
  assert.equal(decl(".scene", "width"), "var(--studio-panel-width)");
  assert.equal(decl(".scene", "display"), "none", "Studio is closed until there is something to show");
  assert.equal(decl(".studio.studio-open .scene", "display"), "grid");
  assert.doesNotMatch(html, /\.room-view/);
});

test("Studio opens by itself for a game, a build or a plan, and stays closed once you close it", () => {
  assert.match(decl(":root", "--studio-panel-width"), /^clamp\(/);
  assert.equal(decl(".studio", "width"), "100%");
  assert.equal(decl(".studio", "max-width"), "100%");
  assert.equal(decl(".studio", "min-width"), "0");
  assert.equal(decl(".operator", "position"), "absolute");
  assert.equal(decl(".operator", "z-index"), "12");
  assert.match(html, /id="studioToggle" aria-expanded="false" aria-controls="gameRoom"/);
  assert.match(html, /function setStudioOpen\(open,\{auto=false\}=\{\}\)/);
  assert.match(html, /if\(auto&&open&&\(studioDismissed\|\|mobileChatQuery\.matches\)\)return/, "auto-open respects a close and never takes over a phone");
  assert.match(html, /\$\("#gameRoom"\)\.classList\.add\("building"\);studioHasNews\(\)/);
  assert.match(html, /if\(hasPlan\)studioHasQuietNews\(\)/, "a plan marks Studio but never moves the chat by itself");
  assert.match(html, /studioDismissed=false;setStudioOpen\(true\)/, "starting a game always shows it");
  assert.match(html, /\$\("#studioToggle"\)\.dataset\.attention="true"/, "on a phone, news marks the button instead");
  assert.equal(decl(".scene", "inset", "(max-width: 700px)"), "0");
  assert.match(html, /class="operator-empty">\s*<div class="identity">/, "a new chat opens on the hero");
});

test("Each assistant turn reads like a conversation: text, then quiet step groups that fold into one-line summaries", () => {
  assert.match(html, /function createTurn\(item,\{live=true\}=\{\}\)/);
  assert.match(html, /function turnEvent\(item,payload,\{replay=false,journal=false\}=\{\}\)/);
  assert.match(html, /function newTurnGroup\(turn/);
  assert.match(html, /function freezeNarration\(turn\)/);
  assert.match(html, /function groupSummary\(work\)/);
  assert.match(html, /if\(!replay\)freezeNarration\(turn\)/, "a replayed history never reorders the saved answer");
  assert.match(html, /summary\.setAttribute\("aria-live","off"\)/);
  assert.match(html, /while\(turn\.steps\.children\.length>80\)/);
  assert.match(html, /for\(const item of activity\)turnEvent\(lastAssistant,item,\{replay:true\}\)/);
  assert.doesNotMatch(html, /class="message-status"|"agent-activity"|ARBETSFÖRLOPP/);
  assert.ok(cssDeclarations.some(rule => rule.selector === ".turn-work > summary::before" && rule.props.get("background") === "#2ee56a"), "a working group shows the bot mark beside the live status");
  assert.ok(!cssDeclarations.some(rule => !rule.media && rule.selector === ".turn-work" && (rule.props.has("background") || rule.props.has("box-shadow"))), "a step group is not a boxed card");
  assert.equal(decl('.turn-work[data-signal="stale"] .turn-meta', "color"), "var(--warn)");
  assert.match(html, /id="progressPanel"/, "the plan and what was used live in Förlopp on the stage");
  assert.match(html, /id="progressLiveShot"/, "Förlopp shows the latest browser screenshot");
  assert.match(html, /id="progressCost"/, "Förlopp shows the running USD cost");
  assert.match(html, /id="progressCost"[\s\S]*id="progressLiveSection"/, "cost stays visible without an empty browser screenshot");
  assert.match(appScript, /progressLiveSection"\)\.hidden=!hasLive/, "the browser pane stays closed until a screenshot exists");
  assert.match(appScript, /toolName==="terminal_exec"&&last&&last\._toolName==="terminal_exec"/, "repeated terminal commands collapse into one activity");
  assert.match(appScript, /if\(turn\.open\.length\)return;/, "live status stays on the current work instead of reverting to thinking");
  assert.match(appScript, /function conversationTitle\(text\)/, "chat titles stay short");
  assert.match(html, /id="progressBrowserSteps"/, "Förlopp lists browser steps with URL and error code");
  assert.match(html, /id="progressSources"/, "Förlopp lists the sources that were actually read");
  assert.match(appScript, /event==="sources"/);
});

test("Browser handoff updates and restores the composer accessible label", () => {
  assert.match(appScript, /Skriv när du är klar med webbläsarsteget eller ge NyaNinja nya instruktioner/);
  assert.match(appScript, /input\.dataset\.ariaLabel=input\.getAttribute\("aria-label"\)\|\|""/);
  assert.match(appScript, /input\.setAttribute\("aria-label",input\.dataset\.ariaLabel\)/);
  assert.match(appScript, /delete input\.dataset\.ariaLabel/);
});

test("Composer adapts its prompt and accessible label when an image is attached", () => {
  assert.match(appScript, /function updateComposerContext\(hasImage\)/);
  assert.match(appScript, /Vad vill du att jag ska titta efter i bilden\?/);
  assert.match(appScript, /Beskriv vad NyaNinja ska undersöka i den bifogade bilden/);
  assert.match(appScript, /updateComposerContext\(true\)/);
  assert.match(appScript, /updateComposerContext\(false\)/);
});

test("Chat supports native image selection as well as clipboard and drag-and-drop", () => {
  assert.match(markup, /id="attachScreenshot"/);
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
  assert.match(html, /game\.launchable/);
  // Saved games launch their exact pinned artifact; the bare working copy launches by revision.
  assert.match(html, /showProjectPreview\(revision,game\.saved\?game\.artifactUrl:null\)/);
  assert.match(html, /id="recentGames" hidden/);
  assert.match(html, /function renderRecentGames/);
  assert.match(html, /id="closeProjectPreview"/);
  assert.match(html, /aria-label="Stäng förhandsvisningen"/);
  assert.match(html, /Stäng förhandsvisningen/);
  assert.doesNotMatch(html, /nyaninja\.hidden-workspace-game\.v1/);
  assert.match(html, /game&&game\.saved===true/);
  assert.match(html, /function closeProjectPreview/);
  assert.match(html, /about:blank/);
});

test("exploration on the build board stays a warning and cannot replace a ledger verdict", () => {
  const board = html.slice(html.indexOf("const buildBoard="), html.indexOf("return {status,ledger,finish,clear}"));
  assert.match(board, /phase==="exploration"/);
  assert.match(board, /verdict\.dataset\.verdict==="exploration_only"/);
  assert.match(board, /delete verdict\.dataset\.verdict/);
  assert.doesNotMatch(board.slice(board.indexOf('phase==="exploration"'), board.indexOf('phase==="game_saved"')), /mark\("test","done"\)/);
});

test("Studio turns the stage into a live build board only for game work, from streamed events", () => {
  assert.match(html, /const buildBoard=/);
  assert.match(html, /isGameEvent=p=>\/\^\(\?:web_scaffold_app\|game_\|slot_\|project_build\)\//);
  assert.match(html, /buildBoard\.status\(assistant,\{\.\.\.state,label\}\)/);
  assert.match(html, /buildBoard\.ledger\(assistant,payload\)/);
  assert.match(html, /"\/v1\/projects\/"\+encodeURIComponent\(projectId\)\+"\/asset\?path="/);
  assert.doesNotMatch(html.slice(html.indexOf('const buildBoard='), html.indexOf('return {status,ledger,finish,clear}')), /setInterval|Math\.random|progress\s*\+=/);
  assert.match(html, /resetProgress\(\);buildBoard\.clear\(\);studioDismissed=false;/, "a new chat takes the old build off Studio");
  assert.match(html, /setGameLibraryOpen\(false\);resetProgress\(\);buildBoard\.clear\(\);/, "so does opening another chat");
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
  assert.ok(appScript.includes('import("./mobile-viewport.js").then(({installMobileViewport})=>installMobileViewport())'));
  assert.match(mobileViewportScript, /let layoutHeight=Math\.max\(window\.innerHeight,document\.documentElement\.clientHeight\)/, "keyboard geometry is measured against the pre-focus layout height");
  assert.match(mobileViewportScript, /const kb=Math\.max\(0,Math\.round\(layoutHeight-vv\.height\)\)/, "keyboard detection remains correct when Safari pans the visual viewport");
  assert.ok(mobileViewportScript.includes('root.style.setProperty("--vvbottom",visibleBottom+"px")'), "composer receives the actual visible bottom");
  assert.match(cssSource, /\.toast \{[\s\S]*bottom: calc\(100% - var\(--vvbottom, 100%\) \+ 92px \+ var\(--studio-safe-bottom\)\)/, "toast stays above the composer and the visual viewport");
  assert.match(mobileViewportScript, /const activeEditable=document\.activeElement\?\.matches\?\.\("input,textarea,select,\[contenteditable=true\]"\)/, "keyboard detection also checks actual DOM focus");
  assert.match(mobileViewportScript, /const open=\(focusedEditable\|\|activeEditable\)&&kb>80/, "keyboard mode requires editable focus and a reduced viewport");
  assert.equal(decl(".chat-log", "overscroll-behavior"), "contain");
  assert.equal(decl(".mission-library-list", "overscroll-behavior"), "contain");
  assert.ok(cssMedia.has("(prefers-reduced-motion: reduce)"));
});

test("Launching a saved game opens Studio, and closing it gives a phone its chat back", () => {
  assert.match(html, /function showProjectPreview\(revision,artifactUrl=null\)\{\s*if\(!\/\^\[a-f0-9\]\{32\}\$\/\.test\(projectId\|\|""\)\)return;\s*const hasRevision=Number\.isSafeInteger\(revision\)&&revision>=1;/);
  assert.match(html, /if\(artifactUrl!==null&&!target\)return;\s*if\(!target&&!hasRevision\)return;\s*studioDismissed=false;setStudioOpen\(true\)/);
  assert.match(html, /launchIsolatedPreview/);
  assert.match(html, /url\.origin!==allowed/);
  assert.match(html, /previewProjectId=projectId/);
  assert.match(html, /\$\("#projectPreview"\)\.classList\.remove\("active","browser-live"\);syncPlayChatChrome\(\);\$\("#studioEmpty"\)\.hidden=studioHasContent\(\);showChatSurface\(\)/);
});

test("Continuing or improving a game never silently creates a new project", () => {
  const start = appScript.indexOf("function requestsNewProject(message){");
  const end = appScript.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, "the project-intent guard exists");
  const requestsNewProject = new Script(appScript.slice(start, end + 2) + "; requestsNewProject").runInNewContext();
  for (const prompt of [
    "Fortsätt",
    "Fortsätt utveckla spelet",
    "Gör spelet bättre",
    "Bygg vidare på det befintliga spelet",
    "Förbättra grafiken och banorna"
  ]) assert.equal(requestsNewProject(prompt), false, prompt);
  for (const prompt of ["Skapa ett nytt spel", "Bygg nytt projekt", "Create a new game", "Make a new project"]) {
    assert.equal(requestsNewProject(prompt), true, prompt);
  }
  assert.match(appScript, /function submitNewProjectPrompt\(message,resumed=false\)/);
  assert.match(appScript, /const title=stored;/, "the selected project remains identifiable even with an empty chat");
});
test("Game library groups versions by project and exposes a real owner-authorized delete action", () => {
  assert.match(appScript, /function deleteSavedGame\(game,button\)/);
  assert.match(appScript, /method:"DELETE"/);
  assert.match(appScript, /game-project-group/);
  assert.match(appScript, /versioner i /);
  assert.match(appScript, /game\.saved&&!compact/);
  assert.match(markup, /Spelversioner samlas under sitt projekt/);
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


test("Studio restores the confirmed open conversation after reload without starting a model run", () => {
  assert.match(html, /const requestedStartupMissionId=new URLSearchParams\(location\.search\)\.get\("mission"\)/);
  assert.match(html, /if\(!requestedProjectPending&&requestedStartupMissionId&&\/\^\[A-Za-z0-9\]/);
  assert.match(html, /function missionBoundToOtherProject\(missionId\)/);
  assert.match(html, /!missionBoundToOtherProject\(requestedStartupMissionId\)/);
  assert.match(html, /const requestedProjectPending=Boolean\(requestedStartupProjectId&&requestedStartupProjectId!==projectId\)/);
  assert.match(html, /if\(requestedStartupMissionId&&!requestedProjectPending\)setMissionLocation\(null\)/);
  assert.doesNotMatch(html, /if\(prior&&confirmed===prior&&\/\^\[A-Za-z0-9\]/, "bare URL must not restore cached selection");
  assert.match(html, /if\(!activeMissionId\)return false/, "a first visit has no active Mission to restore");
  assert.match(html, /function openRequestedStartupProject\(\)/);
  assert.match(html, /requestedStartupProjectId===projectId\|\|!projectKeyFor\(requestedStartupProjectId\)/);
  assert.match(html, /switchProject\(requestedStartupProjectId,\{missionId:requestedStartupMissionId\}\)/);
  assert.match(html, /void Promise\.resolve\(window\.nyaNinjaWorkspaceReady\)\.catch\(\(\)=>null\)\.then\(\(\)=>openRequestedStartupProject\(\)\?null:restoreChatSession\(\)\)\.then\(async\(\)=>\{renderProjectTitle\(\);await resumeFreshProjectDraft\(\);await loadMissionLibrary\(\);workspacePanel\.refresh\(\);window\.nyaNinjaRememberWorkspaceActive\?\.\(\);\}\)/);
  assert.match(html, /setMissionLocation\(missionId\)/, "an explicitly selected conversation survives a project switch");
  assert.match(html, /setMissionLocation\(null\)/, "starting a new chat removes the old conversation deep link");
  assert.match(html, /openOtherProjectChat\(id,missionId\)[\s\S]*?switchProject\(id,\{missionId\}\)/, "opening a chat in another project carries only that explicit Mission");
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

test("Mission checklist is Cursor-quiet, accessible and never counts skipped work as complete", () => {
  assert.match(html, /planTrack\.setAttribute\("role","progressbar"\)/);
  assert.match(html, /planTrack\.setAttribute\("aria-valuemax",String\(steps\.length\)\)/);
  assert.match(html, /planTrack\.setAttribute\("aria-valuenow",String\(turn\.planDone\)\)/);
  assert.match(html, /const completion=steps\.length\?Math\.round\(turn\.planDone\/steps\.length\*100\):0/);
  assert.match(html, /const skipped=steps\.filter\(item=>item\.status==="skipped"\)\.length/);
  assert.match(html, /" · "\+skipped\+" överhoppade"/);
  assert.doesNotMatch(html, /const finished=turn\.planDone\+steps\.filter\(item=>item\.status==="skipped"\)/);
  assert.equal(decl(".mission-plan-card", "border"), "1px solid var(--line-1)");
  assert.equal(decl(".mission-plan-card .turn-plan li", "border-top"), "1px solid rgba(255,255,255,.035)");
  assert.equal(decl('.mission-plan-card .turn-plan li[data-status="in_progress"] .turn-plan-title', "text-decoration"), "none");
});

test("Chat and composer use restrained workbench surfaces without losing the mobile send target", () => {
  assert.equal(decl(".prompt-row", "border-radius"), "24px");
  assert.match(decl(".prompt-row:focus-within", "box-shadow"), /var\(--accent-soft\)/);
  assert.equal(decl(".chat-message.user", "box-shadow"), "none");
  assert.equal(decl(".chat-message.assistant", "max-width"), "min(100%, 72ch)");
  assert.equal(decl(".send", "border-radius"), "50%");
  assert.match(cssSource, /\.send, \.attach-screenshot \{ width: 44px; min-width: 44px; height: 44px;/);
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

test("Desktop chat clears the slim header; phone chat is full-bleed with floating chrome", () => {
  assert.match(decl(".scene", "inset"), /^var\(--studio-header-height\)/);
  assert.equal(decl(".scene", "inset", "(max-width: 700px)"), "0", "Studio takes the full phone viewport");
  assert.equal(decl(".operator", "top"), "var(--studio-header-height)");
  assert.equal(decl(".operator", "top", "(max-width: 700px)"), "0", "phone chat starts at the viewport top");
  assert.match(decl(".operator", "padding-top", "(max-width: 700px)"), /var\(--studio-mobile-chrome-clearance\)/, "transcript clears the floating controls");
  assert.equal(decl(".studio-header", "background", "(max-width: 700px)"), "transparent");
  assert.equal(decl(".studio-brand", "display", "(max-width: 700px)"), "flex", "phones keep the project and chat identity visible");
  assert.equal(decl(".studio-brand-context", "max-width", "(max-width: 700px)"), "100%", "phone identity uses the full floating pill");
  assert.equal(decl(".studio-header", "border-bottom", "(max-width: 700px)"), "0");
  assert.match(decl(".studio-menu-toggle", "position", "(max-width: 700px)"), /fixed/);
  assert.equal(decl(".studio-header", "z-index", "(max-width: 700px)"), "50", "phone chrome stacking context stays above fullscreen Studio");
  assert.equal(decl(".studio.preview-expanded .studio-header", "transform", "(max-width: 700px)"), "none", "expanded play keeps floating chrome reachable");
  assert.match(decl(".keyboard-open .operator", "top", "(max-width: 700px)"), /var\(--vvtop/, "a Safari pan never hides the top of the chat");
});

test("Assistant HTML fences become polished, isolated design previews instead of raw code blocks", () => {
  assert.match(html, /\["html","htm","html-preview"\]/);
  assert.match(html, /function createHtmlPreview\(container,source,\{draft=false\}=\{\}\)/);
  assert.match(html, /frame\.setAttribute\("sandbox","allow-scripts"\)/, "the preview permits local scripts only, without same-origin, forms, popups or top-navigation");
  assert.match(html, /frame\.setAttribute\("referrerpolicy","no-referrer"\)/);
  assert.match(html, /default-src 'none'; script-src 'unsafe-inline' https:\/\/cdn\.tailwindcss\.com https:\/\/cdn\.jsdelivr\.net https:\/\/unpkg\.com https:\/\/cdnjs\.cloudflare\.com; img-src data: blob: https:; style-src 'unsafe-inline' https:\/\/cdn\.tailwindcss\.com https:\/\/cdn\.jsdelivr\.net https:\/\/unpkg\.com https:\/\/cdnjs\.cloudflare\.com https:\/\/fonts\.googleapis\.com; font-src data: https:\/\/fonts\.gstatic\.com; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; media-src 'none'/, "preview CSP allows a small static CDN list and still denies network connections, forms and nested frames");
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
  assert.match(stream, /JSON\.stringify\(\{message,history,images:image\?\[image\]:\[\],webSearch,stream:true,projectId,missionId,clientMessageId:clientMessageId\|\|crypto\.randomUUID\(\),\.\.\.\(ownerContinuation\?\{ownerContinuation\}:\{\}\),\.\.\.\(!attach&&!ownerContinuation&&authorizeMissionCostUsd===5\?\{authorizeMissionCostUsd:5\}:\{\}\)\}\)/,
    "the owner request carries project, Mission and unique message identity");
  assert.match(appScript, /async function inspectPreview\([\s\S]*?await streamChat\(/,
    "the explicit preview-inspection action uses the same guarded Mission-aware path");
});


test("Studio uses one midnight and moonlight design-token system", async () => {
  assert.match(cssSource, /--ink-0: #000000/);
  assert.match(cssSource, /--accent: #2ee56a/);
  assert.match(cssSource, /--chat-max: 760px/);
  assert.equal(decl(".prompt-row", "background"), "var(--ink-2)", "a quiet, stable composer surface");
  assert.equal(decl(".prompt-row", "backdrop-filter"), undefined, "composer does not require expensive backdrop effects");
  assert.equal(decl(".send", "background"), "var(--primary)", "the one quiet primary control");
  assert.match(cssSource, /#commandForm\[data-mode="idle"\]\[data-empty="true"\] \.send \{ background: var\(--ink-3\)/, "quiet until there is something to send");
  assert.match(cssSource, /\.starters \{ width: min\(100%, var\(--chat-max\)\); display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/, "start actions use a deliberate responsive grid");
  assert.match(markup, /Vad bygger vi idag\?/);
  assert.doesNotMatch(markup, /home-contours/);
  assert.doesNotMatch(cssSource, /\.studio-brand-context,\.studio-crumb-chat \{ display:none; \}/);
  assert.match(markup, /Bygg, undersök och förbättra – och se vad som faktiskt blev klart\./);
  // A desktop tool, not a page: breadcrumb, grouped history and one deliberate tools disclosure.
  assert.match(markup, /<span class="studio-crumb-chat" id="headerChatTitle"><\/span>/);
  assert.match(appScript, /Boolean\(chat&&project\)&&chat===project/, "only identical project and chat names collapse into one breadcrumb");
  assert.doesNotMatch(appScript, /chat\.startsWith\(project\)|project\.startsWith\(chat\)/, "prefix matches must not hide a distinct title");
  assert.equal(decl(".prompt-meta", "display"), "none");
  assert.match(html, /function chatGroup\(iso\)/);
  assert.match(markup, /<div class="rail-foot" role="toolbar" aria-label="Projektverktyg">/);
  assert.match(markup, /class="rail-tools"/);
  assert.match(markup, /<summary aria-label="Visa bibliotek och inställningar">/);
  assert.equal((markup.match(/class="rail-action-label"/g) || []).length, 2, "Mina spel and Enheter are the named rail destinations; other tools live in one group");
  assert.match(markup, /class="rail-action rail-library-action" id="workspaceSyncToggle"/, "the device list stays visible in the rail foot");
  assert.doesNotMatch(markup, /rail-tools-item" id="workspaceSyncToggle"/, "the device list is not buried in the project-tools group");
  assert.match(markup, /Samma arbetsyta öppnas på varje enhet efter inloggningen/);
  assert.doesNotMatch(markup, /workspacePairStart|workspaceRecover|Återställningsnyckel|kopplingskod/i);
  assert.match(appScript, /nyaNinjaRememberWorkspaceActive/, "Studio records the open project so a newly paired device can continue it");
  assert.match(cssSource, /\.workspace-sync-card \.rail-action\[hidden\][\s\S]*?display: none/, "a hidden recovery acknowledgement is not forced visible by the panel button style");
  assert.match(markup, /id="workspaceDeviceList"/, "paired devices can be disconnected from the same sync panel");
  assert.match(appScript, /followSharedWorkspace/, "an idle paired device follows the shared conversation");
  const workspaceSync = await readFile(new URL("../demo/studio/workspace-sync.js", import.meta.url), "utf8");
  assert.match(workspaceSync, /location\.replace/, "opening the shared conversation replaces a leftover mission link");
  assert.match(workspaceSync, /publish its previous local project or mission/, "a device still opening the shared conversation does not overwrite it");
  assert.match(workspaceSync, /requestedProject !== projectId/, "an unresolved project link does not publish the previous local project");
  assert.match(appScript, /MISSION_RUN_ALREADY_ACTIVE/, "a second send follows the run that is already active");
  assert.match(markup, /class="rail-action rail-tools-item" id="assetLibraryToggle"/, "Asset Library belongs inside the existing project-tools group");
  assert.match(cssSource, /\.studio \.studio-rail \{[\s\S]*?position: absolute;[\s\S]*?border-radius: 10px/);
  assert.match(appScript, /menu\.hidden=!open;\s*syncRailPresentation\(\)/);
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
  assert.match(markup, /sandbox="allow-scripts allow-modals allow-downloads"/);
  assert.match(markup, /allow="autoplay; fullscreen; gamepad; clipboard-read; clipboard-write" allowfullscreen/);
  assert.ok(cssSource.includes(".project-preview iframe { display: block; width: 100%; height: 100%; min-height: 0; border: 0; background: var(--ink-0); pointer-events: auto; touch-action: auto; }"));
  assert.match(appScript, /function setPreviewExpanded\(expanded\)/);
  assert.match(appScript, /expandProjectPreview/);
  assert.match(appScript, /setPreviewExpanded\(false\);\$\("#projectPreview"\)\.classList\.remove\("active","browser-live"\)/);
});

test("The project stage can take over the full viewport and keeps its own return controls", () => {
  assert.equal(decl(":root", "--studio-panel-width"), "clamp(440px, 52vw, 960px)");
  assert.ok(cssSource.includes(".studio.preview-expanded .scene { z-index: 35; inset: 0; width: auto; border: 0;"));
  assert.match(cssSource, /\.studio\.preview-expanded\.play-chat-open \.scene \{ left: min\(420px, 38vw\); \}/);
  assert.match(html, /id="playChatToggle"/);
  assert.match(html, /id="expandProjectPreview" aria-pressed="false"/);
  assert.match(html, /id="closeProjectPreview"/);
  assert.match(cssSource, /\.studio\.preview-expanded \.project-preview \.preview-chrome \{[\s\S]*?safe-area-inset-top/);
  assert.match(cssSource, /\.studio\.preview-expanded \.preview-inspect[\s\S]*?safe-area-inset-bottom/);
  assert.match(cssSource, /\.preview-chrome \{/);
  assert.match(cssSource, /\.preview-exit-full,\s*\n\.preview-exit-short,\s*\n\.preview-expand-label,\s*\n\.play-chat-label \{ display: none; \}/);
});


test("Usage details are removed from the global header and live with project tools", () => {
  assert.match(creditsScript, /document\.querySelector\("#studioRail \.rail-foot"\)/);
  assert.match(creditsScript, /aria-label="Visa saldo"/);
  assert.match(creditsScript, /credits-label">xAI-saldo/);
  assert.match(creditsScript, /availableUsd/);
  assert.match(markup, /rel="manifest" href="\/app.webmanifest" crossorigin="use-credentials"/);
  assert.match(html, /id="workspacePanel"/);
  assert.match(html, />Filer</);
  assert.match(html, />Diff</);
  assert.match(html, />Terminal</);
  assert.match(html, />Förhandsvisning</);
  assert.match(markup, /aria-label="Visa arbetsyta"/);
  assert.match(markup, /aria-label="Stäng arbetsytan"/);
  assert.doesNotMatch(markup, /aria-label="Visa förhandsvisning"/);
  assert.match(appScript, /function renderDiff\(/);
  assert.match(appScript, /workspacePanel\.restoreFromActivity\(activity\)/);
  assert.match(appScript, /restoreChatTerminal\(lastAssistant,activity\)/);
  assert.match(appScript, /restoreChatTerminal\(lastAssistant,activity\);\n    const verdict=/);
  assert.match(appScript, /Körde ett kommando/);
  assert.match(markup, /id="workspaceFileSearch"/);
  assert.equal(decl(".workspace-file-view", "align-content"), "start");
  assert.equal(decl(".project-preview.active", "display"), "grid");
  assert.match(cssSource, /\.studio\.preview-expanded \.project-preview\.active \{ display: block;/);
  assert.match(markup, /id="workspaceFileCopy"/);
  assert.match(appScript, /workspacePanel\.focusSearch\(\)/);
  assert.match(appScript, /e\.key\.toLowerCase\(\)==="b"/);
  assert.match(appScript, /if\(search\)search\.hidden=true/);
  assert.match(appScript, /className=row\.startsWith\("\+ "\)\?"diff-add"/);
  assert.equal(decl(".workspace-panel", "padding-top"), "48px", "workspace tabs sit below the stage close control");
  assert.equal(decl(".workspace-diff .diff-add", "color"), "#4fd6a0");
  assert.match(creditsScript, /header\.insertBefore\(stop,document\.getElementById\("headerOperatorState"\)\|\|null\)/);
  assert.doesNotMatch(markup, /id="creditsChip"/);
});

test("Browser handoff is a calm owner action with a concise destination and same-Mission return", () => {
  assert.match(appScript, /Din tur i webbläsaren/);
  assert.match(appScript, /Logga in eller slutför steget i webbläsaren/);
  assert.match(appScript, /new URL\(payload\.pageUrl\|\|liveUrl\.href\)\.hostname/);
  assert.match(appScript, /function normalizeBrowserLiveViewUrl\(raw\)/, "handoff normalizes Live View without dropping signed wss/jwt query params");
  assert.match(appScript, /target\.pathname="\/ui\/view"/, "handoff opens the clean, full-page interactive Live View instead of DevTools panels");
  assert.match(appScript, /function showBrowserLiveView\(liveUrl,pageUrl\)/);
  assert.match(appScript, /origin!=="https:\/\/live\.browser\.run"/);
  assert.match(appScript, /ownerStillHoldsBrowser\(signal\)/);
  assert.match(appScript, /className="button-primary handoff-takeover"/);
  assert.match(appScript, /releaseHandoff\("Klar"\)/);
  assert.match(appScript, /Avbryt uppdraget/);
  assert.match(cssSource, /\.browser-handoff \{[\s\S]*?border-radius: var\(--radius-lg\)/);
  assert.match(cssSource, /\.browser-handoff \.handoff-actions \{ align-items: center/);
});

test("Live View opens a tab only after the owner clicks the handoff control", () => {
  const showLiveView = appScript.match(/function showBrowserLiveView\(liveUrl,pageUrl\)\{[\s\S]*?\n\}/);
  assert.ok(showLiveView, "takeover still mounts Live View through showBrowserLiveView");
  assert.doesNotMatch(showLiveView[0], /window\.open/, "mounting Live View must not open a tab");
  assert.match(appScript, /take\.addEventListener\("click",\(\)=>\{showBrowserLiveView\(liveUrl,payload\.pageUrl\);\}\)/);
  assert.match(appScript, /open\.className="secondary handoff-open"/);
  assert.match(appScript, /open\.addEventListener\("click",\(\)=>window\.open\(liveUrl\.href,"_blank","noopener,noreferrer"\)\)/);
  assert.equal([...appScript.matchAll(/window\.open\(/g)].length, 1, "Studio opens a browser tab only from the explicit handoff control");
  assert.match(cssSource, /\.browser-handoff \.handoff-actions \{[^}]*flex-wrap:\s*wrap/, "handoff actions stay reachable instead of overflowing the chat column");
});

test("Studio chat and live stream keep a calm reading rhythm without nested crowding", () => {
  assert.equal(decl(".chat-log.active", "gap"), "clamp(12px, 1.8vh, 18px)", "conversation turns keep a compact chat rhythm");
  assert.match(decl(".chat-log", "padding"), /^clamp\(20px, 3.2vh, 32px\)/, "the transcript has breathing room without losing usable height");
  assert.equal(decl(".chat-message.user", "max-width"), "min(78%, 640px)", "user bubbles stay compact and readable");
  assert.equal(decl(".chat-message.assistant", "max-width"), "min(100%, 72ch)", "assistant answers keep a single readable column");
  assert.equal(decl(".chat-message", "line-height"), "1.55", "long answers stay compact without looking cramped");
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
  assert.match(appScript, /requestAnimationFrame\(\(\)=>\{[\s\S]*?if\(log\._pinned!==false\)\{log\.scrollTop=log\.scrollHeight/,
    "manual scroll position is still respected");
  assert.match(appScript, /Webbläsaren är tillbaka hos NyaNinja\./,
    "a released handoff card states that the browser returned to NyaNinja");
});


test("The active assistant stream has a restrained visual rail instead of another status card", () => {
  assert.match(cssSource, /\.chat-message\.assistant:has\(\.turn-work\[data-state="working"\]\)::before/);
  assert.match(cssSource, /\.chat-message\.assistant:has\(\.message-body\.is-draft\)::before/);
  assert.match(cssSource, /background: linear-gradient\(180deg, var\(--accent\), var\(--accent-line\) 72%, transparent\)/);
});


test("Chat activity styling inherits the Studio design tokens", () => {
  assert.ok(markup.includes('href="./chat/chat.css"'), "the chat skin is loaded by the Studio shell");
  for (const token of ["--ink-2", "--ink-3", "--accent-soft", "--accent-line", "--text-2", "--text-3", "--line-1", "--line-2"]) {
    assert.ok(chatCssSource.includes("var(" + token + ")"), "chat styling should inherit " + token);
  }
  assert.doesNotMatch(chatCssSource, /rgba\((?:217,\s*139,\s*82|26,\s*30,\s*39|20,\s*24,\s*32|16,\s*20,\s*27)/,
    "chat components must not reintroduce the retired hard-coded palette");
  assert.match(chatCssSource, /@media \(prefers-reduced-motion: reduce\)/);
});


test("Studio conversation styling lives in one stylesheet, with context on the composer", () => {
  assert.doesNotMatch(markup, /experience\.css/, "the old override layer is gone");
  assert.match(cssSource, /--chat-max: 760px/);
  assert.match(cssSource, /--studio-panel-width: clamp\(440px, 52vw, 960px\)/);
  assert.equal(decl(".chat-message.assistant", "padding-left"), "0");
  assert.equal(decl(".chat-message .speaker", "display"), "none", "repeated role labels do not clutter the conversation");
  assert.match(cssSource, /\.send, \.attach-screenshot \{ width: 44px; min-width: 44px; height: 44px;/);
  assert.match(cssSource, /scroll-padding-bottom: 36px/);
  assert.match(cssSource, /var\(--accent-line\)/);
  assert.match(cssSource, /\.starters \{ width: min\(100%, var\(--chat-max\)\); display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(cssSource, /\.studio \.ninja-emblem \{ width: 56px; opacity: 1; \}/);
  assert.match(cssSource, /@media \(max-width: 360px\)[\s\S]*?\.starters \{ grid-template-columns: 1fr; \}/);
  assert.match(markup, /id="composerContext"/);
  assert.match(markup, /id="contextProject"/);
  assert.match(markup, /id="composerHint"/);
  assert.match(markup, /Enter skickar · Shift\+Enter ny rad/);
  assert.match(appScript, /function syncComposerContext\(/);
  assert.match(cssSource, /\.composer-hint \{/);
});

test("Long-form answers, code, tables and links keep one editorial finish", () => {
  for (const contract of [
    [".message-body.markdown a:hover", "text-decoration-color: currentColor"],
    [".message-body.markdown pre", "border-radius: 12px"],
    [".message-body.markdown pre code", "line-height: 1.7"],
    [".message-body.markdown .markdown-table", "overflow-x: auto"],
    [".message-body.markdown th", "background: rgba(255,255,255,.035)"],
    [".message-body.markdown blockquote", "border-left: 2px solid var(--accent-line)"],
    [".code-copy:focus-visible", "opacity: 1"],
    ["#commandInput::placeholder", "opacity: 1"],
  ]) {
    assert.ok(cssSource.includes(contract[0]), "missing editorial selector " + contract[0]);
    assert.ok(cssSource.includes(contract[1]), "missing editorial treatment " + contract[1]);
  }
});

test("The conversation adapts to its available workspace width, including beside an open Studio", () => {
  assert.match(cssSource, /container-name:\s*conversation/);
  assert.match(cssSource, /container-type:\s*inline-size/);
  assert.match(cssSource, /@container conversation \(max-width: 680px\)/);
  assert.match(cssSource, /@container conversation \(max-width: 460px\)/);
  assert.match(cssSource, /@container conversation \(min-width: 900px\)/);
  assert.match(cssSource, /\.chat-message\.user \{ max-width: 92%; \}/);
  assert.match(cssSource, /\.starters \{ grid-template-columns: 1fr; gap: 6px; \}/);
});

test("The chat composer supports accessible native image selection on phones", () => {
  assert.match(markup, /id="attachScreenshot"[^>]*aria-label="Bifoga bild eller skärmbild"/);
  assert.match(markup, /id="chatImageInput" hidden type="file" accept="image\/png,image\/jpeg,image\/webp"/);
  assert.match(appScript, /\$\("#attachScreenshot"\)\.addEventListener\("click",\(\)=>\$\("#chatImageInput"\)\.click\(\)\)/);
  assert.match(appScript, /\$\("#chatImageInput"\)\.addEventListener\("change",event=>/);
  assert.match(appScript, /void prepareChatAttachment\(file,file\.name,/);
  assert.match(appScript, /const current=\(\)=>generation===attachmentGeneration&&project===projectId&&mission===activeMissionId/);
  assert.match(appScript, /const image=await compressScreenshot\(file\);if\(!current\(\)\)return;setAttachment\(image,name\)/);
  assert.match(appScript, /function clearAttachment\(\)\{attachmentGeneration\+\+/);
  assert.match(appScript, /if\(attach\)attach\.disabled=busy/);
  assert.match(appScript, /function clearAttachment\(\)[\s\S]*?picker\.value=""/);
  assert.match(cssSource, /\.attach-screenshot:disabled/);
  assert.match(cssSource, /:where\(button, a, input, textarea, summary, \[tabindex\]\):focus-visible/);
});

 test("wide navigation reserves chat space without trapping keyboard focus",()=>{
  assert.match(cssSource,/\.studio\.rail-docked \{ --rail-offset: var\(--rail-width\); \}/);
  assert.match(appScript,/hidden=!open\|\|docked/);
  assert.match(appScript,/!railDockQuery\.matches\?\$\("#studioRail"\)/);
 });
