import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('NyaNinja execution agent binds one project identity to Browser Run and Linux container', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /class NyaNinjaExecutionAgent extends Agent/);
  assert.match(source, /browserRun\(this\.env\.BROWSER, \{ keepAliveMs: BROWSER_KEEP_ALIVE_MS, \.\.\.this\.previewHostOptions\(\) \}\)/);
  // preview.internal is configured only when the Worker exports the router, so a missing export cannot break the browser.
  assert.match(source, /if \(typeof router !== "function" \|\| !this\.ctx\?\.container \|\| this\.env\?\.NYANINJA_PREVIEW_HOST === "off"\) return \{\};/);
  assert.match(await read('../src/runner/worker.mjs'), /export \{ InternalHostRouter \} from 'agents\/browser';/);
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

test('Mission scheduler is wired to live project-container resource telemetry', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const terminal = await read('../src/runner/terminal-session.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(terminal, /export const EXECUTION_CAPACITY_SCRIPT/);
  assert.match(agent, /async getMissionConcurrencyTelemetry\(context = \{\}\)/);
  assert.match(agent, /EXECUTION_CAPACITY_SCRIPT/);
  assert.match(api, /getMissionConcurrencyTelemetry: context => executionAgent\.getMissionConcurrencyTelemetry\(context\)/);
  assert.match(agent, /async observeComputer\(/);
  assert.match(api, /name: 'computer_observe'/);
  assert.match(api, /environmentDigest: output\.capabilitySnapshot\.environmentDigest/);
  assert.match(api, /name: 'laboratory_world'/);
  assert.match(api, /name: 'laboratory_wake'/);
  assert.match(api, /name: 'laboratory_verify'/);
  assert.match(api, /LABORATORY_CANDIDATE_ID_MISMATCH/);
  assert.match(api, /LABORATORY_ARTIFACT_DIGEST_MISMATCH/);
  assert.match(api, /hashLaboratoryFiles\(candidateFiles\)/);
  assert.match(api, /artifactDigest: independentCandidateDigest/);
  assert.match(agent, /LABORATORY_ACCEPTANCE_TESTS_FROZEN/);
  assert.match(api, /name: 'laboratory_repository'/);
  assert.match(api, /name: 'laboratory_tree_inspect'/);
  assert.match(api, /materialize_candidate/);
  assert.match(api, /evaluateLaboratoryCandidate/);
  assert.match(api, /executionAgent\.observeComputer\(currentMissionRunFence\(\)\)/);
  assert.ok(api.indexOf('const executionAgent =') < api.indexOf('createProjectNyaNinjaRuntime({'), 'the project execution binding must exist before runtime composition');
});

test('chat wires Linux, browser and user-only handoff tools without exposing Live View URLs to the model', async () => {
  const source = await read('../src/runner/chat-runtime.mjs');
  assert.match(source, /name: 'terminal_exec'/);
  assert.match(source, /executionAgent\.executeBrowserScoped\(\{ missionFence: currentMissionRunFence\(\), code \}\)/);
  assert.match(source, /createBrowserTools/);
  assert.match(source, /for \(const tool of browserTools\) registry\.register\(tool\)/);
  assert.match(source, /name: 'terminal_job'/);
  assert.doesNotMatch(source, /name: 'browser_execute'|sovereign_chess/);
  assert.match(source, /name: 'browser_handoff'/);
  assert.match(source, /type: 'browser\.handoff'/);
  assert.match(source, /BROWSER_HANDOFF_RESUME_UNAVAILABLE/);
  assert.match(source, /BROWSER_HANDOFF_MISSION_STATE_UNAVAILABLE/);
  assert.match(source, /status: 'failed'/);
  assert.match(source, /waiting: true, missionId/);
  assert.match(source, /status: verification\?\.status === 'handoff_declined' \? 'declined' : 'released'/);
  assert.match(source, /takeover,\s*verification/);
  assert.doesNotMatch(source, /return \{[^}]*url: target\.url/);
});

test('CI installs runtime dependencies before validating the Cloudflare Worker bundle', async () => {
  const workflow = await read('../.github/workflows/ci.yml');
  assert.equal((workflow.match(/run: npm ci --prefer-offline --no-audit --no-fund/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /run: npm install --prefer-offline --no-audit --no-fund/);
  assert.match(workflow, /git status --porcelain --untracked-files=all/);
});


test('primary chat stream renders a browser handoff instead of silently dropping it', async () => {
  const html = await read('../demo/studio/studio.js');
  const submitHandler = html.slice(html.indexOf('$("#commandForm").addEventListener("submit"'));
  const firstStream = submitHandler.slice(0, submitHandler.indexOf('}catch(error)'));
  // Every stream (new message, resume, recovery) shares one handler set, so none can drop a handoff.
  assert.match(firstStream, /\.\.\.turnStreamHandlers\(assistant,body,/);
  const handlers = html.slice(html.indexOf('function turnStreamHandlers'), html.indexOf('function addChatMessage'));
  assert.match(handlers, /onHandoff:payload=>\{if\(!ownsStream\(\)\)return;renderBrowserHandoff\(assistant,payload\);/);
  assert.match(html, /function normalizeBrowserLiveViewUrl\(raw\)/);
  assert.match(html, /origin!=="https:\/\/live\.browser\.run"/);
});


test('Linux workspace snapshots are restored after the container stops and refreshed after commands', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /TERMINAL_SNAPSHOT_KEY/);
  assert.match(source, /containerSnapshot: \{ id: snapshot.id \}/);
  assert.match(source, /snapshotContainer\(\{ name: CONTAINER_SNAPSHOT_NAME \}\)/);
  assert.match(source, /afterMutation\(\)/);
  assert.match(source, /flushContainerSnapshot/);
  assert.match(source, /nyaninja\/linux-container-snapshot\/v1/);
  assert.match(source, /processesPreserved: false/);
  assert.match(source, /TOOLCHAIN_CACHE_KEY/);
  assert.match(source, /workspacePersistence = persisted.workspacePersistence/);
  assert.match(source, /workspacePersistence = "snapshot_failed"/);
  assert.match(await read('../src/runner/container-snapshot-scheduler.mjs'), /workspacePersistence: 'durable'/);
});


test('terminal and project workspace share a content-addressed sync bridge', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const coordinator = await read('../src/runner/repair-coordinator.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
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
  const api = await read('../src/runner/worker-api.mjs') + '\n' + await read('../src/runner/chat-runtime.mjs');
  const html = await read('../demo/studio/studio.js');
  assert.match(api, /x-nyaninja-project-key/);
  assert.match(api, /executionNamespaceId/);
  assert.match(api, /requestedProjectId && typeof executionKey === 'string'/);
  assert.match(html, /nyaninja\.project-key\.v1:/);
  assert.match(html, /x-nyaninja-project-key":projectAccessKey/);
});

test('terminal execution uses serializable RPC payloads and syncs files before reporting success', async () => {
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(api, /execute: async \(input\)/);
  // The chat terminal is a persistent session; build commands keep running fresh.
  assert.match(api, /executeTerminal\(\{ \.\.\.input, session: true \}, snapshot, binaryAssets, currentMissionRunFence\(\)\)/);
  assert.doesNotMatch(api, /executionAgent\.executeTerminal\([^)]*signal/);
  assert.doesNotMatch(api, /executionAgent\.executeBrowser\([^)]*signal/);
  assert.match(api, /workspace\.sync_completed/);
});

test('remote execution revalidates Mission lease and kills terminal process groups on lease loss', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(source, /REPAIR_COORDINATOR\?\.getByName\(fence\.projectId\)/);
  assert.match(source, /createMissionFenceGuard\(fence, pollMs = 1000\)/);
  assert.match(source, /setInterval\(async \(\) =>/);
  assert.match(source, /"setsid", "--wait", "timeout", "--signal=TERM", "--kill-after=5"/);
  assert.match(source, /terminateProcessGroup\(container, process\.pid\)/);
  assert.match(source, /signal: guard\.signal/);
  assert.match(source, /createMissionFenceGuard\(missionFence\)/);
  assert.match(source, /abortSignal: guard\.signal/);
  assert.match(api, /generation: missionLeaseGeneration/);
  assert.match(api, /assertMissionRunFence\(\{ \.\.\.fence, now: Date\.now\(\) \}\)/);
  assert.match(api, /executeTerminalBatch\(\{ commands \}, snapshot, binaryAssets, currentMissionRunFence\(\)\)/);
  assert.match(api, /manageJob\(request, snapshot, binaryAssets, currentMissionRunFence\(\)\)/);
  assert.match(api, /observeComputer\(currentMissionRunFence\(\)\)/);
  assert.match(api, /timeoutSeconds: 300\n            \}, snapshot, binaryAssets, currentMissionRunFence\(\)\)/);
  assert.doesNotMatch(api, /executeTerminal\([\s\S]*?\}, snapshot, binaryAssets\)/);
});

test('Mission browser scope preflight and page action are serialized inside the execution Durable Object', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(source, /browserQueue = Promise\.resolve\(\)/);
  assert.match(source, /runBrowserExclusive\(operation\)/);
  assert.match(source, /executeBrowserScoped\(\{ code, missionFence \} = \{\}\)/);
  assert.match(source, /let scope = await this\.browserTabScopeStore\.get\(\{ missionFence \}\)/);
  assert.match(source, /buildTabsProgram\(\{ op: "new_root", quick: true \}\)/);
  assert.match(source, /buildScopedBrowserProgram\(\{ preflight: preflightCode, tool: toolCode \}\)/);
  assert.match(source, /BROWSER_TAB_SCOPE_PREFLIGHT_FAILED/);
  assert.match(source, /payload\.scoped !== true/);
  assert.match(source, /recoverBrowserSession\(\{ missionFence \}\)/);
  assert.match(source, /BROWSER_SESSION_RECOVERED/);
  assert.match(source, /BROWSER_SESSION_UNAVAILABLE/);
  assert.match(source, /isBrowserObservationProgram\(code\)/);
  assert.match(source, /resumeVerifiedBrowserUrl/);
  assert.match(source, /browserResumeUrlStore/);
  assert.match(source, /browserResumeUrlFromPayload/);
  assert.match(source, /if \(!scope && typeof resumeUrl === "string"\)/);
  assert.match(source, /The recovered observation is the one allowed retry/);
  assert.match(source, /return recovered;/);
  assert.match(source, /Ordinary tool failures \(stagnation, confirm dialogs, invalid args\) must not close a live session/);
  assert.doesNotMatch(source, /return result\.status === "error" \|\|/);
  const pageAgent = await read('../src/adapters/browser/page-agent.mjs');
  assert.match(pageAgent, /buildTabsProgram\(\{ op: 'adopt_root', quick: true \}\)/, 'a recovered Browser Run page becomes the Mission root');
  assert.match(source, /browserTabScopeStore\.set\(\{ scope: payload\.scope, missionFence \}\)/);
  assert.doesNotMatch(api, /executionAgent\.executeBrowser\(/, 'Worker browser lanes must not bypass Mission-scoped execution');
});


test('Live View handoff is restored and filtered inside the Mission browser queue', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(source, /getBrowserLiveView\(\{ missionFence \} = \{\}\)/);
  assert.match(source, /return this\.runBrowserExclusive\(async \(\) =>/);
  assert.match(source, /browserTabScopeStore\.get\(\{ missionFence \}\)/);
  assert.match(source, /filterBrowserLiveViewTargets\(/);
  assert.match(api, /getBrowserLiveView\(\{ missionFence: currentMissionRunFence\(\) \}\)/);
});

test('Linux computer image includes the runtimes and development utilities NyaNinja advertises', async () => {
  const dockerfile = await read('../container/Dockerfile');
  assert.match(dockerfile, /node:22/);
  for (const binary of ['python3', 'git', 'curl', 'jq', 'ripgrep', 'build-essential']) {
    assert.ok(dockerfile.includes(binary), 'missing ' + binary);
  }
});


test('browser screenshots are routed to Grok vision and rendered in the chat stream', async () => {
 const api=await read('../src/runner/chat-runtime.mjs');
 const ui=await read('../demo/studio/studio.js');
 const loop=await read('../src/core/agent-loop.mjs');
 assert.match(api,/toModelOutput: \(\{ output \}\) =>/);
 assert.match(api,/type: 'input_image'/);
 assert.match(await read('../src/runner/chat-http-handler.mjs'),/send\('screenshot'/);
 assert.match(loop,/tool\.toModelOutput/);
 assert.match(loop,/tool\.toReceiptOutput/);
 assert.match(ui,/onScreenshot:payload=>\{if\(ownsStream\(\)\)renderAgentScreenshot/);
 assert.match(ui,/function renderAgentScreenshot/);
});


test('the deploy-tag smoke checks the live Worker health endpoint and CI never probes production', async () => {
  const ci = await read('../.github/workflows/ci.yml');
  const smoke = await read('../scripts/smoke-production-worker.mjs');
  assert.doesNotMatch(ci, /smoke-production-worker|smoke-live-execution/, 'CI must not probe production');
  assert.match(smoke, /https:\/\/nyaninja\.cryptchat\.chat\/health/);
  assert.match(smoke, /body\?\.service === "nyaninja-repair-control"/);
  assert.match(smoke, /body\?\.version\?\.timestamp/);
  assert.match(smoke, /deployedAt >= expectedCommitTime/);
  assert.match(smoke, /process\.env\.NYANINJA_HEALTH_ATTEMPTS \?\? "90"/);
  assert.match(smoke, /attempt <= maxAttempts/);
  assert.match(smoke, /attempt < maxAttempts/);
  assert.match(smoke, /body\.version\.tag === expectedCommit/);
  assert.match(smoke, /"log", "-1", "--format=%H", "HEAD"/);
  assert.match(smoke, /"container"/);
  assert.match(smoke, /"log", "-1", "--format=%ct", "HEAD", "--"/);
  assert.match(smoke, /const deployablePaths = \[/);
  assert.match(smoke, /"wrangler.jsonc", "package.json", "package-lock.json"/);
  assert.match(smoke, /"src", "demo\/studio", "container"/);
});


test('health endpoint exposes non-secret Cloudflare version metadata for exact deployment smoke checks', async () => {
  const api = await read('../src/runner/worker-api.mjs');
  const environment = await read('../src/runner/worker-environment.mjs');
  const config = await read('../wrangler.jsonc');
  assert.match(config, /"version_metadata": \{\s*"binding": "CF_VERSION_METADATA"/);
  assert.match(environment, /CF_VERSION_METADATA: env\.CF_VERSION_METADATA/);
  assert.match(api, /timestamp: version\.timestamp/);
  assert.match(api, /id: version\.id/);
});


test('Linux workspace import/export uses the same user-project path policy as the durable project store', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const store = await read('../src/core/durable-object-project-workspace-store.mjs');
  assert.match(agent, /return isUserProjectWorkspacePath\(value\)/);
  assert.doesNotMatch(agent, /allowed_roots/);
  assert.match(store, /DEFAULT_WRITE_PATHS = USER_PROJECT_WRITE_PATHS/);
  const { isUserProjectWorkspacePath, isProjectWorkspacePath } = await import('../src/policy/project-workspace-paths.mjs');
  for (const path of ['style.css', 'main.js', 'styles.css', 'tests/snake.test.js', 'src/runtime.mjs', 'game/policy/rules.js', 'assets/sprites/head.png'])
    assert.equal(isUserProjectWorkspacePath(path), true, path);
  for (const path of ['.env', '.github/workflows/x.yml', 'node_modules/a/index.js', 'package-lock.json', 'secrets.json', 'keys/server.pem', 'a/../b', '.hidden/x.js'])
    assert.equal(isUserProjectWorkspacePath(path), false, path);
  assert.equal(isProjectWorkspacePath('tests/snake.test.js'), false, 'NyaNinja self-repair keeps test paths protected');
});

test('terminal execution is exposed only when the durable project workspace is available', async () => {
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(api, /if \(executionAgent && projectCoordinator\) \{\s*registry\.register\(\{\s*name: 'terminal_exec'/);
  assert.match(api, /PROJECT_WORKSPACE_SNAPSHOT_UNAVAILABLE/);
  assert.match(api, /workspace\.snapshot_started/);
  assert.match(api, /workspace\.snapshot_ready/);
  assert.match(api, /workspace\.sync_started/);
  assert.match(api, /workspaceSyncComplete: sync\.complete/);
  assert.match(await read('../src/runner/chat-http-handler.mjs'), /event\.workspacePersistence === 'durable' \|\| event\.workspacePersistence === 'deferred'/);
});


test('one-time live smoke exercises the real chat, Linux build, artifact capture and Browser Run path', async () => {
  const smoke = await read('../scripts/smoke-live-execution.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(smoke, /x-nyaninja-project-key/);
  assert.match(smoke, /clientMessageId: "live-e2e-" \+ randomUUID\(\)/);
  assert.match(smoke, /CHAT_MESSAGE_LIMIT = 4000/);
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
  const api = await read('../src/runner/chat-runtime.mjs');
  assert.match(agent, /const rejectedPaths = \[\]/);
  assert.match(agent, /if \(!safeWorkspacePath\(file\.path\)\)/);
  assert.match(agent, /result\.rejectedPaths = rejectedPaths/);
  assert.match(agent, /workspaceRejectedPaths,/);
  assert.match(api, /rejectedPaths\.map\(path => \(\{ path, reason: 'WRITE_POLICY_DENIED' \}\)\)/);
  assert.match(api, /exportComplete: result\.workspaceExportComplete === true && rejectedPaths\.length === 0/);
});


test('terminal stdout and stderr are returned to the owner as safe live chat output', async () => {
  const api = await read('../src/runner/chat-runtime.mjs');
  const ui = await read('../demo/studio/studio.js');
  assert.match(api, /type: 'execution\.terminal_output'/);
  const chatHttp = await read('../src/runner/chat-http-handler.mjs');
  assert.match(chatHttp, /send\('terminal_output'/);
  assert.match(chatHttp, /stdout: String\(event\.stdout/);
  assert.match(ui, /event==="terminal_output"/);
  assert.match(ui, /function renderTerminalOutput/);
  assert.match(ui, /onTerminalOutput:payload=>\{if\(ownsStream\(\)\)renderTerminalOutput\(assistant,payload\);\}/);
});


test('production deploy-tag smoke can identify the latest deployable commit from git history', async () => {
  const smoke = await read('../scripts/smoke-production-worker.mjs');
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
  const api = await read('../src/runner/chat-runtime.mjs');
  const prompt = await read('../src/runner/chat-system-prompt.mjs');
  const policy = await read('../src/runner/chat-policy.mjs');
  assert.match(policy, /maxSteps:\s*quickGame \? 36 : greeting \? 4 : resourcePlan\.promptScope === 'inspect' \? 24 : 100,[\s\S]*maxToolCalls:\s*quickGame \? 56 : greeting \? 2 : resourcePlan\.promptScope === 'inspect' \? 16 : 300,[\s\S]*maxCallsPerStep:\s*6/);
  assert.match(policy, /maxRunMs:\s*Math\.max\(1, Math\.min\(quickGame \? 300_000 : 1_200_000, remainingHostMs - 15_000\)\)/);
  assert.match(policy, /toolTimeoutMs:\s*quickGame \? 180_000 : 360_000/);
  assert.match(policy, /modelTimeoutMs:\s*quickGame \? 240_000 : 300_000/);
  assert.match(api, /composeChatOperatorSystemPrompt\(/);
  assert.match(prompt, /observe → decide → act → inspect → adapt/);
  assert.match(prompt, /Do not blindly repeat the same failed action/);
  assert.match(prompt, /Stop for owner approval at external, irreversible, financial, account-security or production-publication boundaries/);
  assert.match(prompt, /A tool call succeeding is not itself proof that the user outcome succeeded/);
  assert.match(api, /isBoundedSourceInspectRequest\(policyMessage\)/);
});


test('successful build output is captured as a bounded project-scoped content-addressed artifact', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const build = await read('../src/build/ninja-build-plan.mjs');
  const api = await read('../src/runner/chat-runtime.mjs');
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
  const api = await read('../src/runner/chat-runtime.mjs');
  const bridge = await read('../src/repair/build-repair-bridge.mjs');
  assert.match(api, /createBuildRepairContext\(/);
  assert.match(api, /decideRepairAction\(repairContext\)/);
  assert.match(api, /repair\.context_ready/);
  assert.match(api, /repair\.action_decided/);
  assert.match(api, /repairGuidance/);
  assert.match(bridge, /failedImages\?\.length/);
  assert.match(bridge, /action: 'chat_agent_repair'/);
});

test('typed web-agent tools replace model-written browser code and target the active tab', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const tools = await read('../src/adapters/browser/browser-tools.mjs');
  const page = await read('../src/adapters/browser/page-agent.mjs');
  assert.doesNotMatch(agent, /getBrowserToolDescription|async arrow function/);
  assert.match(tools, /name: 'browser_snapshot'/);
  assert.match(tools, /name: 'browser_act'/);
  for (const method of ['Runtime.evaluate', 'Page.navigate', 'Page.captureScreenshot', 'Input.dispatchMouseEvent', 'Input.insertText', 'Input.dispatchKeyEvent']) {
    assert.match(page, new RegExp("method: '" + method.replace('.', '\\.') + "', sessionId: 'active'"));
  }
});

test('one Worker: production config pins the custom domain, has no staging env and keeps its state migrations', async () => {
  const config = JSON.parse(await read('../wrangler.jsonc'));
  assert.equal(config.name, 'nyaninja-repair-control');
  assert.equal(config.workers_dev, false);
  assert.equal(config.env, undefined, 'there is no second (staging) Worker');
  assert.deepEqual(config.routes, [
    { pattern: 'nyaninja.cryptchat.chat', custom_domain: true },
    { pattern: 'artifacts.cryptchat.chat', custom_domain: true }
  ]);
  assert.equal(config.vars.STUDIO_PUBLIC_ORIGIN, 'https://nyaninja.cryptchat.chat');
  assert.equal(config.vars.ARTIFACT_PUBLIC_ORIGIN, 'https://artifacts.cryptchat.chat');
  // Existing migrations are never rewritten; new Durable Object classes are appended after them.
  assert.deepEqual(config.migrations.map(item => item.tag), ['v1', 'v2', 'v3', 'v4']);
  assert.deepEqual(config.migrations[3].new_sqlite_classes, ['NyaNinjaChatRunHost']);
  assert.equal(config.r2_buckets[0].bucket_name, 'nyaninja-game-assets');
  const ids = config.ratelimits.map(item => item.namespace_id);
  assert.equal(new Set(ids).size, ids.length);
});

test('saved games pin their build artifacts against pruning and carry a JPEG thumbnail', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(agent, /SAVED_GAMES_KEY = BUILD_ARTIFACT_PREFIX \+ "saved-games"/);
  assert.match(agent, /MAX_SAVED_GAMES = 60/);
  // pruning keeps every saved game's manifest and blobs
  assert.match(agent, /for \(const digest of \[\.\.\.retainedDigests, \.\.\.savedDigests\]\)/);
  assert.match(agent, /if \(retainedDigests\.includes\(digest\) \|\| savedDigests\.has\(digest\)\) continue;/);
  assert.match(agent, /async saveBuildArtifactGame\(/);
  assert.match(agent, /if \(!manifest\) throw new Error\("SAVED_GAME_ARTIFACT_NOT_FOUND"\)/);
  assert.match(agent, /bytes\[0\] === 0xff && bytes\[1\] === 0xd8/);
  assert.match(agent, /async listSavedGames\(\)/);
  assert.match(agent, /async getSavedGameThumbnail\(/);
  const api = await read('../src/runner/worker-api.mjs');
  const runtime = await read('../src/runner/chat-runtime.mjs');
  assert.match(api, /parts\[3\] === 'games' && parts\[5\] === 'thumbnail'/);
  assert.match(api, /parts\[3\] === 'asset' && request\.method === 'GET'/);
  assert.match(api, /createBuildArtifactPreviewCapability\(\{ projectId, executionNamespaceId, artifactDigest: game\.artifactDigest \}\)/);
  assert.match(runtime, /executionAgent\.saveBuildArtifactGame\(\{/);
  assert.match(runtime, /emit\(\{ type: 'game\.saved'/);
});


test('saved game deletion unpins only the selected artifact and preserves artifacts still referenced by the build index', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  assert.match(source, /async deleteSavedGame\(\{ artifactDigest \} = \{\}\)/);
  assert.match(source, /SAVED_GAMES_KEY/);
  assert.match(source, /artifactRetained: true/);
  assert.match(source, /BUILD_ARTIFACT_INDEX_KEY/);
  assert.match(source, /SAVED_GAME_THUMB_PREFIX/);
});

test('Linux workspace import fails closed when a snapshot contains paths excluded by the runner policy', async () => {
  const agent = await read('../src/runner/nyaninja-execution-agent.mjs');
  const preflight = await read('../src/runner/repository-workspace-preflight.mjs');
  assert.match(agent, /assertWorkspaceSnapshotPaths\(snapshot\.files\)/);
  assert.match(agent, /const files = snapshot\.files\.map\(/);
  assert.match(preflight, /WORKSPACE_SNAPSHOT_PATH_REJECTED/);
  assert.doesNotMatch(agent, /return safeWorkspacePath\(file\.path\)\s*\?/);
});

test('background process startup releases the shared terminal queue before readiness waiting', async () => {
  const source = await read('../src/runner/nyaninja-execution-agent.mjs');
  const start = source.slice(source.indexOf('  manageJobUnfenced('), source.indexOf('  async manageJobSerial'));
  assert.match(start, /waitSeconds: 0/);
  assert.match(start, /const launch = this\.terminalQueue\.then/);
  assert.match(start, /this\.terminalQueue = launch\.catch/);
  assert.match(start, /return launch\.then\(async started/);
  assert.match(start, /op: "wait"/);
  assert.match(start, /waitSeconds: request\.waitSeconds \?\? \(request\.port \? 20 : 3\)/);
  assert.doesNotMatch(start, /this\.terminalQueue = .*readiness/);
});
