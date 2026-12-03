import { runVowrotReferenceProof } from '../src/adapters/game/vowrot-reference-proof.mjs';

try {
  const { proof, proofPath } = await runVowrotReferenceProof();
  console.log(JSON.stringify({
    schema: proof.schema,
    status: proof.status,
    sourceCommit: proof.source.commit,
    sourceTreeSha256: proof.source.treeSha256,
    godot: proof.runtime.version,
    harnesses: Object.fromEntries(Object.entries(proof.harnesses).map(([name, result]) => [name, result.status])),
    captures: Object.fromEntries(Object.entries(proof.captures).map(([name, result]) => [name, result.sha256])),
    proofPath
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    schema: 'nyaninja/vowrot-reference-proof-run/v1',
    status: 'failed',
    reason: String(error?.message || error).slice(0, 1000)
  }, null, 2));
  process.exitCode = 1;
}
