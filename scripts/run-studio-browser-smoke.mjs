import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, dirname, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STUDIO = resolve(ROOT, "demo/studio");
const OUTPUT = resolve(ROOT, "artifacts/studio-layout");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

async function readJson(request) {
  let body = "";
  for await (const chunk of request) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}
function sse(response, event, payload) {
  response.write("event: " + event + "\n");
  response.write("data: " + JSON.stringify(payload) + "\n\n");
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  if (url.pathname === "/api/chat" && request.method === "POST") {
    const payload = await readJson(request);
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
      "x-nyaninja-live-epoch": "studio-smoke-epoch"
    });
    sse(response, "session", { seq: 1, missionId: payload.missionId || "smoke-mission" });
    sse(response, "status", { seq: 2, phase: "model_started" });
    sse(response, "delta", { seq: 3, text: "Jag har byggt en testförhandsvisning." });
    sse(response, "done", {
      seq: 4,
      status: "completed",
      answer: "Jag har byggt en testförhandsvisning.",
      hasPreview: true,
      workspaceRevision: 1,
      suggestions: ["Förbättra spelets känsla"]
    });
    response.end();
    return;
  }
  if (/^\/v1\/projects\/[^/]+\/preview$/.test(url.pathname)) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;width:100%;height:100%;background:#111;color:#fff;font:16px system-ui;display:grid;place-items:center}main{text-align:center}</style></head><body><main><h1>Testspel</h1><p>Inline preview smoke</p></main><script>parent.postMessage({type:"nyaninja.preview.ready",artifact:false,hasCanvas:true},"*")</script></body></html>`);
    return;
  }
  if (url.pathname === "/api/credits") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, available: 100, used: 0 }));
    return;
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { response.writeHead(400).end(); return; }
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = resolve(STUDIO, relative);
  if (target !== STUDIO && !target.startsWith(STUDIO + sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(target);
    response.writeHead(200, {
      "content-type": mime[extname(target)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "cache-control": "no-store" }).end("Not found");
  }
});

await new Promise((resolveListen, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolveListen);
});
const baseUrl = "http://127.0.0.1:" + server.address().port + "/";
let browser = null;
const pageErrors = [];
const failedRequests = [];
const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "laptop", width: 1024, height: 768 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "phone", width: 390, height: 844 },
  { name: "phone-compact", width: 320, height: 568 }
];
const report = {
  schema: "nyaninja/chat-only-smoke/v2",
  status: "passed",
  viewports: [],
  interactions: {}
};

try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("requestfailed", request => {
    const error = request.failure()?.errorText;
    // Closing a page intentionally aborts outstanding chat/library requests; this is not a failed asset load.
    if (error && error !== "net::ERR_ABORTED") failedRequests.push({ url: request.url(), error });
  });
  await mkdir(OUTPUT, { recursive: true });

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: "load" });
    await page.waitForFunction(() => {
      const operator = document.querySelector("#operator");
      const scriptLoaded = [...document.scripts].some(script => script.src.endsWith("/studio.js"));
      return Boolean(operator) && scriptLoaded;
    });
    const metrics = await page.evaluate(() => {
      const rect = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      return {
        width: innerWidth,
        height: innerHeight,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        header: rect("#studioHeader"),
        operator: rect("#operator"),
        log: rect("#chatLog"),
        composer: rect("#commandForm"),
        send: rect(".send"),
        sceneDisplay: getComputedStyle(document.querySelector("#gameRoom")).display,
        studioToggleDisplay: getComputedStyle(document.querySelector("#studioToggle")).display,
        studioOpen: document.querySelector("#studio").classList.contains("studio-open"),
        stylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith("/studio.css")),
        chatStylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith("/chat/chat.css"))
      };
    });
    assert.equal(metrics.stylesheetLoaded, true, viewport.name + ": primary stylesheet missing");
    assert.equal(metrics.chatStylesheetLoaded, true, viewport.name + ": chat stylesheet missing");
    assert.equal(metrics.sceneDisplay, "none", viewport.name + ": separate Studio panel is visible");
    assert.equal(metrics.studioToggleDisplay, "none", viewport.name + ": separate Studio toggle is visible");
    assert.equal(metrics.studioOpen, false, viewport.name + ": Studio panel state should stay closed");
    assert.ok(metrics.header && metrics.header.y <= 1, viewport.name + ": fixed header is vertically offset");
    assert.ok(metrics.operator && metrics.operator.bottom <= viewport.height + 1, viewport.name + ": chat extends below the viewport");
    assert.ok(metrics.composer && metrics.composer.bottom <= viewport.height + 1, viewport.name + ": composer is clipped by the viewport");
    assert.ok(metrics.documentWidth <= viewport.width, viewport.name + ": document horizontal overflow");
    assert.ok(metrics.bodyWidth <= viewport.width, viewport.name + ": body horizontal overflow");
    assert.ok(metrics.operator && metrics.operator.width <= viewport.width, viewport.name + ": chat exceeds viewport");
    assert.ok(metrics.composer && metrics.composer.width <= viewport.width, viewport.name + ": composer exceeds viewport");
    assert.ok(metrics.send && metrics.send.height >= (viewport.width <= 700 ? 44 : 38) &&
      metrics.send.width >= (viewport.width <= 700 ? 44 : 38), viewport.name + ": composer target is too small");
    await page.screenshot({ path: resolve(OUTPUT, viewport.name + ".png"), fullPage: false });
    report.viewports.push({ ...viewport, ...metrics });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: "load" });
  await page.locator("#studioMenuToggle").click();
  assert.equal(await page.locator("#studioRail").evaluate(node => node.hidden), false, "chat drawer did not open");
  await page.waitForFunction(() => {
    const node = document.querySelector("#studioRail");
    return node && node.getBoundingClientRect().left >= 0;
  });
  const drawer = await page.locator("#studioRail").evaluate(node => {
    const box = node.getBoundingClientRect();
    return { left: box.left, right: box.right, height: box.height };
  });
  assert.ok(drawer.left >= 0 && drawer.right <= 390 && drawer.height > 600, "chat drawer does not fit the screen");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#studioRail").evaluate(node => node.hidden), true, "Escape did not close the chat drawer");
  report.interactions.chatDrawer = "passed";

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: "load" });
  await page.locator("#commandInput").fill("Build a small test game");
  await page.locator("#commandForm").evaluate(form => form.requestSubmit());
  await page.locator(".chat-message.assistant .project-preview.active").waitFor({ state: "visible", timeout: 10000 });
  const preview = await page.locator(".chat-message.assistant .project-preview").evaluate(node => {
    const box = node.getBoundingClientRect();
    return {
      parentIsAssistant: node.parentElement.classList.contains("assistant"),
      width: box.width,
      height: box.height,
      sceneDisplay: getComputedStyle(document.querySelector("#gameRoom")).display,
      iframeLoaded: Boolean(node.querySelector("iframe")?.src)
    };
  });
  assert.equal(preview.parentIsAssistant, true, "build preview was not attached to its assistant turn");
  assert.equal(preview.sceneDisplay, "none", "preview depends on a visible Studio panel");
  assert.ok(preview.width >= 300 && preview.height >= 240 && preview.iframeLoaded, "inline preview is not usable");
  report.interactions.inlinePreview = "passed";

  await page.locator("#expandProjectPreview").click();
  await page.waitForFunction(() => document.querySelector("#projectPreview").classList.contains("preview-expanded"));
  await page.waitForFunction(() => document.querySelector("#studioHeader").hidden === true);
  const expanded = await page.evaluate(() => {
    const node = document.querySelector("#projectPreview");
    const box = node.getBoundingClientRect();
    return {
      top: box.top, left: box.left, right: box.right, bottom: box.bottom,
      headerDisplay: getComputedStyle(document.querySelector("#studioHeader")).display,
      stateDisplay: getComputedStyle(document.querySelector("#previewState")).display
    };
  });
  assert.ok(expanded.top <= 1 && expanded.left <= 1 && expanded.right >= 389 && expanded.bottom >= 843, "expanded inline preview does not fill the phone viewport");
  assert.equal(expanded.headerDisplay, "none", "header remains visible over expanded preview");
  assert.equal(expanded.stateDisplay, "none", "preview status overlaps the game");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#projectPreview").evaluate(node => node.classList.contains("preview-expanded")), false, "Escape did not close expanded preview");
  report.interactions.inlinePreviewExpansion = "passed";

  assert.deepEqual(pageErrors, [], "uncaught browser errors");
  assert.deepEqual(failedRequests, [], "failed browser asset requests");
  report.pageErrors = pageErrors;
  report.failedRequests = failedRequests;
  await writeFile(resolve(OUTPUT, "studio-layout-proof.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
} finally {
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
