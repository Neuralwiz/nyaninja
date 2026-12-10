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
  ".svg": "image/svg+xml"
};

async function readRequest(request) {
  let body = "";
  for await (const chunk of request) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  if (url.pathname.endsWith("/live/stop") && request.method === "POST") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, status: "stopped" }));
    return;
  }
  if (url.pathname === "/api/chat" && request.method === "POST") {
    const payload = await readRequest(request);
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
      "x-nyaninja-live-epoch": "smoke-epoch"
    });
    const slow = payload.message === "slow";
    response.write("event: message\ndata: " + JSON.stringify({ seq: 1, delta: slow ? "Arbetar…" : "Svar från testagent." }) + "\n\n");
    if (slow) {
      const timer = setTimeout(() => {
        if (!response.destroyed) {
          response.write("event: done\ndata: {\"done\":true}\n\n");
          response.end();
        }
      }, 1200);
      response.on("close", () => clearTimeout(timer));
    } else {
      response.write("event: done\ndata: {\"done\":true}\n\n");
      response.end();
    }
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
  page.on("requestfailed", request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  await mkdir(OUTPUT, { recursive: true });

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.NyaNinjaChat) && document.querySelector("#chatLog")?.classList.contains("active"));
    const metrics = await page.evaluate(() => {
      const rect = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      return {
        width: innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        header: rect("#studioHeader"),
        operator: rect("#operator"),
        log: rect("#chatLog"),
        composer: rect("#commandForm"),
        send: rect(".send"),
        stylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith("/studio.css")),
        chatStylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith("/chat/chat.css")),
        logDisplay: getComputedStyle(document.querySelector("#chatLog")).display,
        hasSeparateScene: Boolean(document.querySelector(".scene, #gameRoom, #studioToggle")),
        hasInactiveCreditsControl: Boolean(document.querySelector("#creditsStop, #creditsChip"))
      };
    });
    assert.equal(metrics.stylesheetLoaded, true, viewport.name + ": primary stylesheet missing");
    assert.equal(metrics.chatStylesheetLoaded, true, viewport.name + ": chat stylesheet missing");
    assert.equal(metrics.logDisplay, "flex", viewport.name + ": conversation is not visible");
    assert.equal(metrics.hasSeparateScene, false, viewport.name + ": separate Studio surface returned");
    assert.equal(metrics.hasInactiveCreditsControl, false, viewport.name + ": disconnected credits control returned");
    assert.ok(metrics.documentWidth <= viewport.width, viewport.name + ": horizontal document overflow");
    assert.ok(metrics.bodyWidth <= viewport.width, viewport.name + ": horizontal body overflow");
    assert.ok(metrics.operator && metrics.operator.width <= viewport.width, viewport.name + ": chat exceeds viewport");
    assert.ok(metrics.composer && metrics.composer.width <= viewport.width, viewport.name + ": composer exceeds viewport");
    assert.ok(metrics.send && metrics.send.width >= 42, viewport.name + ": send/stop target is too small");
    await page.screenshot({ path: resolve(OUTPUT, viewport.name + ".png"), fullPage: false });
    report.viewports.push({ ...viewport, ...metrics });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.locator("#commandInput").fill("hello");
  await page.locator("#commandForm").evaluate(form => form.requestSubmit());
  await page.locator(".message-assistant[data-state='done']").waitFor({ state: "visible" });
  assert.match(await page.locator(".message-assistant").last().innerText(), /Svar från testagent/);
  assert.equal(await page.locator("#commandForm").getAttribute("data-mode"), "idle");
  report.interactions.chatResponse = "passed";

  await page.locator("#commandInput").fill("slow");
  await page.locator("#commandForm").evaluate(form => form.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#commandForm")?.dataset.mode === "running");
  await page.locator("#commandForm button[type='submit']").click();
  await page.locator(".message-assistant[data-state='interrupted']").waitFor({ state: "visible" });
  assert.equal(await page.locator("#commandForm").getAttribute("data-mode"), "idle");
  assert.match(await page.locator(".message-assistant").last().innerText(), /stoppades|avbröts/i);
  report.interactions.stopUsesComposerAction = "passed";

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
