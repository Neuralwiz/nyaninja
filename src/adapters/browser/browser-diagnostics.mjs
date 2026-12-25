/**
 * Compact, cookie-free browser diagnostics and diffs for the coding loop.
 * Query strings are already redacted by the browser policy before this module sees them.
 */
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { sanitizeBrowserText, sanitizeBrowserUrl, sanitizeBrowserUrls } from './web-agent-policy.mjs';
import { BROWSER_DIAGNOSTICS_PATH } from '../../runner/workspace-artifact-bus.mjs';

export const BROWSER_DIAGNOSTICS_SCHEMA = 'nyaninja/browser-diagnostics-diff/v1';
const MAX_ITEMS = 12;
const MAX_TEXT = 240;

const clip = (value, max = MAX_TEXT) => sanitizeBrowserText(String(value ?? '')).slice(0, max);

function itemText(item) {
  if (typeof item === 'string') return clip(item);
  if (!item || typeof item !== 'object') return clip(item);
  return clip([item.text, item.message, item.url, item.status, item.where].filter(value => value != null && value !== '').join(' · '));
}

function fingerprint(kind, item) {
  return createHash('sha256').update(kind + ':' + itemText(item)).digest('hex').slice(0, 16);
}

function boundList(kind, items) {
  return (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS).map(item => ({
    id: fingerprint(kind, item),
    text: itemText(item),
    ...(item && typeof item === 'object' && item.url ? { url: sanitizeBrowserUrl(item.url) } : {}),
    ...(item && typeof item === 'object' && Number.isInteger(item.status) ? { status: item.status } : {})
  }));
}

function indexById(items) {
  return new Map((Array.isArray(items) ? items : []).map(item => [item.id, item]));
}

function diffLists(previous, current) {
  const before = indexById(previous);
  const after = indexById(current);
  const added = current.filter(item => !before.has(item.id));
  const resolved = previous.filter(item => !after.has(item.id));
  return {
    added: added.slice(0, MAX_ITEMS),
    resolved: resolved.slice(0, MAX_ITEMS),
    unchanged: current.filter(item => before.has(item.id)).length
  };
}

export function composeBrowserDiagnostics(output = {}, previous = null) {
  const current = {
    schema: BROWSER_DIAGNOSTICS_SCHEMA,
    url: sanitizeBrowserUrl(output?.url) ?? null,
    capturedAt: Number.isSafeInteger(output?.capturedAt) ? output.capturedAt : Date.now(),
    consoleErrors: boundList('console', output?.consoleErrors),
    pageErrors: boundList('page', output?.pageErrors),
    failedRequests: boundList('network', output?.failedRequests),
    pending: boundList('pending', output?.pending).slice(0, 6),
    dialogs: boundList('dialog', output?.dialogs).slice(0, 4)
  };
  const prior = previous && previous.schema === BROWSER_DIAGNOSTICS_SCHEMA ? previous : null;
  const diff = {
    consoleErrors: diffLists(prior?.consoleErrors ?? [], current.consoleErrors),
    pageErrors: diffLists(prior?.pageErrors ?? [], current.pageErrors),
    failedRequests: diffLists(prior?.failedRequests ?? [], current.failedRequests)
  };
  const summary = {
    schema: BROWSER_DIAGNOSTICS_SCHEMA,
    url: current.url,
    path: BROWSER_DIAGNOSTICS_PATH,
    consoleErrors: current.consoleErrors.length,
    pageErrors: current.pageErrors.length,
    failedRequests: current.failedRequests.length,
    newConsoleErrors: diff.consoleErrors.added.length,
    resolvedConsoleErrors: diff.consoleErrors.resolved.length,
    newPageErrors: diff.pageErrors.added.length,
    resolvedPageErrors: diff.pageErrors.resolved.length,
    newFailedRequests: diff.failedRequests.added.length,
    resolvedFailedRequests: diff.failedRequests.resolved.length,
    previousCapturedAt: prior?.capturedAt ?? null
  };
  return sanitizeBrowserUrls({ ...current, diff, summary });
}

export function compactDiagnosticsModelText(report) {
  const summary = report?.summary ?? {};
  const lines = [
    'browser_devtools ' + (report ? 'ok' : 'failed') + '.',
    'Structured diagnostics: ' + JSON.stringify(summary),
    'Artifact: ' + BROWSER_DIAGNOSTICS_PATH + ' (readable with terminal_exec / jq).'
  ];
  const news = [
    ...(report?.diff?.consoleErrors?.added ?? []).map(item => 'console: ' + item.text),
    ...(report?.diff?.pageErrors?.added ?? []).map(item => 'page: ' + item.text),
    ...(report?.diff?.failedRequests?.added ?? []).map(item => 'network: ' + item.text)
  ].slice(0, 8);
  if (news.length) lines.push('New failures:\n' + news.join('\n'));
  else if ((summary.consoleErrors ?? 0) + (summary.pageErrors ?? 0) + (summary.failedRequests ?? 0) === 0) {
    lines.push('No console, page or network failures observed.');
  }
  return lines.join('\n');
}

async function readPreviousDiagnostics(files) {
  if (!files || typeof files.read !== 'function') return null;
  try {
    const file = await files.read({ path: BROWSER_DIAGNOSTICS_PATH, maxBytes: 64_000 });
    if (!file?.contentBase64) return null;
    const parsed = JSON.parse(Buffer.from(file.contentBase64, 'base64').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function persistBrowserDiagnostics({ files, output, previous = undefined } = {}) {
  const prior = previous === undefined ? await readPreviousDiagnostics(files) : previous;
  const report = composeBrowserDiagnostics(output, prior);
  let saved = null;
  if (files && typeof files.write === 'function') {
    try {
      saved = await files.write({
        path: BROWSER_DIAGNOSTICS_PATH,
        contentBase64: Buffer.from(JSON.stringify(report), 'utf8').toString('base64')
      });
    } catch { saved = null; }
  }
  return { report, saved, modelText: compactDiagnosticsModelText(report) };
}

export function extractSavePreview({ kind, header = null, rows = null, links = null, items = null, body = '' } = {}) {
  if (kind === 'table' || kind === 'grid') {
    return {
      kind,
      header: Array.isArray(header) ? header.slice(0, 12) : null,
      rowCount: Array.isArray(rows) ? rows.length : 0,
      previewRows: Array.isArray(rows) ? rows.slice(0, 3) : []
    };
  }
  if (kind === 'links') {
    return { kind, count: Array.isArray(links) ? links.length : 0, preview: (links ?? []).slice(0, 5).map(link => ({ text: clip(link?.text, 80), href: sanitizeBrowserUrl(link?.href) })) };
  }
  if (kind === 'list') {
    return { kind, count: Array.isArray(items) ? items.length : 0, preview: (items ?? []).slice(0, 5).map(item => clip(item, 80)) };
  }
  return { kind: kind ?? null, preview: clip(body, 240) };
}
