const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9._\/-]{1,120}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const PRODUCT_SOURCE_ROOT = '/opt/nyaninja-source';
export const PRODUCT_SOURCE_MISSIONS_ROOT = '/opt/nyaninja-missions';
export const PRODUCT_REPOSITORY = 'Neuralwiz/nyaninja';
export const TERMINAL_WORKSPACE_ROOT = '/workspace';
export const PRODUCT_SOURCE_PREFLIGHT_STATES = Object.freeze([
  'READY', 'RESUMABLE', 'ISOLATED_NEW_CHECKOUT', 'BLOCKED'
]);

function fail(code) { throw new Error(code); }

export function isConfinedTerminalCwd(cwd, root) {
  return typeof cwd === 'string' && typeof root === 'string' &&
    (cwd === root || cwd.startsWith(root + '/'));
}

export function missionCheckoutKey(missionId) {
  if (typeof missionId !== 'string' || !MISSION_ID.test(missionId)) fail('PRODUCT_SOURCE_MISSION_ID_INVALID');
  return missionId.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function productSourceMissionRoot(missionId) {
  return PRODUCT_SOURCE_MISSIONS_ROOT + '/' + missionCheckoutKey(missionId) + '/source';
}

export function isAllowedProductSourceRoot(root) {
  if (root === PRODUCT_SOURCE_ROOT) return true;
  if (typeof root !== 'string' || !root.startsWith(PRODUCT_SOURCE_MISSIONS_ROOT + '/')) return false;
  if (root.includes('\\') || root.split(/[\\/]+/).includes('..')) return false;
  return /^\/opt\/nyaninja-missions\/[A-Za-z0-9._-]+\/source$/.test(root);
}

export function isProductSourceTerminalCwd(cwd) {
  if (typeof cwd !== 'string' || cwd.includes('\\') || cwd.split(/[\\/]+/).includes('..')) return false;
  if (isConfinedTerminalCwd(cwd, PRODUCT_SOURCE_ROOT)) return true;
  if (!cwd.startsWith(PRODUCT_SOURCE_MISSIONS_ROOT + '/')) return false;
  const rest = cwd.slice(PRODUCT_SOURCE_MISSIONS_ROOT.length + 1);
  const slash = rest.indexOf('/');
  if (slash < 1) return false;
  const root = PRODUCT_SOURCE_MISSIONS_ROOT + '/' + rest.slice(0, slash) + '/source';
  return isAllowedProductSourceRoot(root) && isConfinedTerminalCwd(cwd, root);
}

export function terminalCwdOutsideWorkspaceMessage() {
  return 'TERMINAL_CWD_OUTSIDE_WORKSPACE: allowed working directories are /workspace (and paths under it) and the verified product-source checkout at ' +
    PRODUCT_SOURCE_ROOT + ' or this Mission’s isolated checkout under ' + PRODUCT_SOURCE_MISSIONS_ROOT +
    '. After product_source_checkout, pass cwd from the checkout receipt. Arbitrary paths such as /etc or /tmp are denied. For independent Laboratory verification, call mission_commit_plan then mission_laboratory_* or mission_execute_committed. update_plan does not allocate taskId or claimId.';
}

export function assertVerifiedProductSourceCheckout(inspected) {
  if (inspected?.status === 'ok' && isAllowedProductSourceRoot(inspected?.root) &&
      typeof inspected?.commitSha === 'string' && COMMIT_SHA.test(inspected.commitSha) &&
      inspected?.bound !== false) {
    return inspected;
  }
  throw new Error(
    'PRODUCT_SOURCE_CHECKOUT_REQUIRED: terminal_exec cwd ' + PRODUCT_SOURCE_ROOT +
    ' is allowed only for a verified active product_source_checkout bound to this Mission. Call product_source_checkout, then retry with the receipt cwd. For independent Laboratory verification, call mission_commit_plan then mission_laboratory_* or mission_execute_committed.'
  );
}

export function productSourceCheckoutModelResult({
  repository, commitSha, shallow, dirtyFiles, reused, root = PRODUCT_SOURCE_ROOT,
  preflight = 'READY', identitySha256 = null, patchSha256 = null, missionId = null,
  projectId = null, preservedRoot = null, reason = null, recovery = null,
  requestedCommitSha = null, currentCommitSha = null, savedPatchPath = null
} = {}) {
  const workingDirectory = isAllowedProductSourceRoot(root) ? root : PRODUCT_SOURCE_ROOT;
  return {
    status: preflight === 'BLOCKED' ? 'blocked' : 'checked_out',
    preflight,
    repository,
    commitSha,
    root: workingDirectory,
    workingDirectory,
    terminalCwd: workingDirectory,
    shallow,
    dirtyFiles,
    reused: reused === true,
    identitySha256,
    patchSha256,
    missionId,
    projectId,
    preservedRoot,
    requestedCommitSha,
    currentCommitSha,
    savedPatchPath,
    reason,
    recovery,
    workspaceImported: false,
    durableProjectWorkspace: false,
    persistence: 'execution_computer',
    gitHubWrite: false,
    pullRequest: false,
    next: preflight === 'BLOCKED'
      ? (recovery ?? 'Checkout identity is unknown. Do not reset, clean or overwrite the tree. Re-run product_source_checkout after the computer state can be inspected.')
      : 'Inspect and test this checkout with terminal_exec using cwd "' + workingDirectory +
        '". For independent Laboratory verification, call mission_commit_plan and then mission_laboratory_checkout, mission_laboratory_inspect, mission_laboratory_verify or mission_execute_committed. update_plan is display-only and does not allocate taskId or claimId.'
  };
}

export function normalizeProductSourceTarget({ repository = PRODUCT_REPOSITORY, ref = 'main' } = {}) {
  if (typeof repository !== 'string' || !REPOSITORY.test(repository) ||
      repository.split('/').some(part => part === '.' || part === '..')) {
    fail('PRODUCT_SOURCE_REPOSITORY_INVALID');
  }
  if (typeof ref !== 'string' || !REF.test(ref) || ref.includes('..')) fail('PRODUCT_SOURCE_REF_INVALID');
  return { repository, ref };
}

export function normalizeProductSourceBinding({ missionId, projectId } = {}) {
  if (typeof missionId !== 'string' || !MISSION_ID.test(missionId)) fail('PRODUCT_SOURCE_MISSION_ID_REQUIRED');
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) fail('PRODUCT_SOURCE_PROJECT_ID_REQUIRED');
  return { missionId, projectId, missionKey: missionCheckoutKey(missionId) };
}

const ROOT_RESOLVE = [
  'CANONICAL = "/opt/nyaninja-source"',
  'MISSIONS = "/opt/nyaninja-missions"',
  'def allowed_root(value):',
  '  if value == CANONICAL: return True',
  '  if not isinstance(value, str) or ".." in value.split("/") or "\\\\" in value: return False',
  '  prefix = MISSIONS + "/"',
  '  if not value.startswith(prefix) or not value.endswith("/source"): return False',
  '  key = value[len(prefix):-len("/source")]',
  '  return bool(key) and "/" not in key and all(ch.isalnum() or ch in "._-" for ch in key)',
  'def resolve_root(payload):',
  '  root = payload.get("root") if isinstance(payload, dict) else None',
  '  if not root: root = CANONICAL',
  '  if not allowed_root(root): raise RuntimeError("PRODUCT_SOURCE_ROOT_DENIED")',
  '  return pathlib.Path(root)',
  'def read_payload():',
  '  raw = sys.stdin.read() if hasattr(sys.stdin, "read") else ""',
  '  if not raw or not str(raw).strip(): return {}',
  '  data = json.loads(raw)',
  '  return data if isinstance(data, dict) else {}'
];

/** Fixed checkout script. The model never supplies shell text for this path. */
export function productSourceCheckoutCommand({
  repository = PRODUCT_REPOSITORY, ref = 'main', missionId, projectId, originUrl = null
} = {}) {
  const target = normalizeProductSourceTarget({ repository, ref });
  const binding = normalizeProductSourceBinding({ missionId, projectId });
  if (!COMMIT_SHA.test(target.ref)) fail('PRODUCT_SOURCE_COMMIT_REQUIRED');
  const remote = originUrl == null
    ? 'https://github.com/' + target.repository + '.git'
    : originUrl;
  if (typeof remote !== 'string' || remote.length > 400 || /[\n\r\0]/.test(remote)) fail('PRODUCT_SOURCE_REMOTE_INVALID');
  const payload = JSON.stringify({
    repository: target.repository,
    commitSha: target.ref,
    missionId: binding.missionId,
    projectId: binding.projectId,
    missionKey: binding.missionKey,
    originUrl: remote
  });
  return [
    'set -euo pipefail',
    'python3 - <<\'PY\'',
    'import hashlib, json, os, pathlib, shutil, subprocess, sys, time',
    'PAYLOAD = json.loads(' + JSON.stringify(payload) + ')',
    'CANONICAL = pathlib.Path("/opt/nyaninja-source")',
    'MISSIONS = pathlib.Path("/opt/nyaninja-missions")',
    'LEASES = MISSIONS / "leases.json"',
    'TIMEOUT = 90',
    '',
    'def saved_patch(commit):',
    '  if not isinstance(commit, str) or len(commit) < 12: return None',
    '  path = pathlib.Path("/workspace/self-repair") / ("nyaninja-" + commit[:12] + ".patch")',
    '  return str(path) if path.is_file() else None',
    '',
    'def emit(row, code=0):',
    '  row.setdefault("requestedCommitSha", PAYLOAD["commitSha"])',
    '  if row.get("commitSha") or row.get("commit"):',
    '    row.setdefault("savedPatchPath", saved_patch(row.get("commitSha") or row.get("commit")))',
    '  print("receipt=" + json.dumps(row, separators=(",", ":")))',
    '  for key in ("status", "preflight", "commit", "shallow", "dirty", "reused", "root", "reason", "recovery"):',
    '    if key in row and row[key] is not None:',
    '      value = row[key]',
    '      if isinstance(value, bool): value = "true" if value else "false"',
    '      print(f"{key}={value}")',
    '  raise SystemExit(code)',
    '',
    'def blocked(reason, recovery, extra=None):',
    '  current = inspect(CANONICAL) if CANONICAL.exists() else {}',
    '  row = {"status": "blocked", "preflight": "BLOCKED", "reason": reason, "recovery": recovery,',
    '         "missionId": PAYLOAD["missionId"], "projectId": PAYLOAD["projectId"],',
    '         "currentCommitSha": current.get("commitSha"), "dirtyFiles": current.get("dirtyFiles"),',
    '         "savedPatchPath": saved_patch(current.get("commitSha")), "root": str(CANONICAL)}',
    '  if extra: row.update(extra)',
    '  emit(row, 5)',
    '',
    'def run(args, cwd=None, timeout=TIMEOUT):',
    '  try:',
    '    return subprocess.run(args, cwd=cwd, text=True, capture_output=True, timeout=timeout)',
    '  except subprocess.TimeoutExpired:',
    '    blocked("PRODUCT_SOURCE_CHECKOUT_TIMEOUT", "Retry product_source_checkout. Do not reset or clean the existing tree.")',
    '',
    'def git(root, *args, timeout=TIMEOUT):',
    '  result = run(["git", "-C", str(root), *args], timeout=timeout)',
    '  if result.returncode != 0:',
    '    blocked("PRODUCT_SOURCE_CHECKOUT_FAILED", "Inspect the preserved checkout. Do not run git reset --hard or git clean.",',
    '            {"detail": (result.stderr or result.stdout or "")[-160:]})',
    '  return result.stdout',
    '',
    'def inspect(root):',
    '  path = pathlib.Path(root)',
    '  if not path.exists():',
    '    return {"exists": False, "git": False, "commitSha": None, "dirtyFiles": 0, "identitySha256": None, "remote": None, "unknown": False}',
    '  if not (path / ".git").is_dir():',
    '    unknown = any(path.iterdir()) if path.is_dir() else True',
    '    return {"exists": True, "git": False, "commitSha": None, "dirtyFiles": 0, "identitySha256": None, "remote": None, "unknown": unknown}',
    '  try:',
    '    commit = subprocess.check_output(["git", "-C", str(path), "rev-parse", "HEAD"], text=True, timeout=TIMEOUT).strip()',
    '    porcelain = subprocess.check_output(["git", "-C", str(path), "status", "--porcelain"], text=True, timeout=TIMEOUT)',
    '    patch = subprocess.check_output(["git", "-C", str(path), "diff", "--binary", "--no-ext-diff"], timeout=TIMEOUT)',
    '    remote = subprocess.check_output(["git", "-C", str(path), "remote", "get-url", "origin"], text=True, timeout=TIMEOUT).strip()',
    '    names = sorted(name for name in subprocess.check_output(["git", "-C", str(path), "ls-files", "--others", "--exclude-standard", "-z"], timeout=TIMEOUT).split(b"\\0") if name)',
    '  except Exception:',
    '    return {"exists": True, "git": True, "commitSha": None, "dirtyFiles": None, "identitySha256": None, "remote": None, "unknown": True}',
    '  dirty = len([line for line in porcelain.splitlines() if line.strip()])',
    '  untracked = hashlib.sha256()',
    '  for rel in names:',
    '    candidate = path / rel.decode("utf-8")',
    '    if candidate.is_file() and not candidate.is_symlink():',
    '      untracked.update(rel + b"\\0" + hashlib.sha256(candidate.read_bytes()).digest())',
    '  identity = hashlib.sha256(patch + b"\\0" + porcelain.encode("utf-8") + b"\\0" + untracked.digest()).hexdigest()',
    '  return {"exists": True, "git": True, "commitSha": commit, "dirtyFiles": dirty, "identitySha256": identity,',
    '          "patchSha256": hashlib.sha256(patch).hexdigest(), "remote": remote, "unknown": False,',
    '          "shallow": subprocess.check_output(["git", "-C", str(path), "rev-parse", "--is-shallow-repository"], text=True, timeout=TIMEOUT).strip() == "true"}',
    '',
    'def load_state():',
    '  if not LEASES.is_file(): return {"canonicalOwner": None, "leases": {}}',
    '  try:',
    '    data = json.loads(LEASES.read_text())',
    '  except Exception:',
    '    blocked("PRODUCT_SOURCE_LEASE_UNREADABLE", "Checkout ownership cannot be established. Do not modify any checkout.")',
    '  if not isinstance(data, dict) or not isinstance(data.get("leases"), dict):',
    '    blocked("PRODUCT_SOURCE_LEASE_UNREADABLE", "Checkout ownership cannot be established. Do not modify any checkout.")',
    '  return data',
    '',
    'def save_state(state):',
    '  MISSIONS.mkdir(parents=True, exist_ok=True)',
    '  tmp = LEASES.with_suffix(".tmp")',
    '  tmp.write_text(json.dumps(state, separators=(",", ":")))',
    '  tmp.replace(LEASES)',
    '',
    'def park(src, dest):',
    '  dest = pathlib.Path(dest)',
    '  dest.parent.mkdir(parents=True, exist_ok=True)',
    '  if dest.exists():',
    '    blocked("PRODUCT_SOURCE_PARK_CONFLICT", "A preserved checkout already occupies the isolation path. Do not delete it.")',
    '  shutil.move(str(src), str(dest))',
    '',
    'def clone_into(root):',
    '  root = pathlib.Path(root)',
    '  if root.exists():',
    '    blocked("PRODUCT_SOURCE_ROOT_OCCUPIED", "The target checkout path is occupied. Do not delete unknown files.")',
    '  root.parent.mkdir(parents=True, exist_ok=True)',
    '  cloned = run(["git", "clone", "--depth", "50", PAYLOAD["originUrl"], str(root)], timeout=TIMEOUT)',
    '  if cloned.returncode != 0:',
    '    blocked("PRODUCT_SOURCE_CHECKOUT_FAILED", "Clone failed. Retry product_source_checkout. Do not reset another Mission’s tree.",',
    '            {"detail": (cloned.stderr or "")[-160:]})',
    '  current = git(root, "rev-parse", "HEAD").strip()',
    '  if current != PAYLOAD["commitSha"]:',
    '    git(root, "fetch", "--depth", "50", "origin", PAYLOAD["commitSha"])',
    '    git(root, "checkout", "--detach", "FETCH_HEAD")',
    '',
    'def bind(state, root, inspected, preflight, reused, preserved=None):',
    '  state.setdefault("leases", {})[PAYLOAD["missionId"]] = {',
    '    "projectId": PAYLOAD["projectId"], "repository": PAYLOAD["repository"], "commitSha": inspected["commitSha"],',
    '    "root": str(root), "identitySha256": inspected.get("identitySha256"), "updatedAt": int(time.time())',
    '  }',
    '  if str(root) == str(CANONICAL): state["canonicalOwner"] = PAYLOAD["missionId"]',
    '  save_state(state)',
    '  emit({"status": "checked_out", "preflight": preflight, "commit": inspected["commitSha"],',
    '        "commitSha": inspected["commitSha"], "shallow": inspected.get("shallow") is True,',
    '        "dirty": inspected.get("dirtyFiles") or 0, "dirtyFiles": inspected.get("dirtyFiles") or 0,',
    '        "reused": reused is True, "root": str(root), "identitySha256": inspected.get("identitySha256"),',
    '        "patchSha256": inspected.get("patchSha256"), "missionId": PAYLOAD["missionId"],',
    '        "projectId": PAYLOAD["projectId"], "preservedRoot": preserved, "repository": PAYLOAD["repository"]})',
    '',
    'state = load_state()',
    'lease = state.get("leases", {}).get(PAYLOAD["missionId"])',
    'canonical = inspect(CANONICAL)',
    'isolated_root = MISSIONS / PAYLOAD["missionKey"] / "source"',
    '',
    'if lease:',
    '  root = pathlib.Path(lease.get("root") or "")',
    '  current = inspect(root)',
    '  if current.get("unknown") or not current.get("git"):',
    '    blocked("PRODUCT_SOURCE_IDENTITY_UNKNOWN", "This Mission’s checkout identity cannot be established. Do not reset or clean it.")',
    '  if lease.get("commitSha") and current.get("commitSha") != lease.get("commitSha"):',
    '    blocked("PRODUCT_SOURCE_RESUME_COMMIT_MISMATCH", "Resume the Mission on its recorded base commit. Do not check out a different revision over unsaved work.")',
    '  if current.get("commitSha") != PAYLOAD["commitSha"]:',
    '    blocked("PRODUCT_SOURCE_RESUME_COMMIT_MISMATCH", "This Mission is bound to commit " + str(lease.get("commitSha")) + ". Continue that checkout.")',
    '  bind(state, root, current, "RESUMABLE", True)',
    '',
    'if canonical.get("unknown"):',
    '  blocked("PRODUCT_SOURCE_IDENTITY_UNKNOWN", "Canonical checkout identity is unknown. Destructive checkout is blocked until the tree can be inspected.")',
    '',
    'owner = state.get("canonicalOwner")',
    'owner_lease = state.get("leases", {}).get(owner) if owner else None',
    'canonical_held = bool(owner and owner != PAYLOAD["missionId"] and owner_lease)',
    '',
    'if canonical_held:',
    '  existing = inspect(isolated_root)',
    '  if existing.get("unknown"):',
    '    blocked("PRODUCT_SOURCE_IDENTITY_UNKNOWN", "Isolated checkout identity is unknown. Do not overwrite it.")',
    '  if not existing.get("git"):',
    '    clone_into(isolated_root)',
    '    existing = inspect(isolated_root)',
    '  elif existing.get("dirtyFiles"):',
    '    blocked("PRODUCT_SOURCE_ISOLATED_DIRTY", "This Mission’s isolated checkout is dirty without a lease. Preserve it and inspect ownership.")',
    '  elif existing.get("commitSha") != PAYLOAD["commitSha"]:',
    '    git(isolated_root, "fetch", "--depth", "50", "origin", PAYLOAD["commitSha"])',
    '    git(isolated_root, "checkout", "--detach", "FETCH_HEAD")',
    '    existing = inspect(isolated_root)',
    '  bind(state, isolated_root, existing, "ISOLATED_NEW_CHECKOUT", existing.get("commitSha") == PAYLOAD["commitSha"])',
    '',
    'preserved = None',
    'preflight = "READY"',
    'if canonical.get("git") and canonical.get("dirtyFiles"):',
    '  orphan = MISSIONS / ("orphan-" + (canonical.get("commitSha") or "unknown")[:12] + "-" + (canonical.get("identitySha256") or "noid")[:12]) / "source"',
    '  park(CANONICAL, orphan)',
    '  preserved = str(orphan)',
    '  preflight = "ISOLATED_NEW_CHECKOUT"',
    '  canonical = inspect(CANONICAL)',
    '',
    'if not canonical.get("git"):',
    '  if canonical.get("exists") and canonical.get("unknown"):',
    '    blocked("PRODUCT_SOURCE_IDENTITY_UNKNOWN", "The checkout path exists but is not a readable Git tree. Do not delete it.")',
    '  clone_into(CANONICAL)',
    '  canonical = inspect(CANONICAL)',
    '  bind(state, CANONICAL, canonical, preflight, False, preserved)',
    '',
    'if canonical.get("commitSha") != PAYLOAD["commitSha"]:',
    '  if canonical.get("dirtyFiles"):',
    '    blocked("PRODUCT_SOURCE_CHECKOUT_DIRTY", "Dirty checkout was preserved. Isolation did not complete.")',
    '  git(CANONICAL, "remote", "set-url", "origin", PAYLOAD["originUrl"])',
    '  git(CANONICAL, "fetch", "--depth", "50", "origin", PAYLOAD["commitSha"])',
    '  git(CANONICAL, "checkout", "--detach", "FETCH_HEAD")',
    '  canonical = inspect(CANONICAL)',
    '  bind(state, CANONICAL, canonical, preflight if preflight != "READY" else "READY", False, preserved)',
    '',
    'bind(state, CANONICAL, canonical, preflight, True, preserved)',
    'PY'
  ].join('\n');
}

export function isProductSourceCheckoutCommand(command) {
  return typeof command === 'string' && (
    command.includes('git clone') ||
    (command.includes('/opt/nyaninja-missions') && command.includes('ISOLATED_NEW_CHECKOUT'))
  );
}

export function productSourcePatchCommand(root = PRODUCT_SOURCE_ROOT) {
  if (!isAllowedProductSourceRoot(root)) fail('PRODUCT_SOURCE_ROOT_DENIED');
  return [
    'set -euo pipefail',
    'ROOT=' + root,
    'test -d "$ROOT/.git"',
    'COMMIT="$(git -C "$ROOT" rev-parse HEAD)"',
    'mkdir -p /workspace/self-repair',
    'PATH_OUT="self-repair/nyaninja-${COMMIT:0:12}.patch"',
    'UNTRACKED="$(git -C "$ROOT" ls-files --others --exclude-standard | wc -l | tr -d " ")"',
    'if [ "$UNTRACKED" != 0 ]; then printf "status=untracked\\n"; printf "untracked=%s\\n" "$UNTRACKED"; exit 4; fi',
    'git -C "$ROOT" diff --binary --no-ext-diff > "/workspace/$PATH_OUT"',
    'BYTES="$(wc -c < "/workspace/$PATH_OUT" | tr -d " ")"',
    'if [ "$BYTES" -eq 0 ]; then rm -f "/workspace/$PATH_OUT"; printf "status=clean\\n";',
    'elif [ "$BYTES" -gt 262144 ]; then rm -f "/workspace/$PATH_OUT"; printf "status=too_large\\n"; exit 2;',
    'else printf "status=dirty\\n"; fi',
    'printf "commit=%s\\n" "$COMMIT"',
    'printf "path=%s\\n" "$PATH_OUT"',
    'printf "bytes=%s\\n" "$BYTES"',
    'printf "root=%s\\n" "$ROOT"'
  ].join('\n');
}

export function parseProductSourcePatchOutput(stdout = '') {
  const text = String(stdout ?? '');
  if (/^status=untracked$/m.test(text)) fail('PRODUCT_SOURCE_UNTRACKED_FILES');
  const status = /^status=(clean|dirty|too_large)$/m.exec(text)?.[1] ?? null;
  const commitSha = /^commit=([a-f0-9]{40})$/m.exec(text)?.[1] ?? null;
  const path = /^path=(self-repair\/nyaninja-[a-f0-9]{12}\.patch)$/m.exec(text)?.[1] ?? null;
  const bytes = Number(/^bytes=(\d+)$/m.exec(text)?.[1] ?? NaN);
  if (!status || !commitSha || !path || !Number.isSafeInteger(bytes) || bytes < 0) fail('PRODUCT_SOURCE_PATCH_UNVERIFIED');
  return { status, commitSha, path, bytes };
}

function parseCheckoutReceipt(text) {
  const line = /^receipt=(\{.*\})$/m.exec(text)?.[1];
  if (!line) return null;
  try { return JSON.parse(line); } catch { return null; }
}

export function parseProductSourceCheckoutOutput(stdout = '') {
  const text = String(stdout ?? '');
  const receipt = parseCheckoutReceipt(text);
  if (receipt?.preflight === 'BLOCKED' || receipt?.status === 'blocked' || /^preflight=BLOCKED$/m.test(text) || /^status=blocked$/m.test(text)) {
    const reason = receipt?.reason ?? /^reason=(.+)$/m.exec(text)?.[1] ?? 'PRODUCT_SOURCE_CHECKOUT_BLOCKED';
    const error = new Error(reason);
    error.preflight = 'BLOCKED';
    error.recovery = receipt?.recovery ?? /^recovery=(.+)$/m.exec(text)?.[1] ?? null;
    error.receipt = receipt;
    throw error;
  }
  if (/^status=dirty_checkout$/m.test(text)) fail('PRODUCT_SOURCE_CHECKOUT_DIRTY');
  const commit = receipt?.commitSha ?? receipt?.commit ?? /^commit=([a-f0-9]{40})$/m.exec(text)?.[1] ?? null;
  const shallow = receipt?.shallow ?? (/^shallow=(true|false)$/m.exec(text)?.[1] ?? null);
  const dirty = receipt?.dirtyFiles ?? receipt?.dirty ?? Number(/^dirty=(\d+)$/m.exec(text)?.[1] ?? NaN);
  const reused = receipt?.reused ?? (/^reused=(true|false)$/m.exec(text)?.[1] ?? null);
  const root = receipt?.root ?? /^root=(\S+)$/m.exec(text)?.[1] ?? PRODUCT_SOURCE_ROOT;
  const preflight = receipt?.preflight ?? /^preflight=(READY|RESUMABLE|ISOLATED_NEW_CHECKOUT)$/m.exec(text)?.[1] ?? 'READY';
  if (!commit || !COMMIT_SHA.test(commit)) fail('PRODUCT_SOURCE_CHECKOUT_UNVERIFIED');
  if (!isAllowedProductSourceRoot(root)) fail('PRODUCT_SOURCE_ROOT_DENIED');
  if (!PRODUCT_SOURCE_PREFLIGHT_STATES.includes(preflight) || preflight === 'BLOCKED') fail('PRODUCT_SOURCE_CHECKOUT_UNVERIFIED');
  return {
    root,
    commitSha: commit,
    shallow: shallow === true || shallow === 'true',
    dirtyFiles: Number.isSafeInteger(dirty) ? dirty : (Number.isSafeInteger(Number(dirty)) ? Number(dirty) : null),
    reused: reused === true || reused === 'true',
    preflight,
    identitySha256: typeof receipt?.identitySha256 === 'string' ? receipt.identitySha256 : null,
    patchSha256: typeof receipt?.patchSha256 === 'string' ? receipt.patchSha256 : null,
    preservedRoot: typeof receipt?.preservedRoot === 'string' ? receipt.preservedRoot : null,
    missionId: typeof receipt?.missionId === 'string' ? receipt.missionId : null,
    projectId: typeof receipt?.projectId === 'string' ? receipt.projectId : null,
    requestedCommitSha: typeof receipt?.requestedCommitSha === 'string' ? receipt.requestedCommitSha : null,
    currentCommitSha: typeof receipt?.currentCommitSha === 'string' ? receipt.currentCommitSha : commit,
    savedPatchPath: typeof receipt?.savedPatchPath === 'string' ? receipt.savedPatchPath : null
  };
}

export const PRODUCT_SOURCE_LEASE_SCRIPT = [
  'import json, pathlib, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'mission = payload.get("missionId")',
  'leases = pathlib.Path("/opt/nyaninja-missions/leases.json")',
  'try:',
  '  if not isinstance(mission, str) or not mission:',
  '    print(json.dumps({"status": "unbound", "root": "/opt/nyaninja-source"})); raise SystemExit(0)',
  '  if not leases.is_file():',
  '    print(json.dumps({"status": "unbound", "root": "/opt/nyaninja-source", "missionId": mission})); raise SystemExit(0)',
  '  state = json.loads(leases.read_text())',
  '  lease = (state.get("leases") or {}).get(mission)',
  '  if not isinstance(lease, dict) or not allowed_root(lease.get("root")):',
  '    print(json.dumps({"status": "unbound", "root": "/opt/nyaninja-source", "missionId": mission})); raise SystemExit(0)',
  '  print(json.dumps({"status": "bound", "root": lease["root"], "missionId": mission, "projectId": lease.get("projectId"), "commitSha": lease.get("commitSha"), "identitySha256": lease.get("identitySha256"), "repository": lease.get("repository")}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');

/** Commit and patch identity only. Does not inventory acceptance tests. */
export const PRODUCT_SOURCE_IDENTITY_SCRIPT = [
  'import hashlib, json, pathlib, subprocess, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing", "root": str(root)})); raise SystemExit(0)',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  patch = subprocess.check_output(["git", "-C", str(root), "diff", "--binary", "--no-ext-diff"])',
  '  porcelain = subprocess.check_output(["git", "-C", str(root), "status", "--porcelain"], text=True)',
  '  names = sorted(name for name in subprocess.check_output(["git", "-C", str(root), "ls-files", "--others", "--exclude-standard", "-z"]).split(b"\\0") if name)',
  '  if len(names) > 40: raise RuntimeError("PRODUCT_SOURCE_UNTRACKED_LIMIT")',
  '  untracked = hashlib.sha256()',
  '  root_resolved = root.resolve()',
  '  for rel in names:',
  '    if rel.startswith(b"/") or b".." in rel.split(b"/") or b"\\\\" in rel: raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '    candidate = root / rel.decode("utf-8")',
  '    if candidate.is_symlink(): raise RuntimeError("PRODUCT_SOURCE_UNTRACKED_UNREADABLE")',
  '    path = candidate.resolve()',
  '    if root_resolved not in path.parents and path != root_resolved: raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '    if not path.is_file(): raise RuntimeError("PRODUCT_SOURCE_UNTRACKED_UNREADABLE")',
  '    data = path.read_bytes()',
  '    if len(data) > 262144: raise RuntimeError("PRODUCT_SOURCE_FILE_TOO_LARGE")',
  '    untracked.update(rel + b"\\0" + hashlib.sha256(data).digest())',
  '  identity = hashlib.sha256(patch + b"\\0" + porcelain.encode("utf-8") + b"\\0" + untracked.digest()).hexdigest()',
  '  dirty = len([line for line in porcelain.splitlines() if line.strip()])',
  '  print(json.dumps({"status": "ok", "root": str(root), "commitSha": commit, "patchSha256": hashlib.sha256(patch).hexdigest(), "identitySha256": identity, "dirtyFiles": dirty}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80], "root": str(root)}))'
].join('\n');

/** Lightweight checkout readiness. Independent of acceptance-test inventory limits. */
export const PRODUCT_SOURCE_READY_SCRIPT = [
  'import json, pathlib, subprocess, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing", "root": str(root)})); raise SystemExit(0)',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  print(json.dumps({"status": "ok", "root": str(root), "commitSha": commit}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80], "root": str(root)}))'
].join('\n');

export const PRODUCT_SOURCE_INSPECT_SCRIPT = [
  'import hashlib, json, pathlib, subprocess, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing"})); raise SystemExit(0)',
  '  def git(*args):',
  '    return subprocess.check_output(["git", "-C", str(root), *args], text=True)',
  '  commit = git("rev-parse", "HEAD").strip()',
  '  remote = git("remote", "get-url", "origin").strip()',
  '  porcelain = git("status", "--porcelain")',
  '  changed = []',
  '  untracked = []',
  '  for line in porcelain.splitlines():',
  '    path = line[3:].strip()',
  '    if " -> " in path: path = path.split(" -> ", 1)[1]',
  '    if not path: continue',
  '    if line.startswith("??"): untracked.append(path)',
  '    else: changed.append(path)',
  '  changed = sorted(set(changed))',
  '  untracked = sorted(set(untracked))',
  '  if len(changed) > 40 or len(untracked) > 40: raise RuntimeError("PRODUCT_SOURCE_CHANGED_PATH_LIMIT")',
  '  patch = subprocess.check_output(["git", "-C", str(root), "diff", "--binary", "--no-ext-diff"])',
  '  identity = hashlib.sha256(patch + b"\\0" + porcelain.encode("utf-8")).hexdigest()',
  '  test_rows = []',
  '  tracked = git("ls-files").splitlines()',
  '  for rel in tracked:',
  '    lower = rel.lower()',
  '    if "/test/" in "/" + lower or lower.startswith("test/") or lower.endswith(".test.mjs") or lower.endswith(".test.js"):',
  '      data = (root / rel).read_bytes()',
  '      test_rows.append({"path": rel, "sha256": hashlib.sha256(data).hexdigest()})',
  '      if len(test_rows) > 2000: raise RuntimeError("PRODUCT_SOURCE_TEST_LIMIT")',
  '  test_rows.sort(key=lambda row: row["path"])',
  '  test_digest = hashlib.sha256(json.dumps(test_rows, separators=(",", ":"), sort_keys=True).encode("utf-8")).hexdigest()',
  '  print(json.dumps({',
  '    "status": "ok", "root": str(root), "commitSha": commit, "remote": remote,',
  '    "dirtyFiles": len(changed) + len(untracked), "changedPaths": changed, "untrackedPaths": untracked,',
  '    "patchSha256": hashlib.sha256(patch).hexdigest(), "identitySha256": identity,',
  '    "patchBytes": len(patch), "acceptanceTestDigest": test_digest, "acceptanceTestCount": len(test_rows),',
  '    "fileCount": len(tracked)',
  '  }, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');

export const PRODUCT_SOURCE_READ_SCRIPT = [
  'import hashlib, json, pathlib, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  rel = payload.get("path")',
  '  if not isinstance(rel, str) or not rel or rel.startswith("/") or ".." in rel.split("/") or "\\\\" in rel:',
  '    raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '  path = (root / rel).resolve()',
  '  if root.resolve() not in path.parents and path != root.resolve(): raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '  if path.is_symlink() or not path.is_file(): raise RuntimeError("PRODUCT_SOURCE_FILE_MISSING")',
  '  data = path.read_bytes()',
  '  if len(data) > 262144: raise RuntimeError("PRODUCT_SOURCE_FILE_TOO_LARGE")',
  '  text = data.decode("utf-8")',
  '  offset = int(payload.get("offset") or 0)',
  '  max_chars = int(payload.get("maxChars") or 12000)',
  '  chunk = text[offset:offset + max_chars]',
  '  print(json.dumps({',
  '    "status": "ok", "path": rel, "sha256": hashlib.sha256(data).hexdigest(),',
  '    "content": chunk, "offset": offset, "size": len(data),',
  '    "nextOffset": offset + max_chars if offset + max_chars < len(text) else None',
  '  }, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');

export const PRODUCT_SOURCE_APPLY_SCRIPT = [
  'import hashlib, json, pathlib, subprocess, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  expected = payload.get("commitSha")',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  if commit != expected: raise RuntimeError("PRODUCT_SOURCE_COMMIT_MISMATCH")',
  '  applied = []',
  '  for edit in payload.get("edits") or []:',
  '    rel = edit["path"]',
  '    if not isinstance(rel, str) or not rel or rel.startswith("/") or ".." in rel.split("/"):',
  '      raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '    path = (root / rel).resolve()',
  '    if root.resolve() not in path.parents: raise RuntimeError("PRODUCT_SOURCE_PATH_DENIED")',
  '    if path.is_symlink(): raise RuntimeError("PRODUCT_SOURCE_SYMLINK_DENIED")',
  '    if not path.is_file(): raise RuntimeError("PRODUCT_SOURCE_FILE_MISSING")',
  '    data = path.read_bytes()',
  '    current = hashlib.sha256(data).hexdigest()',
  '    if current != edit.get("expectedSha256"): raise RuntimeError("PRODUCT_SOURCE_HASH_MISMATCH")',
  '    text = data.decode("utf-8")',
  '    old = edit.get("oldString")',
  '    new = edit.get("newString")',
  '    if not isinstance(old, str) or not isinstance(new, str) or old == "":',
  '      raise RuntimeError("PRODUCT_SOURCE_EDIT_INVALID")',
  '    if text.count(old) != 1: raise RuntimeError("PRODUCT_SOURCE_EDIT_AMBIGUOUS")',
  '    encoded = text.replace(old, new, 1).encode("utf-8")',
  '    if len(encoded) > 262144: raise RuntimeError("PRODUCT_SOURCE_FILE_TOO_LARGE")',
  '    path.write_bytes(encoded)',
  '    applied.append({"path": rel, "oldSha256": current, "newSha256": hashlib.sha256(encoded).hexdigest()})',
  '  print(json.dumps({"status": "applied", "commitSha": commit, "files": applied}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');

export const PRODUCT_SOURCE_PATCH_READ_SCRIPT = [
  'import base64, hashlib, json, pathlib, subprocess, sys',
  ...ROOT_RESOLVE,
  'payload = read_payload()',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  root = resolve_root(payload)',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing"})); raise SystemExit(0)',
  '  untracked = subprocess.check_output(["git", "-C", str(root), "ls-files", "--others", "--exclude-standard"], text=True).splitlines()',
  '  untracked = [path for path in untracked if path.strip()]',
  '  if untracked: raise RuntimeError("PRODUCT_SOURCE_UNTRACKED_FILES")',
  '  patch = subprocess.check_output(["git", "-C", str(root), "diff", "--binary", "--no-ext-diff"])',
  '  if len(patch) > 262144: raise RuntimeError("PRODUCT_SOURCE_PATCH_TOO_LARGE")',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  print(json.dumps({',
  '    "status": "ok" if patch else "clean", "commitSha": commit, "root": str(root),',
  '    "patchSha256": hashlib.sha256(patch).hexdigest(), "patchBytes": len(patch),',
  '    "patchBase64": base64.b64encode(patch).decode("ascii")',
  '  }, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');
