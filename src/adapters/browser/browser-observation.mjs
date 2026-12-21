import { createHash } from 'node:crypto';
import { canonicalJson } from '../../core/journal.mjs';
import { sanitizeBrowserText, sanitizeBrowserUrl } from './web-agent-policy.mjs';
import { normalizeVisualSummary } from './browser-visual-attention.mjs';

export const BROWSER_OBSERVATION_SCHEMA = 'nyaninja/browser-observation/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const compact = (value, max) => sanitizeBrowserText(String(value ?? '').replace(/\s+/g, ' ').trim()).slice(0, max);

function compactDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== 'object') return null;
  const take = (list, maxItems, maxChars) => Array.isArray(list)
    ? list.slice(-maxItems).map(item => compact(
      typeof item === 'string' ? item : [item?.text ?? item?.message ?? item?.url ?? '', item?.where ?? [item?.filename, item?.lineno ?? item?.line].filter(value => value != null && value !== '').join(':')].filter(Boolean).join(' @ '),
      maxChars
    )).filter(Boolean)
    : [];
  return {
    consoleErrors: take(diagnostics.consoleErrors, 8, 200),
    pageErrors: take(diagnostics.pageErrors, 8, 200),
    failedRequests: take(diagnostics.failedRequests, 8, 200)
  };
}

function compactNodes(snapshot) {
  const nodes = [
    ...(Array.isArray(snapshot?.nodes) ? snapshot.nodes : []),
    ...(Array.isArray(snapshot?.frames) ? snapshot.frames.flatMap(frame => Array.isArray(frame?.nodes) ? frame.nodes : []) : [])
  ];
  return nodes.slice(0, 80).map(node => ({
    ref: typeof node?.ref === 'string' ? node.ref.slice(0, 32) : null,
    role: compact(node?.role || node?.tag || 'element', 32).toLowerCase(),
    name: compact(node?.name, 120),
    box: Array.isArray(node?.box) && node.box.length === 4 ? node.box.map(value => Math.round(Number(value) || 0)) : null,
    visible: node?.offscreen !== true && node?.visible !== false,
    enabled: node?.disabled !== true,
    covered: Boolean(node?.covered)
  })).filter(node => node.ref);
}

/**
 * One timestamped observation over the modalities that were actually captured.
 * Missing screenshot, pixels or console data stay labelled not_run; they are never inferred.
 */
export function assembleBrowserObservation({
  snapshot = null, screenshot = null, visual = null, worldState = null, observedAt = Date.now()
} = {}) {
  const url = sanitizeBrowserUrl(snapshot?.url);
  if (!url) return null;
  const pixels = normalizeVisualSummary(visual);
  const diagnostics = compactDiagnostics(snapshot?.diagnostics);
  const modalities = {
    screenshot: screenshot?.data ? 'observed' : 'not_run',
    dom_accessibility: Array.isArray(snapshot?.nodes) ? 'observed' : 'not_run',
    pixels: pixels ? 'observed' : 'not_run',
    console: diagnostics ? 'observed' : 'not_run',
    browser_state: snapshot?.readyState || snapshot?.url ? 'observed' : 'not_run'
  };
  const observation = {
    schema: BROWSER_OBSERVATION_SCHEMA,
    observedAt: Number.isSafeInteger(observedAt) && observedAt >= 0 ? observedAt : Date.now(),
    url,
    title: compact(snapshot?.title, 160),
    readyState: compact(snapshot?.readyState, 32) || null,
    viewport: snapshot?.viewport && Number.isSafeInteger(snapshot.viewport.width) ? {
      width: snapshot.viewport.width, height: snapshot.viewport.height, dpr: snapshot.viewport.dpr ?? 1
    } : null,
    modalities,
    screenshot: screenshot?.data ? {
      mediaType: screenshot.mediaType ?? 'image/jpeg',
      digest: createHash('sha256').update(String(screenshot.data)).digest('hex')
    } : null,
    visual: pixels ? {
      digest: pixels.digest, blackFrame: pixels.blackFrame,
      meanLuminance: pixels.meanLuminance, luminanceStdDev: pixels.luminanceStdDev,
      width: pixels.width, height: pixels.height, gridSize: pixels.gridSize, grid: pixels.grid
    } : null,
    diagnostics,
    elements: compactNodes(snapshot),
    worldDigest: typeof worldState?.digest === 'string' ? worldState.digest : null
  };
  // Timestamp is receipt metadata. Identical page evidence must keep the same digest.
  const { observedAt: _observedAt, ...identity } = observation;
  return { ...observation, digest: digest({ ...identity, visual: observation.visual ? { digest: observation.visual.digest, blackFrame: observation.visual.blackFrame } : null }) };
}

export function observationReceipt(observation) {
  if (!observation) return null;
  return {
    schema: observation.schema,
    digest: observation.digest,
    observedAt: observation.observedAt,
    url: observation.url,
    modalities: observation.modalities,
    screenshotDigest: observation.screenshot?.digest ?? null,
    visualDigest: observation.visual?.digest ?? null,
    blackFrame: observation.visual?.blackFrame === true,
    consoleErrors: observation.diagnostics?.consoleErrors?.length ?? 0,
    pageErrors: observation.diagnostics?.pageErrors?.length ?? 0,
    pageErrorDetails: Array.isArray(observation.diagnostics?.pageErrors)
      ? observation.diagnostics.pageErrors.slice(0, 6).map(item => compact(item, 240)).filter(Boolean)
      : [],
    elementCount: observation.elements?.length ?? 0
  };
}
