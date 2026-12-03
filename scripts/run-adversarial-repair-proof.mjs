import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOllamaRepairModel } from '../src/repair/ollama-model.mjs';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { verifyExploitCapsule } from '../src/reality/exploit-capsule.mjs';
import { bridgeExperiment001ToChangeCapsule, verifyExperimentChangeBridge } from '../src/reality/experiment-change-bridge.mjs';
import { runExperiment001 } from '../src/reality/experiment-001.mjs';
import { EXPERIMENT_001_REPAIR_EVALUATOR_ID, TARGET_SOURCE_PATH } from '../src/reality/experiment-001-repair-evaluator.mjs';
import { verifyExploitRepairLink } from '../src/reality/repair-from-exploit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = resolve(ROOT, 'artifacts/adversarial-repair-candidate.json');
const EXP_OUTPUT = resolve(ROOT, 'artifacts/exp-001.json');
const CHG_OUTPUT = resolve(ROOT, 'artifacts/chg-001.json');
const BRIDGE_OUTPUT = resolve(ROOT, 'artifacts/exp001-chg001-bridge.json');
const FAILURE = resolve(ROOT, 'artifacts/adversarial-repair-failure-diagnostics.json');
const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function applyPatch(source, patch, baselineSha) {
  if (!Array.isArray(patch) || patch.length < 1 || patch.length > 8) throw new Error('ADVERSARIAL_PROOF_PATCH_SHAPE_INVALID');
  let output = source;
  for (const edit of patch) {
    if (edit.path !== TARGET_SOURCE_PATH || edit.expectedSha256 !== baselineSha ||
        typeof edit.find !== 'string' || !edit.find || typeof edit.replace !== 'string' ||
        output.indexOf(edit.find) < 0 || output.indexOf(edit.find) !== output.lastIndexOf(edit.find)) {
      throw new Error('ADVERSARIAL_PROOF_PATCH_NOT_EXACT');
    }
    output = output.replace(edit.find, edit.replace);
  }
  return output;
}

async function main() {
  const runId = 'adversarial-repair-' + randomUUID();
  const sourceCommitSha = git(['rev-parse', 'HEAD']);
  const baselineSource = await readFile(resolve(ROOT, TARGET_SOURCE_PATH), 'utf8');
  const baselineSha256 = sha256(baselineSource);
  const red = runExperiment001({ seed: 17, sourceCommitSha, sourceDigest: baselineSha256 });
  if (red.overall !== 'passed' || !verifyExploitCapsule(red.exploitCapsule)) {
    throw new Error('ADVERSARIAL_RED_CAPSULE_NOT_VERIFIED');
  }
  const model = createOllamaRepairModel({
    baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
    model: process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
    timeoutMs: 300_000,
    maxCandidates: 1
  });
  process.stdout.write('ADVERSARIAL_RED_CAPSULE: ' + JSON.stringify({
    capsuleId: red.exploitCapsule.capsuleId,
    capsuleSha256: red.exploitCapsule.capsuleSha256,
    seed: red.exploitCapsule.attack.seed,
    actionDigest: red.exploitCapsule.attack.actionDigest,
    actions: red.exploitCapsule.attack.actions
  }) + '\n');

  await mkdir(resolve(ROOT, 'artifacts'), { recursive: true });
  await writeFile(EXP_OUTPUT, JSON.stringify(red, null, 2) + String.fromCharCode(10), 'utf8');

  const blue = await bridgeExperiment001ToChangeCapsule({
    experiment: red,
    projectRoot: ROOT,
    expectedCommitSha: sourceCommitSha,
    model,
    maxAttempts: 3,
    runId
  });
  const selected = blue.repair.candidates?.find(candidate => candidate.id === blue.repair.selectedCandidateId) ?? null;
  if (blue.status !== 'passed_pending_human_review' || !selected ||
      blue.link.verification.sameAttackPassed !== true ||
      !verifyChangeCapsule(blue.changeCapsule) || !verifyExploitRepairLink(blue.link) ||
      !verifyExperimentChangeBridge(blue)) {
    await mkdir(dirname(FAILURE), { recursive: true });
    await writeFile(FAILURE, JSON.stringify({
      schema: 'nyaninja/adversarial-repair-failure/v1',
      runId, sourceCommitSha, exploitCapsule: red.exploitCapsule,
      link: blue.link, repairLoop: blue.repair.repairLoop,
      candidates: blue.repair.candidates
    }, null, 2) + '\n', 'utf8');
    throw new Error('ADVERSARIAL_BLUE_REPAIR_NOT_VERIFIED');
  }

  const candidateContent = applyPatch(baselineSource, selected.patch, baselineSha256);
  const candidateSha256 = sha256(candidateContent);
  const manifestCandidate = selected.files?.find(file => file.path === TARGET_SOURCE_PATH);
  if (!manifestCandidate || manifestCandidate.sha256 !== candidateSha256) {
    throw new Error('ADVERSARIAL_CANDIDATE_DIGEST_MISMATCH');
  }
  const body = {
    schema: 'nyaninja/adversarial-repair-proof-candidate/v2',
    runId,
    sourceCommitSha,
    createdAt: new Date().toISOString(),
    model: { provider: model.provider, id: model.model },
    baseline: { path: TARGET_SOURCE_PATH, sha256: baselineSha256 },
    experiment: red,
    bridge: {
      schema: blue.schema, status: blue.status, runId: blue.runId,
      sourceCommitSha: blue.sourceCommitSha, experiment: blue.experiment,
      repairSummary: blue.repairSummary, decision: blue.decision,
      bridgeSha256: blue.bridgeSha256, changeCapsule: blue.changeCapsule,
      link: blue.link, exploitRepairLink: blue.exploitRepairLink
    },
    exploitCapsule: red.exploitCapsule,
    link: blue.link,
    changeCapsule: blue.changeCapsule,
    candidate: {
      id: selected.id,
      path: TARGET_SOURCE_PATH,
      sha256: candidateSha256,
      content: candidateContent,
      patch: selected.patch,
      files: selected.files
    },
    evaluator: {
      id: EXPERIMENT_001_REPAIR_EVALUATOR_ID,
      sha256: blue.link.evaluatorSha256
    },
    sandbox: selected.evaluation.sandbox,
    repairLoop: blue.repair.repairLoop
  };
  const proof = { ...body, proofSha256: sha256(canonicalJson(body)) };
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(CHG_OUTPUT, JSON.stringify(blue.changeCapsule, null, 2) + String.fromCharCode(10), 'utf8');
  await writeFile(BRIDGE_OUTPUT, JSON.stringify({
    schema: blue.schema, status: blue.status, runId: blue.runId,
    sourceCommitSha: blue.sourceCommitSha, experiment: blue.experiment,
    repairSummary: blue.repairSummary, decision: blue.decision,
    bridgeSha256: blue.bridgeSha256, changeCapsule: blue.changeCapsule,
    link: blue.link, exploitRepairLink: blue.exploitRepairLink
  }, null, 2) + String.fromCharCode(10), 'utf8');
  await writeFile(OUTPUT, JSON.stringify(proof, null, 2) + String.fromCharCode(10), 'utf8');
  process.stdout.write(JSON.stringify({
    status: 'adversarial_attack_reproduced_and_repaired_in_bubblewrap',
    runId,
    sourceCommitSha,
    model: model.model,
    exploitCapsuleSha256: proof.exploitCapsule.capsuleSha256,
    changeCapsuleSha256: proof.changeCapsule.capsuleSha256,
    bridgeSha256: blue.bridgeSha256,
    artifacts: ['artifacts/exp-001.json', 'artifacts/chg-001.json', 'artifacts/adversarial-repair-candidate.json'],
    candidateSha256,
    evaluatorSha256: proof.evaluator.sha256,
    exactAttack: {
      seed: proof.exploitCapsule.attack.seed,
      actionDigest: proof.exploitCapsule.attack.actionDigest,
      actions: proof.exploitCapsule.attack.actions
    },
    holdout: selected.evaluation.sandbox.holdoutPassed + '/' + selected.evaluation.sandbox.holdoutTotal,
    projectTestsPassed: selected.evaluation.sandbox.testSuite?.passed === true,
    networkBlocked: selected.evaluation.sandbox.boundaryProbe?.networkBlocked === true,
    filesystemReadOnly: selected.evaluation.sandbox.boundaryProbe?.workspaceReadOnly === true,
    artifact: 'artifacts/adversarial-repair-candidate.json'
  }) + '\n');
}

main().catch(error => {
  process.stderr.write('ADVERSARIAL_REPAIR_PROOF_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
