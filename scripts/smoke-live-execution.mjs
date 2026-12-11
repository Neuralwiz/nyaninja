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
    buildStarted: false,
    dependencyInstallMode: null,
    dependencyInstallStatus: null,
    buildStatus: null,
    workspaceIntegrityStatus: null,
    artifactCaptureStatus: null,
    artifactPreviewStatus: null,
    artifactPreviewReason: null,
    artifactPreviewFiles: [],
    projectBuildCompleted: null,
    browserStatus: null,
    toolIssues: [],
    browserEvidenceEvent: null,
    artifactDigest: null,
    screenshots: 0,
    screenshotBytes: 0,
    donePayload: null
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
      if (payload.phase === "build_started") summary.buildStarted = true;
      if (payload.phase === "build_plan_ready") summary.dependencyInstallMode = payload.dependencyInstallMode ?? null;
      if (payload.phase === "build_stage_completed" && payload.stage === "install") summary.dependencyInstallStatus = payload.stageStatus ?? null;
      if (payload.phase === "build_completed") {
        summary.buildStatus = payload.buildStatus ?? null;
        summary.workspaceIntegrityStatus = payload.workspaceIntegrityStatus ?? null;
      }
      if (payload.phase === "artifact_capture_completed") {
        summary.artifactCaptureStatus = payload.artifactStatus ?? null;
        summary.artifactDigest = payload.artifactDigest ?? summary.artifactDigest;
      }
      if (payload.phase === "artifact_preview_completed") {
        summary.artifactPreviewStatus = payload.artifactPreviewStatus ?? null;
        summary.artifactPreviewReason = payload.artifactPreviewReason ?? null;
        summary.artifactPreviewFiles = payload.filePaths ?? [];
      }
      if (payload.phase === "project_build_completed") summary.projectBuildCompleted = payload;
      if (payload.phase === "browser_completed") {
        summary.browserStatus = payload.browserStatus ?? null;
        summary.browserEvidenceEvent = payload;
        summary.artifactDigest = payload.artifactDigest ?? summary.artifactDigest;
        if (payload.browserStatus === "inspected" && payload.tone === "success") summary.browserCompleted = true;
      }
      if (payload.phase === "tool_issue") summary.toolIssues.push(payload);
    }
    if (eventName === "terminal_output") summary.terminalOutputs.push(payload);
    if (eventName === "screenshot") {
      summary.screenshots++;
      summary.screenshotBytes += Math.floor(String(payload.data ?? "").length * 3 / 4);
    }
    if (eventName === "done") { summary.done = true; summary.donePayload = payload; }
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
  "Use terminal_exec exactly once to create a tiny static Canvas project with the command below. It must create package.json with packageManager npm@11.6.2, scripts.build = node scripts/build.mjs and scripts.test = node scripts/test.mjs; create src/index.html with title NyaNinja Artifact E2E, heading Artifact Browser Run OK, an Increment button, a visible Clicks: 0 output, a 320x180 canvas with id arena and script src=/app.js; create src/app.js that increments the output when the button is clicked and draws a dark background with one orange square on the canvas; create scripts/build.mjs that copies src/index.html and src/app.js into dist/; create scripts/test.mjs that asserts dist/index.html and dist/app.js exist and contain the expected heading/canvas/draw code.",
  "Exact shell command:",
  "mkdir -p src scripts && cat > package.json <<'NYA_PACKAGE'\n{\"name\":\"nyaninja-live-artifact-e2e\",\"version\":\"1.0.0\",\"private\":true,\"packageManager\":\"npm@11.6.2\",\"dependencies\":{\"kleur\":\"4.1.5\"},\"scripts\":{\"build\":\"node scripts/build.mjs\",\"test\":\"node scripts/test.mjs\"}}\nNYA_PACKAGE\ncat > src/index.html <<'NYA_HTML'\n<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>NyaNinja Artifact E2E</title></head><body style=\"margin:0;background:#111827;color:#fff;font:16px sans-serif\"><main style=\"padding:24px\"><h1>Artifact Browser Run OK</h1><button id=\"increment\" type=\"button\">Increment</button><output id=\"count\" aria-live=\"polite\">Clicks: 0</output><canvas id=\"arena\" width=\"320\" height=\"180\"></canvas><script src=\"/app.js\"></script></main></body></html>\nNYA_HTML\ncat > src/app.js <<'NYA_APP'\nconst button = document.getElementById('increment');\nconst count = document.getElementById('count');\nlet clicks = 0;\nbutton.addEventListener('click', () => { clicks += 1; count.textContent = 'Clicks: ' + clicks; });\nconst canvas = document.getElementById('arena');\nconst context = canvas.getContext('2d');\ncontext.fillStyle = '#111827'; context.fillRect(0, 0, canvas.width, canvas.height);\ncontext.fillStyle = '#f97316'; context.fillRect(132, 62, 56, 56);\nNYA_APP\ncat > scripts/build.mjs <<'NYA_BUILD'\nimport { mkdirSync, copyFileSync } from 'node:fs';\nimport { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nrequire.resolve('kleur');\nconsole.log('NYANINJA_DEPENDENCY_INSTALL_OK');\nmkdirSync('dist', { recursive: true });\ncopyFileSync('src/index.html', 'dist/index.html');\ncopyFileSync('src/app.js', 'dist/app.js');\nNYA_BUILD\ncat > scripts/test.mjs <<'NYA_TEST'\nimport assert from 'node:assert/strict';\nimport { readFileSync, existsSync } from 'node:fs';\nassert.ok(existsSync('dist/index.html'));\nassert.ok(existsSync('dist/app.js'));\nassert.match(readFileSync('dist/index.html', 'utf8'), /Artifact Browser Run OK/);\nassert.match(readFileSync('dist/index.html', 'utf8'), /button id=\"increment\"/);\nassert.match(readFileSync('dist/app.js', 'utf8'), /addEventListener\\('click'/);\nassert.match(readFileSync('dist/app.js', 'utf8'), /fillRect/);\nconsole.log('NYANINJA_LIVE_ARTIFACT_BUILD_OK');\nNYA_TEST\nprintf 'NYANINJA_LIVE_ARTIFACT_SOURCE_READY\\n' && pwd && node --version && npm --version",
  "Wait for terminal_exec to finish and confirm the source files synchronized into the durable project workspace.",
  "Then call project_build with includeTests=true. Wait for its result. It must run build and test, capture the dist/ files into the content-addressed artifact store, open the exact signed dist/index.html in Browser Run automatically, and return browserEvidence plus a screenshot. Do not call browser_snapshot or browser_act; project_build already performs that Browser Run.",
  "Inspect the returned screenshot and DOM/runtime diagnostics. Confirm the title, heading and canvas are visible. Do not claim gameplay is verified; this test proves only build, artifact capture and rendered browser inspection.",
  "Keep the final answer short and report the exact artifact digest and Browser Run status."
].join("\n");

const webAgentMessage = [
  "Continue the same authorized live E2E mission. This turn tests the real terminal_job → preview.internal → Browser Run interaction loop.",
  "1. Call terminal_job action=start with name=live-e2e-preview, command=python3 -m http.server 8765 --bind 0.0.0.0 --directory dist, port=8765, waitSeconds=10. Confirm job.state=running and preview.reachable=true.",
  "2. Call browser_act with action navigate to http://preview.internal/. Then call browser_snapshot and inspect the actual page. It must show the title NyaNinja Artifact E2E, the button Increment and output Clicks: 0.",
  "3. Use the exact ref for the Increment button from that latest browser_snapshot and call browser_act click with expect.textIncludes="Clicks: 1". Then take another browser_snapshot. It must visibly show Clicks: 1. Do not infer this from source code.",
  "4. Call terminal_job action=stop with the exact jobId returned in step 1. Confirm the job is stopped.",
  "Do not use project_build in this turn. Do not claim success if any tool output is failed, no_effect, unreachable or missing. Finish only after the server is stopped."
].join("\n");

const cleanupMessage = [
  "This is cleanup for the authorized one-time production integration test.",
  "First call terminal_job action=list. If a job named live-e2e-preview is still running, call terminal_job action=stop with its exact jobId.",
  "Then use terminal_exec with exactly: rm -rf src scripts dist node_modules package.json package-lock.json",
  "Wait for the result and confirm the durable workspace reports the temporary files as deleted. Do not perform any other action."
].join("\n");

function describeChat(summary) {
  const done = summary.donePayload ?? {};
  return {
    doneStatus: done.status ?? null,
    doneErrorCode: done.errorCode ?? done.error ?? done.reason ?? null,
    projectOutcome: done.projectOutcome?.status ?? null,
    persistence: done.persistence ?? null,
    runId: done.runId ?? null,
    receiptCount: Array.isArray(done.receipts) ? done.receipts.length : null,
    receiptTools: Array.isArray(done.receipts) ? done.receipts.map(item => [item?.name, item?.status].filter(Boolean).join(":")).slice(0, 20) : null,
    statuses: summary.statuses.slice(-30).map(item => [item.phase, item.tone, String(item.label ?? "").slice(0, 120)].join(" | ")),
    toolIssues: summary.toolIssues.slice(0, 5),
    terminalCompleted: summary.terminalCompleted,
    terminalOutputs: summary.terminalOutputs.slice(0, 3).map(item => ({ exitCode: item.exitCode ?? null, stdoutTail: String(item.stdout ?? "").slice(-400), stderrTail: String(item.stderr ?? "").slice(-400) })),
    answerTail: String(typeof done.answer === "string" && done.answer ? done.answer : summary.text).slice(-1500)
  };
}

let primary = null;
let cleanup = null;
let webAgent = null;
let sandboxProbe = null;
let candidateSandboxProbe = null;
try {
  primary = await runChat(firstMessage, missionId);
  const sandboxResponse = await fetch(origin + "/v1/projects/" + projectId + "/repair-sandbox/probe", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "x-nyaninja-project-key": projectKey
    },
    body: "{}",
    signal: AbortSignal.timeout(90_000)
  });
  sandboxProbe = await sandboxResponse.json().catch(() => null);
  if (!sandboxResponse.ok || sandboxProbe?.ok !== true ||
      sandboxProbe?.sandbox?.status !== "verified") {
    throw new Error("LIVE_E2E_REPAIR_SANDBOX_BOUNDARY_NOT_VERIFIED:" +
      JSON.stringify(sandboxProbe).slice(0, 1200));
  }
  const candidateSandboxResponse = await fetch(origin + "/v1/projects/" + projectId + "/repair-sandbox/candidate-probe", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "x-nyaninja-project-key": projectKey
    },
    body: "{}",
    signal: AbortSignal.timeout(90_000)
  });
  candidateSandboxProbe = await candidateSandboxResponse.json().catch(() => null);
  if (!candidateSandboxResponse.ok || candidateSandboxProbe?.ok !== true ||
      candidateSandboxProbe?.sandbox?.status !== "verified" ||
      candidateSandboxProbe?.sandbox?.candidateExecution !== true) {
    throw new Error("LIVE_E2E_REPAIR_SANDBOX_CANDIDATE_EXECUTION_NOT_VERIFIED:" +
      JSON.stringify(candidateSandboxProbe).slice(0, 1200));
  }
  if (primary.terminalCompleted < 1) throw new Error("LIVE_E2E_TERMINAL_CALL_MISSING");
  if (primary.terminalOutputs.length < 1 ||
      !primary.terminalOutputs[0].stdout?.includes("NYANINJA_LIVE_ARTIFACT_SOURCE_READY") ||
      !primary.terminalOutputs[0].stdout?.includes("/workspace")) {
    throw new Error("LIVE_E2E_SOURCE_OUTPUT_NOT_CONFIRMED");
  }
  if (!primary.workspaceSynced.some(item => /[1-9][0-9]* sparade/.test(item.label ?? ""))) {
    throw new Error("LIVE_E2E_WORKSPACE_WRITE_NOT_CONFIRMED");
  }
  if (primary.dependencyInstallMode !== 'manifest_only' || primary.dependencyInstallStatus !== 'passed') {
    throw new Error('LIVE_E2E_DEPENDENCY_INSTALL_NOT_CONFIRMED:' + JSON.stringify({ mode: primary.dependencyInstallMode, status: primary.dependencyInstallStatus }));
  }
  if (!primary.buildStarted || primary.buildStatus !== "commands_passed" ||
      primary.workspaceIntegrityStatus !== "verified") {
    throw new Error("LIVE_E2E_STRUCTURED_BUILD_NOT_CONFIRMED");
  }
  if (primary.artifactCaptureStatus !== "captured" || !/^[a-f0-9]{64}$/.test(primary.artifactDigest ?? "")) {
    throw new Error("LIVE_E2E_ARTIFACT_CAPTURE_NOT_CONFIRMED");
  }
  if (primary.artifactPreviewStatus !== "available") throw new Error("LIVE_E2E_SIGNED_ARTIFACT_PREVIEW_NOT_CONFIRMED:" + JSON.stringify({ reason: primary.artifactPreviewReason, files: primary.artifactPreviewFiles, toolIssues: primary.toolIssues }));
  if (!primary.projectBuildCompleted) throw new Error("LIVE_E2E_PROJECT_BUILD_RETURN_NOT_CONFIRMED:" + JSON.stringify({ toolIssues: primary.toolIssues }));
  if (!primary.browserCompleted || primary.browserStatus !== "inspected" ||
      primary.screenshots < 1 || primary.screenshotBytes < 1000) {
    const diagnostic = {
      buildStatus: primary.buildStatus,
      workspaceIntegrityStatus: primary.workspaceIntegrityStatus,
      artifactCaptureStatus: primary.artifactCaptureStatus,
      artifactPreviewStatus: primary.artifactPreviewStatus,
      artifactPreviewReason: primary.artifactPreviewReason,
      artifactPreviewFiles: primary.artifactPreviewFiles,
      projectBuildCompleted: primary.projectBuildCompleted,
      artifactDigest: primary.artifactDigest,
      browserStatus: primary.browserStatus,
      browserCompleted: primary.browserCompleted,
      screenshots: primary.screenshots,
      screenshotBytes: primary.screenshotBytes,
      browserEvidenceEvent: primary.browserEvidenceEvent,
      toolIssues: primary.toolIssues,
      recentBuildStatuses: primary.statuses.filter(item =>
        ['build_started', 'build_plan_ready', 'build_stage_started', 'build_stage_completed', 'build_completed', 'artifact_capture_started', 'artifact_capture_completed', 'browser_started', 'browser_completed'].includes(item.phase)
      ),
      finalText: primary.text.slice(-1800)
    };
    console.error('LIVE_E2E_BROWSER_DIAGNOSTIC ' + JSON.stringify(diagnostic));
    throw new Error("LIVE_E2E_COMPILED_ARTIFACT_BROWSER_RUN_NOT_CONFIRMED:" + JSON.stringify(diagnostic));
  }
  webAgent = await runChat(webAgentMessage, missionId);
  const webAgentReceipts = Array.isArray(webAgent.donePayload?.receipts) ? webAgent.donePayload.receipts : [];
  const terminalJobReceipts = webAgentReceipts.filter(item => item?.name === "terminal_job");
  const browserActReceipts = webAgentReceipts.filter(item => item?.name === "browser_act");
  const browserSnapshotReceipts = webAgentReceipts.filter(item => item?.name === "browser_snapshot");
  const previewStarted = terminalJobReceipts.some(item => item?.output?.status === "ok" &&
    item.output.job?.state === "running" && item.output.preview?.reachable === true);
  const previewStopped = terminalJobReceipts.some(item => item?.output?.status === "ok" &&
    item.output.job?.state === "stopped");
  const navigated = browserActReceipts.some(item => item?.output?.status === "ok" &&
    String(item.output.url ?? "").includes("preview.internal"));
  const clicked = browserActReceipts.some(item => item?.output?.status === "ok" &&
    item.output.action?.type === "click");
  const observedClick = browserSnapshotReceipts.length >= 2 &&
    browserActReceipts.some(item => item?.output?.status === "ok" &&
      item.output.action?.type === "click" &&
      item.output.action?.expect?.textIncludes === "Clicks: 1");
  if (!previewStarted || !navigated || !clicked || !observedClick || !previewStopped) {
    throw new Error("LIVE_E2E_WEBAGENT_INTERACTION_LOOP_NOT_CONFIRMED:" + JSON.stringify({
      previewStarted, navigated, clicked, observedClick, previewStopped,
      receipts: webAgentReceipts.filter(item => ["terminal_job","browser_act","browser_snapshot"].includes(item?.name))
        .map(item => ({ name:item.name,status:item.status,output:item.output }))
    }).slice(0, 4000));
  }
  cleanup = await runChat(cleanupMessage, "live-e2e-cleanup-" + projectId.slice(0, 12));
  if (cleanup.terminalCompleted < 1 ||
      !cleanup.workspaceSynced.some(item => /[1-9][0-9]* borttagna/.test(item.label ?? ""))) {
    throw new Error("LIVE_E2E_TEMPORARY_WORKSPACE_CLEANUP_NOT_CONFIRMED");
  }
} catch (error) {
  // Explain the failure from what the live chat actually reported. Bounded and
  // free of screenshot data; the server never sends secrets in these events.
  if (primary) console.error("LIVE_E2E_CHAT_DIAGNOSTIC " + JSON.stringify(describeChat(primary)));
  try {
    cleanup = await runChat(cleanupMessage, "live-e2e-fallback-cleanup-" + projectId.slice(0, 12));
  } catch {}
  throw error;
}

console.log(JSON.stringify({
  status: "passed",
  service: "nyaninja-repair-control",
  projectScopedExecution: true,
  terminalCalls: primary.terminalCompleted,
  webAgentTerminalJobs: Array.isArray(webAgent?.donePayload?.receipts) ? webAgent.donePayload.receipts.filter(item => item?.name === "terminal_job").length : 0,
  webAgentBrowserActions: Array.isArray(webAgent?.donePayload?.receipts) ? webAgent.donePayload.receipts.filter(item => item?.name === "browser_act").length : 0,
  webAgentSnapshots: Array.isArray(webAgent?.donePayload?.receipts) ? webAgent.donePayload.receipts.filter(item => item?.name === "browser_snapshot").length : 0,
  previewServerStartedAndStopped: Boolean(webAgent),
  workspaceSyncs: primary.workspaceSynced.length,
  buildStarted: primary.buildStarted,
  dependencyInstallMode: primary.dependencyInstallMode,
  dependencyInstallStatus: primary.dependencyInstallStatus,
  buildStatus: primary.buildStatus,
  workspaceIntegrityStatus: primary.workspaceIntegrityStatus,
  artifactCaptureStatus: primary.artifactCaptureStatus,
  artifactDigest: primary.artifactDigest,
  browserStatus: primary.browserStatus,
  browserCompleted: primary.browserCompleted,
  screenshotsForwardedToChat: primary.screenshots,
  screenshotBytes: primary.screenshotBytes,
  cleanupConfirmed: Boolean(cleanup),
  repairSandboxStatus: sandboxProbe?.sandbox?.status ?? "not_run",
  repairSandboxBoundaryProbe: sandboxProbe?.sandbox?.boundaryProbe ?? null,
  repairSandboxCandidateStatus: candidateSandboxProbe?.sandbox?.status ?? "not_run",
  repairSandboxCandidateExecution: candidateSandboxProbe?.sandbox?.candidateExecution ?? false,
  repairSandboxCandidateArtifactDigest: candidateSandboxProbe?.sandbox?.artifactDigest ?? null
}));
