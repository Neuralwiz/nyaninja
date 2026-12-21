const HASH = /^[a-f0-9]{64}$/;
const SOURCE = /^(?:public\/)?[A-Za-z0-9._/-]+\.(?:html|mjs|cjs|js|css)$/;
const BROWSER_TOOLS = new Set(['browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_snapshot']);
const RECOVERY = new Set([
  'BROWSER_STAGNATION_LIMIT', 'TARGET_COVERED', 'BROWSER_REF_NOT_IN_CURRENT_OBSERVATION',
  'BROWSER_OBSERVATION_SUPERSEDED', 'STALE_REF'
]);

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function faultText(raw) {
  if (typeof raw === 'string') return clip(raw, 300);
  if (!raw || typeof raw !== 'object') return '';
  const text = clip(raw.text ?? raw.message ?? '', 220);
  const where = clip(raw.where ?? [raw.filename, raw.lineno ?? raw.line].filter(value => value != null && value !== '').join(':'), 120);
  return clip([text, where].filter(Boolean).join(' @ '), 300);
}

function sourcePath(value) {
  const raw = clip(value, 240).replace(/\\/g, '/');
  if (!raw || raw.includes('..')) return null;
  let path = raw;
  try {
    if (/^https?:\/\//i.test(raw)) path = new URL(raw).pathname;
  } catch {
    return null;
  }
  path = path.replace(/^\/+/, '').replace(/^workspace\//, '');
  const file = path.split('/').filter(Boolean).pop() ?? '';
  if (!SOURCE.test(file) && !SOURCE.test(path)) return null;
  const located = SOURCE.test(path) ? path : file;
  return located.replace(/^public\//, '');
}

function parseFault(raw) {
  const message = faultText(raw);
  if (!message) return null;
  const patterns = [
    /(?:https?:\/\/[^\s)]+\/)?((?:public\/)?[A-Za-z0-9._/-]+\.(?:html|mjs|cjs|js|css)):(\d{1,6})(?::\d{1,6})?/,
    /@\s*((?:https?:\/\/[^\s]+\/)?(?:public\/)?[A-Za-z0-9._/-]+\.(?:html|mjs|cjs|js|css))\s*@\s*(\d{1,6})/
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(message);
    const file = match ? sourcePath(match[1]) : null;
    const line = file ? Number(match[2]) : null;
    if (file) return { message, file, line: Number.isSafeInteger(line) && line > 0 ? line : null };
  }
  return { message, file: null, line: null };
}

function workspaceIndex(files) {
  const index = new Map();
  const names = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    if (typeof file?.path !== 'string' || file.path.includes('..')) continue;
    const key = file.path.replace(/^public\//, '');
    if (!index.has(key)) index.set(key, file);
    const name = key.split('/').pop();
    names.set(name, names.has(name) ? null : file);
  }
  return { index, names };
}

function bindFault(fault, files) {
  if (!fault.file) return { ...fault, binding: 'unbound', source: null };
  const file = files.index.get(fault.file)
    ?? [...files.index.values()].find(row => row.path.endsWith('/' + fault.file))
    ?? files.names.get(fault.file.split('/').pop())
    ?? null;
  if (!file || typeof file.content !== 'string') return { ...fault, binding: 'source_missing', source: null };
  const lines = file.content.split(/\r?\n/);
  const line = fault.line && fault.line <= lines.length ? fault.line : null;
  return {
    ...fault,
    binding: line ? 'source_bound' : 'source_present',
    source: {
      path: file.path,
      line,
      excerpt: line ? clip(lines[line - 1], 120) : null,
      sha256: HASH.test(file.sha256 ?? '') ? file.sha256 : null
    }
  };
}

function lessonHint(lessons, fault) {
  const rows = Array.isArray(lessons) ? lessons : [];
  const hit = rows.find(lesson => lesson?.status === 'admitted' && typeof lesson.summary === 'string' &&
    fault.file && lesson.summary.includes(fault.file));
  if (!hit) return null;
  return { summary: clip(hit.summary, 160), authority: 'historical_hint_requires_reverification' };
}

function trackingOf(diff) {
  if (!diff || typeof diff !== 'object') return null;
  const refs = key => (Array.isArray(diff[key]) ? diff[key] : []).filter(ref => typeof ref === 'string').slice(0, 6);
  return {
    navigated: diff.navigated === true,
    added: refs('added'),
    removed: refs('removed'),
    changed: refs('changed')
  };
}

function recoveryOf(browser) {
  if (!browser || typeof browser !== 'object') return null;
  if (browser.reason === 'BROWSER_STAGNATION_LIMIT') return 'recover_with_fresh_snapshot';
  if (browser.reason === 'BROWSER_OBSERVATION_SUPERSEDED' || browser.status === 'stale_ref') return 'recover_with_fresh_snapshot';
  if (browser.reason === 'TARGET_COVERED' || browser.status === 'blocked') return 'choose_different_target';
  if (browser.status === 'no_effect' || browser.status === 'unexpected') return 'choose_different_target';
  if (RECOVERY.has(browser.reason)) return 'recover_with_fresh_snapshot';
  return null;
}

/**
 * Join a visual or runtime fault to current source, tracked page change and a
 * recovery step. The packet is an observation. It does not authorize a write,
 * certify a fix or replace a fresh playtest.
 */
export function buildObservationChain({
  revision, artifactDigest = null, faults = [], workspaceFiles = [], lessons = [],
  browser = null, visual = null
} = {}) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('OBSERVATION_CHAIN_REVISION_INVALID');
  const files = workspaceIndex(workspaceFiles);
  const bound = (Array.isArray(faults) ? faults : []).slice(0, 6).map(parseFault).filter(Boolean)
    .map(fault => ({ ...bindFault(fault, files), lesson: null }));
  for (const fault of bound) fault.lesson = lessonHint(lessons, fault);
  const sourceBound = bound.filter(fault => fault.binding === 'source_bound');
  const recovery = recoveryOf(browser);
  const failedImages = (Array.isArray(visual?.failedImages) ? visual.failedImages : [])
    .map(item => clip(item, 160)).filter(Boolean).slice(0, 4);
  const blackFrame = visual?.blackFrame === true;
  const predictionMismatch = browser?.prediction?.status === 'mismatch';
  const tracking = trackingOf(browser?.diff ?? browser?.worldState?.diff);
  const next = recovery && recovery !== 'recover_with_fresh_snapshot'
    ? recovery
    : sourceBound.length ? 'inspect_bound_source'
      : failedImages.length || blackFrame ? 'review_visual_fault'
        : recovery
          ?? (bound.length || predictionMismatch ? 'reobserve_fault'
            : tracking && (tracking.added.length || tracking.removed.length || tracking.changed.length || tracking.navigated)
              ? 'continue_from_tracked_page'
              : 'none');
  const parallelReads = [];
  for (const fault of sourceBound.slice(0, 3)) {
    parallelReads.push({ tool: 'workspace_read_file', path: fault.source.path, line: fault.source.line });
  }
  if (bound.length || failedImages.length || blackFrame || predictionMismatch) parallelReads.push({ tool: 'browser_devtools' });
  if (recovery || bound.length || failedImages.length || blackFrame || predictionMismatch) parallelReads.push({ tool: 'browser_snapshot' });
  return {
    schema: 'nyaninja/observation-chain/v1',
    revision,
    artifactDigest: HASH.test(artifactDigest ?? '') ? artifactDigest : null,
    authority: 'observation_only',
    next,
    faults: bound,
    tracking,
    visual: {
      screenshotCaptured: visual?.screenshotCaptured === true,
      failedImages,
      blackFrame,
      review: visual?.screenshotCaptured === true || blackFrame ? 'model_review_required' : 'not_run'
    },
    prediction: predictionMismatch ? {
      status: 'mismatch',
      reason: clip(browser.prediction.reason, 80) || null,
      investigate: Array.isArray(browser.prediction.investigate) ? browser.prediction.investigate.slice(0, 4) : []
    } : null,
    parallelReads: parallelReads.slice(0, 4),
    modelCallRequired: false
  };
}

export function compactObservation(chain) {
  if (!chain || chain.schema !== 'nyaninja/observation-chain/v1') return null;
  if (chain.next === 'none' && !(chain.faults ?? []).length && !(chain.visual?.failedImages ?? []).length &&
      chain.visual?.blackFrame !== true && chain.prediction?.status !== 'mismatch') return null;
  return {
    schema: chain.schema,
    revision: chain.revision,
    artifactDigest: chain.artifactDigest,
    authority: 'observation_only',
    next: chain.next,
    faults: (chain.faults ?? []).slice(0, 3).map(fault => ({
      message: clip(fault.message, 160),
      binding: fault.binding,
      file: fault.source?.path ?? fault.file,
      line: fault.source?.line ?? fault.line,
      excerpt: fault.source?.excerpt ?? null,
      sha256: fault.source?.sha256 ?? null,
      lesson: fault.lesson
    })),
    tracking: chain.tracking,
    visual: chain.visual,
    prediction: chain.prediction ?? null,
    parallelReads: (chain.parallelReads ?? []).slice(0, 4),
    modelCallRequired: false
  };
}

function receiptFaults(output) {
  const details = Array.isArray(output?.pageErrorDetails) ? output.pageErrorDetails : [];
  const errors = Array.isArray(output?.pageErrors) ? output.pageErrors : [];
  const observed = Array.isArray(output?.observation?.pageErrorDetails) ? output.observation.pageErrorDetails : [];
  return [...details, ...errors, ...observed];
}

function receiptVisual(output) {
  return {
    screenshotCaptured: output?.screenshot?.delivered === true || output?.observation?.screenshotDigest != null,
    failedImages: Array.isArray(output?.failedImages) ? output.failedImages : [],
    blackFrame: output?.observation?.blackFrame === true || output?.attention?.reason === 'VISUAL_BLACK_SCREEN'
  };
}

function terminalFaults(row) {
  const output = row?.output ?? {};
  const failed = row?.name === 'terminal_exec' && (output.success === false || (Number.isSafeInteger(output.exitCode) && output.exitCode !== 0));
  const stage = row?.name === 'project_build' && Array.isArray(output.stages)
    ? output.stages.find(item => item?.status === 'failed') : null;
  if (!failed && !stage) return [];
  const text = clip([stage?.stderr, stage?.stdout, output.stderr, output.stdout].filter(Boolean).join('\n'), 1200);
  return text ? text.split('\n').map(line => line.trim()).filter(line => /(?:\.(?:html|mjs|cjs|js|css):\d+)/.test(line)).slice(0, 6) : [];
}

function mutatedAfter(rows, index) {
  return rows.slice(index + 1).some(row => row?.kind === 'tool' && row.status !== 'duplicate' &&
    ['workspace_write_file', 'workspace_apply_edits', 'workspace_append_file', 'workspace_restore_file', 'workspace_delete_file'].includes(row.name));
}

/** Latest observation that still belongs to this workspace revision. */
export function observationFromReceipts(rows, revision, { workspaceFiles = [], lessons = [] } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  for (let index = list.length - 1; index >= 0; index--) {
    const row = list[index];
    if (row?.kind !== 'tool' || row.status === 'duplicate') continue;
    if (mutatedAfter(list, index)) return null;
    const output = row.output ?? {};
    if (BROWSER_TOOLS.has(row.name)) {
      const faults = receiptFaults(output);
      const visual = receiptVisual(output);
      const browser = {
        status: output.status ?? row.status ?? null,
        reason: output.reason ?? null,
        diff: output.worldState?.diff ?? null,
        prediction: output.prediction ?? null
      };
      const recovery = recoveryOf(browser);
      if (!faults.length && !recovery && visual.blackFrame !== true && output.prediction?.status !== 'mismatch') return null;
      return compactObservation(buildObservationChain({ revision, faults, workspaceFiles, lessons, browser, visual }));
    }
    if (row.name === 'project_build') {
      if (output.workspaceRevision !== revision) return null;
      if (output.observationChain) return compactObservation(output.observationChain);
      const faults = terminalFaults(row);
      return faults.length ? compactObservation(buildObservationChain({ revision, faults, workspaceFiles, lessons })) : null;
    }
    if (row.name === 'terminal_exec') {
      const faults = terminalFaults(row);
      if (faults.length) {
        if (Number.isSafeInteger(output.workspaceRevision) && output.workspaceRevision !== revision) return null;
        return compactObservation(buildObservationChain({ revision, faults, workspaceFiles, lessons }));
      }
      if (output.workspaceSync?.saved?.length || output.workspaceSync?.deleted?.length) return null;
    }
  }
  return null;
}

/** Project browser receipts into the same chain without treating a tool result as proof. */
export function browserObservationFeedback(rows, revision, workspaceFiles = []) {
  return observationFromReceipts(rows, revision, { workspaceFiles });
}
