import { buildDelegatedObservation } from '../adapters/browser/delegated-observation.mjs';
import { createCapacityReader } from './computer-capacity-read.mjs';
import { buildSecretScrubList, scrubSecretValues } from "../core/secret-redaction.mjs";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalJson } from "../core/journal.mjs";
import { Buffer } from "node:buffer";
import { decodeCanonicalBase64 } from "../core/base64-validation.mjs";
import { Agent } from "agents";
import { Browser, browserRun } from "agents/browser";
import { browserTool } from "agents/browser/ai-sdk";
import { isUserProjectWorkspacePath } from "../policy/project-workspace-paths.mjs";
import { assertWorkspaceSnapshotPaths } from "./repository-workspace-preflight.mjs";
import { buildActProgram, buildScopedBrowserProgram, buildTabsProgram, MAX_BROWSER_PROGRAM_CHARS } from "../adapters/browser/page-agent.mjs";
import {
  COMPUTER_OBSERVE_SCRIPT, CONTAINER_FILE_SCRIPT, EXECUTION_CAPACITY_SCRIPT, MAX_DOWNLOAD_BYTES, MAX_RUNNING_JOBS, MAX_UPLOAD_BYTES, TERMINAL_JOB_SCRIPT, TERMINAL_JOB_WRAPPER,
  TERMINAL_SESSION_WRAPPER, readHeadTail, redactTerminalOutput, terminalText, validateJobInput, validateTerminalBatchInput,
  validateTerminalCwd
} from "./terminal-session.mjs";
import { standaloneArtifactBundle, validateNinjaBuildArtifactBundle } from "../build/ninja-build-plan.mjs";
import { isContainerReadPath, isContainerWritePath } from "./workspace-artifact-bus.mjs";
import { CONTAINER_SNAPSHOT_NAME, createContainerSnapshotScheduler } from "./container-snapshot-scheduler.mjs";
import { resolveBuildHtmlEntrypoint } from "./artifact-browser-contract.mjs";
import { executeReadOnlyTerminalBatch } from "./terminal-batch-executor.mjs";
import { createBrowserTabScopeStore } from "./browser-tab-scope-store.mjs";
import { createProjectWorld, markProjectWorldSnapshot, verifyProjectWorld } from "../core/project-world.mjs";
import { createWakeRecipe, reconcileWake, verifyWakeRecipe, wakeStartupFailed } from "../core/wake-recipe.mjs";
import { createActionMemoryRecord, inspectActionReuse, invalidateActionMemory, hashActionArtifacts, composeComputationIdentity, inspectComputationReuse } from "../core/action-memory.mjs";
import { createRepositoryLaboratory, hashLaboratoryManifest, LABORATORY_ROOT, reconcileLaboratoryWithWorkspace, assertLaboratoryPath } from "../core/repository-laboratory.mjs";
import { deriveAdaptiveShellBudget } from "../core/computational-continuity.mjs";
import { composeDeclaredOutputCapture } from "../core/declared-output-capture.mjs";
import { composeComputationCompatibility, composeExecutionIdentity, inspectContainerReplacement, inspectExecutionCompatibility } from "../core/execution-identity.mjs";
import { candidateWorldRoot, createIsolatedCandidateWorld, verifyIsolatedCandidateWorld } from "../core/isolated-candidate-world.mjs";
import { inspectCandidateTree as inspectCandidateTreeDigest } from "../core/acquired-capability.mjs";
import {
  PRODUCT_SOURCE_APPLY_SCRIPT, PRODUCT_SOURCE_IDENTITY_SCRIPT, PRODUCT_SOURCE_INSPECT_SCRIPT, PRODUCT_SOURCE_LEASE_SCRIPT, PRODUCT_SOURCE_PATCH_READ_SCRIPT, PRODUCT_SOURCE_READ_SCRIPT, PRODUCT_SOURCE_READY_SCRIPT, PRODUCT_SOURCE_ROOT
} from "./product-source-workspace.mjs";
import { browserResumeUrlFromPayload, createBrowserResumeUrlStore, createBrowserTakeoverStore } from "./browser-resume-url-store.mjs";
import { filterBrowserLiveViewTargets } from "./browser-handoff-target.mjs";

const MAX_TERMINAL_OUTPUT_CHARS = 10_000;
const MAX_TERMINAL_OUTPUT_BYTES = MAX_TERMINAL_OUTPUT_CHARS * 4;
const MAX_TERMINAL_TIMEOUT_SECONDS = 900;
const DEFAULT_TERMINAL_TIMEOUT_SECONDS = 120;
const TERMINAL_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const BROWSER_KEEP_ALIVE_MS = 20 * 60 * 1000;
const TERMINAL_SNAPSHOT_KEY = "nyaninja:terminal:snapshot:v1";
const CONTAINER_INSTANCE_KEY = "nyaninja:terminal:container-instance:v1";
const CONTAINER_INSTANCE_SCHEMA = "nyaninja/linux-container-instance/v1";
const LAST_WORKSPACE_REVISION_KEY = "nyaninja:terminal:workspace-revision:v1";
const TERMINAL_SNAPSHOT_SCHEMA = "nyaninja/linux-container-snapshot/v1";
const TOOLCHAIN_CACHE_KEY = "nyaninja:terminal:toolchain-cache:v1";
const TOOLCHAIN_CACHE_SCHEMA = "nyaninja/linux-toolchain-cache/v1";
const DEPENDENCY_STAMP_KEY = "nyaninja:terminal:dependency-stamp:v1";
const DEPENDENCY_STAMP_SCHEMA = "nyaninja/dependency-preparation-stamp/v1";
const BUILD_REUSE_KEY = "nyaninja:terminal:project-build-reuse:v1";
const BUILD_REUSE_SCHEMA = "nyaninja/project-build-reuse/v1";
const WORKSPACE_SYNC_PATHS_KEY = "nyaninja:terminal:workspace-paths:v1";
const BUILD_ARTIFACT_PREFIX = "nyaninja:build-artifacts:v1:";
const BUILD_ARTIFACT_INDEX_KEY = BUILD_ARTIFACT_PREFIX + "index";
// Saved games: build artifacts the owner keeps. They are exempt from the latest-three pruning.
const SAVED_GAMES_KEY = BUILD_ARTIFACT_PREFIX + "saved-games";
const SAVED_GAME_THUMB_PREFIX = BUILD_ARTIFACT_PREFIX + "thumb:";
const MAX_SAVED_GAMES = 60;
const MAX_SAVED_GAME_THUMB_BYTES = 400_000;
const savedGameText = (value, max) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
const MAX_BUILD_ARTIFACT_TRANSFER_BYTES = 12 * 1024 * 1024;
const BUILD_ARTIFACT_TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_WORKSPACE_BYTES = 4 * 1024 * 1024;
const MAX_WORKSPACE_FILES = 300;
const MAX_WORKSPACE_FILE_BYTES = 256 * 1024;
const MAX_BINARY_ASSET_IMPORT_BYTES = 8 * 1024 * 1024;
const MAX_BINARY_ASSET_IMPORT_FILES = 100;
const BINARY_ASSET_SYNC_PATHS_KEY = "nyaninja:terminal:binary-asset-paths:v1";
const PREVIEW_PORT_KEY = "nyaninja:terminal:preview-port:v1";
const PROJECT_WORLDS_KEY = "nyaninja:project-worlds:v1";
const WAKE_RECIPE_KEY = "nyaninja:wake-recipe:v1";
const ACTION_MEMORY_KEY = "nyaninja:terminal:action-memory:v1";
const ACTION_FLIGHT_KEY = "nyaninja:terminal:action-flight:v1";
const LABORATORY_REPO_KEY = "nyaninja:repository-laboratory:v1";
const CANDIDATE_WORLDS_KEY = "nyaninja:candidate-worlds:v1";
const LABORATORY_MATERIALIZE_SCRIPT = [
  "import hashlib, json, os, pathlib, shutil, sys",
  "payload = json.load(sys.stdin)",
  "root = pathlib.Path('/opt/nyaninja-lab')",
  "staging = pathlib.Path('/opt/nyaninja-lab.next')",
  "if str(root) != '/opt/nyaninja-lab' or str(staging) != '/opt/nyaninja-lab.next': raise SystemExit('LABORATORY_ROOT_DENIED')",
  "if staging.exists(): shutil.rmtree(staging)",
  "staging.mkdir(mode=0o755, parents=True)",
  "written = 0; total = 0; largest = 0; rows = []",
  "for item in payload['files']:",
  "  rel = item['path']",
  "  parts = rel.split('/')",
  "  if not rel or rel.startswith('/') or any(p in ('', '.', '..') for p in parts): raise SystemExit('LABORATORY_PATH_DENIED')",
  "  raw = item['content'].encode()",
  "  digest = hashlib.sha256(raw).hexdigest()",
  "  if digest != item['sha256']: raise SystemExit('LABORATORY_HASH_MISMATCH')",
  "  target = staging.joinpath(*parts)",
  "  target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)",
  "  if target.exists() or target.is_symlink(): raise SystemExit('LABORATORY_PATH_DENIED')",
  "  target.write_bytes(raw)",
  "  if target.is_symlink() or not target.is_file(): raise SystemExit('LABORATORY_SYMLINK_DENIED')",
  "  written += 1; total += len(raw); largest = max(largest, len(raw))",
  "  rows.append({'path': rel, 'sha256': digest})",
  "for dirpath, dirnames, filenames in os.walk(staging):",
  "  for name in dirnames + filenames:",
  "    path = pathlib.Path(dirpath) / name",
  "    if path.is_symlink(): raise SystemExit('LABORATORY_SYMLINK_DENIED')",
  "backup = pathlib.Path('/opt/nyaninja-lab.prev')",
  "if backup.exists(): shutil.rmtree(backup)",
  "if root.exists(): root.rename(backup)",
  "staging.rename(root)",
  "if backup.exists(): shutil.rmtree(backup)",
  "rows.sort(key=lambda row: row['path'])",
  "print(json.dumps({'written': written, 'fileCount': written, 'totalBytes': total, 'largestFileBytes': largest, 'files': rows}, separators=(',', ':')))"
].join("\n");
const CANDIDATE_MATERIALIZE_SCRIPT = [
  "import hashlib, json, pathlib, re, shutil, sys",
  "payload = json.load(sys.stdin)",
  "name = payload['name']",
  "if not re.fullmatch(r'[a-z][a-z0-9._-]{0,63}', name): raise SystemExit('CANDIDATE_WORLD_NAME_INVALID')",
  "root = pathlib.Path('/opt/nyaninja-worlds') / name",
  "if not str(root).startswith('/opt/nyaninja-worlds/'): raise SystemExit('CANDIDATE_WORLD_ROOT_DENIED')",
  "if root.exists(): shutil.rmtree(root)",
  "root.mkdir(mode=0o755, parents=True)",
  "written = 0; rows = []",
  "for item in payload['files']:",
  "  rel = item['path']",
  "  parts = rel.split('/')",
  "  if not rel or rel.startswith('/') or any(p in ('', '.', '..') for p in parts): raise SystemExit('CANDIDATE_WORLD_PATH_DENIED')",
  "  raw = item['content'].encode()",
  "  digest = hashlib.sha256(raw).hexdigest()",
  "  if digest != item['sha256']: raise SystemExit('CANDIDATE_WORLD_HASH_MISMATCH')",
  "  target = root.joinpath(*parts)",
  "  target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)",
  "  target.write_bytes(raw)",
  "  written += 1",
  "  rows.append({'path': rel, 'sha256': digest})",
  "rows.sort(key=lambda row: row['path'])",
  "tree = hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()",
  "print(json.dumps({'written': written, 'fileCount': written, 'treeDigest': tree, 'root': str(root)}, separators=(',', ':')))"
].join("\n");
const CANDIDATE_INSPECT_SCRIPT = [
  "import hashlib, json, pathlib, re, sys",
  "payload = json.load(sys.stdin)",
  "name = payload['name']",
  "if not re.fullmatch(r'[a-z][a-z0-9._-]{0,63}', name): raise SystemExit('CANDIDATE_WORLD_NAME_INVALID')",
  "root = pathlib.Path('/opt/nyaninja-worlds') / name",
  "if not root.is_dir(): raise SystemExit('CANDIDATE_WORLD_MISSING')",
  "rows = []; files = []",
  "for path in sorted(root.rglob('*')):",
  "  if not path.is_file(): continue",
  "  rel = path.relative_to(root).as_posix()",
  "  raw = path.read_bytes()",
  "  digest = hashlib.sha256(raw).hexdigest()",
  "  rows.append({'path': rel, 'sha256': digest})",
  "  files.append({'path': rel, 'content': raw.decode(), 'sha256': digest})",
  "tree = hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()",
  "print(json.dumps({'fileCount': len(rows), 'treeDigest': tree, 'files': files, 'root': str(root)}, separators=(',', ':')))"
].join("\n");
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function artifactCapabilityPayload(token, secret, projectId, executionNamespaceId, artifactDigest, now = Date.now()) {
  if (typeof token !== "string" || token.length > 1200 ||
      typeof secret !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(secret)) return null;
  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra !== undefined) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); }
  catch { return null; }
  let key;
  try { key = Buffer.from(secret, "base64"); }
  catch { return null; }
  if (key.length !== 32) return null;
  const expected = createHmac("sha256", key).update(encoded).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); }
  catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected) ||
      payload?.v !== 1 || payload.projectId !== projectId ||
      payload.executionNamespaceId !== executionNamespaceId ||
      payload.artifactDigest !== artifactDigest ||
      !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= now ||
      payload.expiresAt > now + BUILD_ARTIFACT_TOKEN_TTL_MS + 30_000) return null;
  return payload;
}


const SYNC_WORKSPACE_SCRIPT = [
  "import base64, hashlib, json, pathlib, sys",
  "root = pathlib.Path('/workspace').resolve()",
  "data = json.load(sys.stdin)",
  "def safe_path(value):",
  "    if not isinstance(value, str) or not value or value.startswith('/') or '\\\\' in value: return False",
  "    parts = value.split('/')",
  "    return all(part not in ('', '.', '..') and not part.startswith('.') for part in parts)",
  "def binary_target(value):",
  "    if not safe_path(value) or not value.startswith('public/assets/'): raise ValueError('unsafe binary asset path')",
  "    candidate = root / value",
  "    current = candidate",
  "    while current != root:",
  "        if current.is_symlink(): raise ValueError('binary asset path is symlink')",
  "        current = current.parent",
  "    target = candidate.resolve()",
  "    if root not in target.parents: raise ValueError('binary asset path escaped workspace')",
  "    return target",
  "for value in data.get('remove', []):",
  "    if not safe_path(value): raise ValueError('unsafe remove path')",
  "    target = (root / value).resolve()",
  "    if root not in target.parents: raise ValueError('remove path escaped workspace')",
  "    if target.is_file() or target.is_symlink(): target.unlink(missing_ok=True)",
  "for value in data.get('removeBinary', []):",
  "    target = binary_target(value)",
  "    if target.is_file(): target.unlink(missing_ok=True)",
  "for item in data.get('files', []):",
  "    value, content = item['path'], item['content']",
  "    if not safe_path(value): raise ValueError('unsafe write path')",
  "    raw = content.encode('utf-8')",
  "    if hashlib.sha256(raw).hexdigest() != item['sha256']: raise ValueError('workspace hash mismatch')",
  "    if len(raw) > 262144: raise ValueError('workspace file too large')",
  "    target = (root / value).resolve()",
  "    if root not in target.parents: raise ValueError('write path escaped workspace')",
  "    target.parent.mkdir(parents=True, exist_ok=True)",
  "    target.write_bytes(raw)",
  "for item in data.get('binaryAssets', []):",
  "    value = item['path']",
  "    target = binary_target(value)",
  "    raw = base64.b64decode(item['contentBase64'], validate=True)",
  "    if hashlib.sha256(raw).hexdigest() != item['sha256']: raise ValueError('binary asset hash mismatch')",
  "    target.parent.mkdir(parents=True, exist_ok=True)",
  "    target.write_bytes(raw)",
  "print(json.dumps({'written': len(data.get('files', [])), 'removed': len(data.get('remove', [])), 'binaryWritten': len(data.get('binaryAssets', [])), 'binaryRemoved': len(data.get('removeBinary', []))}))"
].join("\n");

const COLLECT_WORKSPACE_SCRIPT = [
  "import hashlib, json, os, pathlib, sys",
  "root = pathlib.Path('/workspace').resolve()",
  "data = json.load(sys.stdin)",
  "excluded_binary_paths = set(data.get('excludePaths', []))",
  "excluded = {'.git', 'node_modules', '.cache', '.next', 'dist', 'build', '.venv', 'venv', '__pycache__', '.wrangler', '.turbo'}",
  "sensitive = {'.env', '.npmrc', '.pypirc', '.netrc', 'credentials', 'secrets', 'id_rsa', 'id_ed25519', 'authorized_keys', 'known_hosts'}",
  "files, artifacts, total, complete = [], [], 0, True",
  "artifact_root = root / '.artifacts'",
  "if artifact_root.is_dir() and not artifact_root.is_symlink():",
  "    for base, dirs, names in os.walk(artifact_root, followlinks=False):",
  "        dirs[:] = [d for d in dirs if not (pathlib.Path(base) / d).is_symlink()]",
  "        for name in names:",
  "            path = pathlib.Path(base) / name",
  "            if path.is_symlink() or not path.is_file() or len(artifacts) >= 40: continue",
  "            try: raw = path.read_bytes()",
  "            except Exception: continue",
  "            if len(raw) > 8388608: continue",
  "            artifacts.append({'path': path.relative_to(root).as_posix(), 'sha256': hashlib.sha256(raw).hexdigest(), 'size': len(raw)})",
  "for base, dirs, names in os.walk(root, followlinks=False):",
  "    dirs[:] = [d for d in dirs if d not in excluded and not d.startswith('.') and not (pathlib.Path(base) / d).is_symlink()]",
  "    for name in names:",
  "        path = pathlib.Path(base) / name",
  "        if path.is_symlink() or not path.is_file(): continue",
  "        rel = path.relative_to(root).as_posix()",
  "        parts = rel.split('/')",
  "        if rel in excluded_binary_paths: continue",
  "        if any(part.startswith('.') or part in excluded for part in parts): continue",
  "        lower = name.lower()",
  "        if lower in sensitive or lower.startswith(('.env', 'credentials.', 'secret.')) or lower.endswith(('.pem', '.key', '.p12', '.pfx', '.p8', '.jks', '.keystore')): continue",
  "        try: raw = path.read_bytes(); text = raw.decode('utf-8')",
  "        except Exception: complete = False; continue",
  "        if b'\\x00' in raw: complete = False; continue",
  "        if len(raw) > 262144 or total + len(raw) > 4194304 or len(files) >= 300:",
  "            complete = False; continue",
  "        files.append({'path': rel, 'content': text, 'sha256': hashlib.sha256(raw).hexdigest(), 'size': len(raw)})",
  "        total += len(raw)",
  "print(json.dumps({'files': files, 'artifacts': artifacts, 'totalBytes': total, 'complete': complete}, ensure_ascii=False, separators=(',', ':')))"
].join("\n");


const CAPTURE_BUILD_ARTIFACTS_SCRIPT = [
  "import base64, hashlib, json, os, pathlib, sys",
  "workspace = pathlib.Path('/workspace').resolve()",
  "data = json.load(sys.stdin)",
  "files, total, complete = [], 0, True",
  "max_files, max_file, max_total = 100, 2097152, 8388608",
  "prefix = data.get('root') if isinstance(data, dict) else ''",
  "prefix = prefix if isinstance(prefix, str) and prefix and '/' not in prefix and prefix not in ('.', '..') else ''",
  "output_base = workspace / prefix if prefix else workspace",
  "for output_root in ('dist', 'build'):",
  "    root = output_base / output_root",
  "    if not root.exists(): continue",
  "    if root.is_symlink() or not root.is_dir(): complete = False; continue",
  "    for base, dirs, names in os.walk(root, followlinks=False):",
  "        current = pathlib.Path(base)",
  "        kept = []",
  "        for name in sorted(dirs):",
  "            child = current / name",
  "            if name.startswith('.'): continue",
  "            if child.is_symlink(): complete = False; continue",
  "            kept.append(name)",
  "        dirs[:] = kept",
  "        for name in sorted(names):",
  "            path = current / name",
  "            if path.is_symlink() or not path.is_file(): complete = False; continue",
  "            if name.startswith('.') or name.lower().endswith('.map'): continue",
  "            rel = path.relative_to(output_base).as_posix()",
  "            try: raw = path.read_bytes()",
  "            except Exception: complete = False; continue",
  "            if len(raw) > max_file or total + len(raw) > max_total or len(files) >= max_files:",
  "                complete = False; continue",
  "            files.append({'path': rel, 'sha256': hashlib.sha256(raw).hexdigest(), 'size': len(raw), 'contentBase64': base64.b64encode(raw).decode('ascii')})",
  "            total += len(raw)",
  "print(json.dumps({'complete': complete, 'files': files}, separators=(',', ':')))"
].join("\n");

function validateTerminalInput({ command, cwd = "/workspace", timeoutSeconds = DEFAULT_TERMINAL_TIMEOUT_SECONDS, session = false } = {}) {
  if (typeof command !== "string" || !command.trim() || command.length > 20_000) {
    throw new Error("TERMINAL_COMMAND_INVALID");
  }
  validateTerminalCwd(cwd);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > MAX_TERMINAL_TIMEOUT_SECONDS) {
    throw new Error("TERMINAL_TIMEOUT_INVALID");
  }
  return { command, cwd, timeoutSeconds, session: session === true };
}

function validateCapturePaths(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 4) throw new Error("TERMINAL_CAPTURE_INVALID");
  return value.map(path => {
    if (typeof path !== "string" || !/^\/workspace\/[A-Za-z0-9._\/-]{1,240}$/.test(path) || path.split("/").includes("..")) {
      throw new Error("TERMINAL_CAPTURE_INVALID");
    }
    return path;
  });
}

function safeWorkspacePath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes("\\") ||
      value.split("/").some(part => !part || part === "." || part === ".." || part.startsWith("."))) return false;
  const parts = value.split("/");
  return isUserProjectWorkspacePath(value);
}

function snapshotRecord(value) {
  if (typeof value === "string" && value) return { id: value, imageIdentity: null };
  if (value && typeof value === "object" && typeof value.id === "string" && value.id) {
    return {
      id: value.id,
      imageIdentity: typeof value.imageIdentity === "string" && /^[a-f0-9]{64}$/.test(value.imageIdentity)
        ? value.imageIdentity : null
    };
  }
  return null;
}

function toolchainIdentity(toolchain) {
  return createHash("sha256").update(canonicalJson(toolchain)).digest("hex");
}

function byteStream(value) {
  const bytes = encoder.encode(JSON.stringify(value));
  return new ReadableStream({
    start(controller) { controller.enqueue(bytes); controller.close(); }
  });
}

async function runPython(container, script, input) {
  const process = await container.exec(["python3", "-c", script], {
    cwd: "/workspace",
    stdin: byteStream(input),
  });
  const output = await process.output();
  if (output.exitCode !== 0) {
    throw new Error("WORKSPACE_SYNC_FAILED:" + decoder.decode(output.stderr).slice(-1000));
  }
  return decoder.decode(output.stdout);
}

/**
 * One isolated computer and one persistent Browser Run session per browser-held project key.
 * The Worker sends only project source files; its bindings and signing secrets never enter the VM.
 */
export class NyaNinjaExecutionAgent extends Agent {
  terminalQueue = Promise.resolve();
  browserQueue = Promise.resolve();
  browser = new Browser({
    provider: browserRun(this.env.BROWSER, { keepAliveMs: BROWSER_KEEP_ALIVE_MS, ...this.previewHostOptions() })
  });

  /**
   * http://preview.internal/ in the browser reaches the dev server the agent started in this container
   * (terminal_job with a port). Configured only when the Worker exports InternalHostRouter; otherwise the
   * browser runs exactly as before.
   */
  previewHostOptions() {
    const router = this.ctx?.exports?.InternalHostRouter;
    // NYANINJA_PREVIEW_HOST=off is the switch to run the browser without internal hostnames.
    if (typeof router !== "function" || !this.ctx?.container || this.env?.NYANINJA_PREVIEW_HOST === "off") return {};
    return {
      internalHosts: {
        router,
        hosts: {
          "preview.internal": {
            description: "The dev server NyaNinja started in its Linux computer (terminal_job with a port).",
            fetch: request => this.fetchPreview(request)
          }
        }
      }
    };
  }

  async fetchPreview(request) {
    const port = await this.ctx.storage.get(PREVIEW_PORT_KEY);
    const container = this.ctx.container;
    const text = (status, body) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    if (!Number.isInteger(port)) return text(503, "No preview server is registered. Start one with terminal_job (action start, background, with its port).");
    if (!container?.running) return text(503, "The Linux computer is not running, so the preview server on port " + port + " is gone. Start it again.");
    const url = new URL(request.url);
    // localhost as the Host keeps dev servers with host checks (Vite allowedHosts) answering.
    const forwarded = new Request("http://localhost:" + port + url.pathname + url.search, request);
    try { return await container.getTcpPort(port).fetch(forwarded); }
    catch { return text(502, "Nothing answered on port " + port + ". The server may have stopped, or it listens on 127.0.0.1 only: bind it to 0.0.0.0."); }
  }

  async probePreview(port, waitMs = 0) {
    const container = this.ctx.container;
    const deadline = Date.now() + Math.max(0, waitMs);
    let error = null;
    while (true) {
      try {
        const response = await container.getTcpPort(port).fetch("http://localhost:" + port + "/", { signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        return { reachable: true, status: response.status };
      } catch (caught) { error = String(caught?.message ?? caught).slice(0, 160); }
      if (Date.now() >= deadline) return { reachable: false, error };
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  constructor(ctx, env) {
    super(ctx, env);
    this.lifecycle.use(this.browser);
    this.browserTabScopeStore = createBrowserTabScopeStore({
      storage: ctx.storage,
      assertMissionRunFence: fence => this.assertMissionRunFence(fence)
    });
    this.browserResumeUrlStore = createBrowserResumeUrlStore({
      storage: ctx.storage,
      assertMissionRunFence: fence => this.assertMissionRunFence(fence)
    });
    this.browserTakeoverStore = createBrowserTakeoverStore({
      storage: ctx.storage,
      assertMissionRunFence: fence => this.assertMissionRunFence(fence)
    });
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(TERMINAL_IDLE_TIMEOUT_MS));
    }
    this.ensureSnapshotScheduler();
  }

  ensureSnapshotScheduler() {
    if (this.snapshotScheduler) return this.snapshotScheduler;
    this.snapshotScheduler = createContainerSnapshotScheduler({
      takeSnapshot: async () => {
        const container = this.ctx.container;
        if (!container?.running) throw new Error("CONTAINER_NOT_RUNNING");
        return container.snapshotContainer({ name: CONTAINER_SNAPSHOT_NAME });
      },
      persistSnapshot: async snapshot => {
        const cache = await this.ctx.storage.get(TOOLCHAIN_CACHE_KEY);
        await this.ctx.storage.put(TERMINAL_SNAPSHOT_KEY, {
          schema: TERMINAL_SNAPSHOT_SCHEMA,
          id: snapshot.id,
          imageIdentity: typeof cache?.imageIdentity === "string" ? cache.imageIdentity : null,
          capturedAt: Date.now()
        });
      },
      waitUntil: typeof this.ctx?.waitUntil === "function" ? promise => this.ctx.waitUntil(promise) : null
    });
    return this.snapshotScheduler;
  }

  async flushContainerSnapshot() {
    return this.ensureSnapshotScheduler().flushIfDirty();
  }

  async deriveAdaptiveShellBudget(planMaxParallelism = 4) {
    try {
      const telemetry = await this.getMissionConcurrencyTelemetry();
      return deriveAdaptiveShellBudget({ telemetry, planMaxParallelism });
    } catch {
      return deriveAdaptiveShellBudget({ telemetry: null, planMaxParallelism });
    }
  }

  #readCapacity = createCapacityReader(() => this.ctx.container);

  async readRunningComputerCapacity() {
    return this.#readCapacity();
  }

  /**
   * Direct, consented terminal execution for MCP (ChatGPT etc.).
   * No Grok inference, no mission fence. Reuses the persistent Linux container,
   * terminal session engine, workspace isolation and redaction.
   * Caller must have already authorized the terminal.execute grant.
   */
  async executeDelegatedTerminal({ command, cwd = "/workspace", timeoutSeconds = 60, session = true } = {}) {
    const validated = validateTerminalInput({
      command,
      cwd,
      timeoutSeconds: Number.isInteger(timeoutSeconds) ? timeoutSeconds : 60,
      session
    });
    if (validated.timeoutSeconds > 120) throw new Error("TERMINAL_TIMEOUT_INVALID");
    if (validated.command.length > 8000) throw new Error("TERMINAL_COMMAND_INVALID");
    const execution = this.terminalQueue.then(async () => {
      const container = await this.ensureContainer();
      const explicitCwd = validated.cwd === "/workspace" ? "" : validated.cwd;
      const process = await container.exec([
        "setsid", "--wait", "timeout", "--signal=TERM", "--kill-after=5", String(validated.timeoutSeconds),
        "bash", "-lc", TERMINAL_SESSION_WRAPPER, "nyaninja", validated.command, explicitCwd
      ], { cwd: validated.cwd });
      const [stdoutCaptured, stderrCaptured, exitCode] = await Promise.all([
        readHeadTail(process.stdout, MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_OUTPUT_BYTES * 2),
        readHeadTail(process.stderr, MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_OUTPUT_BYTES * 2),
        Promise.resolve(process.exitCode).then(code => Number.isInteger(code) && code >= 0 && code <= 255 ? code : null)
      ]);
      let sessionCwd = null;
      try {
        const probe = await container.exec(["bash", "-c", 'cat "${NYANINJA_STATE:-/root/.nyaninja}/session/cwd"'], { cwd: "/workspace" });
        const out = await probe.output();
        if (out.exitCode === 0) sessionCwd = decoder.decode(out.stdout).trim().slice(0, 240) || null;
      } catch {}
      let workspacePersistence = "snapshot_failed";
      try {
        const result = await this.ensureSnapshotScheduler().afterMutation();
        workspacePersistence = result.workspacePersistence ?? "unknown";
      } catch {
        // A command may have succeeded even when persistence failed. Never replay it here.
      }
      return {
        exitCode,
        stdout: { text: redactTerminalOutput(terminalText(stdoutCaptured)), truncated: stdoutCaptured.truncated === true },
        stderr: { text: redactTerminalOutput(terminalText(stderrCaptured)), truncated: stderrCaptured.truncated === true },
        sessionCwd,
        workspacePersistence,
        workspacePersistent: workspacePersistence === "durable"
      };
    });
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  /** Live resource view used by Mission scheduling; measurements come from this project's Linux cgroup. */
  async getMissionConcurrencyTelemetry(context = {}) {
    const container = await this.ensureContainer();
    const telemetry = JSON.parse(await runPython(container, EXECUTION_CAPACITY_SCRIPT, {}));
    if (!Number.isInteger(telemetry.cpuSlots) || telemetry.cpuSlots < 1 ||
        !Number.isSafeInteger(telemetry.availableMemoryBytes) || telemetry.availableMemoryBytes < 1 ||
        !Number.isSafeInteger(telemetry.memoryPerTaskBytes) || telemetry.memoryPerTaskBytes < 1 ||
        !Number.isInteger(telemetry.runnerSlots) || telemetry.runnerSlots < 0 ||
        !Number.isInteger(telemetry.activeCpuProcesses) || telemetry.activeCpuProcesses < 0 ||
        (telemetry.diskFreeBytes !== undefined && (!Number.isSafeInteger(telemetry.diskFreeBytes) || telemetry.diskFreeBytes < 0)) ||
        (telemetry.diskPerTaskBytes !== undefined && (!Number.isSafeInteger(telemetry.diskPerTaskBytes) || telemetry.diskPerTaskBytes < 1)) ||
        typeof telemetry.runtimeId !== "string" || !telemetry.runtimeId ||
        !Number.isSafeInteger(telemetry.observedAtMs) ||
        Date.now() - telemetry.observedAtMs > 15_000) {
      throw new Error("EXECUTION_CAPACITY_TELEMETRY_INVALID");
    }
    const runtimeId = typeof context?.projectId === "string" && context.projectId
      ? context.projectId : telemetry.runtimeId;
    return { ...telemetry, runtimeId };
  }

  /** Receipt-ready Linux observation. This does not authorize tools or claim success. */
  async observeComputer(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lifecycle = this.containerLifecycle ?? { restoredFromSnapshot: false, processesPreserved: true, reported: true };
      const reportRestore = lifecycle.restoredFromSnapshot === true && lifecycle.reported !== true;
      const cached = await this.ctx.storage.get(TOOLCHAIN_CACHE_KEY);
      const instanceForReuse = await this.readContainerInstance();
      const requiredToolchain = ["node", "npm", "python3", "numpy", "git", "ffmpeg", "blender", "mujoco", "mujocoPython", "godot", "blenderPython", "blenderNumpy"];
      const reuseToolchain = !reportRestore &&
        cached?.schema === TOOLCHAIN_CACHE_SCHEMA &&
        Array.isArray(cached.toolchain) && cached.toolchain.length > 0 && cached.toolchain.length <= 12 &&
        requiredToolchain.every(name => cached.toolchain.some(tool => tool?.name === name)) &&
        typeof cached.containerInstanceId === "string" &&
        cached.containerInstanceId.length > 0 &&
        cached.containerInstanceId === instanceForReuse?.instanceId;
      await this.flushContainerSnapshot();
      const observed = JSON.parse(await runPython(container, COMPUTER_OBSERVE_SCRIPT, reuseToolchain ? { toolchain: cached.toolchain } : {}));
      if (observed?.schema !== "nyaninja/linux-computer-observation/v1" ||
          !Number.isInteger(observed.cpuSlots) || observed.cpuSlots < 1 ||
          !Number.isSafeInteger(observed.availableMemoryBytes) || observed.availableMemoryBytes < 1 ||
          !Number.isSafeInteger(observed.diskFreeBytes) || observed.diskFreeBytes < 0 ||
          !Number.isSafeInteger(observed.diskTotalBytes) || observed.diskTotalBytes < 1 ||
          !Array.isArray(observed.jobs) || observed.jobs.length > 12 ||
          !Array.isArray(observed.toolchain) || observed.toolchain.length > 12) {
        throw new Error("COMPUTER_OBSERVATION_INVALID");
      }
      const toolchain = observed.toolchain.slice(0, 12).map(tool => ({
        name: typeof tool?.name === "string" ? tool.name.slice(0, 32) : null,
        available: tool?.available === true,
        version: typeof tool?.version === "string" ? tool.version.slice(0, 80) : null,
        path: typeof tool?.path === "string" ? tool.path.slice(0, 160) : null
      }));
      const imageIdentity = toolchainIdentity(toolchain);
      const toolchainReused = reuseToolchain && observed.toolchainReused === true;
      const instance = await this.readContainerInstance();
      if (toolchainReused &&
          instance?.instanceId !== instanceForReuse?.instanceId) {
        throw new Error("COMPUTER_OBSERVATION_INSTANCE_CHANGED");
      }
      const workerRevision = typeof this.env?.CF_VERSION_METADATA?.tag === "string" ? this.env.CF_VERSION_METADATA.tag : null;
      const workerVersionId = typeof this.env?.CF_VERSION_METADATA?.id === "string" ? this.env.CF_VERSION_METADATA.id : null;
      const worlds = await this.ctx.storage.get(PROJECT_WORLDS_KEY);
      const laboratoryWorldId = worlds && typeof worlds === "object" && worlds.worlds && typeof worlds.worlds === "object"
        ? Object.keys(worlds.worlds)[0] ?? null : null;
      const workspaceRevision = await this.ctx.storage.get(LAST_WORKSPACE_REVISION_KEY);
      const previewScriptSha256 = typeof observed.previewScriptSha256 === "string" && /^[a-f0-9]{64}$/.test(observed.previewScriptSha256)
        ? observed.previewScriptSha256 : null;
      const blenderAvailable = toolchain.some(tool => tool.name === "blender" && tool.available === true);
      const executionIdentity = composeExecutionIdentity({
        workerRevision,
        workerVersionId,
        containerImageDigest: typeof observed.containerImageDigest === "string" && /^[a-f0-9]{64}$/.test(observed.containerImageDigest)
          ? observed.containerImageDigest : null,
        containerImageDigestSource: typeof observed.containerImageDigest === "string" && /^[a-f0-9]{64}$/.test(observed.containerImageDigest)
          ? (typeof observed.containerImageDigestSource === "string" ? observed.containerImageDigestSource : "observed_container_image")
          : "unknown",
        containerInstanceId: instance?.instanceId ?? null,
        containerStartedWorkerRevision: instance?.workerRevisionAtStart ?? null,
        laboratoryWorldId,
        toolchainIdentity: imageIdentity,
        previewScriptSha256,
        workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
        blenderAvailable
      });
      const compatibility = inspectExecutionCompatibility(executionIdentity, { requiredExecutables: ["blender"] });
      const replacement = inspectContainerReplacement({
        running: container.running === true,
        activeRunnerJobs: observed.activeRunnerJobs,
        snapshotPresent: Boolean(snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY))?.id),
        projectDataDurable: true
      });
      const body = {
        schema: observed.schema,
        cpuSlots: observed.cpuSlots,
        cpuQuota: typeof observed.cpuQuota === "string" ? observed.cpuQuota.slice(0, 40) : null,
        activeCpuProcesses: observed.activeCpuProcesses,
        availableMemoryBytes: observed.availableMemoryBytes,
        memoryLimitBytes: Number.isSafeInteger(observed.memoryLimitBytes) ? observed.memoryLimitBytes : null,
        memoryCurrentBytes: Number.isSafeInteger(observed.memoryCurrentBytes) ? observed.memoryCurrentBytes : null,
        memoryPerTaskBytes: observed.memoryPerTaskBytes,
        runnerSlots: observed.runnerSlots,
        activeRunnerJobs: observed.activeRunnerJobs,
        cpuPressure: observed.cpuPressure ?? null,
        memoryPressure: observed.memoryPressure ?? null,
        diskFreeBytes: observed.diskFreeBytes,
        diskTotalBytes: observed.diskTotalBytes,
        os: typeof observed.os === "string" ? observed.os.slice(0, 80) : null,
        arch: typeof observed.arch === "string" ? observed.arch.slice(0, 40) : null,
        jobs: observed.jobs.slice(0, 12).map(job => ({
          jobId: typeof job?.jobId === "string" ? job.jobId.slice(0, 16) : null,
          name: typeof job?.name === "string" ? job.name.slice(0, 60) : null,
          state: typeof job?.state === "string" ? job.state.slice(0, 16) : "unknown",
          exitCode: Number.isSafeInteger(job?.exitCode) ? job.exitCode : null,
          port: Number.isInteger(job?.port) ? job.port : null
        })),
        toolchain,
        imageIdentity,
        toolchainIdentity: imageIdentity,
        toolchainReused,
        snapshotId: typeof lifecycle.snapshotId === "string" ? lifecycle.snapshotId.slice(0, 120) : null,
        restoredFromSnapshot: reportRestore,
        processesPreserved: reportRestore ? false : true,
        workerRevision: executionIdentity.workerRevision,
        workerVersionId: executionIdentity.workerVersionId,
        containerImageDigest: executionIdentity.containerImageDigest,
        containerImageDigestSource: executionIdentity.containerImageDigestSource,
        containerInstanceId: executionIdentity.containerInstanceId,
        containerStartedWorkerRevision: executionIdentity.containerStartedWorkerRevision,
        laboratoryWorldId: executionIdentity.laboratoryWorldId,
        previewScriptSha256,
        workspaceRevision: executionIdentity.workspaceRevision,
        blenderAvailable,
        hostname: typeof observed.hostname === "string" ? observed.hostname.slice(0, 80) : null,
        executionIdentity,
        compatibility,
        replacement
      };
      await this.ctx.storage.put(TOOLCHAIN_CACHE_KEY, {
        schema: TOOLCHAIN_CACHE_SCHEMA,
        imageIdentity,
        containerInstanceId: executionIdentity.containerInstanceId,
        previewScriptSha256,
        laboratoryWorldId,
        toolchain,
        observedAt: Date.now()
      });
      const storedSnapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
      if (storedSnapshot) {
        await this.ctx.storage.put(TERMINAL_SNAPSHOT_KEY, {
          schema: TERMINAL_SNAPSHOT_SCHEMA,
          id: storedSnapshot.id,
          imageIdentity,
          capturedAt: Date.now()
        });
      }
      if (guard) await guard.assertCurrent();
      const receipt = {
        ...body,
        digest: createHash("sha256").update(canonicalJson(body)).digest("hex"),
        observedAt: Date.now()
      };
      if (reportRestore) lifecycle.reported = true;
      return receipt;
    } finally {
      guard?.close();
    }
  }

  inspectDependencyReuse(input = {}) {
    this.dependencyQueue ??= Promise.resolve();
    const execution = this.dependencyQueue.then(() => this.inspectDependencyReuseSerial(input));
    this.dependencyQueue = execution.catch(() => undefined);
    return execution;
  }

  async inspectDependencyReuseSerial({
    identity, buildRoot = "", workspaceSnapshot = null, binaryAssets = [], missionFence = null
  } = {}) {
    if (typeof identity !== "string" || !/^[a-f0-9]{64}$/.test(identity)) {
      throw new Error("DEPENDENCY_PREPARATION_IDENTITY_INVALID");
    }
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
      const stamp = await this.ctx.storage.get(DEPENDENCY_STAMP_KEY);
      const cwd = buildRoot ? "/workspace/" + buildRoot : "/workspace";
      const probe = await container.exec(["python3", "-c",
        "import os,sys; root=sys.argv[1]; print('1' if os.path.isdir(os.path.join(root,'node_modules')) else '0')",
        cwd
      ], { cwd: "/workspace" });
      const output = await probe.output();
      const present = decoder.decode(output.stdout).trim() === "1";
      if (stamp?.schema !== DEPENDENCY_STAMP_SCHEMA || stamp.identity !== identity || !present) {
        return { reused: false, identity, nodeModulesPresent: present };
      }
      const collected = await this.collectWorkspace(container, Array.isArray(binaryAssets) ? binaryAssets.map(asset => asset.path) : []);
      if (guard) await guard.assertCurrent();
      return {
        reused: true,
        identity,
        success: true,
        exitCode: 0,
        stdout: "Reused previously installed dependencies for the same environment and lockfile.",
        stderr: "",
        outputTruncated: false,
        workspaceFiles: collected.files,
        workspaceExportComplete: collected.complete === true,
        cacheHit: true
      };
    } finally {
      guard?.close();
    }
  }

  recordDependencyInstall(input = {}) {
    this.dependencyQueue ??= Promise.resolve();
    const execution = this.dependencyQueue.then(() => this.recordDependencyInstallSerial(input));
    this.dependencyQueue = execution.catch(() => undefined);
    return execution;
  }

  async recordDependencyInstallSerial({ identity } = {}) {
    if (typeof identity !== "string" || !/^[a-f0-9]{64}$/.test(identity)) {
      throw new Error("DEPENDENCY_PREPARATION_IDENTITY_INVALID");
    }
    await this.ctx.storage.put(DEPENDENCY_STAMP_KEY, {
      schema: DEPENDENCY_STAMP_SCHEMA,
      identity,
      installedAt: Date.now()
    });
    return { recorded: true, identity };
  }

  async getReusableProjectBuild({ key } = {}) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return null;
    const record = await this.ctx.storage.get(BUILD_REUSE_KEY);
    if (record?.schema !== BUILD_REUSE_SCHEMA || record.key !== key || typeof record.artifactDigest !== "string") return null;
    const manifest = await this.getBuildArtifactManifest({ artifactDigest: record.artifactDigest });
    if (!manifest || manifest.artifactDigest !== record.artifactDigest) return null;
    return { ...record, cacheHit: true, artifactManifest: manifest };
  }

  async recordReusableProjectBuild({ key, artifactDigest, planDigest, environmentDigest } = {}) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key) ||
        typeof artifactDigest !== "string" || !/^[a-f0-9]{64}$/.test(artifactDigest)) {
      throw new Error("PROJECT_BUILD_REUSE_INVALID");
    }
    const manifest = await this.getBuildArtifactManifest({ artifactDigest });
    if (!manifest) throw new Error("PROJECT_BUILD_REUSE_ARTIFACT_MISSING");
    await this.ctx.storage.put(BUILD_REUSE_KEY, {
      schema: BUILD_REUSE_SCHEMA,
      key,
      artifactDigest,
      planDigest: typeof planDigest === "string" ? planDigest : null,
      environmentDigest: typeof environmentDigest === "string" ? environmentDigest : null,
      recordedAt: Date.now()
    });
    return { recorded: true, key, artifactDigest };
  }

  inspectVerifiedBuildReuse(input = {}) {
    this.dependencyQueue ??= Promise.resolve();
    const execution = this.dependencyQueue.then(() => this.inspectVerifiedBuildReuseSerial(input));
    this.dependencyQueue = execution.catch(() => undefined);
    return execution;
  }

  async inspectVerifiedBuildReuseSerial({
    key, buildRoot = "", workspaceSnapshot = null, binaryAssets = [], missionFence = null
  } = {}) {
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) {
      throw new Error("VERIFIED_BUILD_IDENTITY_INVALID");
    }
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const reusable = await this.getReusableProjectBuild({ key });
      if (!reusable) return { reused: false, identity: key, independentVerificationRequired: true };
      const container = await this.ensureContainer();
      await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
      const cwd = buildRoot ? "/workspace/" + buildRoot : "/workspace";
      const probe = await container.exec(["python3", "-c",
        "import os,sys; root=sys.argv[1]; print('1' if os.path.isdir(os.path.join(root,'dist')) or os.path.isdir(os.path.join(root,'build')) else '0')",
        cwd
      ], { cwd: "/workspace" });
      const output = await probe.output();
      const present = decoder.decode(output.stdout).trim() === "1";
      if (!present) return { reused: false, identity: key, distPresent: false, independentVerificationRequired: true };
      const collected = await this.collectWorkspace(container, Array.isArray(binaryAssets) ? binaryAssets.map(asset => asset.path) : []);
      if (guard) await guard.assertCurrent();
      return {
        reused: true,
        identity: key,
        independentVerificationRequired: true,
        success: true,
        exitCode: 0,
        stdout: "Reused a previously verified build output for the same environment, plan and workspace. Tests still run.",
        stderr: "",
        outputTruncated: false,
        workspaceFiles: collected.files,
        workspaceExportComplete: collected.complete === true,
        cacheHit: true,
        artifactDigest: reusable.artifactDigest
      };
    } finally {
      guard?.close();
    }
  }

  executeTerminal(input = {}, workspaceSnapshot = null, binaryAssets = [], missionFence = null) {
    const execution = this.terminalQueue.then(() =>
      this.executeTerminalSerial(input, workspaceSnapshot, binaryAssets, missionFence));
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  async assertMissionRunFence(fence) {
    if (!fence || typeof fence.projectId !== "string" || !/^[a-f0-9]{32}$/.test(fence.projectId) ||
        typeof fence.missionId !== "string" || typeof fence.runId !== "string" ||
        typeof fence.attemptId !== "string" || !Number.isSafeInteger(fence.generation) || fence.generation < 1) {
      throw new Error("MISSION_RUN_FENCE_REQUIRED");
    }
    const coordinator = this.env.REPAIR_COORDINATOR?.getByName(fence.projectId);
    if (!coordinator || typeof coordinator.assertMissionRunFence !== "function") {
      throw new Error("MISSION_RUN_FENCE_COORDINATOR_UNAVAILABLE");
    }
    await coordinator.assertMissionRunFence({
      missionId: fence.missionId, runId: fence.runId, attemptId: fence.attemptId,
      generation: fence.generation, now: Date.now()
    });
    return true;
  }

  async createMissionFenceGuard(fence, pollMs = 1000) {
    await this.assertMissionRunFence(fence);
    const controller = new AbortController();
    let closed = false;
    let checking = false;
    let failure = null;
    const timer = setInterval(async () => {
      if (closed || checking || controller.signal.aborted) return;
      checking = true;
      try { await this.assertMissionRunFence(fence); }
      catch (error) {
        failure = error;
        controller.abort(new Error("MISSION_RUN_FENCE_REJECTED"));
      } finally { checking = false; }
    }, pollMs);
    return {
      signal: controller.signal,
      assertCurrent: async () => {
        if (controller.signal.aborted) throw failure ?? new Error("MISSION_RUN_FENCE_REJECTED");
        await this.assertMissionRunFence(fence);
      },
      close: () => { closed = true; clearInterval(timer); }
    };
  }

  async terminateProcessGroup(container, pid) {
    if (!Number.isSafeInteger(pid) || pid < 1) return;
    // Commands are launched in a dedicated session; signal the whole process group,
    // not only the timeout/bash parent returned by container.exec().
    try { await container.exec(["kill", "-TERM", "--", "-" + pid], { cwd: "/workspace" }); } catch {}
    await new Promise(resolve => setTimeout(resolve, 1500));
    try { await container.exec(["kill", "-KILL", "--", "-" + pid], { cwd: "/workspace" }); } catch {}
  }

  async ensureContainer() {
    const container = this.ctx.container;
    if (!container) throw new Error("NYANINJA_LINUX_CONTAINER_NOT_CONFIGURED");
    if (!container.running) {
      const snapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
      const instance = this.env?.NYANINJA_EXECUTION_INSTANCE ?? "standard-2";
      if (!["standard-2", "standard-3", "standard-4"].includes(instance)) {
        throw new Error("NYANINJA_EXECUTION_INSTANCE_INVALID");
      }
      const common = {
        entrypoint: ["sleep", "infinity"],
        enableInternet: true,
        instance
      };
      let restoredFromSnapshot = false;
      if (snapshot?.id) {
        try {
          await container.start({ ...common, containerSnapshot: { id: snapshot.id } });
          restoredFromSnapshot = true;
        } catch (error) {
          // Transport and capacity failures must not discard the only recovery point.
          if (!['SNAPSHOT_EXPIRED', 'SNAPSHOT_NOT_FOUND'].includes(error?.code)) {
            throw new Error("CONTAINER_SNAPSHOT_RESTORE_UNCONFIRMED", { cause: error });
          }
          if (typeof this.ctx.storage.delete === "function") await this.ctx.storage.delete(TERMINAL_SNAPSHOT_KEY);
          else await this.ctx.storage.put(TERMINAL_SNAPSHOT_KEY, null);
          await this.ctx.storage.put(TOOLCHAIN_CACHE_KEY, null);
          await this.markStoredWorldSnapshots({
            id: snapshot.id,
            status: "expired",
            imageIdentity: snapshot.imageIdentity ?? null
          });
          await container.start({
            ...common,
            image: container.images?.base ?? "cloudflare/debian-trixie"
          });
        }
      } else {
        await this.ctx.storage.put(TOOLCHAIN_CACHE_KEY, null);
        await container.start({
          ...common,
          image: container.images?.base ?? "cloudflare/debian-trixie"
        });
      }
      this.containerLifecycle = {
        restoredFromSnapshot,
        processesPreserved: false,
        snapshotId: restoredFromSnapshot ? snapshot.id : null,
        reported: false
      };
      await this.recordContainerInstance({ restoredFromSnapshot, started: true });
    } else if (!this.containerLifecycle) {
      this.containerLifecycle = { restoredFromSnapshot: false, processesPreserved: true, snapshotId: null, reported: true };
      await this.recordContainerInstance({ restoredFromSnapshot: false, started: false });
    }
    await container.setInactivityTimeout(TERMINAL_IDLE_TIMEOUT_MS);
    return container;
  }

  workerRevision() {
    return typeof this.env?.CF_VERSION_METADATA?.tag === "string" && /^[a-f0-9]{40}$/i.test(this.env.CF_VERSION_METADATA.tag)
      ? this.env.CF_VERSION_METADATA.tag.toLowerCase() : null;
  }

  async readContainerInstance() {
    const stored = await this.ctx.storage.get(CONTAINER_INSTANCE_KEY);
    if (!stored || stored.schema !== CONTAINER_INSTANCE_SCHEMA || typeof stored.instanceId !== "string") return null;
    return stored;
  }

  async recordContainerInstance({ restoredFromSnapshot = false, started = false } = {}) {
    const existing = await this.readContainerInstance();
    if (!started && existing) return existing;
    const startedAt = Date.now();
    const durableId = typeof this.ctx?.id?.toString === "function" ? this.ctx.id.toString() : "execution";
    const instanceId = createHash("sha256").update(durableId + ":" + startedAt + ":" + (started ? "start" : "observed")).digest("hex");
    const record = {
      schema: CONTAINER_INSTANCE_SCHEMA,
      instanceId,
      startedAt,
      restoredFromSnapshot: restoredFromSnapshot === true,
      workerRevisionAtStart: this.workerRevision(),
      autoDestroy: false
    };
    await this.ctx.storage.put(CONTAINER_INSTANCE_KEY, record);
    return record;
  }

  async currentExecutionIdentity() {
    const instance = await this.readContainerInstance();
    const cache = await this.ctx.storage.get(TOOLCHAIN_CACHE_KEY);
    const workspaceRevision = await this.ctx.storage.get(LAST_WORKSPACE_REVISION_KEY);
    const worlds = await this.ctx.storage.get(PROJECT_WORLDS_KEY);
    const laboratoryWorldId = typeof cache?.laboratoryWorldId === "string" ? cache.laboratoryWorldId
      : worlds && typeof worlds === "object" && worlds.worlds && typeof worlds.worlds === "object"
        ? Object.keys(worlds.worlds)[0] ?? null : null;
    return composeExecutionIdentity({
      workerRevision: this.workerRevision(),
      workerVersionId: typeof this.env?.CF_VERSION_METADATA?.id === "string" ? this.env.CF_VERSION_METADATA.id : null,
      containerImageDigest: null,
      containerImageDigestSource: "unknown",
      containerInstanceId: instance?.instanceId ?? null,
      containerStartedWorkerRevision: instance?.workerRevisionAtStart ?? null,
      laboratoryWorldId,
      toolchainIdentity: typeof cache?.imageIdentity === "string" ? cache.imageIdentity : null,
      previewScriptSha256: typeof cache?.previewScriptSha256 === "string" ? cache.previewScriptSha256 : null,
      workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
      blenderAvailable: Array.isArray(cache?.toolchain) && cache.toolchain.some(tool => tool?.name === "blender" && tool.available === true)
    });
  }

  async inspectRunningContainerReplacement() {
    const container = this.ctx.container;
    const snapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
    return inspectContainerReplacement({
      running: container?.running === true,
      activeRunnerJobs: 0,
      snapshotPresent: Boolean(snapshot?.id),
      projectDataDurable: true
    });
  }

  async importWorkspace(container, snapshot, binaryAssets = []) {
    if (!snapshot) return { imported: 0, revision: null };
    if (snapshot.schema !== "nyaninja/project-execution-snapshot/v1" ||
        !Array.isArray(snapshot.files) || snapshot.files.length > MAX_WORKSPACE_FILES ||
        !Number.isSafeInteger(snapshot.totalBytes) || snapshot.totalBytes > MAX_WORKSPACE_BYTES ||
        !Array.isArray(binaryAssets) || binaryAssets.length > MAX_BINARY_ASSET_IMPORT_FILES) {
      throw new Error("WORKSPACE_SNAPSHOT_INVALID");
    }
    let total = 0;
    assertWorkspaceSnapshotPaths(snapshot.files);
    const files = snapshot.files.map(file => {
      if (typeof file.path !== "string" || file.path.startsWith("/") || file.path.includes("\\") ||
          file.path.split("/").some(part => !part || part === "." || part === "..") ||
          typeof file.content !== "string" || typeof file.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(file.sha256)) {
        throw new Error("WORKSPACE_SNAPSHOT_FILE_INVALID");
      }
      const size = encoder.encode(file.content).byteLength;
      total += size;
      if (size > MAX_WORKSPACE_FILE_BYTES ||
          createHash("sha256").update(file.content).digest("hex") !== file.sha256) {
        throw new Error("WORKSPACE_SNAPSHOT_HASH_OR_SIZE_INVALID");
      }
      return { path: file.path, content: file.content, sha256: file.sha256 };
    });
    if (total !== snapshot.totalBytes || total > MAX_WORKSPACE_BYTES) {
      throw new Error("WORKSPACE_SNAPSHOT_SIZE_MISMATCH");
    }
    const currentPaths = new Set(files.map(file => file.path));
    let binaryTotal = 0;
    const validatedBinaryAssets = binaryAssets.map(asset => {
      if (!asset || typeof asset.path !== "string" || !asset.path.startsWith("public/assets/") ||
          !safeWorkspacePath(asset.path) || typeof asset.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(asset.sha256) || typeof asset.contentBase64 !== "string") {
        throw new Error("WORKSPACE_BINARY_ASSET_INVALID");
      }
      const decoded = decodeCanonicalBase64(asset.contentBase64, MAX_BINARY_ASSET_IMPORT_BYTES);
      if (!decoded.ok) throw new Error("WORKSPACE_BINARY_ASSET_BASE64_INVALID");
      const bytes = Buffer.from(decoded.bytes);
      if (createHash("sha256").update(bytes).digest("hex") !== asset.sha256 || currentPaths.has(asset.path)) {
        throw new Error("WORKSPACE_BINARY_ASSET_HASH_OR_PATH_INVALID");
      }
      binaryTotal += bytes.byteLength;
      if (binaryTotal > MAX_BINARY_ASSET_IMPORT_BYTES) throw new Error("WORKSPACE_BINARY_ASSET_IMPORT_LIMIT_EXCEEDED");
      return { path: asset.path, sha256: asset.sha256, contentBase64: asset.contentBase64 };
    });
    const currentBinaryPaths = new Set(validatedBinaryAssets.map(asset => asset.path));
    if (currentBinaryPaths.size !== validatedBinaryAssets.length) throw new Error("WORKSPACE_BINARY_ASSET_PATH_DUPLICATE");
    const priorPaths = await this.ctx.storage.get(WORKSPACE_SYNC_PATHS_KEY) ?? [];
    const priorBinaryPaths = await this.ctx.storage.get(BINARY_ASSET_SYNC_PATHS_KEY) ?? [];
    // A replacement may change its representation at the same path.
    const obsolete = path => !currentPaths.has(path) && !currentBinaryPaths.has(path);
    const remove = Array.isArray(priorPaths)
      ? priorPaths.filter(path => safeWorkspacePath(path) && obsolete(path))
      : [];
    const removeBinary = Array.isArray(priorBinaryPaths)
      ? priorBinaryPaths.filter(path => typeof path === "string" && path.startsWith("public/assets/") && safeWorkspacePath(path) && obsolete(path))
      : [];
    const output = await runPython(container, SYNC_WORKSPACE_SCRIPT, { files, remove, binaryAssets: validatedBinaryAssets, removeBinary });
    const result = JSON.parse(output);
    if (result.written !== files.length || result.removed !== remove.length ||
        result.binaryWritten !== validatedBinaryAssets.length || result.binaryRemoved !== removeBinary.length) {
      throw new Error("WORKSPACE_IMPORT_INCOMPLETE");
    }
    await this.ctx.storage.put(WORKSPACE_SYNC_PATHS_KEY, [...currentPaths]);
    await this.ctx.storage.put(BINARY_ASSET_SYNC_PATHS_KEY, [...currentBinaryPaths]);
    if (Number.isSafeInteger(snapshot.revision)) await this.ctx.storage.put(LAST_WORKSPACE_REVISION_KEY, snapshot.revision);
    return { imported: files.length, removed: remove.length, binaryImported: validatedBinaryAssets.length, binaryBytes: binaryTotal, binaryRemoved: removeBinary.length, revision: snapshot.revision };
  }

  async collectWorkspace(container, excludedBinaryPaths = []) {
    const process = await container.exec(["python3", "-c", COLLECT_WORKSPACE_SCRIPT], {
      cwd: "/workspace", stdin: byteStream({ excludePaths: excludedBinaryPaths })
    });
    const output = await process.output();
    if (output.exitCode !== 0) throw new Error("WORKSPACE_EXPORT_FAILED");
    const result = JSON.parse(decoder.decode(output.stdout));
    if (!Array.isArray(result.files) || result.files.length > MAX_WORKSPACE_FILES ||
        !Number.isSafeInteger(result.totalBytes) || result.totalBytes > MAX_WORKSPACE_BYTES) {
      throw new Error("WORKSPACE_EXPORT_INVALID");
    }
    const rejectedPaths = [];
    const safeFiles = [];
    for (const file of result.files) {
      if (typeof file.path !== "string" || typeof file.content !== "string" ||
          encoder.encode(file.content).byteLength > MAX_WORKSPACE_FILE_BYTES ||
          createHash("sha256").update(file.content).digest("hex") !== file.sha256) {
        throw new Error("WORKSPACE_EXPORT_FILE_INVALID");
      }
      if (!safeWorkspacePath(file.path)) {
        rejectedPaths.push(file.path);
        continue;
      }
      safeFiles.push(file);
    }
    result.files = safeFiles;
    result.rejectedPaths = rejectedPaths;
    result.artifacts = Array.isArray(result.artifacts)
      ? result.artifacts.filter(item => typeof item?.path === "string" && item.path.startsWith(".artifacts/") &&
        typeof item.sha256 === "string" && /^[a-f0-9]{64}$/.test(item.sha256) &&
        Number.isSafeInteger(item.size) && item.size >= 0).slice(0, 40)
      : [];
    if (rejectedPaths.length) result.complete = false;
    return result;
  }

  /** Run up to four shell-free diagnostics concurrently against one immutable workspace import. */
  executeTerminalBatch(input = {}, workspaceSnapshot = null, binaryAssets = [], missionFence = null) {
    const request = validateTerminalBatchInput(input);
    const execution = this.terminalQueue.then(async () => {
      const guard = await this.createMissionFenceGuard(missionFence);
      try {
        const container = await this.ensureContainer();
        const workspaceImport = await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
        await guard.assertCurrent();
        const shellBudget = await this.deriveAdaptiveShellBudget(4);
        const batch = await executeReadOnlyTerminalBatch({
          container, commands: request.commands,
          readHeadTail, terminalText, maxOutputBytes: MAX_TERMINAL_OUTPUT_BYTES,
          maxParallelism: Math.max(1, shellBudget.maxParallelism),
          signal: guard.signal,
          assertCurrent: guard.assertCurrent,
          terminateProcessGroup: (pid) => this.terminateProcessGroup(container, pid)
        });
      await guard.assertCurrent();
      return {
        schema: "nyaninja/terminal-batch-result/v1",
        ...batch,
        mode: "parallel_read_only",
        workspaceRevision: workspaceSnapshot?.revision ?? null,
        workspaceImport
        };
      } finally { guard.close(); }
    });
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  async executeTerminalSerial(input = {}, workspaceSnapshot = null, binaryAssets = [], missionFence = null) {
    const { command, cwd, timeoutSeconds, session } = validateTerminalInput(input);
    const capturePaths = validateCapturePaths(input?.capturePaths);
    await this.assertMissionRunFence(missionFence);
    const container = await this.ensureContainer();
    const workspaceImport = await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
    const guard = await this.createMissionFenceGuard(missionFence);
    // The chat terminal is a persistent session (cwd + exported env carry over); fixed build commands run fresh.
    const explicitCwd = typeof input.cwd === "string" ? cwd : "";
    await guard.assertCurrent();
    const injectedSecretEnv = input?.secretEnv && typeof input.secretEnv === "object" && !Array.isArray(input.secretEnv)
      ? Object.fromEntries(Object.entries(input.secretEnv).filter(([k, v]) => /^[A-Z][A-Z0-9_]{1,95}$/.test(k) && typeof v === "string"))
      : null;
    const injectedSecretNames = injectedSecretEnv ? Object.keys(injectedSecretEnv) : [];
    const injectedSecretValues = injectedSecretEnv ? Object.values(injectedSecretEnv) : [];
    const execEnv = injectedSecretNames.length > 0
      ? { ...injectedSecretEnv, NYANINJA_EPHEMERAL_ENV_NAMES: injectedSecretNames.join("|") }
      : undefined;
    let process;
    try {
      process = await container.exec([
      "setsid", "--wait", "timeout", "--signal=TERM", "--kill-after=5", String(timeoutSeconds),
      ...(session ? ["bash", "-lc", TERMINAL_SESSION_WRAPPER, "nyaninja", command, explicitCwd] : ["bash", "-lc", command])
    ], { cwd, ...(execEnv ? { env: execEnv } : {}), signal: guard.signal });
    } catch (error) {
      guard.close();
      throw error;
    }
    const onFenceAbort = () => {
      try { process.kill(9); } catch {}
      void this.terminateProcessGroup(container, process.pid);
    };
    guard.signal.addEventListener("abort", onFenceAbort, { once: true });
    if (guard.signal.aborted) onFenceAbort();
    let stdoutCaptured, stderrCaptured, exitCode;
    try {
      [stdoutCaptured, stderrCaptured, exitCode] = await Promise.all([
        readHeadTail(process.stdout, MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_OUTPUT_BYTES * 2),
        readHeadTail(process.stderr, MAX_TERMINAL_OUTPUT_BYTES, MAX_TERMINAL_OUTPUT_BYTES * 2),
        Promise.resolve(process.exitCode).then(code => Number.isInteger(code) && code >= 0 && code <= 255 ? code : null)
      ]);
      await guard.assertCurrent();
    } catch (error) {
      guard.signal.removeEventListener("abort", onFenceAbort);
      guard.close();
      throw error;
    }
    const scrub = text => injectedSecretValues.length > 0 ? scrubSecretValues(text, injectedSecretValues, "[REDACTED]") : text;
    const stdout = { text: redactTerminalOutput(scrub(terminalText(stdoutCaptured))), truncated: stdoutCaptured.truncated };
    const stderr = { text: redactTerminalOutput(scrub(terminalText(stderrCaptured))), truncated: stderrCaptured.truncated };
    let sessionCwd = null;
    if (session) {
      try {
        const probe = await container.exec(["bash", "-c", 'cat "${NYANINJA_STATE:-/root/.nyaninja}/session/cwd"'], { cwd: "/workspace" });
        const out = await probe.output();
        if (out.exitCode === 0) sessionCwd = decoder.decode(out.stdout).trim().slice(0, 240) || null;
      } catch {}
    }
    let capturedFiles = [], captureError = null;
    if (exitCode === 0 && capturePaths.length) {
      try {
        for (const path of capturePaths) {
          const captured = JSON.parse(await runPython(container, CONTAINER_FILE_SCRIPT, {
            op: "read", path, maxBytes: Math.min(MAX_UPLOAD_BYTES, 262_144)
          }));
          if (captured?.error) throw new Error(String(captured.error));
          capturedFiles.push({ ...captured, path });
        }
      } catch (error) {
        capturedFiles = [];
        captureError = String(error?.message ?? "CONTAINER_FILE_READ_FAILED").slice(0, 80);
      }
    }
    const executionIdentity = await this.currentExecutionIdentity();
    const captureManifest = capturePaths.length
      ? composeDeclaredOutputCapture({ paths: capturePaths, files: capturedFiles, captureError, executionIdentity })
      : null;
    let workspaceFiles = [], workspaceExportComplete = false, workspaceExportError = null, workspaceRejectedPaths = [];
    try {
      const collected = await this.collectWorkspace(container, Array.isArray(binaryAssets) ? binaryAssets.map(asset => asset.path) : []);
      workspaceRejectedPaths = Array.isArray(collected.rejectedPaths) ? collected.rejectedPaths : [];
      if (injectedSecretValues.length > 0 && Array.isArray(collected.files)) {
        workspaceRejectedPaths = [...workspaceRejectedPaths];
        const needles = buildSecretScrubList(injectedSecretValues);
        workspaceFiles = collected.files.filter(file => {
          const text = typeof file?.content === "string" ? file.content : "";
          if (needles.some(needle => text.includes(needle))) {
            if (typeof file?.path === "string") workspaceRejectedPaths.push(file.path);
            return false;
          }
          return true;
        });
      } else {
        workspaceFiles = collected.files;
      }
      workspaceExportComplete = collected.complete === true;
      await this.ctx.storage.put(WORKSPACE_SYNC_PATHS_KEY, workspaceFiles.map(file => file.path));
    } catch (error) {
      workspaceExportError = String(error?.message ?? "WORKSPACE_EXPORT_FAILED").slice(0, 160);
    }
    let workspacePersistence = "unknown";
    let snapshotSize = null;
    try {
      const persisted = await this.ensureSnapshotScheduler().afterMutation();
      workspacePersistence = persisted.workspacePersistence ?? "unknown";
      snapshotSize = persisted.snapshotSize ?? null;
    } catch {
      workspacePersistence = "snapshot_failed";
    }
    try { await guard.assertCurrent(); }
    finally {
      guard.signal.removeEventListener("abort", onFenceAbort);
      guard.close();
    }
    return {
      success: exitCode === 0,
      exitCode,
      cwd,
      workspaceImport,
      workspaceFiles,
      workspaceRejectedPaths,
      workspaceExportComplete,
      workspaceExportError,
      ...(capturePaths.length ? { capturedFiles, captureError, captureManifest } : {}),
      executionIdentity,
      workspacePersistence,
      snapshotSize,
      stdout: stdout.text,
      stderr: stderr.text,
      outputTruncated: stdout.truncated || stderr.truncated,
      ...(timeoutSeconds && exitCode === 124 ? { timedOut: true } : {}),
      ...(session ? { session: { cwd: sessionCwd } } : {})
    };
  }


  /** Background jobs: start/stop go through the terminal queue (they touch the workspace); reads do not wait for it. */
  async manageJob(input = {}, workspaceSnapshot = null, binaryAssets = [], missionFence = null) {
    const guard = await this.createMissionFenceGuard(missionFence);
    let abortReject;
    const aborted = new Promise((_, reject) => {
      abortReject = () => reject(new Error("MISSION_RUN_FENCE_REJECTED"));
      if (guard.signal.aborted) abortReject();
      else guard.signal.addEventListener("abort", abortReject, { once: true });
    });
    try {
      const operation = this.manageJobUnfenced(input, workspaceSnapshot, binaryAssets);
      try {
        const result = await Promise.race([operation, aborted]);
        await guard.assertCurrent();
        return result;
      } catch (error) {
        const request = validateJobInput(input);
        if (request.op === "start" && guard.signal.aborted) {
          // A server launched during a lost Mission attempt must not remain as an orphan.
          try { await this.manageJobUnfenced({ op: "stop", id: request.id }, null, []); } catch {}
        }
        throw error;
      }
    } finally {
      guard.signal.removeEventListener("abort", abortReject);
      guard.close();
    }
  }

  manageJobUnfenced(input = {}, workspaceSnapshot = null, binaryAssets = []) {
    const request = validateJobInput(input);
    if (request.op !== "start" && request.op !== "stop") return this.manageJobSerial(request, null, []);

    // Workspace import + process creation are serialized because they touch the shared container.
    // Readiness waiting is deliberately outside the queue: a slow dev-server boot must not block
    // unrelated terminal work, job inspection, or another independent process launch.
    const launch = this.terminalQueue.then(() => this.manageJobSerial(
      request.op === "start" ? { ...request, waitSeconds: 0 } : request,
      workspaceSnapshot,
      binaryAssets
    ));
    this.terminalQueue = launch.catch(() => undefined);
    if (request.op !== "start") return launch;

    return launch.then(async started => {
      if (started?.status !== "ok") return started;
      const readiness = await this.manageJobSerial({
        op: "wait",
        id: request.id,
        ...(request.port !== undefined ? { port: request.port } : {}),
        waitSeconds: request.waitSeconds ?? (request.port ? 20 : 3),
        ...(request.waitFor !== undefined ? { waitFor: request.waitFor } : {}),
        ...(request.tailChars !== undefined ? { tailChars: request.tailChars } : {})
      }, null, []);
      return {
        ...readiness,
        workspaceImport: started.workspaceImport ?? readiness.workspaceImport
      };
    });
  }

  async manageJobSerial(request, workspaceSnapshot = null, binaryAssets = []) {
    const container = await this.ensureContainer();
    const workspaceImport = request.op === "start" ? await this.importWorkspace(container, workspaceSnapshot, binaryAssets) : null;
    const shellBudget = request.op === "start" ? await this.deriveAdaptiveShellBudget(4) : null;
    const payload = { ...request, op: request.op === "preview" ? "port" : request.op, wrapper: TERMINAL_JOB_WRAPPER,
      maxRunning: shellBudget ? Math.max(1, shellBudget.maxRunningJobs) : MAX_RUNNING_JOBS,
      // A server start waits for its port to listen (up to 20 s) unless told otherwise.
      ...(request.op === "start" && request.waitSeconds === undefined ? { waitSeconds: request.port ? 20 : 3 } : {}) };
    const result = JSON.parse(await runPython(container, TERMINAL_JOB_SCRIPT, payload));
    if (result.error) return { status: "failed", reason: result.error, ...(workspaceImport ? { workspaceImport } : {}) };
    const port = request.port ?? result.job?.port ?? null;
    let preview = null;
    if (port && (request.op === "start" || request.op === "preview" || request.op === "wait" || request.op === "status")) {
      const listening = result.job ? result.job.listening === true : result.listening === true;
      const loopbackOnly = result.job ? result.job.loopbackOnly === true : result.loopbackOnly === true;
      if (request.op !== "status" || listening) await this.ctx.storage.put(PREVIEW_PORT_KEY, port);
      const probe = listening && !loopbackOnly ? await this.probePreview(port, 4000) : { reachable: false };
      preview = { port, url: "http://preview.internal/", listening, loopbackOnly, reachable: probe.reachable === true, ...(probe.status ? { httpStatus: probe.status } : {}),
        ...(loopbackOnly ? { hint: "The server listens on 127.0.0.1 only; restart it bound to 0.0.0.0 (e.g. --host 0.0.0.0)." } : {}) };
    }
    const safeLog = result.log && typeof result.log.text === "string"
      ? { ...result.log, text: redactTerminalOutput(result.log.text) } : result.log;
    const safeJob = result.job && typeof result.job.command === "string"
      ? { ...result.job, command: redactTerminalOutput(result.job.command) } : result.job;
    const safeJobs = Array.isArray(result.jobs) ? result.jobs.map(job =>
      job && typeof job.command === "string" ? { ...job, command: redactTerminalOutput(job.command) } : job
    ) : result.jobs;
    return {
      status: "ok", ...result,
      ...(safeLog ? { log: safeLog } : {}),
      ...(safeJob ? { job: safeJob } : {}),
      ...(safeJobs ? { jobs: safeJobs } : {}),
      ...(preview ? { preview } : {}),
      ...(workspaceImport ? { workspaceImport } : {})
    };
  }

  /** Write bounded bytes into the artifact bus, legacy downloads, or /tmp. */
  async writeContainerFile({ path, contentBase64, append = false } = {}) {
    const decoded = decodeCanonicalBase64(String(contentBase64 ?? ""), MAX_DOWNLOAD_BYTES);
    if (!decoded.ok || !isContainerWritePath(path)) throw new Error("CONTAINER_FILE_INPUT_INVALID");
    const container = await this.ensureContainer();
    const result = JSON.parse(await runPython(container, CONTAINER_FILE_SCRIPT, { op: "write", path, contentBase64, append: append === true }));
    if (result.error) throw new Error(result.error);
    if (result.size > MAX_DOWNLOAD_BYTES) throw new Error("CONTAINER_FILE_TOO_LARGE");
    this.ensureSnapshotScheduler().markDirty();
    return result;
  }

  /** Existing terminal snapshot handle. Does not create a second snapshot store. */
  async readStoredContainerSnapshot() {
    const stored = await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY);
    const snapshot = snapshotRecord(stored);
    if (!snapshot) return null;
    return {
      schema: TERMINAL_SNAPSHOT_SCHEMA,
      id: snapshot.id,
      imageIdentity: snapshot.imageIdentity ?? null,
      capturedAt: Number.isFinite(stored?.capturedAt) ? stored.capturedAt : null
    };
  }

  /** Read one bounded file from the container (for a browser upload). */
  async readContainerFile({ path, maxBytes = MAX_UPLOAD_BYTES } = {}) {
    if (!isContainerReadPath(path)) throw new Error("CONTAINER_FILE_INPUT_INVALID");
    const container = await this.ensureContainer();
    const result = JSON.parse(await runPython(container, CONTAINER_FILE_SCRIPT, { op: "read", path, maxBytes: Math.min(MAX_UPLOAD_BYTES, maxBytes) }));
    if (result.error) throw new Error(result.error);
    return result;
  }

  captureBuildArtifacts(input = {}) {
    const execution = this.terminalQueue.then(() => this.captureBuildArtifactsSerial(input));
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  async captureBuildArtifactsSerial({ workspaceRevision, planDigest, buildRoot = "" } = {}) {
    if (typeof planDigest !== "string" || !/^[a-f0-9]{64}$/.test(planDigest) ||
        (typeof workspaceRevision !== "string" && !Number.isSafeInteger(workspaceRevision)) ||
        (buildRoot !== "" && !/^[A-Za-z0-9._-]{1,80}$/.test(buildRoot))) {
      throw new Error("BUILD_ARTIFACT_BINDING_INVALID");
    }
    const container = await this.ensureContainer();
    const process = await container.exec(["python3", "-c", CAPTURE_BUILD_ARTIFACTS_SCRIPT], {
      cwd: "/workspace", stdin: byteStream({ root: buildRoot })
    });
    const output = await process.output();
    if (output.exitCode !== 0) throw new Error("BUILD_ARTIFACT_EXPORT_FAILED");
    const raw = decoder.decode(output.stdout);
    if (encoder.encode(raw).byteLength > MAX_BUILD_ARTIFACT_TRANSFER_BYTES) {
      return { status: "inconclusive", reason: "BUILD_ARTIFACT_TRANSFER_TOO_LARGE" };
    }
    let exported;
    try { exported = JSON.parse(raw); }
    catch { throw new Error("BUILD_ARTIFACT_EXPORT_INVALID"); }
    return this.persistBuildArtifactBundle(exported, { workspaceRevision, planDigest });
  }

  /**
   * A standalone HTML project needs no container: its files are the artifact. They are
   * served as-is from dist/, bound to the same frozen workspace revision and plan digest.
   */
  captureStandaloneArtifacts(input = {}) {
    const execution = this.terminalQueue.then(() => this.captureStandaloneArtifactsSerial(input));
    this.terminalQueue = execution.catch(() => undefined);
    return execution;
  }

  async captureStandaloneArtifactsSerial({ workspaceRevision, planDigest, files = [], binaryAssets = [] } = {}) {
    if (typeof planDigest !== "string" || !/^[a-f0-9]{64}$/.test(planDigest) ||
        (typeof workspaceRevision !== "string" && !Number.isSafeInteger(workspaceRevision)) ||
        !Array.isArray(files) || !Array.isArray(binaryAssets)) {
      throw new Error("BUILD_ARTIFACT_BINDING_INVALID");
    }
    const exported = standaloneArtifactBundle({ files, binaryAssets });
    if (!exported.files.some(file => file.path === "dist/index.html")) return { status: "not_captured", reason: "BUILD_OUTPUT_NOT_FOUND" };
    return this.persistBuildArtifactBundle(exported, { workspaceRevision, planDigest });
  }

  async persistBuildArtifactBundle(exported, { workspaceRevision, planDigest }) {
    const validated = validateNinjaBuildArtifactBundle(exported);
    if (validated.status !== "captured") return validated;

    const files = validated.files.map(file => ({
      path: file.path, sha256: file.sha256, size: file.size, mediaType: file.mediaType
    }));
    const artifactInput = {
      schema: "nyaninja/build-artifact-manifest/v1",
      workspaceRevision,
      planDigest,
      totalBytes: validated.totalBytes,
      files
    };
    const artifactDigest = createHash("sha256").update(JSON.stringify(artifactInput)).digest("hex");
    const manifest = { ...artifactInput, artifactDigest, capturedAt: Date.now() };

    const previous = await this.ctx.storage.get(BUILD_ARTIFACT_INDEX_KEY);
    const priorDigests = Array.isArray(previous) ? previous.filter(value => /^[a-f0-9]{64}$/.test(value)) : [];
    const retainedDigests = [artifactDigest, ...priorDigests.filter(value => value !== artifactDigest)].slice(0, 3);
    const savedDigests = new Set(((await this.ctx.storage.get(SAVED_GAMES_KEY)) ?? []).map(game => game?.artifactDigest).filter(Boolean));
    const retainedBlobHashes = new Set();
    for (const digest of [...retainedDigests, ...savedDigests]) {
      const retained = digest === artifactDigest ? manifest
        : await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + digest);
      for (const file of retained?.files ?? []) retainedBlobHashes.add(file.sha256);
    }

    const createdBlobKeys = [];
    const manifestKey = BUILD_ARTIFACT_PREFIX + "manifest:" + artifactDigest;
    try {
      for (const file of validated.files) {
        const key = BUILD_ARTIFACT_PREFIX + "blob:" + file.sha256;
        if (await this.ctx.storage.get(key) === undefined) {
          const bytes = file.bytes;
          await this.ctx.storage.put(key, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          createdBlobKeys.push(key);
        }
      }
      // Publish the manifest and retention index together, only after every blob is durable.
      await this.ctx.storage.put({
        [manifestKey]: manifest,
        [BUILD_ARTIFACT_INDEX_KEY]: retainedDigests
      });
    } catch (error) {
      for (const key of createdBlobKeys) await this.ctx.storage.delete(key);
      throw error;
    }

    for (const digest of priorDigests) {
      if (retainedDigests.includes(digest) || savedDigests.has(digest)) continue;
      const old = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + digest);
      await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "manifest:" + digest);
      for (const file of old?.files ?? []) {
        if (!retainedBlobHashes.has(file.sha256)) {
          await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "blob:" + file.sha256);
        }
      }
    }
    const executionIdentity = await this.currentExecutionIdentity();
    return { status: "captured", manifest, executionIdentity };
  }

  /**
   * Keep a built game: register it in the saved-games list (newest first, max 60) so its artifact is
   * never pruned, with an optional JPEG thumbnail from the playtest. Re-saving the same digest updates it.
   */
  async saveBuildArtifactGame({ artifactDigest, title, kind, verdict, proven, total, rtp, workspaceRevision, thumbnail } = {}) {
    const manifest = await this.getBuildArtifactManifest({ artifactDigest });
    if (!manifest) throw new Error("SAVED_GAME_ARTIFACT_NOT_FOUND");
    const list = ((await this.ctx.storage.get(SAVED_GAMES_KEY)) ?? []).filter(game => game?.artifactDigest && game.artifactDigest !== artifactDigest);
    let thumb = null;
    if (typeof thumbnail === "string" && thumbnail.length <= MAX_SAVED_GAME_THUMB_BYTES * 1.4 && /^[A-Za-z0-9+/]+=*$/.test(thumbnail)) {
      const bytes = Buffer.from(thumbnail, "base64");
      if (bytes.length > 3 && bytes.length <= MAX_SAVED_GAME_THUMB_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8) {
        thumb = createHash("sha256").update(bytes).digest("hex");
        await this.ctx.storage.put(SAVED_GAME_THUMB_PREFIX + artifactDigest, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      }
    }
    const entry = {
      artifactDigest,
      title: savedGameText(title, 100) || "Namnlöst spel",
      kind: kind === "slot" ? "slot" : "game",
      verdict: ["proven", "partial", "unplayable", "not_run", "not_applicable"].includes(verdict) ? verdict : null,
      proven: Number.isSafeInteger(proven) ? proven : null,
      total: Number.isSafeInteger(total) ? total : null,
      rtp: typeof rtp === "number" && Number.isFinite(rtp) && rtp > 0 && rtp < 2 ? Math.round(rtp * 10000) / 10000 : null,
      workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : manifest.workspaceRevision ?? null,
      entrypoint: resolveBuildHtmlEntrypoint(manifest),
      fileCount: manifest.files.length, totalBytes: manifest.totalBytes,
      thumbnail: thumb, savedAt: Date.now()
    };
    const next = [entry, ...list];
    // Keep the newest proven version pinned while unverified candidates rotate.
    // Release that slot when a newer game passes. Explicit deletion still wins.
    const provenIndex = next.findIndex(game => game.verdict === "proven");
    if (provenIndex >= MAX_SAVED_GAMES) {
      const [fallback] = next.splice(provenIndex, 1);
      next.splice(MAX_SAVED_GAMES - 1, 0, fallback);
    }
    const dropped = next.splice(MAX_SAVED_GAMES);
    await this.ctx.storage.put(SAVED_GAMES_KEY, next);
    // A game pushed out of the list loses its pin; its artifact is removed unless the build index still holds it.
    const index = (await this.ctx.storage.get(BUILD_ARTIFACT_INDEX_KEY)) ?? [];
    for (const old of dropped) {
      await this.ctx.storage.delete(SAVED_GAME_THUMB_PREFIX + old.artifactDigest);
      if (index.includes(old.artifactDigest)) continue;
      const keep = new Set();
      for (const digest of [...index, ...next.map(game => game.artifactDigest)]) {
        const kept = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + digest);
        for (const file of kept?.files ?? []) keep.add(file.sha256);
      }
      const oldManifest = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + old.artifactDigest);
      await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "manifest:" + old.artifactDigest);
      for (const file of oldManifest?.files ?? []) if (!keep.has(file.sha256)) await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "blob:" + file.sha256);
    }
    return entry;
  }

  async deleteSavedGame({ artifactDigest } = {}) {
    if (typeof artifactDigest !== "string" || !/^[a-f0-9]{64}$/.test(artifactDigest)) {
      throw new Error("SAVED_GAME_ARTIFACT_DIGEST_INVALID");
    }
    const list = (await this.ctx.storage.get(SAVED_GAMES_KEY)) ?? [];
    const current = Array.isArray(list) ? list : [];
    if (!current.some(game => game?.artifactDigest === artifactDigest)) return { deleted: false };
    const next = current.filter(game => game?.artifactDigest !== artifactDigest);
    await this.ctx.storage.put(SAVED_GAMES_KEY, next);
    await this.ctx.storage.delete(SAVED_GAME_THUMB_PREFIX + artifactDigest);
    const index = (await this.ctx.storage.get(BUILD_ARTIFACT_INDEX_KEY)) ?? [];
    // The rolling build index or another saved game may still own this artifact.
    if (index.includes(artifactDigest) || next.some(game => game?.artifactDigest === artifactDigest)) {
      return { deleted: true, artifactRetained: true };
    }
    const keep = new Set();
    for (const digest of [...index, ...next.map(game => game.artifactDigest)]) {
      const manifest = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + digest);
      for (const file of manifest?.files ?? []) keep.add(file.sha256);
    }
    const manifest = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + artifactDigest);
    await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "manifest:" + artifactDigest);
    for (const file of manifest?.files ?? []) {
      if (!keep.has(file.sha256)) await this.ctx.storage.delete(BUILD_ARTIFACT_PREFIX + "blob:" + file.sha256);
    }
    return { deleted: true, artifactRetained: false };
  }

  async listSavedGames() {
    const list = (await this.ctx.storage.get(SAVED_GAMES_KEY)) ?? [];
    return Array.isArray(list) ? list.filter(game => game && /^[a-f0-9]{64}$/.test(game.artifactDigest ?? "")) : [];
  }

  async getSavedGameThumbnail({ artifactDigest } = {}) {
    if (typeof artifactDigest !== "string" || !/^[a-f0-9]{64}$/.test(artifactDigest)) return null;
    const bytes = await this.ctx.storage.get(SAVED_GAME_THUMB_PREFIX + artifactDigest);
    return bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes) ? bytes : null;
  }

  async getBuildArtifactManifest({ artifactDigest } = {}) {
    if (typeof artifactDigest !== "string" || !/^[a-f0-9]{64}$/.test(artifactDigest)) {
      throw new Error("BUILD_ARTIFACT_DIGEST_INVALID");
    }
    return await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "manifest:" + artifactDigest) ?? null;
  }

  async createBuildArtifactPreviewCapability({ projectId, executionNamespaceId, artifactDigest } = {}) {
    if (typeof projectId !== "string" || !/^[a-f0-9]{32}$/.test(projectId) ||
        typeof executionNamespaceId !== "string" || !/^exec-[a-f0-9]{64}$/.test(executionNamespaceId)) {
      throw new Error("BUILD_ARTIFACT_BINDING_INVALID");
    }
    const manifest = await this.getBuildArtifactManifest({ artifactDigest });
    if (!manifest) return null;
    const secret = this.env.RUNNER_RECEIPT_SIGNING_KEY;
    if (typeof secret !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(secret) ||
        Buffer.from(secret, "base64").length !== 32) throw new Error("BUILD_ARTIFACT_SIGNING_KEY_INVALID");
    const expiresAt = Date.now() + BUILD_ARTIFACT_TOKEN_TTL_MS;
    const payload = { v: 1, projectId, executionNamespaceId, artifactDigest, expiresAt };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const signature = createHmac("sha256", Buffer.from(secret, "base64")).update(encoded).digest("base64url");
    return { token: encoded + "." + signature, expiresAt };
  }

  async getBuildArtifactFile({ artifactDigest, path, projectId, executionNamespaceId, token } = {}) {
    const payload = artifactCapabilityPayload(
      token, this.env.RUNNER_RECEIPT_SIGNING_KEY, projectId, executionNamespaceId, artifactDigest
    );
    if (!payload) throw new Error("BUILD_ARTIFACT_TOKEN_INVALID_OR_EXPIRED");
    const manifest = await this.getBuildArtifactManifest({ artifactDigest });
    if (!manifest || typeof path !== "string") return null;
    const entry = manifest.files.find(file => file.path === path);
    if (!entry) return null;
    const bytes = await this.ctx.storage.get(BUILD_ARTIFACT_PREFIX + "blob:" + entry.sha256);
    if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) return null;
    return { manifest, file: entry, bytes };
  }

  async setWorkspaceManifest(paths = []) {
    if (!Array.isArray(paths) || paths.length > MAX_WORKSPACE_FILES ||
        paths.some(path => !safeWorkspacePath(path))) throw new Error("WORKSPACE_MANIFEST_INVALID");
    await this.ctx.storage.put(WORKSPACE_SYNC_PATHS_KEY, [...new Set(paths)]);
    return { count: new Set(paths).size };
  }

  runBrowserExclusive(operation) {
    const execution = this.browserQueue.then(operation);
    this.browserQueue = execution.catch(() => undefined);
    return execution;
  }

  async executeBrowserProgram(code, guard) {
    const tool = browserTool({
      browser: this.browser,
      loader: this.env.LOADER,
      scope: "nyaninja-chat",
      timeoutMs: 120_000
    });
    const result = await tool.execute({ code }, { scope: "nyaninja-chat", abortSignal: guard.signal });
    await guard.assertCurrent();
    return result;
  }

  browserExecutionError(error) {
    return String(error?.message ?? "Browser execution failed")
      .replace(/(?:sk|xai)-[A-Za-z0-9_-]{12,}/gi, "[redacted]")
      .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, "[redacted]")
      .slice(0, 240);
  }

  executeBrowser({ code, missionFence } = {}) {
    return this.runBrowserExclusive(async () => {
      if (typeof code !== "string" || !code.trim() || code.length > MAX_BROWSER_PROGRAM_CHARS) {
        return { status: "error", error: "BROWSER_CODE_INVALID" };
      }
      let guard = null;
      try {
        guard = await this.createMissionFenceGuard(missionFence);
        return await this.executeBrowserProgram(code, guard);
      } catch (error) {
        return { status: "error", error: this.browserExecutionError(error) };
      } finally { guard?.close(); }
    });
  }

  isBrowserObservationProgram(code) {
    if (typeof code !== "string") return false;
    if (/kind:\s*['"](?:act|sequence)['"]/.test(code)) return false;
    return /kind:\s*['"](?:snapshot|read|find|extract|devtools)['"]/.test(code);
  }

  isBrowserMutationProgram(code) {
    return typeof code === "string" && /kind:\s*['"](?:act|sequence)['"]/.test(code);
  }

  browserSessionLooksDead(result) {
    if (!result || result.status === "completed") return false;
    const text = String(result.error ?? result.reason ?? "").slice(0, 300);
    if (!text || text === "BROWSER_CODE_INVALID" || text === "BROWSER_SESSION_RECOVERED") return false;
    // Ordinary tool failures (stagnation, confirm dialogs, invalid args) must not close a live session.
    return /BROWSER_TAB_SCOPE_(?:LOST|UNAVAILABLE|PREFLIGHT_FAILED)|BROWSER_SESSION|BROWSER_EXECUTION_FAILED|CDP|WebSocket|Target closed|Session closed|Execution context was destroyed|(?:browser|chromium|page).{0,40}(?:crash|closed|disconnect|unavailable)|(?:crash|closed|disconnect).{0,40}(?:browser|session|cdp)/i.test(text);
  }

  async rememberBrowserUrl(missionFence, payload) {
    const url = browserResumeUrlFromPayload(payload);
    if (!url) return;
    try { await this.browserResumeUrlStore.set({ url, missionFence }); } catch {}
  }

  async resumeVerifiedBrowserUrl({ missionFence, guard }) {
    let url = null;
    try { url = await this.browserResumeUrlStore.get({ missionFence }); } catch { return false; }
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
    const scope = await this.browserTabScopeStore.get({ missionFence });
    if (!scope) return false;
    const combined = buildScopedBrowserProgram({
      preflight: buildTabsProgram({ op: "restore", targetId: scope.activeTargetId ?? scope.rootTargetId, scope, quick: true }),
      tool: buildActProgram({ type: "navigate", url })
    });
    if (combined.length > MAX_BROWSER_PROGRAM_CHARS) return false;
    const result = await this.executeBrowserProgram(combined, guard);
    return result?.status === "completed";
  }

  async recoverBrowserSession({ missionFence } = {}) {
    // Lifecycle is locked after startup, so the same Browser capability is closed
    // and the next resolve() creates a fresh provider session.
    try { await this.browser?.close?.(); } catch {}
    if (missionFence) {
      try { await this.browserTabScopeStore.clear({ missionFence }); } catch {}
    }
  }

  async runScopedBrowserOnce({ code, missionFence, guard }) {
    const readPayload = result => {
      const body = result?.result;
      if (body?.nyaninja && typeof body.nyaninja === "object") return body.nyaninja;
      if (body?.result?.nyaninja && typeof body.result.nyaninja === "object") return body.result.nyaninja;
      if (body && typeof body === "object" && (body.scope || body.error)) return body;
      return null;
    };
    const runScoped = async (preflightCode, toolCode = code) => {
      const combined = buildScopedBrowserProgram({ preflight: preflightCode, tool: toolCode });
      if (combined.length > MAX_BROWSER_PROGRAM_CHARS) {
        return { result: { status: "error", error: "BROWSER_CODE_INVALID" }, payload: null };
      }
      const result = await this.executeBrowserProgram(combined, guard);
      const payload = result?.status === "completed" ? readPayload(result) : null;
      return { result, payload };
    };
    const settleScope = async payload => {
      if (payload.recoveredBlockedPage && payload.adoptedRoot !== true) {
        await this.browserTabScopeStore.clear({ missionFence });
      } else {
        await this.browserTabScopeStore.set({ scope: payload.scope, missionFence });
      }
      await this.rememberBrowserUrl(missionFence, payload);
    };
    const recreateRoot = async () => {
      await this.browserTabScopeStore.clear({ missionFence });
      const created = await runScoped(buildTabsProgram({ op: "new_root", quick: true }), buildTabsProgram({ op: "list" }));
      if (created.result?.status !== "completed" || !created.payload?.scope) return created;
      await this.browserTabScopeStore.set({ scope: created.payload.scope, missionFence });
      await this.resumeVerifiedBrowserUrl({ missionFence, guard });
      return created;
    };
    let scope = await this.browserTabScopeStore.get({ missionFence });
    let result = null, payload = null;
    let resumeUrl = null;
    if (!scope) {
      try { resumeUrl = await this.browserResumeUrlStore.get({ missionFence }); } catch { resumeUrl = null; }
    }
    const restoreAndRun = currentScope => runScoped(buildTabsProgram({
      op: "restore",
      targetId: currentScope.activeTargetId ?? currentScope.rootTargetId,
      scope: currentScope,
      quick: true
    }));
    // After a closed session the tab scope is gone, but this Mission may still
    // have a last verified URL. Recreate the root and resume that page before
    // any observation; never replay a click or navigation on the blank tab.
    if (!scope && typeof resumeUrl === "string") {
      const recovered = await recreateRoot();
      if (recovered.result?.status !== "completed") return recovered.result ?? { status: "error", error: "BROWSER_TAB_SCOPE_PREFLIGHT_FAILED" };
      if (this.isBrowserMutationProgram(code)) {
        return { status: "error", error: "BROWSER_SESSION_RECOVERED", recovered: true };
      }
      ({ result, payload } = await restoreAndRun(recovered.payload.scope));
    } else {
      ({ result, payload } = await runScoped(scope
        ? buildTabsProgram({ op: "restore", targetId: scope.activeTargetId ?? scope.rootTargetId, scope, quick: true })
        : buildTabsProgram({ op: "new_root", quick: true })));
      const lost = result?.status !== "completed" || (scope && (!payload || payload.scoped !== true || !payload.scope));
      if (lost) {
        const recovered = await recreateRoot();
        if (recovered.result?.status !== "completed") return recovered.result ?? result;
        if (this.isBrowserMutationProgram(code)) {
          return { status: "error", error: "BROWSER_SESSION_RECOVERED", recovered: true };
        }
        ({ result, payload } = await restoreAndRun(recovered.payload.scope));
      }
    }
    if (result?.status !== "completed") return result;
    if (!payload || payload.scoped !== true || !payload.scope) {
      if (payload?.error === "BROWSER_TAB_SCOPE_LOST" || payload?.error === "BROWSER_TAB_SCOPE_UNAVAILABLE") {
        await this.browserTabScopeStore.clear({ missionFence });
      }
      const reason = payload?.error
        ?? (typeof result?.error === "string" && /^[A-Z0-9_:-]{1,120}$/.test(result.error) ? result.error : null)
        ?? "BROWSER_TAB_SCOPE_PREFLIGHT_FAILED";
      throw new Error(reason);
    }
    await settleScope(payload);
    return result;
  }

  // Internal typed observation entrypoint; the existing scoped executor owns
  // Mission fencing, tab isolation, serialization and recovery.
  executeDelegatedBrowserObservation({ observation, missionFence } = {}) {
    const code = buildDelegatedObservation(observation);
    return this.executeBrowserScoped({ code, missionFence });
  }

  executeBrowserScoped({ code, missionFence } = {}) {
    return this.runBrowserExclusive(async () => {
      if (typeof code !== "string" || !code.trim() || code.length > MAX_BROWSER_PROGRAM_CHARS) {
        return { status: "error", error: "BROWSER_CODE_INVALID" };
      }
      let guard = null;
      try {
        guard = await this.createMissionFenceGuard(missionFence);
        let result;
        try {
          result = await this.runScopedBrowserOnce({ code, missionFence, guard });
        } catch (error) {
          result = { status: "error", error: this.browserExecutionError(error) };
        }
        if (!this.browserSessionLooksDead(result) && result?.error !== "BROWSER_SESSION_RECOVERED") return result;
        if (result?.error === "BROWSER_SESSION_RECOVERED") return result;
        await this.recoverBrowserSession({ missionFence });
        let recovered;
        try {
          recovered = await this.runScopedBrowserOnce({
            code: this.isBrowserObservationProgram(code) ? code : buildTabsProgram({ op: "list" }),
            missionFence, guard
          });
        } catch {
          return { status: "error", error: "BROWSER_SESSION_UNAVAILABLE", recovered: true };
        }
        if (this.browserSessionLooksDead(recovered)) {
          return { status: "error", error: "BROWSER_SESSION_UNAVAILABLE", recovered: true };
        }
        if (!this.isBrowserObservationProgram(code)) {
          return { status: "error", error: "BROWSER_SESSION_RECOVERED", recovered: true };
        }
        // The recovered observation is the one allowed retry. Running it again
        // would look like a recovery loop and spend another Browser Run call.
        return recovered;
      } catch (error) {
        return { status: "error", error: this.browserExecutionError(error) };
      } finally { guard?.close(); }
    });
  }

  async getBrowserTabScope({ missionFence } = {}) {
    return this.browserTabScopeStore.get({ missionFence });
  }

  async setBrowserTabScope({ scope, missionFence } = {}) {
    return this.browserTabScopeStore.set({ scope, missionFence });
  }

  async clearBrowserTabScope({ missionFence } = {}) {
    return this.browserTabScopeStore.clear({ missionFence });
  }

  async getBrowserTakeover({ missionFence } = {}) {
    return this.browserTakeoverStore.get({ missionFence });
  }

  async setBrowserTakeover({ takeover, missionFence } = {}) {
    return this.browserTakeoverStore.set({ takeover, missionFence });
  }

  async clearBrowserTakeover({ missionFence } = {}) {
    return this.browserTakeoverStore.clear({ missionFence });
  }

  getBrowserLiveView({ missionFence } = {}) {
    return this.runBrowserExclusive(async () => {
      let guard = null;
      try {
        guard = await this.createMissionFenceGuard(missionFence);
        const scope = await this.browserTabScopeStore.get({ missionFence });
        if (!scope) return { targets: [], expiresInMs: null };
        const restored = await this.executeBrowserProgram(buildTabsProgram({
          op: "restore", targetId: scope.activeTargetId ?? scope.rootTargetId, scope, quick: true
        }), guard);
        const payload = restored?.status === "completed" ? restored.result?.nyaninja : null;
        if (!payload || payload.error || !payload.scope) {
          if (payload?.error === "BROWSER_TAB_SCOPE_LOST" || payload?.error === "BROWSER_TAB_SCOPE_UNAVAILABLE") {
            await this.browserTabScopeStore.clear({ missionFence });
          }
          return { targets: [], expiresInMs: null };
        }
        await this.browserTabScopeStore.set({ scope: payload.scope, missionFence });
        const view = await this.browser.liveView({ mode: "tab" });
        await guard.assertCurrent();
        if (!view) return null;
        const targets = filterBrowserLiveViewTargets(
          view.targets, payload.url, payload.scope.activeTargetId
        ).map(target => ({
          title: String(target.title ?? "").slice(0, 180),
          pageUrl: target.pageUrl.slice(0, 2000),
          url: target.url
        }));
        return { targets, expiresInMs: view.expiresInMs };
      } catch {
        return { targets: [], expiresInMs: null };
      } finally { guard?.close(); }
    });
  }

  async readWorldStore() {
    const stored = await this.ctx.storage.get(PROJECT_WORLDS_KEY);
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : { schema: "nyaninja/project-world-store/v1", worlds: {} };
  }

  async markStoredWorldSnapshots(snapshotRef) {
    const store = await this.readWorldStore();
    const worlds = {};
    for (const [name, world] of Object.entries(store.worlds ?? {})) {
      worlds[name] = verifyProjectWorld(world) ? markProjectWorldSnapshot(world, snapshotRef) : world;
    }
    await this.ctx.storage.put(PROJECT_WORLDS_KEY, { schema: "nyaninja/project-world-store/v1", worlds });
  }

  async establishProjectWorld(input = {}, missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const snapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
      const world = createProjectWorld({
        ...input,
        snapshotRef: input.snapshotRef ?? (snapshot?.id
          ? { id: snapshot.id, status: "present", imageIdentity: snapshot.imageIdentity ?? null }
          : { id: null, status: "absent" })
      });
      const store = await this.readWorldStore();
      store.worlds = { ...(store.worlds ?? {}), [world.name]: world };
      if (Array.isArray(input.acceptanceTests) && input.acceptanceTests.length) {
        const nextFrozen = input.acceptanceTests.map(file => ({
          path: file.path, content: file.content, sha256: file.sha256
        }));
        if (Array.isArray(store.frozenAcceptance) && store.frozenAcceptance.length) {
          const prior = JSON.stringify(store.frozenAcceptance.map(file => ({ path: file.path, sha256: file.sha256 })));
          const next = JSON.stringify(nextFrozen.map(file => ({ path: file.path, sha256: file.sha256 })));
          if (prior !== next) throw new Error('LABORATORY_ACCEPTANCE_TESTS_FROZEN');
        } else {
          store.frozenAcceptance = nextFrozen;
        }
      }
      await this.ctx.storage.put(PROJECT_WORLDS_KEY, store);
      if (input.wakeRecipe) {
        const recipe = createWakeRecipe(input.wakeRecipe);
        await this.ctx.storage.put(WAKE_RECIPE_KEY, recipe);
      }
      if (guard) await guard.assertCurrent();
      return { status: "ok", world, filesystemOnly: true, processesPreserved: false };
    } finally {
      guard?.close();
    }
  }

  async inspectProjectWorld({ name } = {}) {
    const store = await this.readWorldStore();
    const world = name ? store.worlds?.[name] ?? null : null;
    return {
      status: world && verifyProjectWorld(world) ? "ok" : "missing",
      world,
      worlds: Object.values(store.worlds ?? {}).filter(verifyProjectWorld),
      frozenAcceptance: Array.isArray(store.frozenAcceptance) ? store.frozenAcceptance : [],
      filesystemOnly: true,
      processesPreserved: false
    };
  }

  async expireProjectWorldSnapshot({ name } = {}) {
    const inspected = await this.inspectProjectWorld({ name });
    if (inspected.status !== "ok") return inspected;
    const expired = markProjectWorldSnapshot(inspected.world, {
      id: inspected.world.snapshotRef?.id ?? null,
      status: "expired",
      imageIdentity: inspected.world.snapshotRef?.imageIdentity ?? null
    });
    const store = await this.readWorldStore();
    store.worlds[expired.name] = expired;
    await this.ctx.storage.put(PROJECT_WORLDS_KEY, store);
    if (typeof this.ctx.storage.delete === "function") await this.ctx.storage.delete(TERMINAL_SNAPSHOT_KEY);
    else await this.ctx.storage.put(TERMINAL_SNAPSHOT_KEY, null);
    return {
      status: "ok",
      world: expired,
      worldIdentityPreserved: expired.worldId === inspected.world.worldId,
      snapshotStatus: "expired",
      processesPreserved: false
    };
  }

  async stopLaboratoryContainer() {
    try { await this.flushContainerSnapshot(); } catch {}
    const container = this.ctx.container;
    if (container?.running && typeof container.stop === "function") await container.stop();
    else if (container) container.running = false;
    this.containerLifecycle = { restoredFromSnapshot: false, processesPreserved: false, snapshotId: null, reported: true };
    return { status: "ok", running: false, containerStopped: true, processesPreserved: false };
  }

  async restoreProjectWorld({ name, workspaceSnapshot = null, binaryAssets = [], laboratoryFiles = null, missionFence = null } = {}) {
    const inspected = await this.inspectProjectWorld({ name });
    if (inspected.status !== "ok") return { status: "failed", reason: "PROJECT_WORLD_MISSING", worldIdentityPreserved: false };
    const world = inspected.world;
    const snapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
    const snapshotExpired = !snapshot?.id || world.snapshotRef?.status === "expired";
    if (this.ctx.container) this.ctx.container.running = false;
    const container = await this.ensureContainer();
    if (workspaceSnapshot) await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
    if (Array.isArray(laboratoryFiles) && laboratoryFiles.length) {
      await this.materializeLaboratoryRepository({
        projectId: world.projectId,
        sourceRevision: world.sourceRevision,
        files: laboratoryFiles,
        missionFence
      });
    }
    const candidateStore = await this.ctx.storage.get(CANDIDATE_WORLDS_KEY) ?? {};
    for (const candidate of Object.values(candidateStore)) {
      if (!verifyIsolatedCandidateWorld(candidate)) continue;
      await this.materializeCandidateWorld({
        projectId: candidate.projectId,
        name: candidate.name,
        parentWorldId: candidate.parentWorldId,
        sourceRevision: candidate.sourceRevision,
        environmentGenomeDigest: candidate.environmentGenomeDigest,
        files: candidate.files,
        missionFence
      });
    }
    const observation = await this.observeComputer(missionFence);
    return {
      status: "ok",
      world,
      worldIdentityPreserved: true,
      snapshotExpired,
      restoredFromSnapshot: observation.restoredFromSnapshot === true,
      filesystemRestored: true,
      processesPreserved: false,
      observation
    };
  }

  async wakeAndReconcile({
    name, sourceRevision, environmentGenomeDigest, permissionScope, services, missionFence = null,
    interrupted = false, filesystemRematerialized = false
  } = {}) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const inspected = await this.inspectProjectWorld({ name });
      if (inspected.status !== "ok") return { status: "failed", reason: "PROJECT_WORLD_MISSING", processesPreserved: false };
      const storedRecipe = await this.ctx.storage.get(WAKE_RECIPE_KEY);
      const recipe = verifyWakeRecipe(storedRecipe) ? storedRecipe : createWakeRecipe({
        permissionScope, services, sourceRevision, environmentGenomeDigest
      });
      const observation = await this.observeComputer(missionFence);
      const snapshot = snapshotRecord(await this.ctx.storage.get(TERMINAL_SNAPSHOT_KEY));
      const snapshotExpired = inspected.world.snapshotRef?.status === "expired" || !snapshot?.id;
      const snapshotStatus = snapshotExpired && filesystemRematerialized !== true ? "expired" : "present";
      const plan = reconcileWake({
        recipe,
        observation,
        sourceRevision,
        environmentGenomeDigest,
        snapshotStatus,
        imageCompatible: !snapshot?.imageIdentity || snapshot.imageIdentity === observation.imageIdentity,
        interrupted
      });
      if (plan.status === "blocked" && plan.reason === "SNAPSHOT_EXPIRED") {
        return { ...plan, world: inspected.world, worldIdentityPreserved: true, observation };
      }
      if (plan.status !== "restart_required" && plan.status !== "reconciled") {
        return { ...plan, world: inspected.world, observation };
      }
      const restarts = [];
      for (const service of plan.restarts) {
        const started = await this.manageJob({
          op: "start",
          id: "j" + randomBytes(4).toString("hex"),
          command: service.command,
          port: service.port,
          name: service.id,
          cwd: "/workspace"
        }, null, [], missionFence);
        if (started?.status !== "ok" || started?.preview?.listening !== true) {
          return { ...wakeStartupFailed("WAKE_STARTUP_FAILED"), world: inspected.world, observation, started };
        }
        restarts.push({ service: service.id, port: service.port, preview: started.preview ?? null, job: started.job ?? null });
      }
      const after = await this.observeComputer(missionFence);
      const previewPort = restarts[0]?.port ?? recipe.services.find(service => service.kind === "preview_http")?.port ?? null;
      const preview = previewPort ? await this.probePreview(previewPort, 2000) : { reachable: false };
      if (guard) await guard.assertCurrent();
      return {
        status: "ok",
        reason: null,
        world: inspected.world,
        processesPreserved: false,
        lostJobs: plan.lostJobs,
        restarts,
        previewAvailable: preview.reachable === true,
        observation: after,
        checks: {
          ...plan.checks,
          preview: preview.reachable === true ? "available" : "unavailable",
          processOwnership: "restarted_authorized_services"
        }
      };
    } finally {
      guard?.close();
    }
  }

  runActionSingleFlight(identity, execute) {
    if (typeof identity !== "string" || typeof execute !== "function") throw new Error("ACTION_SINGLE_FLIGHT_INVALID");
    this.actionFlights ??= new Map();
    if (this.actionFlights.has(identity)) return this.actionFlights.get(identity);
    const flight = Promise.resolve().then(execute).finally(() => this.actionFlights.delete(identity));
    this.actionFlights.set(identity, flight);
    return flight;
  }

  inspectActionMemory(input = {}) {
    this.actionQueue ??= Promise.resolve();
    const execution = this.actionQueue.then(() => this.inspectActionMemorySerial(input));
    this.actionQueue = execution.catch(() => undefined);
    return execution;
  }

  async inspectActionMemorySerial({ identity, workspaceSnapshot = null, binaryAssets = [], missionFence = null, corruptedCache = false } = {}) {
    if (!identity || typeof identity.identity !== "string") throw new Error("ACTION_IDENTITY_INVALID");
    this.actionFlights ??= new Map();
    if (this.actionFlights.has(identity.identity)) return this.actionFlights.get(identity.identity);
    const flight = (async () => {
      const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
      const flightKey = ACTION_FLIGHT_KEY + ":" + identity.identity;
      let acquiredFlight = false;
      try {
        const active = await this.ctx.storage.get(flightKey);
        if (active?.identity === identity.identity && Number.isSafeInteger(active.startedAt) && Date.now() - active.startedAt < 120_000) {
          return { reused: false, identity: identity.identity, reason: "ACTION_SINGLE_FLIGHT_IN_PROGRESS", deduplicated: true };
        }
        await this.ctx.storage.put(flightKey, { identity: identity.identity, startedAt: Date.now() });
        acquiredFlight = true;
        const store = await this.ctx.storage.get(ACTION_MEMORY_KEY) ?? {};
        const record = corruptedCache ? { ...(store[identity.identity] ?? {}), outputDigest: "corrupt" } : store[identity.identity];
        const container = await this.ensureContainer();
        await this.importWorkspace(container, workspaceSnapshot, binaryAssets);
        const collected = await this.collectWorkspace(container, Array.isArray(binaryAssets) ? binaryAssets.map(asset => asset.path) : []);
        const artifacts = (collected.files ?? []).map(file => ({ path: file.path, sha256: file.sha256, content: file.content }));
        const inspected = inspectActionReuse(record, identity, {
          artifacts,
          expectedProjectId: identity.projectId,
          expectedTenantId: identity.tenantId
        });
        if (inspected.reuse !== true) return { reused: false, identity: identity.identity, reason: inspected.reason };
        if (record?.executionDigest) {
          const executionIdentity = await this.currentExecutionIdentity();
          const computation = inspectComputationReuse(record.computation, {
            actionIdentity: identity,
            executionDigest: executionIdentity.digest,
            compatibilityDigest: composeComputationCompatibility(executionIdentity).digest
          }, artifacts);
          if (computation.reuse !== true) {
            return { reused: false, identity: identity.identity, reason: computation.reason };
          }
        }
        if (guard) await guard.assertCurrent();
        return {
          reused: true,
          identity: identity.identity,
          success: true,
          exitCode: 0,
          stdout: "Reused a previously verified " + identity.kind + " action for the same inputs, command, environment, toolchain and policy.",
          stderr: "",
          outputTruncated: false,
          workspaceFiles: collected.files,
          workspaceExportComplete: collected.complete === true,
          cacheHit: true,
          outputDigest: record.outputDigest,
          independentVerification: inspected.independentVerification === true
        };
      } finally {
        if (acquiredFlight) {
          if (typeof this.ctx.storage.delete === "function") await this.ctx.storage.delete(flightKey);
          else await this.ctx.storage.put(flightKey, null);
        }
        guard?.close();
      }
    })();
    this.actionFlights.set(identity.identity, flight);
    try { return await flight; }
    finally { this.actionFlights.delete(identity.identity); }
  }

  recordActionMemory(input = {}) {
    this.actionQueue ??= Promise.resolve();
    const execution = this.actionQueue.then(() => this.recordActionMemorySerial(input));
    this.actionQueue = execution.catch(() => undefined);
    return execution;
  }

  async recordActionMemorySerial({
    identity, outputDigest = null, logsDigest, artifacts = [], producerId = "NyaNinjaExecutionAgent",
    missionId = null, verificationDigest = null, independentVerification = false
  } = {}) {
    const hashed = hashActionArtifacts(artifacts);
    const record = createActionMemoryRecord(identity, {
      outputDigest: outputDigest ?? hashed.artifactDigest,
      logsDigest,
      producerId,
      missionId,
      verificationDigest,
      independentVerification,
      artifacts: hashed.artifacts
    });
    const executionIdentity = await this.currentExecutionIdentity();
    const computation = composeComputationIdentity({
      actionIdentity: identity,
      executionDigest: executionIdentity.digest,
      compatibilityDigest: composeComputationCompatibility(executionIdentity).digest
    });
    const store = await this.ctx.storage.get(ACTION_MEMORY_KEY) ?? {};
    store[identity.identity] = {
      ...record,
      executionDigest: executionIdentity.digest,
      compatibilityDigest: computation.compatibilityDigest,
      computation: { ...computation, actionRecord: record }
    };
    await this.ctx.storage.put(ACTION_MEMORY_KEY, store);
    return { recorded: true, identity: identity.identity, kind: identity.kind, reusable: record.reusable === true };
  }

  async invalidateActionMemory({ kind, inputsDigest, projectId = null, tenantId = null, changedPaths = [] } = {}) {
    const store = await this.ctx.storage.get(ACTION_MEMORY_KEY) ?? {};
    const next = invalidateActionMemory(store, { kind, inputsDigest, projectId, tenantId, changedPaths });
    await this.ctx.storage.put(ACTION_MEMORY_KEY, next);
    return { invalidated: true, remaining: Object.keys(next).length };
  }

  async materializeLaboratoryRepository({
    projectId, sourceRevision, files, owner = "laboratory", missionFence = null, expectedSourceRevision = null
  } = {}) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      if (!Array.isArray(files) || files.length < 1 || files.length > 20_000) throw new Error("LABORATORY_FILES_INVALID");
      const current = await this.ctx.storage.get(LABORATORY_REPO_KEY);
      if (expectedSourceRevision && current?.sourceRevision && current.sourceRevision !== expectedSourceRevision) {
        throw new Error("LABORATORY_STALE_REVISION");
      }
      const normalized = files.map(file => {
        if (typeof file?.path !== "string" || typeof file.content !== "string") throw new Error("LABORATORY_FILE_INVALID");
        assertLaboratoryPath(file.path);
        if (file.symlink === true) throw new Error("LABORATORY_SYMLINK_DENIED");
        const sha256 = createHash("sha256").update(file.content).digest("hex");
        if (file.sha256 && file.sha256 !== sha256) throw new Error("LABORATORY_HASH_MISMATCH");
        return { path: file.path, content: file.content, sha256 };
      });
      const manifest = hashLaboratoryManifest(normalized);
      await this.ctx.storage.put(LABORATORY_REPO_KEY, createRepositoryLaboratory({
        projectId,
        sourceRevision,
        owner,
        files: normalized,
        totalBytes: normalized.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) || 1,
        largestFileBytes: Math.max(0, ...normalized.map(file => Buffer.byteLength(file.content))),
        publication: "staging"
      }));
      const container = await this.ensureContainer();
      const receipt = JSON.parse(await runPython(container, LABORATORY_MATERIALIZE_SCRIPT, { files: normalized }));
      if (receipt.fileCount !== manifest.fileCount) throw new Error("LABORATORY_PUBLICATION_INTERRUPTED");
      const laboratory = createRepositoryLaboratory({
        projectId,
        sourceRevision,
        owner,
        files: normalized,
        fileCount: receipt.fileCount,
        totalBytes: receipt.totalBytes,
        largestFileBytes: receipt.largestFileBytes,
        treeDigest: manifest.treeDigest,
        publication: "published"
      });
      await this.ctx.storage.put(LABORATORY_REPO_KEY, laboratory);
      if (guard) await guard.assertCurrent();
      return {
        status: "ok",
        laboratory,
        root: LABORATORY_ROOT,
        written: receipt.written,
        exceedsStudioLimits: laboratory.exceedsStudioLimits
      };
    } catch (error) {
      const current = await this.ctx.storage.get(LABORATORY_REPO_KEY);
      if (current?.publication === "staging") {
        await this.ctx.storage.put(LABORATORY_REPO_KEY, { ...current, publication: "interrupted" });
      }
      throw error;
    } finally {
      guard?.close();
    }
  }

  async inspectComputationalContinuity({ projectId = null } = {}) {
    const worlds = await this.inspectProjectWorld({});
    const laboratory = await this.inspectLaboratoryRepository();
    const actions = await this.ctx.storage.get(ACTION_MEMORY_KEY) ?? {};
    const shellBudget = await this.deriveAdaptiveShellBudget(4);
    return {
      status: "ok",
      schema: "nyaninja/computational-continuity/v1",
      projectId,
      worlds: worlds.worlds,
      laboratory: laboratory.status === "ok" ? laboratory.laboratory : null,
      actionCount: Object.keys(actions).length,
      shellBudget,
      filesystemOnly: true,
      processesPreserved: false
    };
  }

  async inspectLaboratoryRepository({
    workspaceDigest = null, workspaceFileCount = 0, workspaceFiles = null, expectedSourceRevision = null
  } = {}) {
    const laboratory = await this.ctx.storage.get(LABORATORY_REPO_KEY);
    if (!laboratory) return { status: "missing" };
    const reconciliation = workspaceDigest
      ? reconcileLaboratoryWithWorkspace({
        laboratory,
        workspaceDigest,
        workspaceFileCount,
        workspaceFiles,
        laboratoryFiles: laboratory.manifest,
        expectedSourceRevision,
        publicationInterrupted: laboratory.publication !== "published"
      })
      : null;
    return { status: "ok", laboratory, reconciliation, root: LABORATORY_ROOT };
  }

  async materializeCandidateWorld({
    projectId, name, parentWorldId, sourceRevision, environmentGenomeDigest, files, missionFence = null
  } = {}) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const world = createIsolatedCandidateWorld({
        projectId, name, parentWorldId, sourceRevision, environmentGenomeDigest, files
      });
      const container = await this.ensureContainer();
      const receipt = JSON.parse(await runPython(container, CANDIDATE_MATERIALIZE_SCRIPT, {
        name: world.name,
        files: world.files
      }));
      const store = await this.ctx.storage.get(CANDIDATE_WORLDS_KEY) ?? {};
      store[world.name] = world;
      await this.ctx.storage.put(CANDIDATE_WORLDS_KEY, store);
      if (guard) await guard.assertCurrent();
      return {
        status: "ok",
        world,
        root: candidateWorldRoot(world.name),
        written: receipt.written,
        treeDigest: receipt.treeDigest,
        baselineWorkspaceMutated: false
      };
    } finally {
      guard?.close();
    }
  }

  async inspectCandidateWorld({ name } = {}) {
    const store = await this.ctx.storage.get(CANDIDATE_WORLDS_KEY) ?? {};
    const world = name ? store[name] ?? null : null;
    if (!world || !verifyIsolatedCandidateWorld(world)) return { status: "missing", world: null, files: [] };
    const container = await this.ensureContainer();
    const receipt = JSON.parse(await runPython(container, CANDIDATE_INSPECT_SCRIPT, { name: world.name }));
    return {
      status: "ok",
      world,
      files: receipt.files,
      treeDigest: receipt.treeDigest,
      root: candidateWorldRoot(world.name),
      independent: true
    };
  }

  async inspectCandidateTree({ name, claimedDigest = null } = {}) {
    const inspected = await this.inspectCandidateWorld({ name });
    if (inspected.status !== "ok") return { status: "failed", reason: "CANDIDATE_WORLD_MISSING", independent: true };
    return inspectCandidateTreeDigest({
      files: inspected.files,
      claimedDigest,
      maxFiles: 2000
    });
  }

  async resolveProductSourceRoot(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      if (guard) await guard.assertCurrent();
      if (receipt?.status === 'bound' && typeof receipt.root === 'string') {
        return { ...receipt, bound: true, independent: true };
      }
      return { status: receipt?.status ?? 'unbound', root: PRODUCT_SOURCE_ROOT, bound: false, independent: true };
    } finally {
      guard?.close();
    }
  }

  async inspectProductSourceIdentity(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_IDENTITY_SCRIPT, { root }));
      if (guard) await guard.assertCurrent();
      return { ...receipt, independent: true, root, bound: lease?.status === 'bound', missionId: missionFence?.missionId ?? null };
    } finally {
      guard?.close();
    }
  }

  async inspectProductSource(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_INSPECT_SCRIPT, { root }));
      if (guard) await guard.assertCurrent();
      return { ...receipt, independent: true, root, bound: lease?.status === 'bound', missionId: missionFence?.missionId ?? null };
    } finally {
      guard?.close();
    }
  }

  async inspectProductSourceReadiness(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      if (missionFence?.missionId && lease?.status !== 'bound') {
        return { status: 'missing', root: PRODUCT_SOURCE_ROOT, bound: false, independent: true };
      }
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_READY_SCRIPT, { root }));
      if (guard) await guard.assertCurrent();
      return { ...receipt, independent: true, root, bound: lease?.status === 'bound' || !missionFence?.missionId, missionId: missionFence?.missionId ?? null };
    } finally {
      guard?.close();
    }
  }

  async readTerminalSessionCwd(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const probe = await container.exec(["bash", "-c", 'cat "${NYANINJA_STATE:-/root/.nyaninja}/session/cwd"'], { cwd: "/workspace" });
      const out = await probe.output();
      if (guard) await guard.assertCurrent();
      if (out.exitCode !== 0) return "/workspace";
      const cwd = decoder.decode(out.stdout).trim().slice(0, 240);
      return cwd || "/workspace";
    } catch {
      return null;
    } finally {
      guard?.close();
    }
  }

  async readProductSourceFile({ path, offset = 0, maxChars = 12000 } = {}, missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_READ_SCRIPT, { path, offset, maxChars, root }));
      if (guard) await guard.assertCurrent();
      return receipt;
    } finally {
      guard?.close();
    }
  }

  async applyProductSourceEdits({ commitSha, edits } = {}, missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_APPLY_SCRIPT, { commitSha, edits, root }));
      if (guard) await guard.assertCurrent();
      return receipt;
    } finally {
      guard?.close();
    }
  }

  async readProductSourcePatch(missionFence = null) {
    const guard = missionFence ? await this.createMissionFenceGuard(missionFence) : null;
    try {
      const container = await this.ensureContainer();
      const lease = JSON.parse(await runPython(container, PRODUCT_SOURCE_LEASE_SCRIPT, {
        missionId: missionFence?.missionId ?? null
      }));
      const root = lease?.status === 'bound' ? lease.root : PRODUCT_SOURCE_ROOT;
      const receipt = JSON.parse(await runPython(container, PRODUCT_SOURCE_PATCH_READ_SCRIPT, { root }));
      if (guard) await guard.assertCurrent();
      return { ...receipt, independent: true, root, bound: lease?.status === 'bound' };
    } finally {
      guard?.close();
    }
  }
}

export { validateTerminalInput, safeWorkspacePath };
