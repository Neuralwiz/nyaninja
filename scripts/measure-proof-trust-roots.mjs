import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureProofTrustSourceDigests } from './proof-trust-source-measurements.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GITHUB_VARIABLES = [
  ['NYANINJA_PROOF_TRUSTED_EVALUATOR_SHA256', 'evaluator'],
  ['NYANINJA_PROOF_TRUSTED_VERIFIER_SHA256', 'verifier'],
  ['NYANINJA_PROOF_TRUSTED_ADAPTER_SOURCE_SHA256', 'adapterSource'],
  ['NYANINJA_PROOF_TRUSTED_RUNNER_SHA256', 'runner'],
  ['NYANINJA_PROOF_TRUSTED_CONFORMANCE_EVALUATOR_SHA256', 'conformanceEvaluator'],
  ['NYANINJA_PROOF_TRUSTED_PROBE_SUITE_SHA256', 'probeSuite'],
  ['NYANINJA_PROOF_TRUSTED_ENVIRONMENT_SHA256', 'environment']
];

async function main() {
  const sourceCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const measurements = await measureProofTrustSourceDigests({ root: ROOT, sourceCommitSha });
  const lines = [
    'UNAPPROVED_SOURCE_MEASUREMENTS_ONLY',
    'These SHA-256 values are computed from the current checkout only.',
    'They are not APPROVED, VERIFIED, or safe to install without independent owner review.',
    'Do not copy signing keys or secrets from this output.',
    '',
    'source_commit_sha=' + sourceCommitSha,
    ''
  ];
  for (const [name, key] of GITHUB_VARIABLES) {
    const entry = measurements[key];
    lines.push(name + '=' + entry.sha256);
    lines.push('# ' + entry.id + (entry.path ? ' ← ' + entry.path : ''));
  }
  lines.push('');
  lines.push('# Owner actions still required (not produced by this script):');
  lines.push('# - NYANINJA_PROOF_SIGNING_PRIVATE_KEY (secret)');
  lines.push('# - NYANINJA_PROOF_SIGNING_KEY_ID (variable)');
  lines.push('# - NYANINJA_PROOF_TRUSTED_PUBLIC_KEY (variable, PEM)');
  process.stdout.write(lines.join('\n') + '\n');
}

main().catch(error => {
  process.stderr.write('MEASURE_PROOF_TRUST_ROOTS_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});