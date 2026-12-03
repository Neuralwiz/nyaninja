import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createOllamaRepairModel } from '../src/repair/ollama-model.mjs';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { evaluateAdapterConformance } from '../src/core/adapter-conformance.mjs';
import { ROUTE_SEGMENT_EVALUATOR_ID } from '../src/repair/route-segment-evaluator.mjs';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'src/repair/fixtures/route-segment.mjs';
const TEST_FILE = 'scripts/repair-proof-tests/route-segment.test.mjs';
const EVALUATOR_PATH = resolve(ROOT, 'src/repair/route-segment-evaluator.mjs');
const OUTPUT = resolve(ROOT, 'artifacts/self-repair-candidate.json');
const ADAPTER_RECEIPT_OUTPUT = resolve(ROOT, 'artifacts/self-repair-adapter-conformance.json');

function applyPatch(source, edits) {
  if (!Array.isArray(edits) || edits.length !== 1) throw new Error('SELF_REPAIR_PATCH_SHAPE_INVALID');
  let output = source;
  for (const edit of edits) {
    if (edit.path !== TARGET || edit.expectedSha256 !== sha256(source) ||
        typeof edit.find !== 'string' || !edit.find ||
        typeof edit.replace !== 'string' ||
        output.indexOf(edit.find) < 0 ||
        output.indexOf(edit.find) !== output.lastIndexOf(edit.find)) {
      throw new Error('SELF_REPAIR_PATCH_NOT_EXACT');
    }
    output = output.replace(edit.find, edit.replace);
  }
  return output;
}

async function main() {
  const runId = 'self-repair-' + randomUUID();
  const baselineSource = await readFile(resolve(ROOT, TARGET), 'utf8');
  const baselineSha256 = sha256(baselineSource);
  const evaluatorSha256 = sha256(await readFile(EVALUATOR_PATH));
  const sourceCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const model = createOllamaRepairModel({
    baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
    model: process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
    timeoutMs: 300_000,
    maxCandidates: 1
  });
  const executor = createBubblewrapRepairExecutor({
    evaluatorPath: EVALUATOR_PATH,
    timeoutMs: 60_000,
    maxOutputBytes: 256 * 1024
  });
  const runtime = createNyaNinjaRuntime({ runId });
  process.stdout.write('SELF_REPAIR_MODEL_START: ' + JSON.stringify({ provider: model.provider, model: model.model, timeoutMs: 300_000, maxAttempts: 3 }) + String.fromCharCode(10));
  const result = await runtime.runRepairAgentLoop({
      goal: [
        'Repair the path-segment validation bug in the supplied JavaScript module.',
        'Keep normal slug normalization: Hello World becomes hello-world.',
        'Reject empty or whitespace-only segments, values that are exactly dot or dot-dot, and any slash or backslash path separator.',
        'Do not reject safe names merely because they begin with a dot, including .name and ..name.',
        'Required algorithm: normalize with String(value).trim().toLowerCase().replace(/\\s+/g, \'-\'); then reject if the normalized value is empty, exactly . or .., contains /, or contains a backslash (you may test the backslash with String.fromCharCode(92)); throw new Error(\'INVALID_ROUTE_SEGMENT\') for rejected values; otherwise return the normalized string.',
        'Throw Error with the exact message INVALID_ROUTE_SEGMENT for invalid input.',
        'Return one minimal exact-match patch. Do not modify tests, evaluators, policy, workflow, or any other file.'
      ].join(' '),
      projectRoot: ROOT,
      inspectPaths: [TARGET],
      workspacePaths: [TARGET, TEST_FILE],
      writablePaths: ['src/repair/fixtures'],
      model,
      executor,
      evaluator: {
        id: ROUTE_SEGMENT_EVALUATOR_ID,
        sha256: evaluatorSha256,
        command: ['trusted-host-evaluator', ROUTE_SEGMENT_EVALUATOR_ID]
      },
      maxCandidates: 1
  }, { maxAttempts: 3 });

  if (result.status !== 'candidate_selected_pending_review' || !result.selectedCandidateId) {
    const diagnostics = (result.repairLoop?.attempts ?? []).map(attempt => ({
      attempt: attempt.attempt,
      status: attempt.status,
      errorCode: attempt.errorCode ?? null,
      candidates: attempt.candidates ?? []
    }));
    const failurePath = resolve(ROOT, 'artifacts/self-repair-failure-diagnostics.json');
    await mkdir(dirname(failurePath), { recursive: true });
    await writeFile(failurePath, JSON.stringify({
      schema: 'nyaninja/self-repair-failure/v1',
      sourceCommitSha,
      model: { provider: model.provider, id: model.model },
      repairLoop: result.repairLoop,
      diagnostics
    }, null, 2) + '\n', 'utf8');
    process.stderr.write('SELF_REPAIR_LOOP_EXHAUSTED: ' + JSON.stringify(diagnostics) + '\n');
    throw new Error('SELF_REPAIR_MODEL_CANDIDATE_NOT_VERIFIED');
  }
  const eligible = result.candidates.filter(candidate => candidate.eligible === true);
  if (eligible.length !== 1) throw new Error('SELF_REPAIR_ELIGIBLE_CANDIDATE_COUNT_INVALID');
  const selected = eligible[0];
  const candidateSource = applyPatch(baselineSource, selected.patch);
  const candidateSha256 = sha256(candidateSource);
  const expectedCandidate = selected.files.find(file => file.path === TARGET)?.sha256;
  if (!expectedCandidate || candidateSha256 !== expectedCandidate) {
    throw new Error('SELF_REPAIR_CANDIDATE_DIGEST_MISMATCH');
  }
  if (!verifyChangeCapsule(result.capsule)) throw new Error('SELF_REPAIR_CHANGE_CAPSULE_INVALID');

  const adapterSourceBytes = await readFile(fileURLToPath(import.meta.url));
  const runnerSourceBytes = await readFile(resolve(ROOT, 'src/repair/bubblewrap-executor.mjs'));
  const conformanceEvaluatorBytes = await readFile(resolve(ROOT, 'src/core/adapter-conformance.mjs'));
  const probeSuite = [{ id: 'bubblewrap/network-filesystem-host-isolation-v1', capabilityId: 'sandbox.isolation' }];
  const adapter = Object.freeze({
    contract: Object.freeze({
      schema: 'nyaninja/adapter-contract/v1',
      adapterId: 'nyaninja/bubblewrap-repair-adapter',
      version: '1.0.0',
      operations: Object.freeze([Object.freeze({ id: 'sandbox.probe_boundary', method: 'probeBoundary' })]),
      capabilities: Object.freeze([Object.freeze({ id: 'sandbox.isolation', status: 'supported' })]),
      limitations: Object.freeze(['Conformance covers measured Linux Bubblewrap boundary probes; it does not certify kernel vulnerabilities or all host properties.'])
    }),
    probeBoundary: () => executor.probeBoundary()
  });
  const adapterConformance = await evaluateAdapterConformance({
    adapter,
    adapterSource: { id: 'nyaninja/bubblewrap-repair-adapter-source-v1', sha256: sha256(adapterSourceBytes) },
    runner: { id: executor.id, sha256: sha256(runnerSourceBytes) },
    evaluator: { id: 'nyaninja/core-adapter-conformance-v1', sha256: sha256(conformanceEvaluatorBytes) },
    probeSuite: { id: 'nyaninja/bubblewrap-isolation-probes-v1', sha256: sha256(canonicalJson({ probes: probeSuite, adapterSourceSha256: sha256(adapterSourceBytes) })) },
    environment: { id: 'nyaninja/bubblewrap-linux-userns-environment-v1', sha256: sha256(canonicalJson(executor.environment)) },
    runBinding: { runId, sourceCommitSha },
    probes: [{
      ...probeSuite[0],
      run: candidate => candidate.probeBoundary(),
      assert: evidence => evidence.runnerId === executor.id && evidence.hostPlatform === 'linux' &&
        typeof evidence.runnerVersion === 'string' && evidence.runnerVersion.length > 0 &&
        evidence.boundaryProbe?.hostHidden === true && evidence.boundaryProbe?.workspaceReadOnly === true &&
        evidence.boundaryProbe?.networkBlocked === true
    }]
  });
  if (adapterConformance.capabilities[0]?.status !== 'conformance_verified') {
    throw new Error('SELF_REPAIR_RUNNER_CONFORMANCE_NOT_VERIFIED');
  }
  await mkdir(dirname(ADAPTER_RECEIPT_OUTPUT), { recursive: true });
  await writeFile(ADAPTER_RECEIPT_OUTPUT, JSON.stringify(adapterConformance, null, 2) + '\n', 'utf8');

  const verifierSha256 = sha256(await readFile(resolve(ROOT, 'scripts/verify-self-repair-proof.mjs')));
  const body = {
    schema: 'nyaninja/self-repair-proof-candidate/v2',
    runId,
    sourceCommitSha,
    createdAt: new Date().toISOString(),
    model: { provider: model.provider, id: model.model },
    baseline: { path: TARGET, sha256: baselineSha256, content: baselineSource },
    candidate: {
      id: selected.id,
      hypothesis: selected.hypothesis,
      path: TARGET,
      sha256: candidateSha256,
      content: candidateSource,
      patch: selected.patch,
      files: selected.files
    },
    evaluator: { id: ROUTE_SEGMENT_EVALUATOR_ID, sha256: evaluatorSha256 },
    sandbox: selected.evaluation.sandbox,
    adapterConformance: { status: 'verified', receiptSha256: adapterConformance.receiptSha256 },
    patternLearning: result.patternLearning,
    repairLoop: result.repairLoop,
    repairLoopJournal: result.repairLoopJournal,
    repairEpisodes: result.repairLoop.attempts.map(attempt => attempt.repairEpisode).filter(Boolean),
    runJournal: {
      schema: 'nyaninja/run-journal-export/v1',
      runId,
      entries: runtime.journal.entries,
      tip: runtime.journal.tip,
      entryCount: runtime.journal.entries.length
    },
    verifierManifest: {
      schema: 'nyaninja/verifier-manifest/v1',
      evaluatorId: ROUTE_SEGMENT_EVALUATOR_ID,
      evaluatorSha256,
      verifierId: 'nyaninja-independent-repair-verifier/v1',
      verifierSha256
    },
    capsule: result.capsule
  };
  const portableBody = JSON.parse(JSON.stringify(body));
  const proof = { ...portableBody, proofSha256: sha256(canonicalJson(portableBody)) };
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify(proof, null, 2) + '\n', 'utf8');

  process.stdout.write(JSON.stringify({
    status: 'model_patch_generated_and_sandbox_verified',
    runId,
    repairAttempts: result.repairLoop?.attempts?.length ?? 1,
    retryCount: Math.max(0, (result.repairLoop?.attempts?.length ?? 1) - 1),
    sourceCommitSha,
    model: model.model,
    candidateId: selected.id,
    baselineSha256,
    candidateSha256,
    evaluatorSha256,
    hiddenHoldout: selected.evaluation.sandbox?.holdoutPassed + '/' + selected.evaluation.sandbox?.holdoutTotal,
    projectTestSuite: selected.evaluation.sandbox?.testSuite ? {
      passed: selected.evaluation.sandbox.testSuite.passed,
      exitCode: selected.evaluation.sandbox.testSuite.exitCode,
      files: selected.evaluation.sandbox.testSuite.files
    } : null,
    networkIsolation: selected.evaluation.sandbox?.boundaryProbe?.networkBlocked === true,
    filesystemIsolation: selected.evaluation.sandbox?.boundaryProbe?.workspaceReadOnly === true,
    hostFilesystemHidden: selected.evaluation.sandbox?.boundaryProbe?.hostHidden === true,
    capsuleSha256: result.capsule.capsuleSha256,
    adapterConformance: { status: 'conformance_verified', receiptSha256: adapterConformance.receiptSha256, runner: executor.id },
    artifact: 'artifacts/self-repair-candidate.json'
  }) + '\n');
}

main().catch(error => {
  process.stderr.write('SELF_REPAIR_PROOF_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
