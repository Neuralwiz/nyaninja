import { createHash } from 'node:crypto';
import { artifactObservationUrlDigest, redactArtifactObservationUrl } from '../../runner/artifact-browser-contract.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bounded = value => Array.isArray(value) ? value.slice(0, 20).map(item =>
  String(item ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300)) : [];
function diagnosticObservationUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  if (!/^https?:\/\//i.test(value) && value.startsWith('v1/projects/')) return value.split(/[?#]/)[0];
  return redactArtifactObservationUrl(value);
}
function diagnosticUrlDigest(inspection, artifact) {
  const expected = artifactObservationUrlDigest(artifact?.url);
  if (!expected) return null;
  if (typeof inspection?.urlDigest === 'string' && /^[a-f0-9]{64}$/.test(inspection.urlDigest)) {
    return inspection.urlDigest === expected ? expected : null;
  }
  const observed = artifactObservationUrlDigest(inspection?.url);
  return observed && observed === expected ? expected : null;
}

function classifyInspection(inspection, artifact, identity) {
  const urlDigest = diagnosticUrlDigest(inspection, artifact);
  if (!inspection || typeof inspection !== 'object' ||
      inspection.artifactDigest !== artifact.artifactDigest ||
      inspection.workspaceRevision !== identity.workspaceRevision ||
      !urlDigest) {
    return { outcome: 'inconclusive', reason: 'BROWSER_DIAGNOSTIC_IDENTITY_MISMATCH' };
  }
  const errors = [
    ...bounded(inspection.pageErrors),
    ...bounded(inspection.consoleErrors),
    ...bounded(inspection.resourceErrors),
    ...bounded(inspection.failedImages)
  ];
  if (inspection.status === 'failed' && errors.length) {
    return { outcome: 'supports_hypothesis', reason: 'SAME_ARTIFACT_BROWSER_FAILURE_REPRODUCED', errors };
  }
  if (inspection.status === 'inspected' && inspection.readyState === 'complete' &&
      inspection.screenshotCaptured === true && errors.length === 0) {
    return { outcome: 'refutes_hypothesis', reason: 'SAME_ARTIFACT_BROWSER_FAILURE_NOT_REPRODUCED', errors };
  }
  return { outcome: 'inconclusive', reason: inspection.reason ?? 'BROWSER_DIAGNOSTIC_INCOMPLETE', errors };
}

/**
 * Adapts the existing persistent Browser Run to RepairAgent's trusted diagnostic contract.
 * It only inspects an already captured, exact artifact; it never navigates to an arbitrary URL.
 */
export function createBrowserRepairDiagnosticAdapter({
  getArtifact,
  inspectArtifact,
  budgetMs = 45_000
} = {}) {
  if (typeof getArtifact !== 'function' || typeof inspectArtifact !== 'function' ||
      !Number.isInteger(budgetMs) || budgetMs < 1_000 || budgetMs > 60_000) {
    throw new Error('BROWSER_REPAIR_DIAGNOSTIC_ADAPTER_CONFIG_INVALID');
  }
  const adapterSource = [
    'nyaninja/browser-repair-diagnostic-adapter/v1',
    createBrowserRepairDiagnosticAdapter.toString(),
    classifyInspection.toString(),
    inspectArtifact.toString()
  ].join('\\n');
  const diagnosticAdapter = Object.freeze({
    id: 'cloudflare-browser-run-repair-diagnostics-v1',
    sha256: digest(adapterSource),
    enforcesDeadline: true
  });

  async function diagnose(input = {}) {
    const startedAt = Date.now();
    const identity = input.identity ?? {};
    const artifact = getArtifact();
    const validBinding = artifact && isDigest(artifact.artifactDigest) &&
      artifact.artifactDigest === identity.artifactDigest &&
      Number.isSafeInteger(artifact.workspaceRevision) &&
      artifact.workspaceRevision === identity.workspaceRevision &&
      typeof artifact.url === 'string' && artifact.url.startsWith('https://') &&
      isDigest(input.baseline?.digest) && isDigest(input.evaluator?.sha256);
    if (!validBinding) {
      return {
        adapterId: diagnosticAdapter.id, adapterSha256: diagnosticAdapter.sha256,
        operationId: input.operationId, baselineDigest: input.baseline?.digest ?? null,
        evaluatorSha256: input.evaluator?.sha256 ?? null, identity,
        outcome: 'inconclusive', deadlineEnforced: true, elapsedMs: Date.now() - startedAt,
        summary: 'No exact current Browser Run artifact matches the repair snapshot.',
        evidence: { reason: 'BROWSER_ARTIFACT_NOT_BOUND_TO_REPAIR_SNAPSHOT' }
      };
    }

    const controller = new AbortController();
    let timeoutId;
    let timedOut = false;
    const timeout = new Promise(resolve => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort('BROWSER_DIAGNOSTIC_DEADLINE_EXCEEDED');
        resolve(null);
      }, Math.min(input.budgetMs ?? budgetMs, budgetMs));
    });
    try {
      const observed = await Promise.race([
        Promise.resolve().then(() => inspectArtifact({
          artifact: Object.freeze({ ...artifact }),
          identity: Object.freeze({ ...identity }),
          operationId: input.operationId,
          signal: controller.signal,
          budgetMs: Math.min(input.budgetMs ?? budgetMs, budgetMs)
        })),
        timeout
      ]);
      const elapsedMs = Date.now() - startedAt;
      if (timedOut || controller.signal.aborted || !observed) {
        return {
          adapterId: diagnosticAdapter.id, adapterSha256: diagnosticAdapter.sha256,
          operationId: input.operationId, baselineDigest: input.baseline.digest,
          evaluatorSha256: input.evaluator.sha256, identity,
          outcome: 'inconclusive', deadlineEnforced: true, elapsedMs: Math.min(elapsedMs, budgetMs),
          summary: 'Browser Run diagnostic exceeded its bounded deadline.',
          evidence: { reason: 'BROWSER_DIAGNOSTIC_DEADLINE_EXCEEDED' }
        };
      }
      const classified = classifyInspection(observed, artifact, identity);
      return {
        adapterId: diagnosticAdapter.id, adapterSha256: diagnosticAdapter.sha256,
        operationId: input.operationId, baselineDigest: input.baseline.digest,
        evaluatorSha256: input.evaluator.sha256, identity,
        outcome: classified.outcome, deadlineEnforced: true, elapsedMs,
        summary: classified.reason,
        evidence: {
          operationId: input.operationId,
          outcome: classified.outcome,
          reason: classified.reason,
          artifactDigest: artifact.artifactDigest,
          workspaceRevision: artifact.workspaceRevision,
          url: diagnosticObservationUrl(artifact.url),
          urlDigest: artifactObservationUrlDigest(artifact.url),
          readyState: observed.readyState ?? 'unknown',
          errorCount: classified.errors?.length ?? 0,
          errors: classified.errors ?? [],
          screenshotCaptured: observed.screenshotCaptured === true
        }
      };
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      return {
        adapterId: diagnosticAdapter.id, adapterSha256: diagnosticAdapter.sha256,
        operationId: input.operationId, baselineDigest: input.baseline.digest,
        evaluatorSha256: input.evaluator.sha256, identity,
        outcome: 'inconclusive', deadlineEnforced: true, elapsedMs: Math.min(elapsedMs, budgetMs),
        summary: 'Browser Run diagnostic could not complete.',
        evidence: { reason: String(error?.code ?? error?.name ?? 'BROWSER_DIAGNOSTIC_FAILED').slice(0, 120) }
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return Object.freeze({ diagnosticAdapter, diagnose });
}
