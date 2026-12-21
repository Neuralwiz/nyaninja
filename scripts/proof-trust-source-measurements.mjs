import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { ROUTE_SEGMENT_EVALUATOR_ID } from '../src/repair/route-segment-evaluator.mjs';
import { canonicalJson, sha256 } from '../src/repair/change-capsule.mjs';

export const SELF_REPAIR_PROBE_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'bubblewrap/network-filesystem-host-isolation-v1', capabilityId: 'sandbox.isolation' })
]);

export const PROBE_SUITE_ID = 'nyaninja/bubblewrap-isolation-probes-v1';
export const ENVIRONMENT_ID = 'nyaninja/bubblewrap-linux-userns-environment-v1';

export function probeSuiteDigest(adapterSourceSha256) {
  return sha256(canonicalJson({
    probes: SELF_REPAIR_PROBE_DEFINITIONS,
    adapterSourceSha256
  }));
}

export function environmentDigest(executorEnvironment) {
  return sha256(canonicalJson(executorEnvironment));
}

/**
 * SHA-256 digests for portable proof trust roots at a checkout. Measurements only —
 * not an approval or verification verdict.
 */
export async function measureProofTrustSourceDigests(options = {}) {
  const root = resolve(options.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  const adapterSourcePath = resolve(root, 'scripts/run-self-repair-proof.mjs');
  const adapterSourceBytes = await readFile(adapterSourcePath);
  const adapterSourceSha256 = sha256(adapterSourceBytes);
  const evaluatorPath = resolve(root, 'src/repair/route-segment-evaluator.mjs');
  const executor = createBubblewrapRepairExecutor({
    evaluatorPath,
    timeoutMs: 60_000,
    maxOutputBytes: 256 * 1024
  });
  return Object.freeze({
    sourceCommitSha: options.sourceCommitSha ?? null,
    evaluator: {
      id: ROUTE_SEGMENT_EVALUATOR_ID,
      path: 'src/repair/route-segment-evaluator.mjs',
      sha256: sha256(await readFile(evaluatorPath))
    },
    verifier: {
      id: 'nyaninja-independent-repair-verifier/v1',
      path: 'scripts/verify-self-repair-proof.mjs',
      sha256: sha256(await readFile(resolve(root, 'scripts/verify-self-repair-proof.mjs')))
    },
    adapterSource: {
      id: 'nyaninja/bubblewrap-repair-adapter-source-v1',
      path: 'scripts/run-self-repair-proof.mjs',
      sha256: adapterSourceSha256
    },
    runner: {
      id: executor.id,
      path: 'src/repair/bubblewrap-executor.mjs',
      sha256: sha256(await readFile(resolve(root, 'src/repair/bubblewrap-executor.mjs')))
    },
    conformanceEvaluator: {
      id: 'nyaninja/core-adapter-conformance-v1',
      path: 'src/core/adapter-conformance.mjs',
      sha256: sha256(await readFile(resolve(root, 'src/core/adapter-conformance.mjs')))
    },
    probeSuite: {
      id: PROBE_SUITE_ID,
      sha256: probeSuiteDigest(adapterSourceSha256)
    },
    environment: {
      id: ENVIRONMENT_ID,
      sha256: environmentDigest(executor.environment)
    }
  });
}