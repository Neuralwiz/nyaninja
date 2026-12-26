/**
 * Isolated package runner source staged beside a verified candidate.
 * The child process imports a fixed local entrypoint, never Worker-evaluated code.
 */
export const CAPABILITY_PACKAGE_RUNNER_SOURCE = [
  "import { readFileSync } from 'node:fs';",
  "import { run } from './nyaninja-package-entry.mjs';",
  "const input = JSON.parse(readFileSync(0, 'utf8'));",
  "if (typeof run !== 'function') { console.error('CAPABILITY_ENTRYPOINT_INVALID'); process.exit(2); }",
  "const output = await run(input);",
  "process.stdout.write(JSON.stringify(output));"
].join('\n');
