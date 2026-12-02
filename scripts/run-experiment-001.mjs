import { runExperiment001 } from '../src/reality/experiment-001.mjs';

const seedArg = process.argv.find(arg => arg.startsWith('--seed='));
const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : 17;
if (!Number.isSafeInteger(seed) || seed < 0) {
  process.stderr.write('Invalid --seed. Expected a non-negative safe integer.\n');
  process.exitCode = 2;
} else {
  const result = runExperiment001({ seed });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.overall !== 'passed') process.exitCode = 1;
}
