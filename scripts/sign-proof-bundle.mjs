import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { signProofBundleArchive } from '../src/proof/sign-bundle.mjs';

function option(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
async function main() {
  const input = resolve(option('--in') ?? 'artifacts/self-repair-proof-bundle.unsigned.zip');
  const output = resolve(option('--out') ?? 'artifacts/self-repair-proof-bundle.zip');
  const privateKeyPath = option('--private-key');
  const keyId = option('--key-id');
  if (!privateKeyPath || !keyId) throw new Error('PROOF_SIGNING_KEY_REQUIRED');
  const [archive, privateKey] = await Promise.all([readFile(input), readFile(resolve(privateKeyPath), 'utf8')]);
  const result = signProofBundleArchive(archive, { keyId, privateKey });
  await writeFile(output, result.archive, { flag: 'wx' });
  process.stdout.write(JSON.stringify({ status: 'signed', output, rootSha256: result.rootSha256, keyId }) + '\n');
}
main().catch(error => { process.stderr.write('PROOF_BUNDLE_SIGN_FAILED: ' + String(error?.message ?? error) + '\n'); process.exitCode = error?.message === 'PROOF_SIGNING_KEY_REQUIRED' ? 6 : 2; });
