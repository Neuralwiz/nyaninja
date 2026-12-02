import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClosedRepairLoop } from '../src/repair/closed-loop.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = resolve(root, 'artifacts/change-capsule.json');
const { capsule, summary } = await runClosedRepairLoop();
if (!verifyChangeCapsule(capsule)) throw new Error('CHANGE_CAPSULE_SELF_VERIFICATION_FAILED');
if (!summary.baselineBugReproduced || summary.candidateCount !== 3 || summary.eligibleCandidate !== 'candidate-safe-fix' || summary.eligibleCandidateCount !== 1 || summary.promotion !== 'promoted_in_temporary_acceptance_workspace' || summary.rollback !== 'rollback_verified') {
  process.stderr.write(JSON.stringify(summary, null, 2) + '\n');
  process.exitCode = 1;
} else {
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(capsule, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({ ...summary, capsulePath: 'artifacts/change-capsule.json', capsuleSha256: capsule.capsuleSha256 }, null, 2) + '\n');
}
