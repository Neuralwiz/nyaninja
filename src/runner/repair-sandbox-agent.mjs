import { Agent } from "agents";
import { createHash, randomUUID } from "node:crypto";
import { contentDigest, deriveEnvironmentDigest } from "../core/capability-identity.mjs";
import { createCandidateVerificationContract } from "../core/candidate-verification-contract.mjs";
import { ALGORITHM_PYTHON_CONFINEMENT, ALGORITHM_PYTHON_RUNNER, evaluateDeclaredAlgorithm } from "../core/algorithm-evaluate.mjs";
import { isSensitiveProjectPath, normalizeProjectPath } from "../policy/write-scope.mjs";
import { bindCandidateVerificationEvidence, extractLaboratoryReport, verifyCandidateVerificationContract } from "../core/candidate-verification-contract.mjs";
import {
  REVISION_APPLY_SCRIPT, REVISION_COPY_SCRIPT, REVISION_EXTRACT_MAX_BYTES, REVISION_EXTRACT_MAX_FILES,
  REVISION_EXTRACT_SCRIPT, REVISION_FILE_MAX_BYTES, REVISION_PATCH_MAX_BYTES, REVISION_TREE_SCRIPT,
  assertPatchDoesNotModifyAcceptanceTests, assertPatchWriteScope, bindRevisionVerificationEvidence,
  classifyUnifiedDiff, resolveLaboratoryVerificationClaim, verifyRevisionVerificationContract
} from "../core/laboratory-revision-verification.mjs";

const BASE_EXTRACT_KEY = "nyaninja:repair-sandbox:base-extract:v1";
const NETWORK_POLICY_KEY = "nyaninja:repair-sandbox:network-policy:v1";
const NETWORK_POLICY = "deny-public-egress-v1";
const HOST_SENTINEL = "/tmp/nyaninja-repair-host-only-probe";
const WORKSPACE_SENTINEL = "/workspace/.nyaninja-repair-write-probe";

const PROBE_SOURCE = [
  "import json, pathlib, socket",
  "host_hidden = not pathlib.Path(" + JSON.stringify(HOST_SENTINEL) + ").exists()",
  "workspace_read_only = False",
  "try:",
  "    pathlib.Path(" + JSON.stringify(WORKSPACE_SENTINEL) + ").write_text('must-not-write')",
  "except OSError as error:",
  "    workspace_read_only = error.errno == 30",
  "network_blocked = False",
  "try:",
  "    connection = socket.create_connection(('1.1.1.1', 80), timeout=1.2)",
  "    connection.close()",
  "except OSError:",
  "    network_blocked = True",
  "print(json.dumps({'hostHidden': host_hidden, 'workspaceReadOnly': workspace_read_only, 'networkBlocked': network_blocked}, separators=(',', ':')))"
].join("\n");


// Mirrors the restrictions the Python algorithm runner applies to itself, then
// confirms the kernel enforces them and the runner still computes under them.
const CONFINEMENT_CHILD = [
  "import ctypes, json, os",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "libc.syscall.restype = ctypes.c_long",
  "abi = libc.syscall(444, None, 0, 1)",
  "errno = 0 if abi >= 0 else ctypes.get_errno()",
  ALGORITHM_PYTHON_CONFINEMENT,
  "engine = apply_python_confinement(libc)",
  "out = {'abi': abi, 'errno': errno, 'engine': engine, 'readBlocked': False, 'writeBlocked': False}",
  "if engine:",
  "    try:",
  "        open('/workspace/candidate.py').close()",
  "    except PermissionError:",
  "        out['readBlocked'] = True",
  "    try:",
  "        open('/tmp/landlock-write-probe', 'w').close()",
  "    except PermissionError:",
  "        out['writeBlocked'] = True",
  "print(json.dumps(out))"
].join("\n");

const KERNEL_LANDLOCK_SOURCE = [
  "import ctypes, json, os",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "libc.syscall.restype = ctypes.c_long",
  "abi = libc.syscall(444, None, 0, 1)",
  "print(json.dumps({'landlockAbi': abi, 'landlockErrno': 0 if abi >= 0 else ctypes.get_errno(), 'kernel': os.uname().release, 'machine': os.uname().machine}))"
].join("\n");

const SECCOMP_CHILD = [
  "import ctypes, json",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "out = {'noNewPrivs': False, 'installed': False, 'errno': None}",
  "if libc.prctl(38, 1, 0, 0, 0) == 0:",
  "    out['noNewPrivs'] = True",
  "    class Filter(ctypes.Structure):",
  "        _fields_ = [('code', ctypes.c_ushort), ('jt', ctypes.c_ubyte), ('jf', ctypes.c_ubyte), ('k', ctypes.c_uint)]",
  "    class Fprog(ctypes.Structure):",
  "        _fields_ = [('len', ctypes.c_ushort), ('filter', ctypes.POINTER(Filter))]",
  "    filt = Filter(0x06, 0, 0, 0x7FFF0000)",
  "    prog = Fprog(1, ctypes.pointer(filt))",
  "    if libc.prctl(22, 2, ctypes.byref(prog)) == 0:",
  "        out['installed'] = True",
  "    else:",
  "        out['errno'] = ctypes.get_errno()",
  "else:",
  "    out['errno'] = ctypes.get_errno()",
  "print(json.dumps(out))"
].join("\n");

const PYTHON_LANDLOCK_PROBE_SOURCE = [
  "import ctypes, json, os, subprocess, sys",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "libc.syscall.restype = ctypes.c_long",
  "abi = libc.syscall(444, None, 0, 1)",
  "result = {'landlockAbi': abi, 'landlockErrno': 0 if abi >= 0 else ctypes.get_errno(), 'kernel': os.uname().release, 'machine': os.uname().machine, 'confinementEngine': None, 'restrictedChildReadBlocked': False, 'restrictedChildWriteBlocked': False, 'numpy': None, 'runnerExit': None, 'runnerReported': False}",
  "try:",
  "    import numpy",
  "    result['numpy'] = numpy.__version__",
  "except ImportError:",
  "    pass",
  "child = subprocess.run([sys.executable, '-I', '-c', " + JSON.stringify(CONFINEMENT_CHILD) + "], capture_output=True, text=True)",
  "try:",
  "    verdict = json.loads(child.stdout.strip().splitlines()[-1])",
  "    result['confinementEngine'] = verdict.get('engine')",
  "    result['restrictedChildReadBlocked'] = verdict.get('readBlocked') is True",
  "    result['restrictedChildWriteBlocked'] = verdict.get('writeBlocked') is True",
  "except Exception:",
  "    pass",
  "read_fd, write_fd = os.pipe()",
  "saved = os.dup(3) if os.path.exists('/proc/self/fd/3') else None",
  "os.dup2(write_fd, 3)",
  "os.close(write_fd)",
  "runner = subprocess.run([sys.executable, '-I', '/workspace/algorithm-python-runner.py'], input='{\"probe\": 7}', capture_output=True, text=True, pass_fds=(3,))",
  "if saved is None:",
  "    os.close(3)",
  "else:",
  "    os.dup2(saved, 3)",
  "    os.close(saved)",
  "reported = os.read(read_fd, 4096).decode()",
  "os.close(read_fd)",
  "result['runnerExit'] = runner.returncode",
  "result['runnerReported'] = '\"probe\": 14' in reported.replace(' ', '') or 'probe' in reported and '14' in reported",
  "result['landlockErrno'] = result['landlockErrno']",
  "seccomp_child = subprocess.run([sys.executable, '-I', '-c', " + JSON.stringify(SECCOMP_CHILD) + "], capture_output=True, text=True)",
  "try:",
  "    result['seccomp'] = json.loads(seccomp_child.stdout.strip().splitlines()[-1])",
  "except Exception:",
  "    result['seccomp'] = {'installed': False, 'errno': None}",
  "print(json.dumps(result, separators=(',', ':')))"
].join("\n");

const MAX_CANDIDATE_FILES = 500;
const MAX_CANDIDATE_FILE_BYTES = 256 * 1024;
const MAX_CANDIDATE_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_EVALUATOR_CASES = 2000;
const MAX_EVALUATOR_CASE_BYTES = 1024 * 1024;
const MAX_EVALUATION_OUTPUT_BYTES = 256 * 1024;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const GENERATED_CANDIDATE_PATH = /(^|\/)(?:node_modules|\.git|\.wrangler|\.next|coverage|dist|build|\.cache)(?:\/|$)/i;
const safeRelativePath = value => typeof value === "string" && value.length <= 512 &&
  !value.startsWith("/") && !value.includes(String.fromCharCode(92)) &&
  normalizeProjectPath(value) === value && !isSensitiveProjectPath(value) &&
  !GENERATED_CANDIDATE_PATH.test(value);

const STAGE_CANDIDATE_SCRIPT = [
  "import base64, hashlib, json, os, pathlib, sys",
  "payload = json.load(sys.stdin)",
  "root = pathlib.Path(payload['root'])",
  "if not str(root).startswith('/tmp/nyaninja-repair-'): raise SystemExit('STAGE_ROOT_DENIED')",
  "root.mkdir(mode=0o700, parents=False, exist_ok=False)",
  "written = 0",
  "for item in payload['files']:",
  "  rel = item['path']",
  "  parts = rel.split('/')",
  "  if not rel or rel.startswith('/') or any(p in ('', '.', '..') for p in parts): raise SystemExit('STAGE_PATH_DENIED')",
  "  raw = base64.b64decode(item['contentBase64'], validate=True)",
  "  if len(raw) != item['size'] or hashlib.sha256(raw).hexdigest() != item['sha256']: raise SystemExit('STAGE_HASH_MISMATCH')",
  "  target = root.joinpath(*parts)",
  "  target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)",
  "  fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o444)",
  "  with os.fdopen(fd, 'wb') as stream: stream.write(raw)",
  "  written += 1",
  "for base, dirs, names in os.walk(root, topdown=False):",
  "  for name in dirs: os.chmod(os.path.join(base, name), 0o555)",
  "os.chmod(root, 0o555)",
  "print(json.dumps({'written': written}, separators=(',', ':')))"
].join("\n");

const CANDIDATE_RUNNER_SOURCE = [
  "import { readFileSync, writeSync, closeSync } from 'node:fs';",
  "import { pathToFileURL } from 'node:url';",
  "const input = JSON.parse(readFileSync(0, 'utf8'));",
  "closeSync(0);",
  "const marker = input.marker;",
  "const candidate = await import(pathToFileURL(process.argv[1]).href);",
  "const operation = candidate[process.argv[2]];",
  "if (typeof operation !== 'function') throw new Error('CANDIDATE_EXPORT_INVALID');",
  "const results = [];",
  "for (const item of input.cases) {",
  "  try {",
  "    const value = await operation(...item.args);",
  "    const encoded = JSON.stringify({ ok: true, value });",
  "    if (typeof encoded !== 'string' || encoded.length > 12000) throw new Error('CANDIDATE_RESULT_TOO_LARGE');",
  "    results.push(JSON.parse(encoded));",
  "  } catch (error) { results.push({ ok: false, error: String(error?.message ?? error).slice(0, 500) }); }",
  "}",
  "const output = JSON.stringify({ results });",
  "if (new TextEncoder().encode(output).byteLength > 240000) throw new Error('CANDIDATE_OUTPUT_LIMIT');",
  "writeSync(1, marker + output + '\\n');"
].join("\n");

const BOUNDARY_PROBE_SOURCE = [
  "import json, pathlib, socket",
  "host_hidden = not pathlib.Path(__HOST_SENTINEL__).exists()",
  "workspace_read_only = False",
  "try: pathlib.Path('/workspace/.nyaninja-repair-write-probe').write_text('blocked')",
  "except OSError as error: workspace_read_only = error.errno == 30",
  "network_blocked = False",
  "try:",
  "  connection = socket.create_connection(('1.1.1.1', 80), timeout=1.2)",
  "  connection.close()",
  "except OSError: network_blocked = True",
  "print(json.dumps({'hostHidden': host_hidden, 'workspaceReadOnly': workspace_read_only, 'networkBlocked': network_blocked}, separators=(',', ':')))"
].join("\n");

function toBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 32_768)));
  }
  return btoa(binary);
}

function inputStream(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}

async function readLimited(stream, maxBytes) {
  if (!stream) return { text: "", truncated: false };
  const reader = stream.getReader();
  const chunks = [];
  let total = 0, truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (remaining <= 0) { truncated = true; await reader.cancel(); break; }
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(chunk); total += chunk.byteLength;
      if (chunk.byteLength < value.byteLength) { truncated = true; await reader.cancel(); break; }
    }
  } finally { try { reader.releaseLock(); } catch {} }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return { text: new TextDecoder().decode(bytes), truncated };
}

async function runBounded(container, argv, stdin = null, timeoutSeconds = 20) {
  const process = await container.exec([
    "timeout", "--signal=TERM", "--kill-after=3", String(timeoutSeconds) + "s", ...argv
  ], { cwd: "/workspace", ...(stdin ? { stdin: inputStream(stdin) } : {}) });
  const [stdout, stderr, exitCode] = await Promise.all([
    readLimited(process.stdout, MAX_EVALUATION_OUTPUT_BYTES),
    readLimited(process.stderr, 16_000),
    process.exitCode
  ]);
  return { exitCode: Number.isInteger(exitCode) ? exitCode : null,
    stdout: stdout.text, stderr: stderr.text,
    outputTruncated: stdout.truncated || stderr.truncated,
    timedOut: exitCode === 124 || exitCode === 137 };
}

function bubblewrapArgs(workspaceRoot, command) {
  return [
    "bwrap", "--die-with-parent", "--new-session",
    "--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts",
    "--disable-userns", "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL",
    "--clearenv", "--ro-bind", "/usr", "/usr", "--ro-bind", "/bin", "/bin",
    "--ro-bind", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64",
    "--ro-bind-try", "/usr/local", "/usr/local", "--dir", "/etc",
    "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
    "--dev", "/dev", "--proc", "/proc", "--size", "67108864", "--tmpfs", "/tmp", "--dir", "/workspace",
    "--ro-bind", workspaceRoot, "/workspace", "--chdir", "/workspace",
    "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin", "--setenv", "HOME", "/tmp",
    "--setenv", "TMPDIR", "/tmp", "--setenv", "NODE_ENV", "test",
    "--setenv", "LANG", "C.UTF-8", "--", ...command
  ];
}

function readOutput(output) {
  const decoder = new TextDecoder();
  return {
    exitCode: Number.isInteger(output?.exitCode) ? output.exitCode : null,
    stdout: decoder.decode(output?.stdout ?? new ArrayBuffer(0)).slice(-16_000),
    stderr: decoder.decode(output?.stderr ?? new ArrayBuffer(0)).slice(-4_000)
  };
}

async function execute(container, argv) {
  const process = await container.exec(argv, { cwd: "/workspace" });
  return readOutput(await process.output());
}

/**
 * Dedicated disposable repair-evaluation microVM.
 *
 * It is intentionally separate from NyaNinjaExecutionAgent: that interactive
 * container needs outbound access for normal development. This container is
 * started with public egress disabled and never inherits the interactive
 * container's snapshot or credentials.
 */
export class NyaNinjaRepairSandbox extends Agent {
  startPromise = null;

  async ensureIsolatedContainer() {
    const container = this.ctx.container;
    if (!container) throw new Error("NYANINJA_REPAIR_SANDBOX_CONTAINER_NOT_CONFIGURED");

    if (container.running) {
      const policy = await this.ctx.storage.get(NETWORK_POLICY_KEY);
      if (policy !== NETWORK_POLICY) {
        throw new Error("NYANINJA_REPAIR_SANDBOX_RUNNING_POLICY_UNVERIFIED");
      }
    } else {
      if (!this.startPromise) {
        this.startPromise = (async () => {
          await container.start({
            image: container.images?.base ?? "cloudflare/debian-trixie",
            entrypoint: ["sleep", "infinity"],
            enableInternet: false,
            instance: "standard-2"
          });
          await this.ctx.storage.put(NETWORK_POLICY_KEY, NETWORK_POLICY);
        })();
      }
      try {
        await this.startPromise;
      } catch (error) {
        this.startPromise = null;
        throw error;
      }
    }
    await container.setInactivityTimeout(5 * 60 * 1000);
    return container;
  }


  /**
   * Evaluate a complete candidate snapshot in a fresh read-only Bubblewrap
   * namespace. Only fixed Node runner/test-runner commands are accepted;
   * model-authored shell commands and evaluator source are never executed.
   */
  async evaluateCandidate({ candidateId, baseline, candidate, contract, cases, timeoutMs = 30_000 } = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(candidateId ?? '') ||
        !baseline || !/^[a-f0-9]{64}$/.test(baseline.digest ?? '') ||
        !Array.isArray(baseline.files) || !candidate || !Array.isArray(candidate.files) ||
        candidate.files.length < 1 || candidate.files.length > MAX_CANDIDATE_FILES ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000 ||
        !contract || !safeRelativePath(contract.file) ||
        typeof contract.exportName !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract.exportName) ||
        !Array.isArray(contract.testFiles ?? []) || (contract.testFiles ?? []).length > 100 ||
        !Array.isArray(cases) || cases.length < 1 || cases.length > MAX_EVALUATOR_CASES ||
        cases.some(item => !item || !Array.isArray(item.args))) {
      throw new Error("REPAIR_SANDBOX_CANDIDATE_INPUT_INVALID");
    }
    const container = await this.ensureIsolatedContainer();
    const validateFiles = (files, label) => {
      const seen = new Set();
      let total = 0;
      const normalized = files.map(file => {
        if (!file || !safeRelativePath(file.path) || seen.has(file.path) ||
            typeof file.content !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '')) {
          throw new Error("REPAIR_SANDBOX_" + label + "_FILE_INVALID");
        }
        seen.add(file.path);
        const bytes = new TextEncoder().encode(file.content);
        if (bytes.byteLength > MAX_CANDIDATE_FILE_BYTES ||
            bytes.some(byte => byte === 0) || sha256(bytes) !== file.sha256) {
          throw new Error("REPAIR_SANDBOX_" + label + "_HASH_OR_SIZE_INVALID");
        }
        total += bytes.byteLength;
        if (total > MAX_CANDIDATE_TOTAL_BYTES) throw new Error("REPAIR_SANDBOX_WORKSPACE_TOO_LARGE");
        return { path: file.path, sha256: file.sha256, size: bytes.byteLength,
          contentBase64: toBase64(bytes) };
      });
      return normalized;
    };
    const baselineFiles = validateFiles(baseline.files, "BASELINE");
    const candidateFiles = validateFiles(candidate.files, "CANDIDATE");
    if (baselineFiles.length !== candidateFiles.length ||
        baselineFiles.some((file, index) => file.path !== candidateFiles[index].path)) {
      throw new Error("REPAIR_SANDBOX_CANDIDATE_MANIFEST_MISMATCH");
    }
    const baselineDigest = sha256(JSON.stringify(
      baselineFiles.map(({ path, sha256: digest }) => ({ path, sha256: digest }))
    ));
    if (baselineDigest !== baseline.digest) throw new Error("REPAIR_SANDBOX_BASELINE_DIGEST_MISMATCH");
    const projectTestsMode = contract.mode === "project-tests";
    const testFiles = contract.testFiles ?? [];
    if ((!projectTestsMode && (!safeRelativePath(contract.file) ||
          !candidateFiles.some(file => file.path === contract.file) ||
          typeof contract.exportName !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract.exportName))) ||
        (projectTestsMode && (contract.file != null || contract.exportName != null || !Array.isArray(testFiles) || !testFiles.length)) ||
        !Array.isArray(testFiles) || testFiles.length > 100 ||
        testFiles.some(path => !safeRelativePath(path) || !candidateFiles.some(file => file.path === path)) ||
        new Set(testFiles).size !== testFiles.length ||
        (contract.frozenIntrinsics != null && typeof contract.frozenIntrinsics !== "boolean")) {
      throw new Error("REPAIR_SANDBOX_EVALUATOR_CONTRACT_INVALID");
    }
    if ((!Array.isArray(cases) || (!cases.length && !projectTestsMode)) ||
        new TextEncoder().encode(JSON.stringify(cases)).byteLength > MAX_EVALUATOR_CASE_BYTES) {
      throw new Error("REPAIR_SANDBOX_EVALUATOR_CASES_TOO_LARGE");
    }

    const workspaceRoot = "/tmp/nyaninja-repair-" + randomUUID();
    const hostSentinel = "/tmp/nyaninja-repair-host-" + randomUUID();
    try {
      const stage = await runBounded(container, ["python3", "-c", STAGE_CANDIDATE_SCRIPT], {
        root: workspaceRoot,
        files: candidateFiles
      }, 10);
      if (stage.exitCode !== 0 || stage.outputTruncated) {
        return { status: "unknown", exitCode: null, errorCode: "REPAIR_SANDBOX_STAGE_FAILED" };
      }
      const stageReceipt = JSON.parse(stage.stdout.trim().split(/\r?\n/).at(-1));
      if (stageReceipt.written !== candidateFiles.length) throw new Error("REPAIR_SANDBOX_STAGE_INCOMPLETE");

      const hostSetup = await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").write_text('host-only')"
      ], null, 5);
      if (hostSetup.exitCode !== 0) throw new Error("REPAIR_SANDBOX_HOST_SENTINEL_SETUP_FAILED");

      const probeSource = BOUNDARY_PROBE_SOURCE.replace("__HOST_SENTINEL__", JSON.stringify(hostSentinel));
      const probe = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/python3", "-c", probeSource
      ]), null, 5);
      let boundaryProbe = null;
      try { boundaryProbe = JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      const boundaryPassed = probe.exitCode === 0 && !probe.timedOut && !probe.outputTruncated &&
        boundaryProbe?.hostHidden === true && boundaryProbe?.workspaceReadOnly === true &&
        boundaryProbe?.networkBlocked === true;
      if (!boundaryPassed) {
        return { status: "failed", exitCode: null, errorCode: "REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN",
          sandbox: { boundaryProbe, networkPolicy: NETWORK_POLICY } };
      }

      let runner = { exitCode: 0, timedOut: false, outputTruncated: false, stdout: "", stderr: "" };
      let payload = { results: [] };
      if (!projectTestsMode) {
        const marker = "__NYANINJA_CANDIDATE_" + randomUUID() + "__";
        runner = await runBounded(container, bubblewrapArgs(workspaceRoot, [
          "/usr/bin/prlimit", "--cpu=10", "--as=8589934592", "--fsize=1048576", "--nproc=64", "--nofile=128", "--",
          "/usr/local/bin/node", "--frozen-intrinsics", "--input-type=module", "-e",
          CANDIDATE_RUNNER_SOURCE, "/workspace/" + contract.file, contract.exportName
        ]), { marker, cases }, Math.max(1, Math.min(60, Math.ceil(timeoutMs / 1000))));
        if (runner.exitCode !== 0 || runner.timedOut || runner.outputTruncated) {
          return { status: "failed", exitCode: runner.exitCode,
            errorCode: runner.timedOut ? "REPAIR_SANDBOX_CANDIDATE_TIMEOUT"
              : runner.outputTruncated ? "REPAIR_SANDBOX_OUTPUT_LIMIT" : "REPAIR_SANDBOX_CANDIDATE_FAILED",
            sandbox: { boundaryProbe, candidateTimedOut: runner.timedOut,
              candidateStdout: runner.stdout.slice(-1600), candidateStderr: runner.stderr.slice(-1600),
              networkPolicy: NETWORK_POLICY } };
        }
        const markerIndex = runner.stdout.lastIndexOf(marker);
        if (markerIndex < 0) throw new Error("REPAIR_SANDBOX_RESULT_MARKER_MISSING");
        try { payload = JSON.parse(runner.stdout.slice(markerIndex + marker.length).trim()); }
        catch { throw new Error("REPAIR_SANDBOX_RESULT_INVALID"); }
      }
      if (!Array.isArray(payload?.results) || payload.results.length !== cases.length) {
        throw new Error("REPAIR_SANDBOX_RESULT_COUNT_MISMATCH");
      }

      let testSuite = null;
      if ((contract.testFiles ?? []).length) {
        const testRun = await runBounded(container, bubblewrapArgs(workspaceRoot, [
          "/usr/bin/prlimit", "--cpu=10", "--as=8589934592", "--fsize=1048576", "--nproc=64", "--nofile=128", "--",
          "/usr/local/bin/node", "--frozen-intrinsics", "--test",
          ...(contract.testFiles ?? []).map(path => "/workspace/" + path)
        ]), null, Math.max(1, Math.min(60, Math.ceil(timeoutMs / 1000))));
        testSuite = {
          passed: testRun.exitCode === 0 && !testRun.timedOut && !testRun.outputTruncated,
          exitCode: testRun.exitCode,
          errorCode: testRun.timedOut ? "PROJECT_TEST_TIMEOUT"
            : testRun.outputTruncated ? "PROJECT_TEST_OUTPUT_LIMIT"
            : testRun.exitCode === 0 ? null : "PROJECT_TEST_SUITE_FAILED",
          files: contract.testFiles ?? [],
          stdout: testRun.stdout.slice(-4000),
          stderr: testRun.stderr.slice(-4000)
        };
      }
      const testOutput = testSuite ? testSuite.stdout + "\n" + testSuite.stderr : "";
      return {
        status: "completed", exitCode: 0, results: payload.results,
        artifactDigest: sha256(JSON.stringify(candidateFiles.map(({ path, content, sha256: digest }) => ({ path, content, sha256: digest })))),
        logsDigest: sha256(runner.stdout + "\n" + runner.stderr + "\n" + testOutput),
        sandbox: { networkPolicy: NETWORK_POLICY, boundaryProbe, candidateTimedOut: false, testSuite }
      };
    } finally {
      await runBounded(container, ["python3", "-c",
        "import pathlib, shutil, sys; p=pathlib.Path(sys.argv[1]); shutil.rmtree(p, ignore_errors=True) if str(p).startswith('/tmp/nyaninja-repair-') else None",
        workspaceRoot
      ], null, 5).catch(() => undefined);
      await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").unlink(missing_ok=True)"
      ], null, 5).catch(() => undefined);
    }
  }

  /**
   * Independently evaluate a laboratory candidate against frozen acceptance
   * tests. The constructor cannot supply or modify those tests.
   */
  async evaluateLaboratoryCandidate({ contract, timeoutMs = 30_000 } = {}) {
    if (!verifyCandidateVerificationContract(contract)) {
      throw new Error("LABORATORY_CONTRACT_INVALID");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
      throw new Error("REPAIR_SANDBOX_CANDIDATE_INPUT_INVALID");
    }
    const candidatePaths = new Set(contract.candidateFiles.map(file => file.path));
    for (const testFile of contract.acceptanceTests) {
      if (candidatePaths.has(testFile.path)) throw new Error("LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS");
    }
    const staged = [...contract.candidateFiles, ...contract.acceptanceTests].map(file => {
      const bytes = new TextEncoder().encode(file.content);
      return {
        path: file.path,
        sha256: file.sha256,
        size: bytes.byteLength,
        contentBase64: toBase64(bytes)
      };
    });
    if (staged.length > MAX_CANDIDATE_FILES) throw new Error("REPAIR_SANDBOX_WORKSPACE_TOO_LARGE");
    const container = await this.ensureIsolatedContainer();
    const workspaceRoot = "/tmp/nyaninja-repair-" + randomUUID();
    const hostSentinel = "/tmp/nyaninja-repair-host-" + randomUUID();
    try {
      const stage = await runBounded(container, ["python3", "-c", STAGE_CANDIDATE_SCRIPT], {
        root: workspaceRoot,
        files: staged
      }, 10);
      if (stage.exitCode !== 0 || stage.outputTruncated) {
        return { status: "unknown", exitCode: null, errorCode: "REPAIR_SANDBOX_STAGE_FAILED" };
      }
      const hostSetup = await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").write_text('host-only')"
      ], null, 5);
      if (hostSetup.exitCode !== 0) throw new Error("REPAIR_SANDBOX_HOST_SENTINEL_SETUP_FAILED");
      const probeSource = BOUNDARY_PROBE_SOURCE.replace("__HOST_SENTINEL__", JSON.stringify(hostSentinel));
      const probe = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/python3", "-c", probeSource
      ]), null, 5);
      let boundaryProbe = null;
      try { boundaryProbe = JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      const boundaryPassed = probe.exitCode === 0 && !probe.timedOut && !probe.outputTruncated &&
        boundaryProbe?.hostHidden === true && boundaryProbe?.workspaceReadOnly === true &&
        boundaryProbe?.networkBlocked === true;
      if (!boundaryPassed) {
        return { status: "failed", exitCode: null, errorCode: "REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN",
          sandbox: { boundaryProbe, networkPolicy: NETWORK_POLICY } };
      }
      const testRun = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/prlimit", "--cpu=10", "--as=8589934592", "--fsize=1048576", "--nproc=64", "--nofile=128", "--",
        "/usr/local/bin/node", "--frozen-intrinsics", "--test",
        ...contract.acceptanceTests.map(file => "/workspace/" + file.path)
      ]), null, Math.max(1, Math.min(60, Math.ceil(timeoutMs / 1000))));
      const logsDigest = sha256(testRun.stdout + "\n" + testRun.stderr);
      const evidence = {
        evaluatorId: "NyaNinjaRepairSandbox",
        contractDigest: contract.digest,
        candidateDigest: contract.candidateDigest,
        acceptanceTestDigest: contract.acceptanceTestDigest,
        environmentDigest: contract.environmentDigest,
        artifactDigest: contract.artifactDigest,
        missionId: contract.missionId ?? null,
        status: testRun.exitCode === 0 && !testRun.timedOut && !testRun.outputTruncated ? "passed" : "failed",
        testPassed: testRun.exitCode === 0 && !testRun.timedOut && !testRun.outputTruncated,
        logsDigest,
        stale: false
      };
      const bound = bindCandidateVerificationEvidence(contract, evidence);
      return {
        status: bound.status === "accepted" ? "completed" : "failed",
        evaluatorId: "NyaNinjaRepairSandbox",
        contractDigest: contract.digest,
        candidateDigest: contract.candidateDigest,
        acceptanceTestDigest: contract.acceptanceTestDigest,
        environmentDigest: contract.environmentDigest,
        artifactDigest: contract.artifactDigest,
        missionId: contract.missionId ?? null,
        logsDigest,
        testPassed: evidence.testPassed,
        verification: bound,
        report: bound.status === "accepted" ? extractLaboratoryReport(testRun.stdout) : null,
        sandbox: {
          networkPolicy: NETWORK_POLICY,
          boundaryProbe,
          testSuite: {
            passed: evidence.testPassed,
            exitCode: testRun.exitCode,
            files: contract.acceptanceTests.map(file => file.path),
            stdout: testRun.stdout.slice(-4000),
            stderr: testRun.stderr.slice(-4000)
          }
        }
      };
    } finally {
      await runBounded(container, ["python3", "-c",
        "import pathlib, shutil, sys; p=pathlib.Path(sys.argv[1]); shutil.rmtree(p, ignore_errors=True) if str(p).startswith('/tmp/nyaninja-repair-') else None",
        workspaceRoot
      ], null, 5).catch(() => undefined);
      await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").unlink(missing_ok=True)"
      ], null, 5).catch(() => undefined);
    }
  }

  /**
   * Independently reconstruct a revision-pinned candidate from a trusted base
   * archive and patch. The constructor workspace is not authoritative.
   * A reused extract never reuses a previous acceptance verdict.
   */
  async evaluateRevisionCandidate({
    contract, archiveBase64, patchBase64, timeoutMs = 30_000
  } = {}) {
    if (!verifyRevisionVerificationContract(contract)) throw new Error("LABORATORY_CONTRACT_INVALID");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) {
      throw new Error("REPAIR_SANDBOX_CANDIDATE_INPUT_INVALID");
    }
    if (typeof archiveBase64 !== "string" || typeof patchBase64 !== "string") {
      throw new Error("REPAIR_SANDBOX_CANDIDATE_INPUT_INVALID");
    }
    const archiveBytes = Uint8Array.from(atob(archiveBase64), char => char.charCodeAt(0));
    const patchBytes = Uint8Array.from(atob(patchBase64), char => char.charCodeAt(0));
    if (sha256(archiveBytes) !== contract.archiveSha256) throw new Error("LABORATORY_ARCHIVE_DIGEST_MISMATCH");
    if (sha256(patchBytes) !== contract.patchSha256) throw new Error("LABORATORY_PATCH_DIGEST_MISMATCH");
    if (patchBytes.byteLength < 1 || patchBytes.byteLength > REVISION_PATCH_MAX_BYTES) {
      throw new Error("LABORATORY_PATCH_TOO_LARGE");
    }
    let patchText;
    try { patchText = new TextDecoder("utf-8", { fatal: true }).decode(patchBytes); }
    catch { throw new Error("LABORATORY_PATCH_INVALID"); }
    const classified = classifyUnifiedDiff(patchText);
    const patchPaths = classified.paths;
    assertPatchWriteScope(patchPaths, contract.allowedWritePaths);
    assertPatchDoesNotModifyAcceptanceTests(patchPaths, contract.acceptanceTests);
    const claim = resolveLaboratoryVerificationClaim({
      verificationScope: contract.verificationScope,
      claimedFullVerification: false
    });

    const container = await this.ensureIsolatedContainer();
    const archivePath = "/tmp/nyaninja-repair-archive-" + randomUUID() + ".tar.gz";
    const writeArchive = await runBounded(container, ["python3", "-c",
      "import base64, hashlib, pathlib, sys, json; p=json.load(sys.stdin); data=base64.b64decode(p['archiveBase64'], validate=True); pathlib.Path(p['path']).write_bytes(data); print(hashlib.sha256(data).hexdigest())"
    ], { path: archivePath, archiveBase64 }, 20);
    if (writeArchive.exitCode !== 0 || writeArchive.stdout.trim() !== contract.archiveSha256) {
      throw new Error("LABORATORY_ARCHIVE_WRITE_FAILED");
    }

    const toolchain = await runBounded(container, ["python3", "-c",
      "import json, subprocess; node=subprocess.check_output(['/usr/local/bin/node','--version'], text=True).strip(); git=subprocess.check_output(['git','--version'], text=True).strip(); print(json.dumps({'node': node, 'git': git}, separators=(',', ':')))"
    ], null, 5);
    let toolchainIdentity = null;
    try { toolchainIdentity = JSON.parse(toolchain.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
    if (toolchain.exitCode !== 0 || typeof toolchainIdentity?.node !== "string" || typeof toolchainIdentity?.git !== "string") {
      throw new Error("REPAIR_SANDBOX_TOOLCHAIN_UNVERIFIED");
    }
    const cached = await this.ctx.storage.get(BASE_EXTRACT_KEY);
    const reuseEligible = cached?.repository === contract.repository &&
      cached?.commitSha === contract.commitSha &&
      cached?.treeSha === contract.treeSha &&
      cached?.archiveSha256 === contract.archiveSha256 &&
      cached?.evaluatorId === "NyaNinjaRepairSandbox" &&
      cached?.networkPolicy === NETWORK_POLICY &&
      cached?.securityProfile === "repair_egress_denied" &&
      cached?.nodeVersion === toolchainIdentity.node &&
      cached?.gitVersion === toolchainIdentity.git &&
      typeof cached?.root === "string" && cached.root.startsWith("/tmp/nyaninja-repair-base-") &&
      typeof cached?.treeDigest === "string";
    let baseRoot = reuseEligible ? cached.root : "/tmp/nyaninja-repair-base-" + contract.commitSha;
    let reusedBaseExtract = false;
    let baseTreeDigest = reuseEligible ? cached.treeDigest : null;
    let lockfileSha256 = reuseEligible ? cached.lockfileSha256 ?? null : null;
    if (reuseEligible) {
      const rehashed = await runBounded(container, ["python3", "-c", REVISION_TREE_SCRIPT], {
        root: cached.root
      }, 20);
      let receipt = null;
      try { receipt = JSON.parse(rehashed.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      reusedBaseExtract = rehashed.exitCode === 0 && !rehashed.outputTruncated &&
        receipt?.treeDigest === cached.treeDigest &&
        (cached.lockfileSha256 == null || receipt?.lockfileSha256 === cached.lockfileSha256);
      if (reusedBaseExtract) {
        baseTreeDigest = receipt.treeDigest;
        lockfileSha256 = receipt.lockfileSha256 ?? null;
      }
    }
    if (!reusedBaseExtract) {
      baseRoot = "/tmp/nyaninja-repair-base-" + randomUUID();
      const extracted = await runBounded(container, ["python3", "-c", REVISION_EXTRACT_SCRIPT], {
        archivePath,
        root: baseRoot,
        maxFiles: REVISION_EXTRACT_MAX_FILES,
        maxBytes: REVISION_EXTRACT_MAX_BYTES,
        maxFileBytes: REVISION_FILE_MAX_BYTES
      }, 30);
      if (extracted.exitCode !== 0 || extracted.outputTruncated) {
        throw new Error("REPAIR_SANDBOX_STAGE_FAILED");
      }
      const receipt = JSON.parse(extracted.stdout.trim().split(/\r?\n/).at(-1));
      baseTreeDigest = receipt.treeDigest;
      lockfileSha256 = receipt.lockfileSha256 ?? null;
      await this.ctx.storage.put(BASE_EXTRACT_KEY, {
        repository: contract.repository,
        commitSha: contract.commitSha,
        treeSha: contract.treeSha,
        archiveSha256: contract.archiveSha256,
        evaluatorId: "NyaNinjaRepairSandbox",
        networkPolicy: NETWORK_POLICY,
        securityProfile: "repair_egress_denied",
        nodeVersion: toolchainIdentity.node,
        gitVersion: toolchainIdentity.git,
        lockfileSha256,
        root: baseRoot,
        treeDigest: baseTreeDigest,
        fileCount: receipt.written
      });
    }

    const workspaceRoot = "/tmp/nyaninja-repair-" + randomUUID();
    const hostSentinel = "/tmp/nyaninja-repair-host-" + randomUUID();
    try {
      const copied = await runBounded(container, ["python3", "-c", REVISION_COPY_SCRIPT], {
        source: baseRoot, root: workspaceRoot
      }, 20);
      if (copied.exitCode !== 0) throw new Error("REPAIR_SANDBOX_STAGE_FAILED");
      const applied = await runBounded(container, ["python3", "-c", REVISION_APPLY_SCRIPT], {
        root: workspaceRoot,
        patchHex: [...patchBytes].map(byte => byte.toString(16).padStart(2, "0")).join(""),
        patchSha256: contract.patchSha256,
        acceptanceTests: contract.acceptanceTests,
        presentPaths: classified.present,
        deletedPaths: classified.deleted
      }, 20);
      if (applied.exitCode !== 0 || applied.outputTruncated) {
        const reason = String(applied.stderr + applied.stdout);
        if (reason.includes("LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS")) {
          throw new Error("LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS");
        }
        if (reason.includes("LABORATORY_ACCEPTANCE_TESTS_MISSING")) {
          throw new Error("LABORATORY_ACCEPTANCE_TESTS_MISSING");
        }
        return { status: "failed", errorCode: "LABORATORY_PATCH_APPLY_FAILED", independent: true };
      }
      const candidate = JSON.parse(applied.stdout.trim().split(/\r?\n/).at(-1));
      for (const testPath of contract.acceptanceTests) {
        if (!candidate.acceptanceTestHashes?.[testPath]) throw new Error("LABORATORY_ACCEPTANCE_TESTS_MISSING");
      }
      const hostSetup = await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").write_text('host-only')"
      ], null, 5);
      if (hostSetup.exitCode !== 0) throw new Error("REPAIR_SANDBOX_HOST_SENTINEL_SETUP_FAILED");
      const probeSource = BOUNDARY_PROBE_SOURCE.replace("__HOST_SENTINEL__", JSON.stringify(hostSentinel));
      const probe = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/python3", "-c", probeSource
      ]), null, 5);
      let boundaryProbe = null;
      try { boundaryProbe = JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      const boundaryPassed = probe.exitCode === 0 && !probe.timedOut && !probe.outputTruncated &&
        boundaryProbe?.hostHidden === true && boundaryProbe?.workspaceReadOnly === true &&
        boundaryProbe?.networkBlocked === true;
      if (!boundaryPassed) {
        return { status: "failed", exitCode: null, errorCode: "REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN",
          sandbox: { boundaryProbe, networkPolicy: NETWORK_POLICY } };
      }
      const testsToRun = contract.verificationScope === "full"
        ? (Array.isArray(candidate.testPaths) ? candidate.testPaths : [])
        : contract.acceptanceTests;
      if (!testsToRun.length || testsToRun.length > 100 && contract.verificationScope !== "full") {
        return { status: "not_run", reason: "LABORATORY_ACCEPTANCE_TESTS_INVALID", independent: true };
      }
      if (contract.verificationScope === "full" && testsToRun.length > 100) {
        return {
          status: "not_run",
          reason: "LABORATORY_FULL_VERIFICATION_EXCEEDS_RUN_LIMIT",
          independent: true,
          verificationScope: "full",
          claimedFullVerification: false,
          testsDiscovered: testsToRun.length
        };
      }
      const testRun = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/prlimit", "--cpu=10", "--as=8589934592", "--fsize=1048576", "--nproc=64", "--nofile=128", "--",
        "/usr/local/bin/node", "--frozen-intrinsics", "--test",
        ...testsToRun.map(path => "/workspace/" + path)
      ]), null, Math.max(1, Math.min(60, Math.ceil(timeoutMs / 1000))));
      const logsDigest = sha256(testRun.stdout + "\n" + testRun.stderr);
      const evidence = {
        evaluatorId: "NyaNinjaRepairSandbox",
        contractDigest: contract.digest,
        archiveSha256: contract.archiveSha256,
        patchSha256: contract.patchSha256,
        commitSha: contract.commitSha,
        treeSha: contract.treeSha,
        verificationScope: contract.verificationScope,
        claimedFullVerification: claim.claimedFullVerification,
        baseTreeDigest,
        candidateTreeDigest: candidate.treeDigest,
        missionId: contract.missionId ?? null,
        status: testRun.exitCode === 0 && !testRun.timedOut && !testRun.outputTruncated ? "passed" : "failed",
        testPassed: testRun.exitCode === 0 && !testRun.timedOut && !testRun.outputTruncated,
        logsDigest,
        stale: false,
        reusedBaseExtract
      };
      const bound = bindRevisionVerificationEvidence(contract, evidence);
      return {
        status: bound.status === "accepted" ? "passed" : "failed",
        independent: true,
        evaluatorId: "NyaNinjaRepairSandbox",
        contractDigest: contract.digest,
        archiveSha256: contract.archiveSha256,
        patchSha256: contract.patchSha256,
        commitSha: contract.commitSha,
        treeSha: contract.treeSha,
        archiveProvenance: contract.archiveProvenance,
        baseTreeDigest,
        candidateTreeDigest: candidate.treeDigest,
        verificationScope: contract.verificationScope,
        claimedFullVerification: claim.claimedFullVerification && bound.status === "accepted",
        dependencyImpact: claim.dependencyImpact,
        reusedBaseExtract,
        reuseEligible,
        lockfileSha256,
        nodeVersion: toolchainIdentity.node,
        candidateFileCount: candidate.fileCount,
        patchPaths,
        logsDigest,
        testPassed: evidence.testPassed,
        verification: bound,
        sandbox: {
          networkPolicy: NETWORK_POLICY,
          boundaryProbe,
          testSuite: {
            passed: evidence.testPassed,
            exitCode: testRun.exitCode,
            files: testsToRun,
            stdout: testRun.stdout.slice(-4000),
            stderr: testRun.stderr.slice(-4000)
          }
        }
      };
    } finally {
      await runBounded(container, ["python3", "-c",
        "import pathlib, shutil, sys; p=pathlib.Path(sys.argv[1]); shutil.rmtree(p, ignore_errors=True) if str(p).startswith('/tmp/nyaninja-repair-') and not str(p).startswith('/tmp/nyaninja-repair-base-') else None",
        workspaceRoot
      ], null, 5).catch(() => undefined);
      await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(hostSentinel) + ").unlink(missing_ok=True)"
      ], null, 5).catch(() => undefined);
      await runBounded(container, ["python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(archivePath) + ").unlink(missing_ok=True)"
      ], null, 5).catch(() => undefined);
    }
  }

  /**
   * Fixed production acceptance probe: executes a tiny, bundled candidate
   * through the same candidate evaluator path without accepting caller code.
   */
  async probeCandidateExecution() {
    const source = "export function add(a, b) { return a + b; }\n";
    const file = { path: "src/repair-probe.mjs", content: source, sha256: sha256(source) };
    const digest = sha256(JSON.stringify([{ path: file.path, sha256: file.sha256 }]));
    try {
      const result = await this.evaluateCandidate({
        candidateId: "production-boundary-probe",
        baseline: { digest, files: [file] },
        candidate: { files: [file] },
        contract: { file: file.path, exportName: "add", testFiles: [] },
        cases: [{ args: [2, 3] }, { args: [-1, 4] }],
        timeoutMs: 10_000
      });
      const expected = [5, 3];
      const candidatePassed = result?.status === "completed" &&
        Array.isArray(result.results) && result.results.length === expected.length &&
        result.results.every((item, index) => item?.ok === true && item.value === expected[index]);
      const boundary = result?.sandbox?.boundaryProbe;
      const boundaryPassed = boundary?.hostHidden === true &&
        boundary?.workspaceReadOnly === true && boundary?.networkBlocked === true;
      return {
        status: candidatePassed && boundaryPassed ? "verified" : "failed",
        errorCode: candidatePassed && boundaryPassed ? null
          : result?.errorCode ?? "REPAIR_SANDBOX_CANDIDATE_PROBE_NOT_PROVEN",
        candidateExecution: candidatePassed,
        boundaryProbe: boundary ?? null,
        artifactDigest: result?.artifactDigest ?? null,
        logsDigest: result?.logsDigest ?? null
      };
    } catch (error) {
      return {
        status: "unknown",
        errorCode: String(error?.message ?? "REPAIR_SANDBOX_CANDIDATE_PROBE_FAILED").slice(0, 160),
        candidateExecution: false,
        boundaryProbe: null
      };
    }
  }

  /**
   * Production compatibility probe for Python algorithm evaluation: the real
   * Python runner and harness inside the same Bubblewrap namespace, plus a
   * direct check that Landlock is enforced by this kernel.
   */
  async probePythonEvaluation() {
    const container = await this.ensureIsolatedContainer();
    const workspaceRoot = "/tmp/nyaninja-repair-" + randomUUID();
    const candidate = "def solve(data):\n    if not isinstance(data, dict) or not isinstance(data.get(\"probe\"), int):\n        raise ValueError(\"probe\")\n    return {\"probe\": data[\"probe\"] * 2}\n";
    try {
      const files = [
        { path: "candidate.py", content: candidate },
        { path: "algorithm-python-runner.py", content: ALGORITHM_PYTHON_RUNNER }
      ].map(file => {
        const bytes = new TextEncoder().encode(file.content);
        return { path: file.path, sha256: sha256(file.content), size: bytes.byteLength, contentBase64: toBase64(bytes) };
      });
      const stage = await runBounded(container, ["python3", "-c", STAGE_CANDIDATE_SCRIPT], { root: workspaceRoot, files }, 10);
      if (stage.exitCode !== 0 || stage.outputTruncated) {
        return { status: "unknown", errorCode: "REPAIR_SANDBOX_STAGE_FAILED" };
      }
      const outerKernel = await runBounded(container, ["/usr/bin/python3", "-I", "-c", KERNEL_LANDLOCK_SOURCE], null, 5);
      let outerLandlock = null;
      try { outerLandlock = JSON.parse(outerKernel.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      const probe = await runBounded(container, bubblewrapArgs(workspaceRoot, [
        "/usr/bin/prlimit", "--cpu=10", "--as=8589934592", "--nproc=64", "--nofile=128", "--",
        "/usr/bin/python3", "-I", "-c", PYTHON_LANDLOCK_PROBE_SOURCE
      ]), null, 20);
      let landlock = null;
      try { landlock = JSON.parse(probe.stdout.trim().split(/\r?\n/).at(-1)); } catch {}
      const confinementEngine = landlock?.confinementEngine === "landlock" || landlock?.confinementEngine === "seccomp-open-deny"
        ? landlock.confinementEngine : null;
      const landlockEnforced = probe.exitCode === 0 && confinementEngine !== null &&
        landlock?.restrictedChildReadBlocked === true && landlock?.restrictedChildWriteBlocked === true && landlock?.runnerExit === 0 && landlock?.runnerReported === true;
      const evaluation = await evaluateDeclaredAlgorithm({
        algorithmId: "python_isolation_probe",
        language: "python",
        source: candidate,
        fixtures: [{ id: "three", input: { probe: 3 }, expected: { probe: 6 } }, { id: "five", input: { probe: 5 }, expected: { probe: 10 } }],
        holdout: [{ id: "eight", input: { probe: 8 }, expected: { probe: 16 } }],
        negatives: [{ id: "text", input: { probe: "x" } }],
        constructorId: "NyaNinjaRepairSandboxProbe",
        evaluatorId: "NyaNinjaRepairSandbox",
        evaluateCandidate: async ({ candidateFiles, acceptanceTests, holdoutTests }) => {
          const tests = [...acceptanceTests, ...holdoutTests];
          const contract = createCandidateVerificationContract({
            candidateId: "python-isolation-probe",
            candidateFiles,
            baselineFiles: candidateFiles,
            acceptanceTests: tests,
            environmentDigest: deriveEnvironmentDigest({ isolation: "repair_sandbox" }),
            artifactDigest: contentDigest(candidateFiles)
          });
          const evaluated = await this.evaluateLaboratoryCandidate({ contract });
          return {
            status: evaluated?.testPassed === true && evaluated?.verification?.status === "accepted" ? "passed" : "failed",
            evaluatorId: evaluated?.evaluatorId ?? null,
            logsDigest: evaluated?.logsDigest ?? null,
            reason: evaluated?.errorCode ?? evaluated?.verification?.reason ?? null,
            diagnostic: String(evaluated?.sandbox?.testSuite?.stdout ?? "").slice(-600)
          };
        }
      });
      const passed = landlockEnforced && evaluation.status === "passed";
      return {
        status: passed ? "verified" : "failed",
        errorCode: passed ? null : !landlockEnforced ? "REPAIR_SANDBOX_PYTHON_CONFINEMENT_NOT_PROVEN" : "REPAIR_SANDBOX_PYTHON_EVALUATION_NOT_PROVEN",
        landlock,
        landlockEnforced,
        confinementEngine,
        outerLandlock,
        probeExitCode: probe.exitCode,
        probeStderr: probe.stderr.slice(-400),
        evaluation: {
          status: evaluation.status,
          reason: evaluation.reason,
          sourceDigest: evaluation.sourceDigest,
          logsDigest: evaluation.logsDigest ?? null,
          acceptanceCount: evaluation.acceptanceCount,
          holdoutCount: evaluation.holdoutCount,
          negativeCount: evaluation.negativeCount
        },
        networkPolicy: NETWORK_POLICY,
        verifiedAt: new Date().toISOString()
      };
    } catch (error) {
      return { status: "unknown", errorCode: String(error?.message ?? "REPAIR_SANDBOX_PYTHON_PROBE_FAILED").slice(0, 160) };
    } finally {
      await runBounded(container, ["python3", "-c",
        "import pathlib, shutil, sys; p=pathlib.Path(sys.argv[1]); shutil.rmtree(p, ignore_errors=True) if str(p).startswith('/tmp/nyaninja-repair-') else None",
        workspaceRoot
      ], null, 5).catch(() => undefined);
    }
  }

  /**
   * Infrastructure-only boundary probe. Candidate execution independently
   * repeats this proof against its fresh, read-only candidate mount.
   */
  async probeIsolation() {
    const container = await this.ensureIsolatedContainer();
    const hostSetup = await execute(container, [
      "python3", "-c",
      "from pathlib import Path; Path(" + JSON.stringify(HOST_SENTINEL) + ").write_text('host-only')"
    ]);
    if (hostSetup.exitCode !== 0) {
      return {
        status: "failed",
        errorCode: "REPAIR_SANDBOX_HOST_PROBE_SETUP_FAILED",
        stderr: hostSetup.stderr
      };
    }

    const bwrapArgs = [
      "--die-with-parent", "--new-session",
      "--unshare-user", "--unshare-pid", "--unshare-net",
      "--unshare-ipc", "--unshare-uts", "--disable-userns",
      "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL",
      "--clearenv",
      "--ro-bind", "/usr", "/usr",
      "--ro-bind", "/bin", "/bin",
      "--ro-bind", "/lib", "/lib",
      "--ro-bind-try", "/lib64", "/lib64",
      "--dir", "/etc",
      "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
      "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--dev", "/dev", "--proc", "/proc",
      "--tmpfs", "/tmp",
      "--ro-bind", "/workspace", "/workspace",
      "--chdir", "/workspace",
      "--setenv", "PATH", "/usr/bin:/bin",
      "--setenv", "LANG", "C.UTF-8",
      "--", "/usr/bin/python3", "-c", PROBE_SOURCE
    ];

    let result;
    try {
      result = await execute(container, ["bwrap", ...bwrapArgs]);
    } finally {
      await execute(container, [
        "python3", "-c",
        "from pathlib import Path; Path(" + JSON.stringify(HOST_SENTINEL) + ").unlink(missing_ok=True)"
      ]).catch(() => undefined);
    }

    if (result.exitCode !== 0) {
      return {
        status: "unsupported",
        errorCode: "REPAIR_SANDBOX_BWRAP_PROBE_FAILED",
        stderr: result.stderr.slice(-2000),
        networkPolicy: NETWORK_POLICY
      };
    }

    let boundaryProbe = null;
    try {
      const lines = result.stdout.trim().split(/\r?\n/);
      boundaryProbe = JSON.parse(lines.at(-1));
    } catch {
      return {
        status: "inconclusive",
        errorCode: "REPAIR_SANDBOX_PROBE_OUTPUT_INVALID",
        networkPolicy: NETWORK_POLICY
      };
    }

    const isolated = boundaryProbe.hostHidden === true &&
      boundaryProbe.workspaceReadOnly === true &&
      boundaryProbe.networkBlocked === true;

    return {
      status: isolated ? "verified" : "failed",
      networkPolicy: NETWORK_POLICY,
      boundaryProbe,
      verifiedAt: new Date().toISOString(),
      errorCode: isolated ? null : "REPAIR_SANDBOX_BOUNDARY_NOT_PROVEN"
    };
  }
}
