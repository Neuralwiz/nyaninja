import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { authorizeWriteSet, normalizeProjectPath, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { createChangeCapsule, sha256 } from './change-capsule.mjs';

const inside = (root, path) => path === root || path.startsWith(root + sep);
const MAX_FILE_BYTES = 256 * 1024;

async function readProjectFile(root, projectPath) {
  const normalized = normalizeProjectPath(projectPath);
  const absolute = resolve(root, normalized);
  const actual = await realpath(absolute);
  if (!inside(root, actual)) throw new Error('REPAIR_READ_SYMLINK_ESCAPE');
  const bytes = await readFile(actual);
  if (bytes.length > MAX_FILE_BYTES) throw new Error('REPAIR_FILE_TOO_LARGE');
  return { path: normalized, content: bytes.toString('utf8'), sha256: sha256(bytes) };
}

function applyExactEdits(files, edits, policy) {
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > 12) throw new Error('REPAIR_EDIT_SET_INVALID');
  const paths = edits.map(edit => edit?.path);
  const authorization = authorizeWriteSet(paths, policy);
  if (!authorization.allowed) return { accepted: false, reason: 'WRITE_SCOPE_DENIED', authorization };
  const output = new Map(files.map(file => [file.path, file.content]));
  const baseline = new Map(files.map(file => [file.path, file]));
  for (const edit of edits) {
    if (typeof edit.find !== 'string' || !edit.find.length || typeof edit.replace !== 'string') {
      throw new Error('REPAIR_EDIT_SHAPE_INVALID');
    }
    const original = baseline.get(edit.path);
    if (!original || edit.expectedSha256 !== original.sha256) throw new Error('REPAIR_BASELINE_MISMATCH');
    const source = output.get(edit.path);
    const first = source.indexOf(edit.find);
    if (first < 0 || source.indexOf(edit.find, first + edit.find.length) !== -1) throw new Error('REPAIR_EDIT_NOT_UNIQUE');
    output.set(edit.path, source.slice(0, first) + edit.replace + source.slice(first + edit.find.length));
  }
  return { accepted: true, authorization, files: [...output].map(([path, content]) => ({
    path, content, sha256: sha256(content)
  })) };
}

/**
 * Provider-neutral repair orchestration. Model proposes structured exact edits;
 * a separately trusted executor runs the frozen evaluator in a real sandbox.
 * This module intentionally has no host-execution fallback.
 */
export async function runRepairAgent({
  goal, projectRoot, inspectPaths, writablePaths, model, executor, evaluator,
  maxCandidates = 3, signal
} = {}) {
  if (typeof goal !== 'string' || !goal.trim() || !projectRoot || !Array.isArray(inspectPaths) ||
      !Array.isArray(writablePaths) || typeof model?.propose !== 'function' ||
      typeof executor?.evaluate !== 'function' || !evaluator?.id ||
      !/^[a-f0-9]{64}$/.test(evaluator.sha256 ?? '')) throw new Error('REPAIR_AGENT_ADAPTERS_REQUIRED');
  const root = await realpath(projectRoot);
  const readPaths = [...new Set(inspectPaths.map(normalizeProjectPath))];
  const writePaths = [...new Set(writablePaths.map(normalizeProjectPath))];
  const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: writePaths };
  const baselineFiles = await Promise.all(readPaths.map(path => readProjectFile(root, path)));
  const baselineDigest = sha256(JSON.stringify(baselineFiles.map(({ path, sha256 }) => ({ path, sha256 }))));
  const response = await model.propose({
    goal, files: baselineFiles.map(file => ({ ...file })),
    constraints: {
      maxCandidates, allowedWritePaths: writePaths,
      protectedPaths: ['tests', 'schemas', 'security', '.github/workflows', 'scripts/repair-verifier-child.mjs'],
      editFormat: 'exact-match-replacement',
      evaluator: { id: evaluator.id, sha256: evaluator.sha256 }
    },
    signal
  });
  const candidates = Array.isArray(response?.candidates) ? response.candidates.slice(0, maxCandidates) : [];
  if (!candidates.length) throw new Error('REPAIR_AGENT_NO_HYPOTHESES');
  const tempRoot = await mkdtemp(join(tmpdir(), 'nyaninja-agent-'));
  const results = [];
  const candidateIds = new Set();
  try {
    for (const candidate of candidates) {
      if (signal?.aborted) throw new Error('REPAIR_AGENT_ABORTED');
      const id = String(candidate.id ?? randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
      if (!id || candidateIds.has(id)) throw new Error('REPAIR_CANDIDATE_ID_DUPLICATE');
      candidateIds.add(id);
      const applied = applyExactEdits(baselineFiles, candidate.edits, policy);
      if (!applied.accepted) {
        results.push({ id, hypothesis: String(candidate.hypothesis ?? ''), eligible: false,
          reason: applied.reason, writeAuthorization: applied.authorization });
        continue;
      }
      const workspace = join(tempRoot, id);
      for (const file of applied.files) {
        const destination = resolve(workspace, file.path);
        if (!inside(workspace, destination)) throw new Error('REPAIR_WRITE_PATH_ESCAPE');
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, file.content, { encoding: 'utf8', flag: 'wx' });
      }
      const evaluation = await executor.evaluate({
        workspacePath: workspace, candidateId: id,
        evaluator: { id: evaluator.id, sha256: evaluator.sha256, command: evaluator.command },
        baseline: { digest: baselineDigest, files: baselineFiles.map(({ path, sha256 }) => ({ path, sha256 })) },
        candidate: { files: applied.files.map(({ path, sha256 }) => ({ path, sha256 })) },
        signal
      });
      const evaluatorTrusted = evaluation?.evaluatorSha256 === evaluator.sha256;
      const passed = evaluation?.status === 'completed' && evaluation.exitCode === 0 &&
        evaluation.testsPassed === true && evaluatorTrusted;
      results.push({
        id, hypothesis: String(candidate.hypothesis ?? ''),
        patch: candidate.edits.map(edit => ({ path: edit.path, expectedSha256: edit.expectedSha256, find: edit.find, replace: edit.replace })),
        files: applied.files.map(({ path, sha256 }) => ({ path, sha256 })),
        writeAuthorization: applied.authorization,
        evaluation: {
          status: evaluation?.status ?? 'not_run', exitCode: evaluation?.exitCode ?? null,
          testsPassed: evaluation?.testsPassed === true, evaluatorSha256: evaluation?.evaluatorSha256 ?? null,
          evaluatorTrusted
        },
        eligible: passed
      });
    }
    const eligible = results.filter(candidate => candidate.eligible);
    const selected = eligible.sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;
    const capsule = createChangeCapsule({
      runId: randomUUID(), repository: null,
      baseline: { sourceSha256: baselineDigest, status: 'captured', files: baselineFiles.map(({ path, sha256 }) => ({ path, sha256 })) },
      hypotheses: results.map(({ id, hypothesis }) => ({ candidateId: id, statement: hypothesis })),
      candidates: results,
      evaluator: { id: evaluator.id, sha256: evaluator.sha256, trustBoundary: 'executor-managed-sandbox' },
      environment: { execution: 'injected-sandbox-executor-required', hostFallback: false },
      decision: { status: selected ? 'candidate_selected_pending_review' : 'no_candidate', candidateId: selected?.id ?? null },
      promotion: { status: 'not_run' }, rollback: { status: 'not_run' },
      verificationLearning: { status: 'not_run' }
    });
    return { status: selected ? 'candidate_selected_pending_review' : 'no_candidate',
      selectedCandidateId: selected?.id ?? null, candidates: results, capsule };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
