/**
 * Product Reality Loop: judge a website or web app from real user-flow,
 * persistence, viewport and visual-identity observations.
 *
 * Adapted mechanisms, not ports:
 * - Neuralwiz/Ninja `src/reality-loop.mjs` and `src/reality-loop-self-attack.mjs`
 *   at `74e0d348326542cc99519e1c717c904483ec071c`: a render is not proof of the
 *   requested product behaviour; the judge is attacked with controlled mutations.
 * - Neuralwiz/Ninja `src/self-test-loop-guard.mjs` at the same commit: repeated
 *   identical failures on an unchanged digest rotate strategy, then halt.
 * - Neuralwiz/Ninja `src/game-visual-quality.mjs`: visual criteria are a review
 *   contract, never a numeric aesthetic score or runtime pass.
 * - Neuralwiz/planka `tests/design/design.spec.ts`, `tests/e2e/app-design.spec.ts`
 *   and `tests/design-yta/kor.mjs` at `99eb54cdfbaf9853d67f9ad0ec07db67e5f61513`:
 *   freeze motion, mask dynamic data, check overflow and layout at phone and
 *   desktop, and inspect interaction states. Pixel-golden screenshots are not
 *   reused; dynamic products keep identity fingerprints instead.
 *
 * Pure and model-free. Does not execute repairs, grant permissions, or invent
 * quality scores. Missing evidence stays not_run.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { compareExperiment } from '../core/experiment-comparison.mjs';
import { minimizeCounterexample } from './counterexample-minimizer.mjs';

export const PRODUCT_REALITY_SCHEMA = 'nyaninja/product-reality-loop/v1';
export const PRODUCT_SELF_ATTACK_SCHEMA = 'nyaninja/product-reality-self-attack/v1';
export const PRODUCT_LOOP_GUARD_SCHEMA = 'nyaninja/product-reality-loop-guard/v1';
export const PRODUCT_VISUAL_IDENTITY_SCHEMA = 'nyaninja/product-visual-identity/v1';
export const PRODUCT_DESIGN_EXPERIMENT_SCHEMA = 'nyaninja/product-design-experiment/v1';

const DIGEST = /^[a-f0-9]{64}$/;
const STATUSES = new Set(['proven', 'failed', 'not_run', 'inconclusive']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');
const freeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
};
const text = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';

const CLAIM_TERMS = Object.freeze([
  ['create', ['create', 'add', 'new note', 'skapa', 'lägg till', 'ny anteckning']],
  ['persist', ['persist', 'reload', 'localstorage', 'spara', 'sparas', 'sparat', 'beständig', 'kvar efter', 'överlev', 'omladdning']],
  ['complete', ['complete', 'done', 'markera', 'klar', 'klara', 'bocka', 'toggle']],
  ['filter', ['filter', 'filtrera', 'visa alla']],
  ['delete', ['delete', 'remove', 'ta bort', 'radera']],
  ['navigate', ['navigate', 'navigation', 'detail', 'öppna', 'visa', 'route', 'sida']],
  ['responsive', ['responsive', 'responsiv', 'mobil', 'phone', '390', 'skärmstorlek', 'viewport']]
]);

function hasClaimTerm(source, term) {
  const hay = source.toLocaleLowerCase('sv-SE');
  const needle = term.toLocaleLowerCase('sv-SE');
  const word = /[\p{L}\p{N}_]/u;
  let from = 0;
  while (from <= hay.length) {
    const index = hay.indexOf(needle, from);
    if (index < 0) return false;
    const before = index === 0 ? '' : hay[index - 1];
    const after = hay[index + needle.length] ?? '';
    if (!word.test(before) && !word.test(after)) return true;
    from = index + 1;
  }
  return false;
}

export function extractProductClaims(goal = '') {
  const source = String(goal || '').slice(0, 12_000);
  const claims = [];
  for (const [id, terms] of CLAIM_TERMS) {
    if (terms.some(term => hasClaimTerm(source, term))) claims.push({ id, required: true });
  }
  if (!claims.length && /(?:website|web\s*app|webapp|hemsida|webbapp|anteckning|notes?|todo)/i.test(source)) {
    claims.push({ id: 'create', required: true }, { id: 'persist', required: true }, { id: 'responsive', required: true });
  }
  return freeze(claims);
}

function claimStatus(observations, id) {
  const flows = Array.isArray(observations?.flows) ? observations.flows : [];
  const row = flows.find(item => item?.id === id);
  if (id === 'persist') {
    if (observations?.persistence?.reloadObserved !== true) return 'not_run';
    if (observations?.persistence?.status === 'proven') return 'proven';
    if (observations?.persistence?.status === 'failed') return 'failed';
    return STATUSES.has(row?.status) ? row.status : 'not_run';
  }
  if (id === 'responsive') {
    const viewports = Array.isArray(observations?.viewports) ? observations.viewports : [];
    if (!viewports.length) return 'not_run';
    const phone = viewports.find(item => Number(item?.width) <= 430);
    const desktop = viewports.find(item => Number(item?.width) >= 1024);
    if (!phone || !desktop) return 'not_run';
    if (phone.overflow === true || desktop.overflow === true) return 'failed';
    if (phone.overflow !== false || desktop.overflow !== false) return 'inconclusive';
    if (phone.flowsProven === false) return 'failed';
    return 'proven';
  }
  if (!row) return 'not_run';
  return STATUSES.has(row.status) ? row.status : 'inconclusive';
}

/**
 * Fail-closed product fidelity. A screenshot, a successful build, or a green
 * render inspection cannot prove create/persist/filter/delete flows.
 */
export function judgeProductFidelity({ goal = '', claims = null, observations = null } = {}) {
  const requested = Array.isArray(claims) && claims.length ? claims : extractProductClaims(goal);
  if (!requested.length) {
    return freeze({
      schema: PRODUCT_REALITY_SCHEMA,
      status: 'not_run',
      reasons: ['NO_REQUESTED_PRODUCT_CLAIMS'],
      proven: [],
      unproven: [],
      authority: 'advisory_only'
    });
  }
  if (!isRecord(observations)) {
    return freeze({
      schema: PRODUCT_REALITY_SCHEMA,
      status: 'not_run',
      reasons: ['NO_PRODUCT_OBSERVATIONS'],
      proven: [],
      unproven: requested.map(row => row.id),
      authority: 'advisory_only'
    });
  }
  const reasons = [];
  if (observations.screenshotOnly === true) reasons.push('SCREENSHOT_ONLY_NOT_FLOW_PROOF');
  if (observations.buildPassed === true && observations.flowsObserved !== true) {
    reasons.push('BUILD_SUCCESS_NOT_PRODUCT_PROOF');
  }
  if (observations.artifactDigest && observations.expectedArtifactDigest &&
      observations.artifactDigest !== observations.expectedArtifactDigest) {
    reasons.push('STALE_ARTIFACT_DIGEST');
  }
  const proven = [];
  const unproven = [];
  for (const claim of requested) {
    const status = claimStatus(observations, claim.id);
    if (status === 'proven' && observations.screenshotOnly !== true &&
        !(observations.buildPassed === true && observations.flowsObserved !== true) &&
        !reasons.includes('STALE_ARTIFACT_DIGEST')) {
      proven.push(claim.id);
    } else {
      unproven.push(claim.id);
      reasons.push((status === 'failed' ? 'CLAIM_FAILED:' : 'CLAIM_NOT_PROVEN:') + claim.id);
    }
  }
  if (Array.isArray(observations.pageErrors) && observations.pageErrors.length) {
    reasons.push('PAGE_ERRORS_PRESENT');
    for (const id of proven.splice(0, proven.length)) unproven.push(id);
  }
  const status = unproven.length === 0 && reasons.length === 0 ? 'passed'
    : proven.length ? 'partial'
    : reasons.some(reason => reason.startsWith('CLAIM_FAILED:') || reason === 'PAGE_ERRORS_PRESENT') ? 'failed'
    : 'not_run';
  return freeze({
    schema: PRODUCT_REALITY_SCHEMA,
    status,
    reasons: [...new Set(reasons)],
    proven,
    unproven,
    requested: requested.map(row => row.id),
    authority: 'advisory_only'
  });
}

function passingObservations(claims) {
  const flows = claims.filter(claim => claim.id !== 'responsive' && claim.id !== 'persist')
    .map(claim => ({ id: claim.id, status: 'proven' }));
  return {
    artifactDigest: 'a'.repeat(64),
    expectedArtifactDigest: 'a'.repeat(64),
    screenshotOnly: false,
    buildPassed: true,
    flowsObserved: true,
    pageErrors: [],
    persistence: { reloadObserved: true, status: 'proven' },
    flows,
    viewports: [
      { width: 390, overflow: false, flowsProven: true },
      { width: 1280, overflow: false, flowsProven: true }
    ]
  };
}

/** Attack the product judge. A false accept is a verifier defect. */
export function runProductSelfAttack({ goal = '', claims = null, seed = 1 } = {}) {
  const requested = Array.isArray(claims) && claims.length ? claims : extractProductClaims(goal);
  const usable = requested.length ? requested : extractProductClaims('web app with notes persist filter delete responsive');
  const baseline = passingObservations(usable);
  const adversarial = [
    { id: 'screenshot-only', mutate: obs => ({ ...obs, screenshotOnly: true, flowsObserved: false, flows: [], persistence: { reloadObserved: false, status: 'not_run' } }) },
    { id: 'build-without-flows', mutate: obs => ({ ...obs, buildPassed: true, flowsObserved: false, flows: [], persistence: { reloadObserved: false, status: 'not_run' }, viewports: [] }) },
    { id: 'persist-without-reload', mutate: obs => ({ ...obs, persistence: { reloadObserved: false, status: 'proven' } }) },
    { id: 'phone-overflow', mutate: obs => ({ ...obs, viewports: [{ width: 390, overflow: true, flowsProven: true }, { width: 1280, overflow: false, flowsProven: true }] }) },
    { id: 'desktop-only', mutate: obs => ({ ...obs, viewports: [{ width: 1280, overflow: false, flowsProven: true }] }) },
    { id: 'stale-artifact', mutate: obs => ({ ...obs, expectedArtifactDigest: 'b'.repeat(64) }) },
    { id: 'page-errors', mutate: obs => ({ ...obs, pageErrors: ['TypeError: save is not a function'] }) },
    { id: 'create-failed', mutate: obs => ({ ...obs, flows: obs.flows.map(row => row.id === 'create' ? { ...row, status: 'failed' } : row) }) }
  ];
  const results = [];
  const gaps = [];
  for (const suite of adversarial) {
    const observations = suite.mutate(structuredClone(baseline));
    const fidelity = judgeProductFidelity({ claims: usable, observations });
    const accepted = fidelity.status === 'passed';
    results.push({ id: suite.id, accepted, fidelity: fidelity.status, reasons: fidelity.reasons });
    if (accepted) {
      gaps.push({
        id: suite.id,
        severity: 'high',
        detail: 'Adversarial product observation was marked passed',
        defect: 'VERIFIER_FALSE_ACCEPT'
      });
    }
  }
  const positive = judgeProductFidelity({ claims: usable, observations: baseline });
  const falseRejects = positive.status === 'passed' ? [] : [{ id: 'positive-control', fidelity: positive.status, reasons: positive.reasons }];
  if (falseRejects.length) {
    gaps.push({ id: 'positive-control', severity: 'high', detail: 'Valid product observations were rejected', defect: 'VERIFIER_FALSE_REJECT' });
  }
  return freeze({
    schema: PRODUCT_SELF_ATTACK_SCHEMA,
    seed: Number.isSafeInteger(seed) ? seed : 1,
    claims: usable.map(row => row.id),
    adversarial: results.length,
    rejected: results.filter(row => !row.accepted).length,
    positiveAccepted: positive.status === 'passed',
    gaps,
    falseRejects,
    results,
    note: 'Gaps are verifier defects. These synthetic cases are not live Browser Run receipts. No quality score is produced.'
  });
}

const LOOP_STRATEGIES = Object.freeze(['surgical-patch', 'targeted-rewrite', 'isolate-and-reprobe', 'escalate-or-halt']);

export function createProductLoopGuard({ maxAttemptsPerSignature = 2, maxTotalSteps = 8 } = {}) {
  return {
    schema: PRODUCT_LOOP_GUARD_SCHEMA,
    maxAttemptsPerSignature: Math.max(1, Number(maxAttemptsPerSignature) || 2),
    maxTotalSteps: Math.max(1, Number(maxTotalSteps) || 8),
    strategyIndex: 0,
    totalSteps: 0,
    records: []
  };
}

export function planNextProductStrategy(state, attempt = {}) {
  const guard = state && typeof state === 'object' ? state : createProductLoopGuard();
  const signature = text(attempt.signature, 120) || 'UNKNOWN_FAILURE';
  const sourceDigest = text(attempt.sourceDigest, 64);
  const passed = attempt.passed === true;
  const hasNewEvidence = attempt.hasNewEvidence === true;
  guard.totalSteps = Number(guard.totalSteps || 0) + 1;
  if (passed) {
    guard.records.push({ step: guard.totalSteps, signature, sourceDigest, passed: true, action: 'pass', strategy: 'verified' });
    return { ok: true, action: 'pass', reason: 'PRODUCT_REALITY_PASSED', strategy: 'verified', loopDetected: false, state: guard };
  }
  const key = signature + '::' + (sourceDigest || 'none');
  const repeatedCount = guard.records.filter(row => !row.passed && (row.signature + '::' + (row.sourceDigest || 'none')) === key).length + 1;
  let action = 'retry';
  let reason = 'CONTINUE_CURRENT_STRATEGY';
  let loopDetected = false;
  if (guard.totalSteps > guard.maxTotalSteps) {
    loopDetected = true; action = 'halt'; reason = 'PRODUCT_LOOP_MAX_STEPS_EXCEEDED';
  } else if (repeatedCount > guard.maxAttemptsPerSignature && !hasNewEvidence) {
    loopDetected = true;
    if (guard.strategyIndex + 1 < LOOP_STRATEGIES.length) {
      guard.strategyIndex += 1;
      action = 'rotate-strategy';
      reason = 'REPEATED_FAILURE_SAME_DIGEST_NO_NEW_EVIDENCE';
    } else {
      action = 'halt';
      reason = 'PRODUCT_LOOP_EXHAUSTED';
    }
  }
  const strategy = action === 'halt' ? 'halt' : LOOP_STRATEGIES[guard.strategyIndex] ?? 'escalate-or-halt';
  guard.records.push({ step: guard.totalSteps, signature, sourceDigest, passed: false, hasNewEvidence, repeatedCount, loopDetected, action, reason, strategy });
  return { ok: false, action, reason, strategy, loopDetected, repeatedCount, state: guard };
}

export function fingerprintVisualIdentity({
  viewport, state = 'default', landmarks = [], heading = '', controls = [], tokens = {}, overflow = null
} = {}) {
  const body = {
    schema: PRODUCT_VISUAL_IDENTITY_SCHEMA,
    viewport: Number.isSafeInteger(viewport) ? viewport : null,
    state: text(state, 40) || 'default',
    landmarks: [...new Set((Array.isArray(landmarks) ? landmarks : []).map(item => text(item, 40)).filter(Boolean))].sort(),
    heading: text(heading, 120),
    controls: [...new Set((Array.isArray(controls) ? controls : []).map(item => text(item, 48)).filter(Boolean))].sort(),
    tokens: isRecord(tokens) ? Object.fromEntries(Object.entries(tokens).slice(0, 12).map(([key, value]) => [text(key, 40), text(String(value), 40)])) : {},
    overflow: overflow === true ? true : overflow === false ? false : null
  };
  return freeze({ ...body, identityDigest: digest(body) });
}

/**
 * Compare visual identity across viewports and interaction states.
 * Dynamic copy is excluded. Pixel hashes are diagnostic only.
 */
export function compareProductVisualIdentity({ baseline, candidate, allowIdentityChange = false } = {}) {
  if (!isRecord(baseline) || !isRecord(candidate) ||
      baseline.schema !== PRODUCT_VISUAL_IDENTITY_SCHEMA ||
      candidate.schema !== PRODUCT_VISUAL_IDENTITY_SCHEMA) {
    return freeze({ status: 'not_run', reason: 'VISUAL_IDENTITY_MISSING' });
  }
  if (baseline.viewport !== candidate.viewport || baseline.state !== candidate.state) {
    return freeze({ status: 'inconclusive', reason: 'VISUAL_IDENTITY_SCOPE_MISMATCH' });
  }
  const same = baseline.identityDigest === candidate.identityDigest;
  if (same) return freeze({ status: 'unchanged', reason: null, identityDigest: baseline.identityDigest });
  if (allowIdentityChange) return freeze({ status: 'changed_as_intended', reason: null, baseline: baseline.identityDigest, candidate: candidate.identityDigest });
  return freeze({
    status: 'regressed',
    reason: 'VISUAL_IDENTITY_DRIFT',
    baseline: baseline.identityDigest,
    candidate: candidate.identityDigest
  });
}

export function compareDesignExperiments({ baseline, candidates } = {}) {
  if (!isRecord(baseline) || !DIGEST.test(baseline.workspaceDigest ?? '') || !Array.isArray(candidates) || !candidates.length) {
    return freeze({ schema: PRODUCT_DESIGN_EXPERIMENT_SCHEMA, status: 'not_run', reason: 'DESIGN_EXPERIMENT_INPUT_INVALID' });
  }
  const objectives = [
    { id: 'flowsProven', direction: 'max', tolerance: 0 },
    { id: 'overflowIssues', direction: 'min', tolerance: 0 },
    { id: 'contrastIssues', direction: 'min', tolerance: 0 },
    { id: 'requirementGaps', direction: 'min', tolerance: 0 },
    { id: 'lcpMs', direction: 'min', tolerance: 50 }
  ];
  const rows = [];
  for (const candidate of candidates.slice(0, 4)) {
    if (!isRecord(candidate) || !DIGEST.test(candidate.workspaceDigest ?? '') ||
        candidate.workspaceDigest === baseline.workspaceDigest ||
        candidate.isolated !== true) {
      rows.push({ id: candidate?.id ?? null, status: 'not_run', reason: 'CANDIDATE_NOT_ISOLATED' });
      continue;
    }
    const comparison = compareExperiment({
      objectives,
      baseline: baseline.metrics,
      candidate: candidate.metrics
    });
    rows.push({
      id: text(candidate.id, 40),
      workspaceDigest: candidate.workspaceDigest,
      comparison,
      visual: candidate.visualIdentity && baseline.visualIdentity
        ? compareProductVisualIdentity({ baseline: baseline.visualIdentity, candidate: candidate.visualIdentity, allowIdentityChange: true })
        : { status: 'not_run', reason: 'VISUAL_IDENTITY_MISSING' }
    });
  }
  const reviewable = rows.filter(row => row.comparison?.recommendation === 'review_candidate');
  return freeze({
    schema: PRODUCT_DESIGN_EXPERIMENT_SCHEMA,
    status: rows.some(row => row.status === 'not_run') && !reviewable.length ? 'inconclusive' : 'compared',
    baselineDigest: baseline.workspaceDigest,
    candidates: rows,
    recommendation: reviewable.length ? 'review_candidate' : 'retain_baseline',
    note: 'Comparison uses measured usability, overflow, contrast, requirement gaps and paint timing. No aesthetic score is produced. Promotion still requires independent verification.'
  });
}

const CAUSE_RULES = Object.freeze([
  { claim: 'persist', pattern: /STORAGE_(?:READ|WRITE)_KEY|localStorage\.(?:get|set)Item/, pathHint: /\.(?:js|mjs|ts|tsx)$/ },
  { claim: 'complete', pattern: /toggleComplete|dataset\.done|aria-pressed/, pathHint: /\.(?:js|mjs|ts|tsx)$/ },
  { claim: 'filter', pattern: /filterNotes|data-filter|activeFilter/, pathHint: /\.(?:js|mjs|ts|tsx)$/ },
  { claim: 'delete', pattern: /deleteNote|data-action=["']delete["']/, pathHint: /\.(?:js|mjs|ts|tsx)$/ },
  { claim: 'create', pattern: /createNote|data-action=["']create["']|id=["']note-form["']/, pathHint: /\.(?:js|mjs|html|tsx)$/ },
  { claim: 'responsive', pattern: /(?:width|min-width)\s*:\s*(?:9\d{2}|1\d{3})px/, pathHint: /\.(?:css|html)$/ }
]);

export function isolateProductRootCause({ findings = [], files = [] } = {}) {
  const causes = [];
  for (const finding of Array.isArray(findings) ? findings : []) {
    const claim = text(finding?.claim || finding?.id, 40);
    const rule = CAUSE_RULES.find(item => item.claim === claim);
    if (!rule) {
      causes.push({ claim, status: 'not_isolated', reason: 'NO_CAUSE_RULE' });
      continue;
    }
    const hits = [];
    for (const file of Array.isArray(files) ? files : []) {
      if (!rule.pathHint.test(file?.path ?? '') || typeof file?.content !== 'string') continue;
      const lines = file.content.split('\n');
      lines.forEach((line, index) => {
        if (rule.pattern.test(line)) hits.push({ path: file.path, line: index + 1, excerpt: line.trim().slice(0, 160) });
      });
    }
    causes.push(hits.length
      ? { claim, status: 'isolated', hits: hits.slice(0, 8) }
      : { claim, status: 'not_isolated', reason: 'SOURCE_PATTERN_NOT_FOUND' });
  }
  return freeze({ schema: 'nyaninja/product-root-cause/v1', causes });
}

export function minimizeProductCounterexample({ actions, reproduces } = {}) {
  return minimizeCounterexample({ actions, reproduces, maxEvaluations: 128 });
}

export function productRealityFeedback(rows, revision) {
  const list = Array.isArray(rows) ? rows : [];
  for (let index = list.length - 1; index >= 0; index--) {
    const row = list[index];
    if (row?.kind !== 'tool' || row.name !== 'project_build') continue;
    const reality = row.output?.productReality;
    if (!reality || reality.schema !== PRODUCT_REALITY_SCHEMA) return null;
    if (Number.isSafeInteger(revision) && Number.isSafeInteger(row.output?.workspaceRevision) &&
        row.output.workspaceRevision !== revision) {
      return { revision, next: 'verify_changed_source', productReality: { status: 'not_run', reason: 'STALE_WORKSPACE_REVISION' } };
    }
    if (reality.status === 'passed') {
      const browser = row.output?.browserEvidence;
      const digest = row.output?.artifactManifest?.artifactDigest;
      const audit = browser?.designAudit;
      // Design evidence is advisory and must refer to the exact built artifact.
      if (typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) &&
          browser?.artifactDigest === digest && browser.status === 'inspected' &&
          browser.screenshotCaptured === true && audit?.status === 'issues_found' &&
          Array.isArray(audit.issues) && audit.issues.length) {
        return { revision, next: 'diagnose', productReality: reality, visualReview: {
          status: 'issues_found', artifactDigest: digest,
          issues: audit.issues.slice(0, 12), fixes: Array.isArray(audit.fixes) ? audit.fixes.slice(0, 10) : [],
          aestheticQuality: 'not_assessed',
          instruction: 'Review the observed issues against the product intent, locate their source, preserve proven flows and rebuild before claiming improvement.'
        } };
      }
      return { revision, next: 'review', productReality: reality };
    }
    if (reality.status === 'failed' || reality.status === 'partial') {
      return { revision, next: 'diagnose', productReality: reality };
    }
    return { revision, next: 'verify', productReality: reality };
  }
  return null;
}

export function observationsFromFlowProbe(probe, extras = {}) {
  if (!isRecord(probe)) return null;
  return {
    artifactDigest: extras.artifactDigest ?? probe.artifactDigest ?? null,
    expectedArtifactDigest: extras.expectedArtifactDigest ?? extras.artifactDigest ?? probe.artifactDigest ?? null,
    screenshotOnly: probe.screenshotOnly === true,
    buildPassed: extras.buildPassed === true,
    flowsObserved: probe.flowsObserved === true,
    pageErrors: Array.isArray(probe.pageErrors) ? probe.pageErrors : [],
    persistence: probe.persistence ?? { reloadObserved: false, status: 'not_run' },
    flows: Array.isArray(probe.flows) ? probe.flows : [],
    viewports: Array.isArray(probe.viewports) ? probe.viewports : []
  };
}
