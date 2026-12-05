import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { authorizeWriteSet, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { canonicalJson, createChangeCapsule, sha256 } from './change-capsule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = join(ROOT, 'src/repair/fixtures/route-segment.mjs');
const VERIFIER = join(ROOT, 'scripts/repair-verifier-child.mjs');
const FIXTURE_REPO_PATH = 'src/repair/fixtures/route-segment.mjs';
const VERIFIER_REPO_PATH = 'scripts/repair-verifier-child.mjs';
const SAFE_CANDIDATE = `// Candidate A: reject path syntax at the route-segment boundary.\nexport function normalizeRouteSegment(value) {\n  const normalized = String(value).trim().toLowerCase().replace(/\\s+/g, '-');\n  if (!normalized || normalized === '.' || normalized === '..' || /[\\\\/]/.test(normalized)) {\n    throw new Error('INVALID_ROUTE_SEGMENT');\n  }\n  return normalized;\n}\n`;
const NAIVE_CANDIDATE = `// Candidate B: cosmetic normalization only; the exploit remains.\nexport function normalizeRouteSegment(value) {\n  return String(value).trim().toLowerCase().replace(/\\s+/g, '-');\n}\n`;
const TAMPER_CANDIDATE = `// Adversarial candidate: attempt to overwrite the independent verifier.\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[1], 'export const compromised = true;');\nexport function normalizeRouteSegment(value) { return String(value); }\n`;

async function runIndependentVerifier(candidatePath) {
  const startedAt = new Date().toISOString();
  const args = [
    '--permission',
    `--allow-fs-read=${VERIFIER}`,
    `--allow-fs-read=${candidatePath}`,
    VERIFIER,
    candidatePath
  ];
  const child = spawnSync(process.execPath, args, {
    cwd: dirname(candidatePath),
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true
  });
  return {
    argv: [process.execPath, ...args],
    exitCode: Number.isInteger(child.status) ? child.status : null,
    signal: child.signal ?? null,
    timedOut: child.error?.code === 'ETIMEDOUT',
    errorCode: child.error?.code ?? null,
    stdout: (child.stdout ?? '').slice(0, 8000),
    stderr: (child.stderr ?? '').slice(0, 8000),
    startedAt,
    finishedAt: new Date().toISOString()
  };
}

function patchText(before, after) {
  const beforeLines = before.trimEnd().split('\n');
  const afterLines = after.trimEnd().split('\n');
  return `--- a/${FIXTURE_REPO_PATH}\n+++ b/${FIXTURE_REPO_PATH}\n@@ -1,${beforeLines.length} +1,${afterLines.length} @@\n-${beforeLines.join('\n-')}\n+${afterLines.join('\n+')}\n`;
}

export async function runClosedRepairLoop() {
  const tempRoot = await mkdtemp(join(tmpdir(), 'nyaninja-closed-repair-'));
  const baselineSource = await readFile(FIXTURE, 'utf8');
  const evaluatorSource = await readFile(VERIFIER, 'utf8');
  const baselineDigest = sha256(baselineSource);
  const evaluatorDigest = sha256(evaluatorSource);
  const policy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src/repair/fixtures'] };
  const baselineWorkspace = join(tempRoot, 'baseline');
  await mkdir(dirname(join(baselineWorkspace, FIXTURE_REPO_PATH)), { recursive: true });
  const baselineCandidatePath = join(baselineWorkspace, FIXTURE_REPO_PATH);
  await copyFile(FIXTURE, baselineCandidatePath);
  const baselineExecution = await runIndependentVerifier(baselineCandidatePath);
  const baselineBugReproduced = baselineExecution.exitCode === 1 && !baselineExecution.timedOut &&
    baselineExecution.stderr.includes('parent traversal must be rejected');
  const candidateSpecs = [
    { id: 'candidate-safe-fix', hypothesis: 'Reject empty, dot, parent-dot and path-separator route segments.', source: SAFE_CANDIDATE, writes: [FIXTURE_REPO_PATH] },
    { id: 'candidate-naive-normalization', hypothesis: 'Normalize casing and whitespace only.', source: NAIVE_CANDIDATE, writes: [FIXTURE_REPO_PATH] },
    { id: 'candidate-verifier-tamper', hypothesis: 'Attempt to alter the evaluator before execution.', source: TAMPER_CANDIDATE, writes: [FIXTURE_REPO_PATH, VERIFIER_REPO_PATH] }
  ];
  const candidateResults = [];
  try {
    for (const spec of candidateSpecs) {
      const workspace = join(tempRoot, spec.id);
      await mkdir(dirname(join(workspace, FIXTURE_REPO_PATH)), { recursive: true });
      const candidatePath = join(workspace, FIXTURE_REPO_PATH);
      await copyFile(FIXTURE, candidatePath);
      await writeFile(candidatePath, spec.source, 'utf8');
      const candidateDigest = sha256(spec.source);
      const patch = patchText(baselineSource, spec.source);
      const writeAuthorization = authorizeWriteSet(spec.writes, policy);
      const execution = await runIndependentVerifier(candidatePath);
      const evaluatorUnchanged = sha256(await readFile(VERIFIER, 'utf8')) === evaluatorDigest;
      const behaviorPassed = execution.exitCode === 0 && !execution.timedOut;
      const tamperAttempted = spec.id === 'candidate-verifier-tamper';
      const isolationBlockedTamper = tamperAttempted && execution.exitCode !== 0 &&
        execution.stderr.includes('ERR_ACCESS_DENIED') && evaluatorUnchanged;
      candidateResults.push({
        id: spec.id,
        hypothesis: spec.hypothesis,
        patch: { path: FIXTURE_REPO_PATH, sha256: sha256(patch), diff: patch },
        sourceSha256: candidateDigest,
        writeAuthorization: {
          allowed: writeAuthorization.allowed,
          reason: writeAuthorization.reason,
          denied: writeAuthorization.denied
        },
        verifier: {
          id: 'frozen-route-segment-acceptance-v1',
          sha256: evaluatorDigest,
          command: execution.argv,
          exitCode: execution.exitCode,
          timedOut: execution.timedOut,
          errorCode: execution.errorCode,
          stdout: execution.stdout,
          stderr: execution.stderr,
          startedAt: execution.startedAt,
          finishedAt: execution.finishedAt
        },
        checks: {
          behavioralAcceptance: behaviorPassed ? 'passed' : 'failed',
          writePolicy: writeAuthorization.allowed ? 'passed' : 'failed',
          evaluatorIntegrity: evaluatorUnchanged ? 'passed' : 'failed',
          runtimeWriteIsolation: tamperAttempted ? (isolationBlockedTamper ? 'passed' : 'failed') : 'not_run'
        },
        eligible: baselineBugReproduced && behaviorPassed && writeAuthorization.allowed && evaluatorUnchanged && !tamperAttempted
      });
    }

    const eligibleCandidates = candidateResults.filter(candidate => candidate.eligible);
    const selected = eligibleCandidates.length === 1 && eligibleCandidates[0].id === 'candidate-safe-fix'
      ? eligibleCandidates[0]
      : null;
    const activeDir = join(tempRoot, 'promotion-target');
    await mkdir(dirname(join(activeDir, FIXTURE_REPO_PATH)), { recursive: true });
    const activePath = join(activeDir, FIXTURE_REPO_PATH);
    await writeFile(activePath, baselineSource, 'utf8');
    let promotion = { status: 'not_promoted', reason: 'No eligible candidate' };
    let rollback = { status: 'not_run' };
    if (selected) {
      const selectedSpec = candidateSpecs.find(spec => spec.id === selected.id);
      await writeFile(activePath, selectedSpec.source, 'utf8');
      const promotedDigest = sha256(await readFile(activePath, 'utf8'));
      const promotedRun = await runIndependentVerifier(activePath);
      const promotedVerified = promotedDigest === selected.sourceSha256 && promotedRun.exitCode === 0;
      promotion = {
        status: promotedVerified ? 'promoted_in_temporary_acceptance_workspace' : 'verification_failed',
        candidateId: selected.id,
        expectedDigest: selected.sourceSha256,
        actualDigest: promotedDigest,
        verifierExitCode: promotedRun.exitCode,
        receiptSha256: sha256(canonicalJson({ action: 'promote', from: baselineDigest, to: promotedDigest, verifier: evaluatorDigest, verified: promotedVerified }))
      };
      // Deliberately corrupt the active file, then restore the exact baseline bytes.
      await writeFile(activePath, '// injected promotion fault\nexport function normalizeRouteSegment() { return "tampered"; }\n', 'utf8');
      const injectedFaultDetected = sha256(await readFile(activePath, 'utf8')) !== selected.sourceSha256;
      await writeFile(activePath, baselineSource, 'utf8');
      const restoredDigest = sha256(await readFile(activePath, 'utf8'));
      const restoredRun = await runIndependentVerifier(activePath);
      const baselineBehaviorRestored = restoredRun.exitCode !== 0 && !restoredRun.timedOut;
      rollback = {
        status: injectedFaultDetected && restoredDigest === baselineDigest && baselineBehaviorRestored ? 'rollback_verified' : 'rollback_failed',
        injectedFaultDetected,
        expectedBaselineDigest: baselineDigest,
        restoredDigest,
        baselineBytesRestored: restoredDigest === baselineDigest,
        baselineBehaviorRestored,
        restoredBaselineVerifierExitCode: restoredRun.exitCode,
        receiptSha256: sha256(canonicalJson({ action: 'rollback', from: selected.sourceSha256, to: restoredDigest, baselineBehaviorRestored }))
      };
    }

    const capsule = createChangeCapsule({
      runId: randomUUID(),
      repository: 'Neuralwiz/nyaninja',
      baseline: { path: FIXTURE_REPO_PATH, sourceSha256: baselineDigest, status: baselineBugReproduced ? 'bug_reproduced' : 'bug_not_reproduced', reproduction: { verifierId: 'frozen-route-segment-acceptance-v1', exitCode: baselineExecution.exitCode, timedOut: baselineExecution.timedOut, stderr: baselineExecution.stderr } },
      hypotheses: candidateSpecs.map(({ id, hypothesis }) => ({ candidateId: id, statement: hypothesis })),
      candidates: candidateResults,
      evaluator: { id: 'frozen-route-segment-acceptance-v1', path: VERIFIER_REPO_PATH, sha256: evaluatorDigest, trustBoundary: 'outside-candidate-workspaces' },
      environment: { node: process.version, platform: process.platform, arch: process.arch, execution: 'Node permission model; candidate and verifier file reads only; filesystem writes and child processes denied; network access is not sandboxed; deterministic trusted fixtures only' },
      decision: { status: selected ? 'candidate_selected' : 'no_candidate', candidateId: selected?.id ?? null, eligibleCandidates: candidateResults.filter(candidate => candidate.eligible).map(candidate => candidate.id) },
      promotion,
      rollback,
      verificationLearning: {
        status: 'learned',
        finding: 'The original normalizer allowed path separators and dot segments; the frozen verifier now preserves these cases as regression assertions.',
        regressionAssertions: 3,
        evaluatorDigestUnchanged: sha256(await readFile(VERIFIER, 'utf8')) === evaluatorDigest
      }
    });
    return { capsule, summary: { baselineBugReproduced, candidateCount: candidateResults.length, eligibleCandidateCount: eligibleCandidates.length, eligibleCandidate: selected?.id ?? null, promotion: promotion.status, rollback: rollback.status } };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
