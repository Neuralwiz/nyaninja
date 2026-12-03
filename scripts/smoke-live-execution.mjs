import { randomBytes } from "node:crypto";

const origin = "https://nyaninja.cryptchat.chat";
const projectId = randomBytes(16).toString("hex");
const projectKey = randomBytes(32).toString("hex");
const missionId = "live-e2e-" + projectId.slice(0, 12);
const smokePath = "src/nyaninja-live-e2e-" + projectId.slice(0, 12) + ".txt";

async function runChat(message, turnId) {
  const response = await fetch(origin + "/api/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "text/event-stream",
      "origin": origin,
      "x-nyaninja-project-key": projectKey
    },
    body: JSON.stringify({
      message,
      history: [],
      images: [],
      webSearch: false,
      stream: true,
      projectId,
      missionId: turnId
    }),
    signal: AbortSignal.timeout(240_000)
  });
  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => "");
    throw new Error("LIVE_CHAT_HTTP_" + response.status + ":" + body.slice(0, 300));
  }

  const summary = {
    done: false,
    error: null,
    text: "",
    statuses: [],
    terminalCompleted: 0,
    terminalOutputs: [],
    workspaceSynced: [],
    browserCompleted: false,
    screenshots: 0,
    screenshotBytes: 0
  };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = frame => {
    const lines = frame.split("\n");
    const eventName = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
    const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!eventName || !data) return;
    let payload;
    try { payload = JSON.parse(data); } catch { return; }
    if (eventName === "error") summary.error = payload;
    if (eventName === "delta") summary.text += String(payload.text ?? payload.delta ?? "");
    if (eventName === "status") {
      summary.statuses.push(payload);
      if (payload.phase === "terminal_completed" && payload.tone === "success") summary.terminalCompleted++;
      if (payload.phase === "workspace_synced") summary.workspaceSynced.push(payload);
      if (payload.phase === "browser_completed" && payload.tone === "success") summary.browserCompleted = true;
    }
    if (eventName === "terminal_output") summary.terminalOutputs.push(payload);
    if (eventName === "screenshot") {
      summary.screenshots++;
      summary.screenshotBytes += Math.floor(String(payload.data ?? "").length * 3 / 4);
    }
    if (eventName === "done") summary.done = true;
  };

  while (!summary.done) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      consume(frame);
      if (summary.done) break;
    }
  }
  try { await reader.cancel(); } catch {}
  if (summary.error) throw new Error("LIVE_CHAT_STREAM_ERROR:" + JSON.stringify({
    error: summary.error,
    statuses: summary.statuses.map(item => ({ phase: item.phase, tone: item.tone, label: item.label }))
  }).slice(0, 1200));
  if (!summary.done) throw new Error("LIVE_CHAT_STREAM_ENDED_WITHOUT_DONE");
  return summary;
}

const firstMessage = [
  "This is an authorized one-time production integration test. You MUST use the real tools, not simulate them.",
  "First call terminal_exec with this exact command: mkdir -p src && printf 'NYANINJA_LIVE_E2E_OK' > " + smokePath + " && printf 'NYANINJA_LIVE_E2E_OK\\n' && node --version && python3 --version && pwd",
  "Wait for that tool result and confirm it was synchronized into the durable project workspace.",
  "Then, in a separate sequential tool call, use terminal_exec with: rm -f " + smokePath,
  "Wait for the result and confirm the durable workspace reports that file as deleted.",
  "Then call browser_execute to navigate the persistent Browser Run browser to https://example.com, inspect document.title and the visible heading, capture a PNG using Page.captureScreenshot, and return a browser_screenshot object with mediaType image/png and the base64 data.",
  "Inspect the returned screenshot image visually before answering. Do not claim any step passed unless the tool result proves it. Keep the final answer short."
].join("\n");

let primary = null;
let cleanup = null;
try {
  primary = await runChat(firstMessage, missionId);
  if (primary.terminalCompleted < 2) throw new Error("LIVE_E2E_TERMINAL_CALLS_MISSING");
  if (primary.terminalOutputs.length < 2 ||
      !primary.terminalOutputs[0].stdout?.includes("NYANINJA_LIVE_E2E_OK") ||
      !primary.terminalOutputs[0].stdout?.includes("/workspace")) {
    throw new Error("LIVE_E2E_TERMINAL_OUTPUT_NOT_CONFIRMED");
  }
  if (primary.workspaceSynced.length < 2) throw new Error("LIVE_E2E_WORKSPACE_SYNC_MISSING");
  if (!primary.workspaceSynced.some(item => /1 sparade/.test(item.label ?? ""))) {
    throw new Error("LIVE_E2E_WORKSPACE_WRITE_NOT_CONFIRMED");
  }
  if (!primary.workspaceSynced.some(item => /1 borttagna/.test(item.label ?? ""))) {
    throw new Error("LIVE_E2E_WORKSPACE_DELETE_NOT_CONFIRMED");
  }
  if (!primary.browserCompleted || primary.screenshots < 1 || primary.screenshotBytes < 1000) {
    throw new Error("LIVE_E2E_BROWSER_SCREENSHOT_NOT_CONFIRMED");
  }
} catch (error) {
  try {
    cleanup = await runChat(
      "Use terminal_exec to remove the temporary smoke file if it exists: rm -f " + smokePath +
      ". Confirm the tool result and do not perform any other action.",
      "live-e2e-cleanup-" + projectId.slice(0, 12)
    );
  } catch {}
  throw error;
}

console.log(JSON.stringify({
  status: "passed",
  service: "nyaninja-repair-control",
  projectScopedExecution: true,
  terminalCalls: primary.terminalCompleted,
  terminalOutputs: primary.terminalOutputs.length,
  workspaceSyncs: primary.workspaceSynced.length,
  browserCompleted: primary.browserCompleted,
  screenshotsForwardedToVisionAndChat: primary.screenshots,
  screenshotBytes: primary.screenshotBytes,
  cleanupAttempted: Boolean(cleanup)
}));
