/**
 * Live verification against http://preview.internal/ when a terminal_job dev
 * server is reachable. Static artifact CSP (connect-src/form-action none) is
 * left unchanged; this path inspects the running server instead.
 */
import { BROWSER_DIAGNOSTICS_PATH } from './workspace-artifact-bus.mjs';
import { persistBrowserDiagnostics } from '../adapters/browser/browser-diagnostics.mjs';
import { buildActProgram, buildDevtoolsProgram } from '../adapters/browser/page-agent.mjs';

export const PREVIEW_LIVE_URL = 'http://preview.internal/';

function evidenceOf(raw) {
  return (raw?.status === 'completed' && raw.result && typeof raw.result === 'object') ? raw.result : null;
}

export async function findReachablePreview(executionAgent, missionFence = null) {
  if (!executionAgent || typeof executionAgent.manageJob !== 'function') {
    return { reachable: false, reason: 'PREVIEW_RUNTIME_UNAVAILABLE' };
  }
  try {
    const listed = await executionAgent.manageJob({ op: 'list' }, null, [], missionFence);
    const running = (Array.isArray(listed?.jobs) ? listed.jobs : []).find(job =>
      job?.state === 'running' && Number.isInteger(job.port));
    if (!running?.id) return { reachable: false, reason: 'PREVIEW_JOB_NOT_RUNNING' };
    const status = await executionAgent.manageJob({ op: 'status', id: running.id }, null, [], missionFence);
    if (status?.preview?.reachable === true) {
      return { reachable: true, jobId: running.id, port: running.port, preview: status.preview };
    }
    return { reachable: false, reason: status?.preview?.loopbackOnly ? 'PREVIEW_LOOPBACK_ONLY' : 'PREVIEW_NOT_REACHABLE', preview: status?.preview ?? null };
  } catch (error) {
    return { reachable: false, reason: String(error?.message ?? 'PREVIEW_PROBE_FAILED').slice(0, 80) };
  }
}

export { persistBrowserDiagnostics };

export async function verifyLivePreviewRuntime({
  executionAgent, executeBrowser, files = null, missionFence = null
} = {}) {
  const preview = await findReachablePreview(executionAgent, missionFence);
  if (preview.reachable !== true) {
    return { schema: 'nyaninja/preview-live-verification/v1', status: 'not_run', reason: preview.reason ?? 'PREVIEW_NOT_REACHABLE', preview };
  }
  if (typeof executeBrowser !== 'function') {
    return { schema: 'nyaninja/preview-live-verification/v1', status: 'not_run', reason: 'BROWSER_EXECUTION_UNAVAILABLE', preview };
  }
  try {
    const opened = evidenceOf(await executeBrowser(buildActProgram({ type: 'navigate', url: PREVIEW_LIVE_URL })));
    if (!opened?.nyaninja || opened.nyaninja.error) {
      return {
        schema: 'nyaninja/preview-live-verification/v1',
        status: 'failed',
        reason: opened?.nyaninja?.error ?? 'PREVIEW_NAVIGATION_FAILED',
        preview
      };
    }
    const raw = evidenceOf(await executeBrowser(buildDevtoolsProgram()));
    const payload = raw?.nyaninja;
    if (!payload || payload.error) {
      return {
        schema: 'nyaninja/preview-live-verification/v1',
        status: 'failed',
        reason: payload?.error ?? 'PREVIEW_DEVTOOLS_FAILED',
        preview
      };
    }
    const persisted = await persistBrowserDiagnostics({ files, output: payload });
    const failed = (persisted.report.summary.consoleErrors ?? 0) + (persisted.report.summary.pageErrors ?? 0) + (persisted.report.summary.failedRequests ?? 0);
    return {
      schema: 'nyaninja/preview-live-verification/v1',
      status: failed === 0 ? 'passed' : 'failed',
      reason: failed === 0 ? null : 'PREVIEW_RUNTIME_ERRORS',
      url: PREVIEW_LIVE_URL,
      preview,
      diagnostics: persisted.report.summary,
      artifact: persisted.saved ? { path: persisted.saved.path, size: persisted.saved.size, sha256: persisted.saved.sha256 } : { path: BROWSER_DIAGNOSTICS_PATH },
      modelText: persisted.modelText
    };
  } catch (error) {
    return {
      schema: 'nyaninja/preview-live-verification/v1',
      status: 'inconclusive',
      reason: String(error?.message ?? 'PREVIEW_LIVE_VERIFICATION_FAILED').slice(0, 80),
      preview
    };
  }
}
