import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runExperiment001 } from '../src/reality/experiment-001.mjs';

const seedArg = process.argv.find(arg => arg.startsWith('--seed='));
const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : 17;
if (!Number.isSafeInteger(seed) || seed < 0) {
  process.stderr.write('Invalid --seed. Expected a non-negative safe integer.\n');
  process.exitCode = 2;
} else {
  const sourceBytes = readFileSync(new URL('../src/reality/deterministic-world.mjs', import.meta.url));
  const sourceDigest = createHash('sha256').update(sourceBytes).digest('hex');
  const sourceCommitSha = process.env.GITHUB_SHA ?? null;
  const result = runExperiment001({ seed, sourceCommitSha, sourceDigest });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.overall !== 'passed') process.exitCode = 1;
}
