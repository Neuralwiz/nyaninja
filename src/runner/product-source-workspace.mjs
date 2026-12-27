const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9._\/-]{1,120}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
export const PRODUCT_SOURCE_ROOT = '/opt/nyaninja-source';
export const PRODUCT_REPOSITORY = 'Neuralwiz/nyaninja';
export const TERMINAL_WORKSPACE_ROOT = '/workspace';

function fail(code) { throw new Error(code); }

export function isConfinedTerminalCwd(cwd, root) {
  return typeof cwd === 'string' && typeof root === 'string' &&
    (cwd === root || cwd.startsWith(root + '/'));
}

export function isProductSourceTerminalCwd(cwd) {
  return isConfinedTerminalCwd(cwd, PRODUCT_SOURCE_ROOT) &&
    !cwd.split(/[\\/]+/).includes('..') && !cwd.includes('\\');
}

export function terminalCwdOutsideWorkspaceMessage() {
  return 'TERMINAL_CWD_OUTSIDE_WORKSPACE: allowed working directories are /workspace (and paths under it) and the verified product-source checkout at ' +
    PRODUCT_SOURCE_ROOT + '. After product_source_checkout, pass cwd: "' + PRODUCT_SOURCE_ROOT +
    '". Arbitrary paths such as /etc or /tmp are denied. For independent Laboratory verification, call mission_commit_plan then mission_laboratory_* or mission_execute_committed. update_plan does not allocate taskId or claimId.';
}

export function assertVerifiedProductSourceCheckout(inspected) {
  if (inspected?.status === 'ok' && inspected?.root === PRODUCT_SOURCE_ROOT &&
      typeof inspected?.commitSha === 'string' && COMMIT_SHA.test(inspected.commitSha)) {
    return inspected;
  }
  throw new Error(
    'PRODUCT_SOURCE_CHECKOUT_REQUIRED: terminal_exec cwd ' + PRODUCT_SOURCE_ROOT +
    ' is allowed only for a verified active product_source_checkout. Call product_source_checkout, then retry with cwd "' +
    PRODUCT_SOURCE_ROOT + '". For independent Laboratory verification, call mission_commit_plan then mission_laboratory_* or mission_execute_committed.'
  );
}

export function productSourceCheckoutModelResult({
  repository, commitSha, shallow, dirtyFiles, reused
} = {}) {
  return {
    status: 'checked_out',
    repository,
    commitSha,
    root: PRODUCT_SOURCE_ROOT,
    workingDirectory: PRODUCT_SOURCE_ROOT,
    terminalCwd: PRODUCT_SOURCE_ROOT,
    shallow,
    dirtyFiles,
    reused: reused === true,
    workspaceImported: false,
    durableProjectWorkspace: false,
    persistence: 'execution_computer',
    gitHubWrite: false,
    pullRequest: false,
    next: 'Inspect and test this checkout with terminal_exec using cwd "' + PRODUCT_SOURCE_ROOT +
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

/** Fixed checkout script. The model never supplies shell text for this path. */
export function productSourceCheckoutCommand({ repository = PRODUCT_REPOSITORY, ref = 'main' } = {}) {
  const target = normalizeProductSourceTarget({ repository, ref });
  return [
    'set -euo pipefail',
    'ROOT=' + PRODUCT_SOURCE_ROOT,
    'REPO=' + JSON.stringify(target.repository),
    'REF=' + JSON.stringify(target.ref),
    'if [ ! -d "$ROOT/.git" ]; then',
    '  rm -rf "$ROOT"',
    '  git clone --depth 50 "https://github.com/${REPO}.git" "$ROOT"',
    'fi',
    'CURRENT_REMOTE="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"',
    'CURRENT_HEAD="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"',
    'DIRTY="$(git -C "$ROOT" status --porcelain | wc -l | tr -d " ")"',
    'if [ "$DIRTY" != 0 ]; then',
    '  printf "status=dirty_checkout\\n"',
    '  printf "commit=%s\\n" "$CURRENT_HEAD"',
    '  printf "dirty=%s\\n" "$DIRTY"',
    '  exit 3',
    'elif [ "$CURRENT_HEAD" = "$REF" ] && printf "%s" "$CURRENT_REMOTE" | grep -F "$REPO" >/dev/null; then',
    '  printf "reused=true\\n"',
    'else',
    '  git -C "$ROOT" remote set-url origin "https://github.com/${REPO}.git"',
    '  git -C "$ROOT" fetch --depth 50 origin "$REF"',
    '  git -C "$ROOT" checkout --detach FETCH_HEAD',
    '  if [ "$(git -C "$ROOT" rev-parse --is-shallow-repository)" = true ]; then',
    '    git -C "$ROOT" fetch --deepen=50 origin || true',
    '  fi',
    '  printf "reused=false\\n"',
    'fi',
    'printf "commit=%s\\n" "$(git -C "$ROOT" rev-parse HEAD)"',
    'printf "shallow=%s\\n" "$(git -C "$ROOT" rev-parse --is-shallow-repository)"',
    'printf "dirty=%s\\n" "$(git -C "$ROOT" status --porcelain | wc -l)"',
    'printf "root=%s\\n" "$ROOT"'
  ].join('\n');
}

export function productSourcePatchCommand() {
  return [
    'set -euo pipefail',
    'ROOT=' + PRODUCT_SOURCE_ROOT,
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
    'printf "bytes=%s\\n" "$BYTES"'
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

export function parseProductSourceCheckoutOutput(stdout = '') {
  const text = String(stdout ?? '');
  if (/^status=dirty_checkout$/m.test(text)) fail('PRODUCT_SOURCE_CHECKOUT_DIRTY');
  const commit = /^commit=([a-f0-9]{40})$/m.exec(text)?.[1] ?? null;
  const shallow = /^shallow=(true|false)$/m.exec(text)?.[1] ?? null;
  const dirty = Number(/^dirty=(\d+)$/m.exec(text)?.[1] ?? NaN);
  const reused = /^reused=(true|false)$/m.exec(text)?.[1] ?? null;
  if (!commit) fail('PRODUCT_SOURCE_CHECKOUT_UNVERIFIED');
  return {
    root: PRODUCT_SOURCE_ROOT,
    commitSha: commit,
    shallow: shallow === 'true',
    dirtyFiles: Number.isSafeInteger(dirty) ? dirty : null,
    reused: reused === 'true'
  };
}

/** Commit and patch identity only. Does not inventory acceptance tests. */
export const PRODUCT_SOURCE_IDENTITY_SCRIPT = [
  'import hashlib, json, pathlib, subprocess',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  if str(root) != "/opt/nyaninja-source": raise RuntimeError("PRODUCT_SOURCE_ROOT_DENIED")',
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
  '  print(json.dumps({"status": "ok", "root": str(root), "commitSha": commit, "patchSha256": hashlib.sha256(patch).hexdigest(), "identitySha256": identity}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80], "root": str(root)}))'
].join('\n');

/** Lightweight checkout readiness. Independent of acceptance-test inventory limits. */
export const PRODUCT_SOURCE_READY_SCRIPT = [
  'import json, pathlib, subprocess',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  if str(root) != "/opt/nyaninja-source": raise RuntimeError("PRODUCT_SOURCE_ROOT_DENIED")',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing", "root": str(root)})); raise SystemExit(0)',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  print(json.dumps({"status": "ok", "root": str(root), "commitSha": commit}, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80], "root": str(root)}))'
].join('\n');

export const PRODUCT_SOURCE_INSPECT_SCRIPT = [
  'import hashlib, json, pathlib, subprocess, sys',
  'payload = json.load(sys.stdin)',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  if str(root) != "/opt/nyaninja-source": raise RuntimeError("PRODUCT_SOURCE_ROOT_DENIED")',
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
  '    "patchSha256": hashlib.sha256(patch).hexdigest(),',
  '    "patchBytes": len(patch), "acceptanceTestDigest": test_digest, "acceptanceTestCount": len(test_rows),',
  '    "fileCount": len(tracked)',
  '  }, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');

export const PRODUCT_SOURCE_READ_SCRIPT = [
  'import hashlib, json, pathlib, sys',
  'payload = json.load(sys.stdin)',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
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
  'payload = json.load(sys.stdin)',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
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
  'import base64, hashlib, json, pathlib, subprocess',
  'root = pathlib.Path("/opt/nyaninja-source")',
  'try:',
  '  if not (root / ".git").is_dir():',
  '    print(json.dumps({"status": "missing"})); raise SystemExit(0)',
  '  untracked = subprocess.check_output(["git", "-C", str(root), "ls-files", "--others", "--exclude-standard"], text=True).splitlines()',
  '  untracked = [path for path in untracked if path.strip()]',
  '  if untracked: raise RuntimeError("PRODUCT_SOURCE_UNTRACKED_FILES")',
  '  patch = subprocess.check_output(["git", "-C", str(root), "diff", "--binary", "--no-ext-diff"])',
  '  if len(patch) > 262144: raise RuntimeError("PRODUCT_SOURCE_PATCH_TOO_LARGE")',
  '  commit = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()',
  '  print(json.dumps({',
  '    "status": "ok" if patch else "clean", "commitSha": commit,',
  '    "patchSha256": hashlib.sha256(patch).hexdigest(), "patchBytes": len(patch),',
  '    "patchBase64": base64.b64encode(patch).decode("ascii")',
  '  }, separators=(",", ":")))',
  'except Exception as error:',
  '  print(json.dumps({"status": "failed", "reason": str(error)[:80]}))'
].join('\n');
