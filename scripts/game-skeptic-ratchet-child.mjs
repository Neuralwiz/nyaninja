import { evaluateGameSkepticRatchet } from '../src/reality/game-skeptic-ratchet.mjs';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
let input = '';
for await (const chunk of process.stdin) {
  input += chunk.toString('utf8');
  if (Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES) {
    process.stderr.write('RATCHET_CHILD_INPUT_TOO_LARGE\n');
    process.exitCode = 2;
    break;
  }
}

if (process.exitCode !== 2) {
  try {
    const payload = JSON.parse(input);
    const result = await evaluateGameSkepticRatchet(payload);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(String(error?.code ?? error?.message ?? error?.name ?? 'RATCHET_CHILD_FAILED').slice(0, 500) + '\n');
    process.exitCode = 1;
  }
}
