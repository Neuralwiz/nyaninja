import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExperiment001 } from '../src/reality/experiment-001.mjs';
import { bridgeExperiment001ToChangeCapsule, verifyExperimentChangeBridge } from '../src/reality/experiment-change-bridge.mjs';
import { createOllamaRepairModel } from '../src/repair/ollama-model.mjs';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts');
const sha = value => createHash('sha256').update(value).digest('hex');
const writeJson = async (path, value) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
};

async function main() {
  const runId = 'exp001-chg001-' + randomUUID();
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const source = await readFile(resolve(ROOT, 'src/reality/deterministic-world.mjs'));
  const experiment = runExperiment001({
    seed: Number(process.env.NYANINJA_EXP001_SEED ?? 17),
    sourceCommitSha: commit,
    sourceDigest: sha(source)
  });
  if (experiment.overall !== 'passed') throw new Error('EXP001_RED_EVIDENCE_NOT_PASSED');
  await writeJson(resolve(OUT, 'exp-001.json'), experiment);
  process.stdout.write('EXP001_VERIFIED: ' + experiment.exploitCapsule.capsuleSha256 + '\n');

  const evaluatorPath = resolve(ROOT, 'src/reality/experiment-001-repair-evaluator.mjs');
  const model = createOllamaRepairModel({
    baseUrl: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
    model: process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
    timeoutMs: 300_000,
    maxCandidates: 1,
    seed: 17,
    temperature: 0.1
  });
  const executor = createBubblewrapRepairExecutor({
    evaluatorPath,
    timeoutMs: 60_000,
    maxOutputBytes: 256 * 1024
  });
  const bridged = await bridgeExperiment001ToChangeCapsule({
    experiment,
    projectRoot: ROOT,
    expectedCommitSha: commit,
    model,
    executor,
    maxAttempts: 3,
    runId
  });
  if (!verifyChangeCapsule(bridged.changeCapsule) || !verifyExperimentChangeBridge(bridged)) throw new Error('CHG001_SELF_VERIFICATION_FAILED');
  await writeJson(resolve(OUT, 'chg-001.json'), bridged.changeCapsule);
  await writeJson(resolve(OUT, 'exp001-chg001-bridge.json'), {
    schema: bridged.schema,
    status: bridged.status,
    runId: bridged.runId,
    sourceCommitSha: bridged.sourceCommitSha,
    experiment: bridged.experiment,
    repairSummary: bridged.repairSummary,
    link: bridged.link,
    changeCapsule: bridged.changeCapsule,
    decision: bridged.decision,
    bridgeSha256: bridged.bridgeSha256
  });
  process.stdout.write(JSON.stringify({
    status: bridged.status,
    sourceCommitSha: commit,
    experimentCapsuleSha256: experiment.exploitCapsule.capsuleSha256,
    changeCapsuleSha256: bridged.changeCapsule.capsuleSha256,
    selectedCandidateId: bridged.repairSummary.selectedCandidateId,
    stability: bridged.repairSummary.stability,
    artifacts: ['artifacts/exp-001.json', 'artifacts/chg-001.json', 'artifacts/exp001-chg001-bridge.json']
  }, null, 2) + '\n');
}

main().catch(error => {
  process.stderr.write('EXP001_CHG001_BRIDGE_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
