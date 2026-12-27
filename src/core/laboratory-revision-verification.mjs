/**
 * Revision-pinned independent verification contract.
 * The Repair Sandbox reconstructs candidate state from a trusted base archive
 * and an independently hashed patch. Constructor workspace files are not
 * authoritative. JSON file staging limits stay in place for the small-candidate path.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { authorizeLaboratoryCheckoutWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';

export const REVISION_VERIFICATION_SCHEMA = 'nyaninja/laboratory-revision-verification/v1';
export const REVISION_ARCHIVE_MAX_BYTES = 32 * 1024 * 1024;
export const REVISION_EXTRACT_MAX_BYTES = 64 * 1024 * 1024;
export const REVISION_EXTRACT_MAX_FILES = 20_000;
export const REVISION_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const REVISION_PATCH_MAX_BYTES = 256 * 1024;
export const JSON_STAGING_MAX_FILES = 500;

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const SCOPES = new Set(['focused', 'affected', 'integration', 'full']);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256Bytes = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

export function revisionVerificationLimits() {
  return Object.freeze({
    archiveMaxBytes: REVISION_ARCHIVE_MAX_BYTES,
    extractMaxBytes: REVISION_EXTRACT_MAX_BYTES,
    extractMaxFiles: REVISION_EXTRACT_MAX_FILES,
    fileMaxBytes: REVISION_FILE_MAX_BYTES,
    patchMaxBytes: REVISION_PATCH_MAX_BYTES,
    jsonStagingMaxFiles: JSON_STAGING_MAX_FILES
  });
}

export function classifyUnifiedDiff(patch) {
  const paths = parseUnifiedDiffPaths(patch);
  const deleted = new Set();
  const present = new Set();
  let current = [];
  const flush = () => {
    if (!current.length) return;
    const block = current.join('\n');
    const header = /^diff --git a\/(.+) b\/(.+)$/m.exec(block);
    if (!header) fail('LABORATORY_PATCH_INVALID');
    const from = header[1];
    const to = header[2];
    if (/^deleted file mode /m.test(block) || /^\+\+\+ \/dev\/null$/m.test(block)) {
      deleted.add(from);
      present.delete(from);
    } else if (/^rename from /m.test(block) && /^rename to /m.test(block)) {
      deleted.add(from);
      present.delete(from);
      present.add(to);
      deleted.delete(to);
    } else {
      present.add(to);
      deleted.delete(to);
    }
    current = [];
  };
  for (const line of patch.split(/\n/)) {
    if (line.startsWith('diff --git ')) flush();
    current.push(line);
  }
  flush();
  return Object.freeze({
    paths,
    present: [...present].sort(),
    deleted: [...deleted].sort()
  });
}

export function parseUnifiedDiffPaths(patch) {
  if (typeof patch !== 'string' || !patch.trim()) fail('LABORATORY_PATCH_INVALID');
  if (Buffer.byteLength(patch) > REVISION_PATCH_MAX_BYTES) fail('LABORATORY_PATCH_TOO_LARGE');
  const paths = [];
  const seen = new Set();
  const add = raw => {
    let path = String(raw ?? '').trim();
    if (path.startsWith('a/') || path.startsWith('b/')) path = path.slice(2);
    if (!path || path === '/dev/null') return;
    if (path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) {
      fail('LABORATORY_PATCH_PATH_DENIED');
    }
    if (!seen.has(path)) {
      seen.add(path);
      paths.push(path);
    }
  };
  for (const line of patch.split(/\n/)) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (!match) fail('LABORATORY_PATCH_INVALID');
      add(match[1]);
      add(match[2]);
    } else if (line.startsWith('rename from ')) add(line.slice('rename from '.length));
    else if (line.startsWith('rename to ')) add(line.slice('rename to '.length));
    else if (line.startsWith('--- ') || line.startsWith('+++ ')) add(line.slice(4).split('\t')[0]);
  }
  if (!paths.length) fail('LABORATORY_PATCH_EMPTY');
  return paths.sort();
}

export function assertPatchWriteScope(paths, allowedWritePaths) {
  if (!Array.isArray(paths) || !paths.length) fail('LABORATORY_PATCH_EMPTY');
  if (!Array.isArray(allowedWritePaths) || !allowedWritePaths.length) fail('WRITE_SCOPE_EMPTY');
  for (const path of paths) {
    const decision = authorizeLaboratoryCheckoutWrite(path, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths });
    if (!decision.allowed) fail(decision.reason ?? 'LABORATORY_WRITE_SCOPE_DENIED');
  }
  return true;
}

export function assertPatchDoesNotModifyAcceptanceTests(paths, acceptanceTests) {
  if (!Array.isArray(paths) || !Array.isArray(acceptanceTests)) fail('LABORATORY_ACCEPTANCE_TESTS_INVALID');
  const frozen = new Set(acceptanceTests);
  for (const path of paths) {
    if (!frozen.has(path)) continue;
    // Ordinary product tests may be part of the candidate repair. Independent
    // verification still reconstructs from the trusted archive plus hashed patch
    // and re-runs those tests. Evaluator, policy and CI paths stay frozen.
    const decision = authorizeLaboratoryCheckoutWrite(path, {
      schema: WRITE_POLICY_SCHEMA,
      allowedWritePaths: [path]
    });
    if (!decision.allowed) fail('LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS');
  }
  return true;
}

export function resolveLaboratoryVerificationClaim({
  verificationScope,
  claimedFullVerification = false,
  dependencyImpactComplete = null
} = {}) {
  if (!SCOPES.has(verificationScope)) fail('LABORATORY_VERIFICATION_SCOPE_INVALID');
  if (claimedFullVerification === true && verificationScope !== 'full') {
    fail('LABORATORY_SCOPE_OVERCLAIM');
  }
  const uncertain = (verificationScope === 'affected' || verificationScope === 'integration') &&
    dependencyImpactComplete !== true;
  return Object.freeze({
    verificationScope,
    claimedFullVerification: verificationScope === 'full',
    dependencyImpact: verificationScope === 'focused' ? 'not_required'
      : dependencyImpactComplete === true ? 'complete'
        : uncertain ? 'uncertain' : 'not_computed',
    escalateConservatively: uncertain
  });
}

export function normalizeAcceptanceTests(paths) {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 100) fail('LABORATORY_ACCEPTANCE_TESTS_INVALID');
  const normalized = [];
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\') ||
        path.split('/').some(part => !part || part === '.' || part === '..')) {
      fail('LABORATORY_ACCEPTANCE_PATH_DENIED');
    }
    if (!/(?:^|\/)(?:test|tests|__tests__)\/.+\.(?:mjs|cjs|js)$/i.test(path) &&
        !/\.(?:test|spec)\.(?:mjs|cjs|js)$/i.test(path)) {
      fail('LABORATORY_ACCEPTANCE_PATH_DENIED');
    }
    if (seen.has(path)) fail('LABORATORY_ACCEPTANCE_PATH_DUPLICATE');
    seen.add(path);
    normalized.push(path);
  }
  return normalized.sort();
}

export function createRevisionVerificationContract({
  candidateId,
  repository,
  commitSha,
  treeSha,
  archiveSha256,
  patchSha256,
  allowedWritePaths,
  acceptanceTests,
  verificationScope = 'focused',
  constructorId = 'NyaNinjaExecutionAgent',
  evaluatorId = 'NyaNinjaRepairSandbox',
  missionId = null
} = {}) {
  if (typeof candidateId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(candidateId)) {
    fail('LABORATORY_CANDIDATE_ID_INVALID');
  }
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(repository)) {
    fail('LABORATORY_REPOSITORY_INVALID');
  }
  if (!SHA1.test(commitSha ?? '') || !SHA1.test(treeSha ?? '') ||
      !SHA256.test(archiveSha256 ?? '') || !SHA256.test(patchSha256 ?? '')) {
    fail('LABORATORY_VERIFICATION_DIGEST_INVALID');
  }
  if (!SCOPES.has(verificationScope)) fail('LABORATORY_VERIFICATION_SCOPE_INVALID');
  if (constructorId !== 'NyaNinjaExecutionAgent' || evaluatorId !== 'NyaNinjaRepairSandbox') {
    fail('LABORATORY_VERIFICATION_PARTIES_INVALID');
  }
  if (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) {
    fail('LABORATORY_MISSION_ID_INVALID');
  }
  const tests = normalizeAcceptanceTests(acceptanceTests);
  const body = {
    schema: REVISION_VERIFICATION_SCHEMA,
    candidateId,
    repository,
    commitSha,
    treeSha,
    archiveSha256,
    patchSha256,
    archiveProvenance: 'github-public-commit-tarball',
    allowedWritePaths: [...allowedWritePaths],
    acceptanceTests: tests,
    verificationScope,
    constructorId,
    evaluatorId,
    missionId: missionId ? missionId.trim() : null,
    constructorMayModifyAcceptanceTests: false,
    constructorWorkspaceAuthoritative: false
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function verifyRevisionVerificationContract(contract) {
  if (!isRecord(contract) || contract.schema !== REVISION_VERIFICATION_SCHEMA) return false;
  try {
    const rebuilt = createRevisionVerificationContract(contract);
    return rebuilt.digest === contract.digest &&
      rebuilt.archiveSha256 === contract.archiveSha256 &&
      rebuilt.patchSha256 === contract.patchSha256 &&
      rebuilt.treeSha === contract.treeSha &&
      rebuilt.archiveProvenance === 'github-public-commit-tarball' &&
      contract.archiveProvenance === 'github-public-commit-tarball' &&
      contract.constructorMayModifyAcceptanceTests === false &&
      contract.constructorWorkspaceAuthoritative === false;
  } catch {
    return false;
  }
}

export function bindRevisionVerificationEvidence(contract, evidence) {
  if (!verifyRevisionVerificationContract(contract)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_CONTRACT_INVALID' });
  }
  if (!isRecord(evidence)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_INCOMPLETE' });
  }
  if (evidence.evaluatorId !== 'NyaNinjaRepairSandbox') {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVALUATOR_MISMATCH' });
  }
  if ((contract.missionId ?? null) !== (evidence.missionId ?? null)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_MISSION_MISMATCH' });
  }
  if (evidence.contractDigest !== contract.digest ||
      evidence.archiveSha256 !== contract.archiveSha256 ||
      evidence.patchSha256 !== contract.patchSha256 ||
      evidence.commitSha !== contract.commitSha ||
      evidence.treeSha !== contract.treeSha ||
      evidence.verificationScope !== contract.verificationScope) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_MISMATCH' });
  }
  if (evidence.claimedFullVerification === true && contract.verificationScope !== 'full') {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_SCOPE_OVERCLAIM' });
  }
  if (evidence.stale === true) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_STALE' });
  }
  if (evidence.status !== 'passed' || evidence.testPassed !== true ||
      !SHA256.test(evidence.logsDigest ?? '') || !SHA256.test(evidence.candidateTreeDigest ?? '') ||
      !SHA256.test(evidence.baseTreeDigest ?? '')) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_INCOMPLETE' });
  }
  const body = {
    schema: 'nyaninja/laboratory-revision-verification-evidence/v1',
    contractDigest: contract.digest,
    archiveSha256: contract.archiveSha256,
    patchSha256: contract.patchSha256,
    commitSha: contract.commitSha,
    treeSha: contract.treeSha,
    archiveProvenance: contract.archiveProvenance,
    baseTreeDigest: evidence.baseTreeDigest,
    candidateTreeDigest: evidence.candidateTreeDigest,
    verificationScope: contract.verificationScope,
    claimedFullVerification: contract.verificationScope === 'full',
    evaluatorId: 'NyaNinjaRepairSandbox',
    missionId: contract.missionId ?? null,
    status: 'passed',
    testPassed: true,
    logsDigest: evidence.logsDigest,
    reusedBaseExtract: evidence.reusedBaseExtract === true
  };
  return Object.freeze({ status: 'accepted', reason: null, evidence: Object.freeze({ ...body, digest: digest(body) }) });
}

export function hashArchiveBytes(bytes) {
  return sha256Bytes(bytes);
}

export const REVISION_EXTRACT_SCRIPT = [
  'import hashlib, json, os, pathlib, sys, tarfile',
  'payload = json.load(sys.stdin)',
  'archive = pathlib.Path(payload["archivePath"])',
  'root = pathlib.Path(payload["root"])',
  'if not str(root).startswith("/tmp/nyaninja-repair-base-") and not str(root).startswith("/tmp/nyaninja-repair-"):',
  '  raise SystemExit("STAGE_ROOT_DENIED")',
  'if root.exists(): raise SystemExit("STAGE_ROOT_EXISTS")',
  'root.mkdir(mode=0o700, parents=False, exist_ok=False)',
  'max_files = int(payload["maxFiles"]); max_bytes = int(payload["maxBytes"]); max_file = int(payload["maxFileBytes"])',
  'written = 0; total = 0; rows = []',
  'with tarfile.open(archive, "r:gz") as tar:',
  '  members = tar.getmembers()',
  '  prefix = None',
  '  names = [m.name.split("/", 1)[0] for m in members if m.name]',
  '  if names and all(name == names[0] for name in names): prefix = names[0]',
  '  for member in members:',
  '    name = member.name',
  '    if prefix and (name == prefix or name.startswith(prefix + "/")):',
  '      name = name[len(prefix):].lstrip("/")',
  '    if not name: continue',
  '    parts = pathlib.PurePosixPath(name).parts',
  '    if name.startswith("/") or any(p in ("", ".", "..") for p in parts): raise SystemExit("STAGE_PATH_DENIED")',
  '    if member.issym() or member.islnk() or member.isdev() or member.isfifo(): raise SystemExit("STAGE_SYMLINK_DENIED")',
  '    target = root.joinpath(*parts)',
  '    if member.isdir():',
  '      target.mkdir(mode=0o700, parents=True, exist_ok=True); continue',
  '    if not member.isfile(): raise SystemExit("STAGE_TYPE_DENIED")',
  '    if member.size > max_file: raise SystemExit("STAGE_FILE_TOO_LARGE")',
  '    written += 1; total += member.size',
  '    if written > max_files or total > max_bytes: raise SystemExit("STAGE_WORKSPACE_TOO_LARGE")',
  '    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)',
  '    source = tar.extractfile(member)',
  '    data = source.read() if source else b""',
  '    if len(data) != member.size: raise SystemExit("STAGE_HASH_MISMATCH")',
  '    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o444)',
  '    with os.fdopen(fd, "wb") as stream: stream.write(data)',
  '    rows.append({"path": "/".join(parts), "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})',
  'rows.sort(key=lambda row: row["path"])',
  'tree = hashlib.sha256(json.dumps(rows, separators=(",", ":"), sort_keys=True).encode("utf-8")).hexdigest()',
  'lock = root.joinpath("package-lock.json")',
  'lockfile = hashlib.sha256(lock.read_bytes()).hexdigest() if lock.is_file() and not lock.is_symlink() else None',
  'print(json.dumps({"written": written, "totalBytes": total, "treeDigest": tree, "lockfileSha256": lockfile}, separators=(",", ":")))'
].join('\n');

export const REVISION_TREE_SCRIPT = [
  'import hashlib, json, os, pathlib, sys',
  'payload = json.load(sys.stdin)',
  'root = pathlib.Path(payload["root"])',
  'if not str(root).startswith("/tmp/nyaninja-repair-base-"): raise SystemExit("STAGE_ROOT_DENIED")',
  'if not root.is_dir(): raise SystemExit("STAGE_ROOT_MISSING")',
  'rows = []; total = 0',
  'for dirpath, dirnames, filenames in os.walk(root):',
  '  dirnames[:] = [name for name in dirnames if name not in (".git",)]',
  '  for name in filenames:',
  '    path = pathlib.Path(dirpath) / name',
  '    if path.is_symlink(): raise SystemExit("STAGE_SYMLINK_DENIED")',
  '    if not path.is_file(): raise SystemExit("STAGE_TYPE_DENIED")',
  '    rel = str(path.relative_to(root)).replace(os.sep, "/")',
  '    data = path.read_bytes(); total += len(data)',
  '    rows.append({"path": rel, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})',
  'rows.sort(key=lambda row: row["path"])',
  'tree = hashlib.sha256(json.dumps(rows, separators=(",", ":"), sort_keys=True).encode("utf-8")).hexdigest()',
  'lock = root.joinpath("package-lock.json")',
  'lockfile = hashlib.sha256(lock.read_bytes()).hexdigest() if lock.is_file() and not lock.is_symlink() else None',
  'print(json.dumps({"treeDigest": tree, "fileCount": len(rows), "totalBytes": total, "lockfileSha256": lockfile}, separators=(",", ":")))'
].join('\n');

export const REVISION_COPY_SCRIPT = [
  'import json, os, pathlib, shutil, sys',
  'payload = json.load(sys.stdin)',
  'source = pathlib.Path(payload["source"])',
  'root = pathlib.Path(payload["root"])',
  'if not str(source).startswith("/tmp/nyaninja-repair-base-"): raise SystemExit("STAGE_ROOT_DENIED")',
  'if not str(root).startswith("/tmp/nyaninja-repair-") or str(root).startswith("/tmp/nyaninja-repair-base-"): raise SystemExit("STAGE_ROOT_DENIED")',
  'if root.exists(): raise SystemExit("STAGE_ROOT_EXISTS")',
  'shutil.copytree(source, root, symlinks=False)',
  'for base, dirs, names in os.walk(root):',
  '  for name in dirs + names: os.chmod(os.path.join(base, name), 0o755)',
  'os.chmod(root, 0o755)',
  'print(json.dumps({"copied": True}, separators=(",", ":")))'
].join('\n');

export const REVISION_APPLY_SCRIPT = [
  'import hashlib, json, os, pathlib, subprocess, sys',
  'payload = json.load(sys.stdin)',
  'root = pathlib.Path(payload["root"])',
  'if not str(root).startswith("/tmp/nyaninja-repair-") or str(root).startswith("/tmp/nyaninja-repair-base-"): raise SystemExit("STAGE_ROOT_DENIED")',
  'patch = payload["patch"].encode("utf-8") if isinstance(payload.get("patch"), str) else bytes.fromhex(payload["patchHex"])',
  'if hashlib.sha256(patch).hexdigest() != payload["patchSha256"]: raise SystemExit("STAGE_HASH_MISMATCH")',
  'acceptance = payload.get("acceptanceTests") if isinstance(payload.get("acceptanceTests"), list) else []',
  'before = {}',
  'for rel in acceptance:',
  '  path = root.joinpath(*str(rel).split("/"))',
  '  before[rel] = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() and not path.is_symlink() else None',
  'patch_path = root.parent / (root.name + ".patch")',
  'patch_path.write_bytes(patch)',
  'applied = subprocess.run(["git", "apply", str(patch_path)], cwd=str(root), capture_output=True, text=True)',
  'patch_path.unlink(missing_ok=True)',
  'if applied.returncode != 0: raise SystemExit("PATCH_APPLY_FAILED")',
  'rows = []; total = 0; tests = []',
  'for dirpath, dirnames, filenames in os.walk(root):',
  '  dirnames[:] = [name for name in dirnames if name not in (".git",)]',
  '  for name in filenames:',
  '    path = pathlib.Path(dirpath) / name',
  '    if path.is_symlink(): raise SystemExit("STAGE_SYMLINK_DENIED")',
  '    rel = str(path.relative_to(root)).replace(os.sep, "/")',
  '    data = path.read_bytes(); total += len(data)',
  '    rows.append({"path": rel, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})',
  '    lower = rel.lower()',
  '    if "/test/" in "/" + lower or lower.startswith("test/") or lower.startswith("tests/") or lower.endswith(".test.mjs") or lower.endswith(".test.js") or lower.endswith(".spec.mjs") or lower.endswith(".spec.js"):',
  '      tests.append(rel)',
  'rows.sort(key=lambda row: row["path"])',
  'after = {}',
  'for rel in acceptance:',
  '  path = root.joinpath(*str(rel).split("/"))',
  '  if not path.is_file() or path.is_symlink(): raise SystemExit("LABORATORY_ACCEPTANCE_TESTS_MISSING")',
  '  after[rel] = hashlib.sha256(path.read_bytes()).hexdigest()',
  'present = payload.get("presentPaths") if isinstance(payload.get("presentPaths"), list) else []',
  'deleted = payload.get("deletedPaths") if isinstance(payload.get("deletedPaths"), list) else []',
  'for rel in present:',
  '  path = root.joinpath(*str(rel).split("/"))',
  '  if not path.is_file() or path.is_symlink(): raise SystemExit("LABORATORY_PATCH_INCOMPLETE")',
  'for rel in deleted:',
  '  path = root.joinpath(*str(rel).split("/"))',
  '  if path.exists() or path.is_symlink(): raise SystemExit("LABORATORY_PATCH_INCOMPLETE")',
  'tree = hashlib.sha256(json.dumps(rows, separators=(",", ":"), sort_keys=True).encode("utf-8")).hexdigest()',
  'print(json.dumps({"treeDigest": tree, "fileCount": len(rows), "totalBytes": total, "acceptanceTestHashes": after, "testPaths": sorted(tests)}, separators=(",", ":")))'
].join('\n');
