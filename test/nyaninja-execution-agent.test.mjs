import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('NyaNinja execution agent binds one project identity to Browser Run and Linux container', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /class NyaNinjaExecutionAgent extends Agent/);
  assert.match(source, /browserRun\(this\.env\.BROWSER, \{ keepAliveMs: BROWSER_KEEP_ALIVE_MS \}\)/);
  assert.match(source, /browserTool\(/);
  assert.match(source, /this\.lifecycle\.use\(this\.browser\)/);
  assert.match(source, /enableInternet: true/);
  assert.match(source, /container\.exec\(/);
  assert.match(source, /this\.browser\.liveView\(\{ mode: "tab" \}\)/);
  assert.doesNotMatch(source, /this\.env\.[A-Z0-9_]+\s*\}\s*\)/);
});

test('binary project assets are hydrated separately from the text workspace snapshot', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /async importWorkspace\(container, snapshot, binaryAssets = \[\]\)/);
  assert.match(source, /BINARY_ASSET_SYNC_PATHS_KEY/);
  assert.match(source, /binaryAssets: validatedBinaryAssets/);
  assert.match(source, /excluded_binary_paths = set\(data.get\('excludePaths', \[\]\)\)/);
  assert.match(source, /binaryImported: validatedBinaryAssets.length/);
  assert.match(source, /decodeCanonicalBase64\(asset.contentBase64, MAX_BINARY_ASSET_IMPORT_BYTES\)/);
  assert.match(source, /def binary_target\(value\):/);
  assert.equal((source.match(/import \{ Buffer \} from "node:buffer";/g) ?? []).length, 1);
});

test('Cloudflare Worker declares Browser Run, Worker Loader and project-scoped container bindings', async () => {
  const config = JSON.parse(await read('../wrangler.jsonc'));
  assert.equal(config.browser.binding, 'BROWSER');
  assert.ok(config.r2_buckets.some(item => item.binding === 'GAME_ASSETS' && item.bucket_name === 'nyaninja-game-assets'));
  assert.ok(config.worker_loaders.some(item => item.binding === 'LOADER'));
  assert.ok(config.containers.some(item => item.class_name === 'NyaNinjaExecutionAgent' && item.scheduling_policy === 'durable_object'));
  assert.ok(config.durable_objects.bindings.some(item => item.name === 'NYANINJA_EXECUTION' && item.class_name === 'NyaNinjaExecutionAgent'));
  assert.ok(config.migrations.some(item => item.tag === 'v2' && item.new_sqlite_classes.includes('NyaNinjaExecutionAgent')));
});

test('chat wires Linux, browser and user-only handoff tools without exposing Live View URLs to the model', async () => {
  const source = await read('../src/runner/worker-api.mjs');
  assert.match(source, /name: 'terminal_exec'/);
  assert.match(source, /name: 'browser_execute'/);
  assert.match(source, /name: 'browser_handoff'/);
  assert.match(source, /type: 'browser\.handoff'/);
  assert.match(source, /return \{ handoffRequired: true, pageUrl: target\.pageUrl, title: target\.title, reason \}/);
  assert.doesNotMatch(source, /return \{[^}]*url: target\.url/);
});

test('CI installs runtime dependencies before validating the Cloudflare Worker bundle', async () => {
  const workflow = await read('../.github/workflows/ci.yml');
  assert.match(workflow, /npm install --no-audit --no-fund/);
});


test('primary chat stream renders a browser handoff instead of silently dropping it', async () => {
  const html = await read('../demo/studio/index.html');
  const submitHandler = html.slice(html.indexOf('$("#commandForm").addEventListener("submit"'));
  const firstStream = submitHandler.slice(0, submitHandler.indexOf('}catch(error)'));
  assert.match(firstStream, /onHandoff:payload=>renderBrowserHandoff\(assistant,payload\)/);
  assert.match(html, /liveUrl\.origin!=="https:\/\/live\.browser\.run"/);
});


test('Linux workspace snapshots are restored after the container stops and refreshed after commands', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /TERMINAL_SNAPSHOT_KEY/);
  assert.match(source, /containerSnapshot: \{ id: snapshotId \}/);
  assert.match(source, /snapshotContainer\(\{ name: "nyaninja-workspace" \}\)/);
  assert.match(source, /workspacePersistence = "durable"/);
  assert.match(source, /workspacePersistence = "snapshot_failed"/);
});


test('terminal and project workspace share a content-addressed sync bridge', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const coordinator = await read('../src/runner/repair-coordinator.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(agent, /importWorkspace\(container, snapshot, binaryAssets = \[\]\)/);
  assert.match(agent, /collectWorkspace\(container, excludedBinaryPaths = \[\]\)/);
  assert.match(agent, /WORKSPACE_SYNC_PATHS_KEY/);
  assert.match(agent, /WORKSPACE_SNAPSHOT_HASH_OR_SIZE_INVALID/);
  assert.match(coordinator, /getWorkspaceExecutionSnapshot\(\)/);
  assert.match(api, /projectCoordinator\.getWorkspaceExecutionSnapshot\(\)/);
  assert.match(api, /projectCoordinator\.writeWorkspaceFile\(/);
  assert.match(api, /projectCoordinator\.deleteWorkspaceFile\(/);
});

test('powerful execution sessions are scoped by a client-held project capability', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const html = await read('../demo/studio/index.html');
  assert.match(api, /x-nyaninja-project-key/);
  assert.match(api, /executionNamespaceId/);
  assert.match(api, /requestedProjectId && typeof executionKey === 'string'/);
  assert.match(html, /nyaninja\.project-key\.v1:/);
  assert.match(html, /x-nyaninja-project-key":projectAccessKey/);
});

test('terminal execution uses serializable RPC payloads and syncs files before reporting success', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /execute: async \(input\)/);
  assert.match(api, /executeTerminal\(input, snapshot, binaryAssets\)/);
  assert.doesNotMatch(api, /executionAgent\.executeTerminal\([^)]*signal/);
  assert.doesNotMatch(api, /executionAgent\.executeBrowser\([^)]*signal/);
  assert.match(api, /workspace\.sync_completed/);
});

test('Linux computer image includes the runtimes and development utilities NyaNinja advertises', async () => {
  const dockerfile = await read('../container/Dockerfile');
  assert.match(dockerfile, /node:22/);
  for (const binary of ['python3', 'git', 'curl', 'jq', 'ripgrep', 'build-essential']) {
    assert.ok(dockerfile.includes(binary), 'missing ' + binary);
  }
});


test('browser screenshots are routed to Grok vision and rendered in the chat stream', async () => {
 const api=await read('../src/runner/worker-api.mjs');
 const ui=await read('../demo/studio/index.html');
 const loop=await read('../src/core/agent-loop.mjs');
 assert.match(api,/toModelOutput: \(\{ output \}\) =>/);
 assert.match(api,/type: 'input_image'/);
 assert.match(api,/send\('screenshot'/);
 assert.match(loop,/tool\.toModelOutput/);
 assert.match(loop,/tool\.toReceiptOutput/);
 assert.match(ui,/onScreenshot:payload=>renderAgentScreenshot/);
 assert.match(ui,/function renderAgentScreenshot/);
});


test('browser agent exposes the full Cloudflare CDP reference and screenshot return contract to Grok', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  const registry = await read('../src/core/tool-registry.mjs');
  assert.match(agent, /async getBrowserToolDescription\(\)/);
  assert.match(agent, /timeoutMs: 120_000/);
  assert.match(api, /description: await executionAgent\.getBrowserToolDescription\(\)/);
  assert.match(registry, /description:tool\.description\.slice\(0,24000\)/);
  assert.match(agent, /browser_screenshot/);
});


test('main CI waits for the deployed production Worker health endpoint after bundle validation', async () => {
  const workflow = await read('../.github/workflows/ci.yml');
  const smoke = await read('../scripts/smoke-production-worker.mjs');
  assert.match(workflow, /Smoke test the deployed production Worker/);
  assert.match(workflow, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(smoke, /https:\/\/nyaninja\.cryptchat\.chat\/health/);
  assert.match(smoke, /body\?\.service === "nyaninja-repair-control"/);
  assert.match(smoke, /body\?\.version\?\.timestamp/);
  assert.match(smoke, /deployedAt >= expectedCommitTime/);
  assert.match(smoke, /attempt <= 90/);
  assert.match(smoke, /attempt < 90/);
  assert.match(smoke, /body\.version\.tag === expectedCommit/);
  assert.match(smoke, /"log", "-1", "--format=%H", "HEAD"/);
  assert.match(smoke, /"container"/);
  assert.match(smoke, /"log", "-1", "--format=%ct", "HEAD", "--"/);
  assert.match(smoke, /const deployablePaths = \[/);
  assert.match(smoke, /"wrangler.jsonc", "package.json", "package-lock.json"/);
  assert.match(smoke, /"src", "demo\/studio", "container"/);
  assert.match(workflow, /Smoke test the deployed production Worker/);
});


test('health endpoint exposes non-secret Cloudflare version metadata for exact deployment smoke checks', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const config = await read('../wrangler.jsonc');
  assert.match(config, /"version_metadata": \{\s*"binding": "CF_VERSION_METADATA"/);
  assert.match(api, /CF_VERSION_METADATA: env\.CF_VERSION_METADATA/);
  assert.match(api, /timestamp: version\.timestamp/);
  assert.match(api, /id: version\.id/);
});


test('Linux workspace import/export uses the same expanded safe path policy as the durable project store', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  const store = await read('../src/core/durable-object-project-workspace-store.mjs');
  const policy = await read('../src/policy/project-workspace-paths.mjs');
  assert.match(agent, /PROJECT_WORKSPACE_ROOTS/);
  assert.match(agent, /isProjectWorkspacePath\(value\)/);
  assert.match(api, /isProjectWorkspacePath\(path\)/);
  assert.match(api, /filter\(isProjectWorkspacePath\)/);
  assert.match(store, /\.\.\.PROJECT_WORKSPACE_ROOTS/);
  assert.match(policy, /"scripts"/);
  assert.match(policy, /"components"/);
  assert.match(policy, /"scenes"/);
  assert.match(policy, /"vite.config.ts"/);
  assert.match(policy, /part.startsWith\('\.'\)/);
});


test('terminal execution is exposed only when the durable project workspace is available', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /if \(executionAgent && projectCoordinator\) \{\s*registry\.register\(\{\s*name: 'terminal_exec'/);
  assert.match(api, /PROJECT_WORKSPACE_SNAPSHOT_UNAVAILABLE/);
  assert.match(api, /workspace\.snapshot_started/);
  assert.match(api, /workspace\.snapshot_ready/);
  assert.match(api, /workspace\.sync_started/);
  assert.match(api, /workspaceSyncComplete: sync\.complete/);
  assert.match(api, /event\.workspaceSyncComplete && event\.workspacePersistence === 'durable'/);
});


test('one-time live smoke exercises the real chat, Linux build, artifact capture and Browser Run path', async () => {
  const workflow = await read('../.github/workflows/ci.yml');
  const smoke = await read('../scripts/smoke-live-execution.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(workflow, /contains\(github\.event\.head_commit\.message, '\[live-e2e\]'\)/);
  assert.match(smoke, /x-nyaninja-project-key/);
  assert.match(smoke, /terminal_exec/);
  assert.match(smoke, /project_build/);
  assert.match(smoke, /artifactCaptureStatus/);
  assert.match(smoke, /browserStatus/);
  assert.match(smoke, /workspaceSynced/);
  assert.match(smoke, /screenshotsForwardedToChat/);
  assert.match(api, /build\.browser_completed/);
});


test('terminal export rejects paths blocked by the shared write policy before syncing them into the durable project', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(agent, /const rejectedPaths = \[\]/);
  assert.match(agent, /if \(!safeWorkspacePath\(file\.path\)\)/);
  assert.match(agent, /result\.rejectedPaths = rejectedPaths/);
  assert.match(agent, /workspaceRejectedPaths,/);
  assert.match(api, /rejectedPaths\.map\(path => \(\{ path, reason: 'WRITE_POLICY_DENIED' \}\)\)/);
  assert.match(api, /exportComplete: result\.workspaceExportComplete === true && rejectedPaths\.length === 0/);
});


test('terminal stdout and stderr are returned to the owner as safe live chat output', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const ui = await read('../demo/studio/index.html');
  assert.match(api, /type: 'execution\.terminal_output'/);
  assert.match(api, /send\('terminal_output'/);
  assert.match(api, /stdout: String\(event\.stdout/);
  assert.match(ui, /event==="terminal_output"/);
  assert.match(ui, /function renderTerminalOutput/);
  assert.match(ui, /onTerminalOutput:payload=>renderTerminalOutput/);
});


test('production deploy-tag smoke receives full git history to identify the latest deployable commit', async () => {
  const workflow = await read('../.github/workflows/ci.yml');
  const smoke = await read('../scripts/smoke-production-worker.mjs');
  assert.match(workflow, /uses: actions\/checkout@v4\s+with:\s+fetch-depth: 0/);
  assert.match(smoke, /DEPLOYABLE_COMMIT_NOT_FOUND_IN_CHECKOUT_HISTORY/);
});


test('terminal export failure cannot throw on an out-of-scope collector variable after command execution', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /let workspaceFiles = \[\], workspaceExportComplete = false, workspaceExportError = null, workspaceRejectedPaths = \[\]/);
  assert.match(source, /workspaceRejectedPaths = Array\.isArray\(collected\.rejectedPaths\) \? collected\.rejectedPaths : \[\]/);
  assert.match(source, /workspaceRejectedPaths,\s*workspaceExportComplete/);
  assert.doesNotMatch(source, /workspaceRejectedPaths:\s*collected\.rejectedPaths/);
});


test('chat agent has a larger bounded action horizon and outcome-driven tool recovery guidance', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /maxSteps:\s*quickArcade \? 36 : 60,[\s\S]*maxToolCalls:\s*quickArcade \? 56 : 120,[\s\S]*maxCallsPerStep:\s*6/);
  assert.match(api, /maxRunMs:\s*quickArcade \? 300_000 : 600_000/);
  assert.match(api, /toolTimeoutMs:\s*quickArcade \? 180_000 : 360_000/);
  assert.match(api, /modelTimeoutMs:\s*quickArcade \? 120_000 : 180_000/);
  assert.match(api, /observe → decide → act → inspect → adapt/);
  assert.match(api, /Do not blindly repeat the same failed action/);
  assert.match(api, /Stop for owner approval at external, irreversible, financial, account-security or production-publication boundaries/);
  assert.match(api, /A tool call succeeding is not itself proof that the user outcome succeeded/);
});


test('SovereignChess Browser Agent tools launch, watch, inspect and stop a guest-only Railway match', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const sovereign = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(api, /name: 'sovereign_chess_start_match'/);
  assert.match(api, /name: 'sovereign_chess_match_status'/);
  assert.match(api, /name: 'sovereign_chess_stop_match'/);
  assert.match(api, /mission: 'browser_agent_pvp'/);
  assert.match(api, /practice_only: true/);
  assert.match(api, /rated: false/);
  assert.match(api, /\/api\/pvp\/lab\/launch/);
  assert.match(api, /browser\.handoff/);
  assert.match(api, /getBrowserLiveView\(\)/);
  assert.match(api, /login_required/);
  assert.match(api, /sovereignchess-production\.up\.railway\.app/);
  assert.doesNotMatch(api, /SOVEREIGN_USER|SOVEREIGN_PASS|PlaybotLab1/);
  assert.match(sovereign, /this\.browser\.liveView\(\{ mode: "tab" \}\)/);
});


test('Cloudflare Browser CDP page commands always target the active tab session', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(agent, /Page\.navigate.*sessionId: 'active'/);
  assert.match(agent, /Runtime\.evaluate.*sessionId: 'active'/);
  assert.match(agent, /Page\.captureScreenshot.*sessionId: 'active'/);
  assert.match(api, /Runtime\.evaluate[\s\S]{0,180}sessionId: "active"/);
  assert.match(api, /Page\.navigate[\s\S]{0,180}sessionId: "active"/);
});


test('SovereignChess Browser Run helpers use the active CDP session and valid job identifiers', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(api, /Runtime\.evaluate[\s\S]{0,180}sessionId: "active"/);
  assert.match(api, /Page\.navigate[\s\S]{0,180}sessionId: "active"/);
  assert.match(api, /jobId\.length !== 16/);
  assert.match(agent, /async arrow function: async \(\) =>/);
  assert.match(agent, /Page\.captureScreenshot[\s\S]{0,140}sessionId: 'active'/);
});


test('Sovereign Browser Agent registration leaves worker-api module structurally complete', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /name: 'sovereign_chess_start_match'/);
  assert.match(api, /name: 'sovereign_chess_match_status'/);
  assert.match(api, /name: 'sovereign_chess_stop_match'/);
  assert.match(api, /export function publicRepairControlEnvironment/);
  assert.doesNotMatch(api.slice(api.indexOf('export function publicRepairControlEnvironment')), /SOVEREIGN_JOB_ID_INVALID/);
});


test('SovereignChess tools are authorized only with the persistent execution session and claims require match receipts', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /'game.match.create'/);
  assert.match(api, /'game.match.read'/);
  assert.match(api, /'game.match.stop'/);
  assert.match(api, /capabilities: \["game.match.create","browser.interact"\]/);
  assert.match(api, /capabilities: \["game.match.read","browser.inspect"\]/);
  assert.match(api, /capabilities: \["game.match.stop","browser.interact"\]/);
  assert.match(api, /When the user explicitly asks to start or watch a SovereignChess test match/);
  assert.match(api, /sovereignMatchEvidence/);
  assert.match(api, /UNVERIFIED_SOVEREIGN_MATCH_CLAIM/);
  assert.match(api, /receipt\.output\?\.status === 'started'/);
});


test('Sovereign match status and stop tools return owner-safe job projections', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(api, /const safeJob = jobResponse\.ok/);
  assert.match(api, /const safeEvents = Array\.isArray\(events\.events\)/);
  assert.match(api, /job\.job_id, mission: job\.mission, status: job\.status/);
  assert.doesNotMatch(api, /return \{ jobHttp: jobResponse\.status, eventsHttp: eventResponse\.status, job, events \}/);
  assert.match(api, /SOVEREIGN_ROOM_URL_ORIGIN_INVALID/);
});


test('successful build output is captured as a bounded project-scoped content-addressed artifact', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const build = await read('../src/build/ninja-build-plan.mjs');
  const api = await read('../src/runner/worker-api.mjs');
  assert.match(agent, /CAPTURE_BUILD_ARTIFACTS_SCRIPT/);
  assert.match(agent, /captureBuildArtifactsSerial/);
  assert.match(agent, /BUILD_ARTIFACT_PREFIX = "nyaninja:build-artifacts:v1:"/);
  assert.match(agent, /BUILD_ARTIFACT_PREFIX \+ "blob:"/);
  assert.match(agent, /BUILD_ARTIFACT_PREFIX \+ "manifest:"/);
  assert.match(agent, /retainedDigests.*slice\(0, 3\)/);
  assert.match(agent, /createBuildArtifactPreviewCapability/);
  assert.match(agent, /artifactCapabilityPayload/);
  assert.match(agent, /timingSafeEqual/);
  assert.match(agent, /getBuildArtifactFile/);
  assert.match(build, /MAX_BUILD_ARTIFACT_TOTAL_BYTES = 8 \* 1024 \* 1024/);
  assert.match(build, /validateNinjaBuildArtifactBundle/);
  assert.match(api, /build\.artifact_capture_started/);
  assert.match(api, /captureBuildArtifacts\(/);
  assert.match(api, /artifactStatus: artifactCapture\.status/);
  assert.match(api, /artifactManifest: artifactCapture\.manifest/);
  assert.match(api, /buildArtifactBrowserRunCode/);
  assert.match(api, /executionAgent\.executeBrowser/);
  assert.match(api, /browserStatus: browserEvidence\.status/);
  assert.match(api, /capabilityOmittedFromReceipt: true/);
});


test('project_build attaches structured repair evidence on build failures and Browser Run defects', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const bridge = await read('../src/repair/build-repair-bridge.mjs');
  assert.match(api, /createBuildRepairContext\(/);
  assert.match(api, /decideRepairAction\(repairContext\)/);
  assert.match(api, /repair\.context_ready/);
  assert.match(api, /repair\.action_decided/);
  assert.match(api, /repairGuidance/);
  assert.match(bridge, /failedImages\?\.length/);
  assert.match(bridge, /action: 'chat_agent_repair'/);
});
