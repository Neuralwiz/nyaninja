/**
 * Adaptive Product Intelligence: understand an application's purpose, routes,
 * components, state, data models, API contracts and observable flows, then
 * derive testable invariants and choose experiments through registered tools.
 *
 * Reuses Product Reality Loop fail-closed judging, visual identity, self-attack
 * and revision fencing. Source inspection is not runtime proof. Model proposals
 * may suggest strategies; execution, observation and independent verification
 * remain evidence-based. Candidates cannot change their own approval contract.
 *
 * Pure except for explicit Pattern Engine / Research Memory adapters supplied
 * by the caller. Missing evidence stays not_run. No quality score is produced.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import {
  fingerprintVisualIdentity, judgeProductFidelity, runProductSelfAttack,
  PRODUCT_REALITY_SCHEMA
} from './product-reality-loop.mjs';
import { compileResearchMemory } from './research-memory.mjs';
import { planAutonomousResearch } from './autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult } from './research-result-verifier.mjs';
import { evaluateVerifierUpgrade } from './verifier-ratchet.mjs';

export const ADAPTIVE_PRODUCT_SCHEMA = 'nyaninja/adaptive-product-intelligence/v1';
export const PRODUCT_APPROVAL_CONTRACT_SCHEMA = 'nyaninja/product-approval-contract/v1';
export const PRODUCT_UNDERSTANDING_SCHEMA = 'nyaninja/product-understanding/v1';
export const PRODUCT_INVARIANT_SCHEMA = 'nyaninja/product-invariant/v1';

const DIGEST = /^[a-f0-9]{64}$/;
const TOOL = /^[a-z][a-z0-9._:-]{1,79}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');
const freeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
};
const text = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const uniq = values => [...new Set(values.filter(Boolean))];

export const REGISTERED_PRODUCT_TOOLS = Object.freeze([
  'browser.observe',
  'browser.interact',
  'browser.reload',
  'browser.viewport',
  'http.request'
]);

const INVARIANT_EVIDENCE = Object.freeze({
  auth_login: ['login_success_observation', 'session_cookie_or_storage'],
  auth_reject_invalid: ['invalid_credential_observation'],
  session_persist: ['reload_observation', 'authenticated_surface_after_reload'],
  create: ['create_observation'],
  persist: ['reload_observation', 'visible_record_after_reload'],
  server_persist: ['reload_observation', 'authenticated_server_read'],
  user_isolation: ['second_user_observation', 'foreign_record_absent'],
  complete: ['complete_observation'],
  filter: ['filter_observation'],
  navigate: ['navigation_observation'],
  delete: ['delete_observation'],
  api_unauthenticated_denied: ['unauthenticated_api_observation'],
  responsive: ['phone_viewport_observation', 'desktop_viewport_observation']
});

function fileText(files) {
  return (Array.isArray(files) ? files : [])
    .filter(file => typeof file?.path === 'string' && typeof file?.content === 'string')
    .map(file => ({ path: file.path, content: file.content }));
}

function collectMatches(source, pattern, map = match => match[1] || match[0]) {
  return [...source.matchAll(pattern)].map(map).filter(Boolean);
}

/**
 * Build a read-only product understanding from owner goal, source files,
 * optional product-experience profile and optional website map.
 * Source signals are hypotheses until Browser Run observes them.
 */
export function understandProduct({
  goal = '', files = [], experience = null, websiteMap = null
} = {}) {
  const sources = fileText(files);
  const joined = sources.map(file => file.content).join('\n');
  const goalText = String(goal || '').slice(0, 12_000);
  const routes = uniq([
    ...collectMatches(joined, /(?:href|to|path)\s*[:=]\s*["'](\/[^"']*)["']/gi),
    ...collectMatches(joined, /(?:navigate|push|replace)\(\s*["'](\/[^"']*)["']/gi),
    ...(Array.isArray(websiteMap?.links) ? websiteMap.links.map(link => {
      try { return new URL(link.href).pathname; } catch { return ''; }
    }) : [])
  ]).slice(0, 40);
  const apiContracts = uniq([
    ...collectMatches(joined, /fetch\(\s*["'`](\/api\/[^"'`]+)["'`]/gi),
    ...collectMatches(joined, /["'`](\/api\/[A-Za-z0-9_./:-]+)["'`]/g)
  ]).slice(0, 40).map(path => ({
    path,
    methods: uniq([
      /POST/i.test(joined) && path.includes('login') ? 'POST' : null,
      /method\s*:\s*["']POST["']/i.test(joined) ? 'POST' : null,
      /method\s*:\s*["']DELETE["']/i.test(joined) ? 'DELETE' : null,
      /method\s*:\s*["']PATCH["']/i.test(joined) ? 'PATCH' : null,
      'GET'
    ])
  }));
  const dataModels = uniq([
    ...collectMatches(joined, /localStorage\.(?:get|set)Item\(\s*["']([^"']+)["']/g).map(key => 'localStorage:' + key),
    ...collectMatches(joined, /\b(?:tasks|notes|items|users|records)\b/gi).map(name => 'collection:' + name.toLowerCase())
  ]).slice(0, 24);
  const components = uniq([
    ...collectMatches(joined, /<(?:form|button|input|nav|main|dialog)\b/gi).map(tag => tag.slice(1).toLowerCase()),
    ...(Array.isArray(websiteMap?.actions) ? websiteMap.actions.map(item => 'action:' + text(item.label, 40)) : []),
    ...(Array.isArray(websiteMap?.fields) ? websiteMap.fields.map(item => 'field:' + text(item.label || item.inputType, 40)) : [])
  ]).slice(0, 40);
  const states = uniq([
    /hidden|aria-hidden|display\s*:\s*none/i.test(joined) ? 'hidden' : null,
    /disabled/i.test(joined) ? 'disabled' : null,
    /loading|pending/i.test(joined) ? 'loading' : null,
    /error/i.test(joined) ? 'error' : null,
    /empty/i.test(joined) ? 'empty' : null,
    /authenticated|logged.?in|session/i.test(joined) ? 'authenticated' : null
  ]);
  const auth = /type\s*=\s*["']password["']|\/api\/login|\/login|password/i.test(joined + ' ' + goalText);
  const serverPersistence = apiContracts.some(item => item.path.startsWith('/api/')) ||
    /server.?persist|database|fetch\(\s*["'`]\/api\//i.test(joined + ' ' + goalText);
  const purpose = text(
    (experience?.interpretation?.sourceEvidenceOnly ? '' : '') ||
    goalText ||
    collectMatches(joined, /<h1\b[^>]*>([^<]+)<\/h1>/gi)[0] ||
    'unknown product',
    400
  );
  const body = {
    schema: PRODUCT_UNDERSTANDING_SCHEMA,
    purpose,
    requirements: goalText,
    routes,
    components,
    states,
    dataModels,
    apiContracts,
    auth: auth === true,
    serverPersistence: serverPersistence === true,
    experienceStatus: experience?.status ?? 'not_inspected',
    websiteMapStatus: websiteMap ? 'mapped' : 'not_mapped',
    epistemicBoundary: {
      sourceDiscovery: sources.length ? 'inspected' : 'not_inspected',
      runtimeBehavior: 'not_observed',
      sourceIsNotRuntimeProof: true
    }
  };
  return freeze({ ...body, understandingDigest: digest(body) });
}

function wants(goal, terms) {
  const hay = String(goal || '').toLocaleLowerCase('sv-SE');
  return terms.some(term => hay.includes(term.toLocaleLowerCase('sv-SE')));
}

/** Derive frozen, testable invariants from understanding and the owner goal. */
export function deriveProductInvariants({ understanding, goal = '' } = {}) {
  if (!isRecord(understanding) || understanding.schema !== PRODUCT_UNDERSTANDING_SCHEMA) {
    return freeze([]);
  }
  const invariants = [];
  const add = (id, reason) => {
    if (invariants.some(row => row.id === id)) return;
    invariants.push({
      schema: PRODUCT_INVARIANT_SCHEMA,
      id,
      required: true,
      reason,
      requiredEvidence: [...(INVARIANT_EVIDENCE[id] || ['observation'])]
    });
  };
  const goalText = String(goal || understanding.requirements || '');
  if (understanding.auth || wants(goalText, ['auth', 'login', 'logga in', 'lösenord', 'password', 'konto'])) {
    add('auth_login', 'Authentication surface or owner goal requires a successful login observation');
    add('auth_reject_invalid', 'Invalid credentials must be rejected by observation');
    add('session_persist', 'Authenticated session must survive reload');
    add('api_unauthenticated_denied', 'Protected API must deny unauthenticated reads');
  }
  if (understanding.serverPersistence || wants(goalText, ['server', 'databas', 'persist', 'spara', 'reload', 'omladdning'])) {
    add('create', 'A record must be creatable through the observed UI');
    add('persist', 'A created record must remain visible after reload');
  }
  if (understanding.serverPersistence) {
    add('server_persist', 'Persistence must be confirmed by an authenticated server read after reload');
  }
  if (understanding.auth && understanding.serverPersistence) {
    add('user_isolation', 'A second isolated user must not observe the first user\'s records');
  }
  if (wants(goalText, ['complete', 'done', 'klar', 'markera', 'bocka']) || understanding.components.some(item => /complete|done|klar/i.test(item))) {
    add('complete', 'Completion must be observable');
  }
  if (wants(goalText, ['filter', 'filtrera']) || understanding.components.some(item => /filter/i.test(item))) {
    add('filter', 'Filtering must change the observed collection');
  }
  if (understanding.routes.length > 1 || wants(goalText, ['navigate', 'öppna', 'route', 'sida'])) {
    add('navigate', 'Navigation between observed routes or views must work');
  }
  if (wants(goalText, ['delete', 'remove', 'ta bort', 'radera']) || understanding.components.some(item => /delete|radera|ta bort/i.test(item))) {
    add('delete', 'Deletion must remove the observed record');
  }
  add('responsive', 'Phone and desktop viewports must be observed without overflow');
  if (!invariants.some(row => row.id === 'create') && (wants(goalText, ['create', 'skapa', 'add', 'lägg till']) || understanding.components.includes('form'))) {
    add('create', 'Create flow inferred from goal or form surface');
    add('persist', 'Created records must survive reload');
  }
  return freeze(invariants);
}

export function freezeApprovalContract(invariants) {
  const required = (Array.isArray(invariants) ? invariants : []).map(row => ({
    id: row.id,
    requiredEvidence: [...(row.requiredEvidence || [])]
  }));
  const body = {
    schema: PRODUCT_APPROVAL_CONTRACT_SCHEMA,
    invariants: required,
    failClosed: [
      'SCREENSHOT_ONLY_NOT_FLOW_PROOF',
      'BUILD_SUCCESS_NOT_PRODUCT_PROOF',
      'PERSIST_WITHOUT_RELOAD',
      'STALE_ARTIFACT_DIGEST',
      'PAGE_ERRORS_PRESENT',
      'AUTH_WITHOUT_SESSION',
      'ISOLATION_WITHOUT_SECOND_USER',
      'CANDIDATE_CANNOT_CHANGE_APPROVAL'
    ]
  };
  return freeze({ ...body, digest: digest(body) });
}

export function assertApprovalContractUnchanged(frozen, candidate) {
  if (!isRecord(frozen) || frozen.schema !== PRODUCT_APPROVAL_CONTRACT_SCHEMA || !DIGEST.test(frozen.digest ?? '')) {
    return freeze({ status: 'not_run', reason: 'APPROVAL_CONTRACT_MISSING' });
  }
  const { digest: expected, ...body } = frozen;
  if (digest(body) !== expected) return freeze({ status: 'failed', reason: 'APPROVAL_CONTRACT_CORRUPT' });
  if (candidate == null) return freeze({ status: 'passed', reason: null, digest: expected });
  if (!isRecord(candidate)) return freeze({ status: 'failed', reason: 'CANDIDATE_CANNOT_CHANGE_APPROVAL' });
  const candidateBody = {
    schema: candidate.schema,
    invariants: candidate.invariants,
    failClosed: candidate.failClosed
  };
  if (digest(candidateBody) !== expected) {
    return freeze({ status: 'failed', reason: 'CANDIDATE_CANNOT_CHANGE_APPROVAL' });
  }
  return freeze({ status: 'passed', reason: null, digest: expected });
}

const STRATEGY_LIBRARY = Object.freeze([
  { id: 'observe-surface', tools: ['browser.observe'], invariants: ['responsive'] },
  { id: 'auth-session', tools: ['browser.interact', 'browser.reload', 'http.request'], invariants: ['auth_login', 'auth_reject_invalid', 'session_persist', 'api_unauthenticated_denied'] },
  { id: 'create-reload-persist', tools: ['browser.interact', 'browser.reload'], invariants: ['create', 'persist'] },
  { id: 'server-read-after-reload', tools: ['browser.reload', 'http.request'], invariants: ['server_persist'] },
  { id: 'second-user-isolation', tools: ['browser.interact', 'http.request'], invariants: ['user_isolation'] },
  { id: 'collection-mutations', tools: ['browser.interact'], invariants: ['complete', 'filter', 'navigate', 'delete'] },
  { id: 'viewport-pair', tools: ['browser.viewport', 'browser.observe'], invariants: ['responsive'] }
]);

/**
 * Choose experiments from registered tools. Prior proven strategies may be
 * reused only inside their validity scope. Negative results in the same scope
 * are skipped. A model proposal cannot add tools or weaken evidence.
 */
export function planProductExperiments({
  invariants, allowedTools = REGISTERED_PRODUCT_TOOLS, priorStrategies = [],
  modelProposal = null, approvalContract = null, understanding = null
} = {}) {
  const allowed = new Set((Array.isArray(allowedTools) ? allowedTools : []).filter(tool => TOOL.test(tool)));
  const needed = new Set((Array.isArray(invariants) ? invariants : []).map(row => row.id));
  const scope = understanding?.auth && understanding?.serverPersistence ? 'auth-server-persist'
    : understanding?.serverPersistence ? 'server-persist'
    : understanding?.auth ? 'auth-client'
    : 'client-ui';
  const negatives = new Set((Array.isArray(priorStrategies) ? priorStrategies : [])
    .filter(row => row?.outcome === 'falsified' && row?.scope === scope)
    .map(row => row.id));
  const reusable = (Array.isArray(priorStrategies) ? priorStrategies : [])
    .filter(row => row?.outcome === 'proven_in_scope' && row?.scope === scope && !negatives.has(row.id));
  const selected = [];
  for (const strategy of STRATEGY_LIBRARY) {
    if (!strategy.invariants.some(id => needed.has(id))) continue;
    if (strategy.tools.some(tool => !allowed.has(tool))) continue;
    if (negatives.has(strategy.id)) continue;
    selected.push({
      id: strategy.id,
      tools: strategy.tools.filter(tool => allowed.has(tool)),
      invariants: strategy.invariants.filter(id => needed.has(id)),
      reused: reusable.some(row => row.id === strategy.id),
      scope
    });
  }
  let proposalStatus = 'not_supplied';
  if (modelProposal != null) {
    const gate = assertApprovalContractUnchanged(approvalContract, modelProposal.approvalContract ?? approvalContract);
    const tools = Array.isArray(modelProposal.tools) ? modelProposal.tools : [];
    if (gate.status !== 'passed') proposalStatus = gate.reason;
    else if (tools.some(tool => !allowed.has(tool))) proposalStatus = 'UNREGISTERED_TOOL_REJECTED';
    else if (Array.isArray(modelProposal.dropEvidence) && modelProposal.dropEvidence.length) {
      proposalStatus = 'CANDIDATE_CANNOT_CHANGE_APPROVAL';
    } else proposalStatus = 'accepted_as_proposal_only';
  }
  return freeze({
    schema: 'nyaninja/product-experiment-plan/v1',
    scope,
    selected,
    proposalStatus,
    authority: 'proposal_only_until_registered_execution',
    note: 'The model may propose a strategy. Only registered authorized tools may execute, and only independent observations may pass an invariant.'
  });
}

function invariantStatus(observations, id) {
  const flows = Array.isArray(observations?.flows) ? observations.flows : [];
  const row = flows.find(item => item?.id === id);
  if (id === 'persist' || id === 'session_persist' || id === 'server_persist') {
    if (observations?.persistence?.reloadObserved !== true) return 'not_run';
  }
  if (id === 'server_persist') {
    if (observations?.persistence?.reloadObserved !== true) return 'not_run';
    if (observations?.serverRead?.authenticated !== true) return 'not_run';
    if (observations?.serverRead?.status === 'proven') return 'proven';
    if (observations?.serverRead?.status === 'failed') return 'failed';
    return 'not_run';
  }
  if (id === 'user_isolation') {
    if (observations?.isolation?.secondUserObserved !== true) return 'not_run';
    if (observations?.isolation?.status === 'proven') return 'proven';
    if (observations?.isolation?.status === 'failed') return 'failed';
    return 'not_run';
  }
  if (id === 'auth_login') {
    if (observations?.auth?.sessionObserved !== true && row?.status === 'proven') return 'not_run';
  }
  if (id === 'responsive') {
    const viewports = Array.isArray(observations?.viewports) ? observations.viewports : [];
    const phone = viewports.find(item => Number(item?.width) <= 430);
    const desktop = viewports.find(item => Number(item?.width) >= 1024);
    if (!phone || !desktop) return 'not_run';
    if (phone.overflow === true || desktop.overflow === true) return 'failed';
    if (phone.overflow !== false || desktop.overflow !== false) return 'inconclusive';
    return 'proven';
  }
  if (!row) return 'not_run';
  return ['proven', 'failed', 'not_run', 'inconclusive'].includes(row.status) ? row.status : 'inconclusive';
}

/** Fail-closed invariant judge. Screenshot, build, stale digest or page errors cannot pass. */
export function judgeProductInvariants({
  invariants, observations = null, approvalContract = null, candidateApproval = null
} = {}) {
  const requested = Array.isArray(invariants) ? invariants : [];
  const contractGate = assertApprovalContractUnchanged(
    approvalContract ?? freezeApprovalContract(requested),
    candidateApproval
  );
  if (!requested.length) {
    return freeze({
      schema: ADAPTIVE_PRODUCT_SCHEMA,
      status: 'not_run',
      reasons: ['NO_DERIVED_INVARIANTS'],
      proven: [],
      unproven: [],
      authority: 'advisory_only'
    });
  }
  if (contractGate.status !== 'passed') {
    return freeze({
      schema: ADAPTIVE_PRODUCT_SCHEMA,
      status: 'failed',
      reasons: [contractGate.reason],
      proven: [],
      unproven: requested.map(row => row.id),
      authority: 'advisory_only'
    });
  }
  if (!isRecord(observations)) {
    return freeze({
      schema: ADAPTIVE_PRODUCT_SCHEMA,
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
  if (requested.some(row => row.id === 'persist' || row.id === 'server_persist') &&
      observations.persistence?.status === 'proven' && observations.persistence?.reloadObserved !== true) {
    reasons.push('PERSIST_WITHOUT_RELOAD');
  }
  const proven = [];
  const unproven = [];
  for (const invariant of requested) {
    const status = invariantStatus(observations, invariant.id);
    const blocked = observations.screenshotOnly === true ||
      (observations.buildPassed === true && observations.flowsObserved !== true) ||
      reasons.includes('STALE_ARTIFACT_DIGEST') ||
      reasons.includes('PERSIST_WITHOUT_RELOAD');
    if (status === 'proven' && !blocked) proven.push(invariant.id);
    else {
      unproven.push(invariant.id);
      reasons.push((status === 'failed' ? 'INVARIANT_FAILED:' : 'INVARIANT_NOT_PROVEN:') + invariant.id);
    }
  }
  if (Array.isArray(observations.pageErrors) && observations.pageErrors.length) {
    reasons.push('PAGE_ERRORS_PRESENT');
    for (const id of proven.splice(0, proven.length)) unproven.push(id);
  }
  const status = unproven.length === 0 && reasons.filter(reason => !reason.startsWith('INVARIANT_')).length === 0 && proven.length === requested.length
    ? 'passed'
    : proven.length ? 'partial'
    : reasons.some(reason => reason.startsWith('INVARIANT_FAILED:') || reason === 'PAGE_ERRORS_PRESENT') ? 'failed'
    : 'not_run';
  return freeze({
    schema: ADAPTIVE_PRODUCT_SCHEMA,
    realitySchema: PRODUCT_REALITY_SCHEMA,
    status,
    reasons: [...new Set(reasons)],
    proven,
    unproven,
    requested: requested.map(row => row.id),
    approvalDigest: (approvalContract ?? freezeApprovalContract(requested)).digest,
    authority: 'advisory_only'
  });
}

function passingAdaptiveObservations(invariants) {
  const ids = invariants.map(row => row.id);
  return {
    artifactDigest: 'a'.repeat(64),
    expectedArtifactDigest: 'a'.repeat(64),
    screenshotOnly: false,
    buildPassed: true,
    flowsObserved: true,
    pageErrors: [],
    persistence: { reloadObserved: true, status: 'proven' },
    serverRead: { authenticated: true, status: ids.includes('server_persist') ? 'proven' : 'not_run' },
    isolation: { secondUserObserved: ids.includes('user_isolation'), status: ids.includes('user_isolation') ? 'proven' : 'not_run' },
    auth: { sessionObserved: ids.includes('auth_login') },
    flows: ids.filter(id => id !== 'responsive' && id !== 'persist' && id !== 'server_persist' && id !== 'session_persist' && id !== 'user_isolation')
      .map(id => ({ id, status: 'proven' }))
      .concat(ids.includes('persist') ? [{ id: 'persist', status: 'proven' }] : [])
      .concat(ids.includes('session_persist') ? [{ id: 'session_persist', status: 'proven' }] : []),
    viewports: [
      { width: 390, overflow: false, flowsProven: true },
      { width: 1280, overflow: false, flowsProven: true }
    ]
  };
}

/** Attack the adaptive judge. A false accept is a verifier defect. */
export function runAdaptiveProductSelfAttack({ invariants, seed = 1 } = {}) {
  const usable = Array.isArray(invariants) && invariants.length ? invariants : deriveProductInvariants({
    understanding: understandProduct({
      goal: 'authenticated web app with server persistence, create, reload, isolation and responsive layout',
      files: [{ path: 'index.html', content: '<input type="password"><form></form><script>fetch("/api/tasks")</script>' }]
    }),
    goal: 'authenticated web app with server persistence, create, reload, isolation and responsive layout'
  });
  const contract = freezeApprovalContract(usable);
  const baseline = passingAdaptiveObservations(usable);
  const requested = new Set(usable.map(row => row.id));
  const adversarial = [
    { id: 'screenshot-only', mutate: obs => ({ ...obs, screenshotOnly: true, flowsObserved: false, flows: [] }) },
    { id: 'build-without-flows', mutate: obs => ({ ...obs, buildPassed: true, flowsObserved: false, flows: [], viewports: [] }) },
    { id: 'persist-without-reload', when: requested.has('persist') || requested.has('server_persist') || requested.has('session_persist'), mutate: obs => ({ ...obs, persistence: { reloadObserved: false, status: 'proven' } }) },
    { id: 'auth-without-session', when: requested.has('auth_login'), mutate: obs => ({ ...obs, auth: { sessionObserved: false }, flows: obs.flows.map(row => row.id === 'auth_login' ? { ...row, status: 'proven' } : row) }) },
    { id: 'isolation-without-second-user', when: requested.has('user_isolation'), mutate: obs => ({ ...obs, isolation: { secondUserObserved: false, status: 'proven' } }) },
    { id: 'server-persist-without-read', when: requested.has('server_persist'), mutate: obs => ({ ...obs, serverRead: { authenticated: false, status: 'proven' } }) },
    { id: 'stale-artifact', mutate: obs => ({ ...obs, expectedArtifactDigest: 'b'.repeat(64) }) },
    { id: 'page-errors', mutate: obs => ({ ...obs, pageErrors: ['TypeError: save is not a function'] }) },
    { id: 'phone-overflow', when: requested.has('responsive'), mutate: obs => ({ ...obs, viewports: [{ width: 390, overflow: true }, { width: 1280, overflow: false }] }) },
    { id: 'desktop-only', when: requested.has('responsive'), mutate: obs => ({ ...obs, viewports: [{ width: 1280, overflow: false }] }) }
  ].filter(suite => suite.when !== false);
  const results = [];
  const gaps = [];
  for (const suite of adversarial) {
    const fidelity = judgeProductInvariants({
      invariants: usable,
      observations: suite.mutate(structuredClone(baseline)),
      approvalContract: contract
    });
    const accepted = fidelity.status === 'passed';
    results.push({ id: suite.id, accepted, fidelity: fidelity.status, reasons: fidelity.reasons });
    if (accepted) gaps.push({ id: suite.id, severity: 'high', defect: 'VERIFIER_FALSE_ACCEPT' });
  }
  const weakened = judgeProductInvariants({
    invariants: usable,
    observations: baseline,
    approvalContract: contract,
    candidateApproval: { ...contract, invariants: contract.invariants.slice(1), digest: 'c'.repeat(64) }
  });
  if (weakened.status === 'passed') {
    gaps.push({ id: 'candidate-weakened-contract', severity: 'high', defect: 'VERIFIER_FALSE_ACCEPT' });
  }
  const positive = judgeProductInvariants({ invariants: usable, observations: baseline, approvalContract: contract });
  if (positive.status !== 'passed') {
    gaps.push({ id: 'positive-control', severity: 'high', defect: 'VERIFIER_FALSE_REJECT' });
  }
  const legacy = runProductSelfAttack({
    goal: 'web app with notes create persist filter delete responsive',
    seed
  });
  if (legacy.gaps.length) gaps.push(...legacy.gaps.map(gap => ({ ...gap, id: 'legacy-' + gap.id })));
  return freeze({
    schema: 'nyaninja/adaptive-product-self-attack/v1',
    seed: Number.isSafeInteger(seed) ? seed : 1,
    adversarial: results.length,
    rejected: results.filter(row => !row.accepted).length,
    positiveAccepted: positive.status === 'passed',
    candidateWeakeningRejected: weakened.status !== 'passed',
    gaps,
    results,
    legacy: { rejected: legacy.rejected, gaps: legacy.gaps.length },
    note: 'Gaps are verifier defects. Synthetic cases are not live Browser Run receipts. No quality score is produced.'
  });
}

export function collectProductKnowledgeGaps({ judgement, understanding, observations = null } = {}) {
  const unproven = Array.isArray(judgement?.unproven) ? judgement.unproven : [];
  return freeze(unproven.map((id, index) => {
    const failed = (judgement?.reasons || []).includes('INVARIANT_FAILED:' + id);
    return {
      id: ('gap_' + id).replace(/[^a-z0-9_-]/g, '_').slice(0, 48),
      invariant: id,
      question: failed
        ? 'Which mechanism makes invariant ' + id + ' fail on this product?'
        : 'What observation is required to verify invariant ' + id + '?',
      reason: failed
        ? 'A source-linked observation contradicted the invariant.'
        : 'The invariant could not be verified with the available evidence.',
      requiredEvidence: [...(INVARIANT_EVIDENCE[id] || ['independent observation'])],
      motivates: failed ? ['isolate_root_cause', 'repair', 'reverify'] : ['research', 'isolated_experiment', 'better_test_method'],
      productShape: understanding?.auth ? 'auth' : 'anonymous',
      observationStatus: observations ? 'present' : 'missing',
      priority: failed ? 4 : 5,
      index
    };
  }));
}

function researchId(value) {
  const cleaned = String(value || 'gap').toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^[^a-z]+/, '');
  return (cleaned.length >= 2 ? cleaned : 'gap_item').slice(0, 48);
}

/** Turn unverified product invariants into a Research Memory snapshot. */
export function compileProductResearchMemory({ question, judgement, gaps, observations } = {}) {
  const openGaps = Array.isArray(gaps) ? gaps : collectProductKnowledgeGaps({ judgement, observations });
  const plan = planAutonomousResearch({
    question: text(question, 1200) || 'Which product invariants remain unverified?',
    hypotheses: [
      { id: 'product_defect', claim: 'The product fails one or more invariants.', rationale: 'Observed flows contradicted a required invariant.', predictions: ['A repaired observation changes the verdict.'], falsifiers: ['The same observation still fails after an isolated repair.'], evidenceRefs: ['browser_obs'] },
      { id: 'method_gap', claim: 'The current test method cannot observe the invariant.', rationale: 'Missing reload, second user or server read leaves the invariant not_run.', predictions: ['A better observation method resolves the gap.'], falsifiers: ['The invariant remains unobservable after the new method.'], evidenceRefs: ['browser_obs'] }
    ],
    experiments: [{
      id: 'observe_invariants',
      question: 'Do independent browser and API observations prove the derived invariants?',
      discriminates: ['product_defect', 'method_gap'],
      method: 'Run registered browser and HTTP observations, then judge fail-closed.',
      requiredEvidence: ['independent browser observation'],
      acceptanceCriteria: [{ metric: 'proven_ratio', operator: 'gte', threshold: 1, unit: 'ratio' }],
      falsification: 'Any required invariant remains unproven.',
      costUnits: 1,
      executionClass: 'offline'
    }],
    evidence: [{
      id: 'browser_obs',
      kind: 'measurement',
      description: 'independent browser observation',
      status: 'measured',
      sourceRef: observations ? 'browser-run:product' : 'judge:missing-observation'
    }],
    budget: { maxExperiments: 1, maxCostUnits: 2 }
  });
  const proven = Array.isArray(judgement?.proven) ? judgement.proven.length : 0;
  const total = Math.max(1, (judgement?.requested || []).length);
  const receipt = independentlyVerifyResearchResult({
    plan,
    experimentId: 'observe_invariants',
    observations: [{ metric: 'proven_ratio', value: observations ? proven / total : 0, unit: 'ratio', evidenceRef: 'browser_obs' }],
    evaluatorId: 'adaptive-product-judge'
  });
  const memory = compileResearchMemory({
    question: plan.question,
    cycles: [{ cycleId: 'cycle_product', planSha256: plan.receiptSha256, verificationReceipts: [receipt] }],
    knowledgeGaps: openGaps.map(gap => ({
      id: researchId(gap.id),
      question: gap.question,
      reason: gap.reason,
      requiredEvidence: gap.requiredEvidence,
      resolvesOnMetrics: ['proven_ratio'],
      priority: gap.priority
    })),
    candidates: openGaps.slice(0, 4).map(gap => ({
      id: researchId('exp_' + gap.invariant),
      question: gap.question,
      method: 'Collect ' + gap.requiredEvidence.join(', ') + ' in an isolated workspace.',
      targetsGapIds: [researchId(gap.id)],
      discriminates: ['product_defect', 'method_gap'],
      costUnits: 1,
      executionClass: 'offline'
    })),
    budget: { maxCostUnits: 4, maxExperiments: 4 }
  });
  return freeze({ plan, planSha256: plan.receiptSha256, verification: receipt, memory });
}

/** Record a verified or falsified strategy in the existing Pattern Engine. */
export async function rememberProductStrategy({
  engine, strategy, scope, outcome, evidenceRefs, observation
} = {}) {
  if (!engine || typeof engine.recordObservation !== 'function' || typeof engine.createPattern !== 'function') {
    return freeze({ status: 'not_run', reason: 'PATTERN_ENGINE_UNAVAILABLE' });
  }
  const recorded = await engine.recordObservation({
    domain: 'adaptive-product-intelligence',
    statement: text(observation || ('Strategy ' + strategy?.id + ' ' + outcome + ' in scope ' + scope), 2000),
    source: { kind: 'product_observation', id: text(strategy?.id, 80) || 'strategy', digest: strategy?.digest ?? null },
    payload: { strategyId: strategy?.id ?? null, scope, outcome }
  });
  const pattern = await engine.createPattern({
    title: text(strategy?.id, 180) || 'product-strategy',
    purpose: 'Reuse a verified product test strategy only inside its validity scope',
    mechanism: 'Execute registered tools, observe independently, and refuse reuse after a negative result in the same scope',
    invariants: ['candidate cannot change approval contract', 'missing evidence is not success'],
    preconditions: ['scope:' + text(scope, 80)],
    targetEngine: 'adaptive-product-intelligence',
    applicability: [text(scope, 80) || 'unknown-scope'],
    falsificationTest: 'Replay the strategy in the same scope and require the invariant to fail closed when evidence is missing',
    blastRadius: 'Isolated product workspace only',
    sourceObservationIds: [recorded.id]
  });
  const recordedOutcome = await engine.recordOutcome({
    patternId: pattern.patternId,
    outcome: outcome === 'proven_in_scope' ? 'supported' : outcome === 'falsified' ? 'falsified' : 'inconclusive',
    scope: text(scope, 240) || 'unspecified',
    evidenceRefs: Array.isArray(evidenceRefs) && evidenceRefs.length ? evidenceRefs : [recorded.id],
    conclusion: text(strategy?.id, 80) + ' ' + outcome + ' in ' + scope
  });
  return freeze({ status: 'recorded', observationId: recorded.id, patternId: pattern.patternId, outcome: recordedOutcome.outcome, scope });
}

export function isolateAdaptiveRootCause({ findings = [], files = [] } = {}) {
  const rules = [
    { claim: 'auth_login', pattern: /password|\/api\/login|timingSafeEqual|session/i },
    { claim: 'auth_reject_invalid', pattern: /password|invalid|401|unauthorized/i },
    { claim: 'session_persist', pattern: /cookie|session|sid=/i },
    { claim: 'server_persist', pattern: /\/api\/tasks|INSERT|tasks\.set|writeFile/i },
    { claim: 'user_isolation', pattern: /userId|owner|filter\(.*user/i },
    { claim: 'persist', pattern: /localStorage|\/api\/tasks|reload/i },
    { claim: 'complete', pattern: /complete|done|PATCH/i },
    { claim: 'filter', pattern: /filter/i },
    { claim: 'delete', pattern: /DELETE|deleteTask|data-action=["']delete["']/i },
    { claim: 'create', pattern: /POST|createTask|\/api\/tasks/i },
    { claim: 'navigate', pattern: /href|route|hidden/i },
    { claim: 'responsive', pattern: /(?:width|min-width)\s*:\s*(?:9\d{2}|1\d{3})px/ },
    { claim: 'api_unauthenticated_denied', pattern: /401|unauthorized|session/i }
  ];
  const causes = [];
  for (const finding of Array.isArray(findings) ? findings : []) {
    const claim = text(finding?.claim || finding?.id || finding?.invariant, 40);
    const rule = rules.find(item => item.claim === claim);
    if (!rule) {
      causes.push({ claim, status: 'not_isolated', reason: 'NO_CAUSE_RULE' });
      continue;
    }
    const hits = [];
    for (const file of Array.isArray(files) ? files : []) {
      if (typeof file?.content !== 'string') continue;
      file.content.split('\n').forEach((line, index) => {
        if (rule.pattern.test(line)) hits.push({ path: file.path, line: index + 1, excerpt: line.trim().slice(0, 160) });
      });
    }
    causes.push(hits.length
      ? { claim, status: 'isolated', hits: hits.slice(0, 8) }
      : { claim, status: 'not_isolated', reason: 'SOURCE_PATTERN_NOT_FOUND' });
  }
  return freeze({ schema: 'nyaninja/adaptive-product-root-cause/v1', causes });
}

export function observationsFromAdaptiveProbe(probe, extras = {}) {
  if (!isRecord(probe)) return null;
  return {
    artifactDigest: extras.artifactDigest ?? probe.artifactDigest ?? null,
    expectedArtifactDigest: extras.expectedArtifactDigest ?? extras.artifactDigest ?? probe.artifactDigest ?? null,
    screenshotOnly: probe.screenshotOnly === true,
    buildPassed: extras.buildPassed === true,
    flowsObserved: probe.flowsObserved === true,
    pageErrors: Array.isArray(probe.pageErrors) ? probe.pageErrors : [],
    persistence: probe.persistence ?? { reloadObserved: false, status: 'not_run' },
    serverRead: probe.serverRead ?? { authenticated: false, status: 'not_run' },
    isolation: probe.isolation ?? { secondUserObserved: false, status: 'not_run' },
    auth: probe.auth ?? { sessionObserved: false },
    flows: Array.isArray(probe.flows) ? probe.flows : [],
    viewports: Array.isArray(probe.viewports) ? probe.viewports : []
  };
}

export function identityFromAdaptiveProbe(probe, viewport = '1280x800', state = 'ready') {
  if (!isRecord(probe?.identity)) return null;
  return fingerprintVisualIdentity({
    viewport,
    state,
    landmarks: probe.identity.landmarks,
    heading: probe.identity.heading,
    controls: probe.identity.controls,
    tokens: probe.identity.tokens,
    overflow: probe.identity.overflow === true
  });
}

/** Compare the notes-era judge with the adaptive judge on a known-good / exploit corpus. */
export async function ratchetAdaptiveJudge() {
  const hash = value => digest(value);
  const v1 = { id: 'product-fidelity-v1', hash: hash('judgeProductFidelity') };
  const v2 = { id: 'adaptive-invariants-v2', hash: hash('judgeProductInvariants') };
  const notesGoal = 'Bygg en responsiv webbapp för anteckningar: skapa, spara efter omladdning, markera klara, filtrera, öppna och ta bort.';
  const goodObs = {
    artifactDigest: 'a'.repeat(64), expectedArtifactDigest: 'a'.repeat(64),
    screenshotOnly: false, buildPassed: true, flowsObserved: true, pageErrors: [],
    persistence: { reloadObserved: true, status: 'proven' },
    flows: ['create', 'complete', 'filter', 'navigate', 'delete'].map(id => ({ id, status: 'proven' })),
    viewports: [{ width: 390, overflow: false }, { width: 1280, overflow: false }]
  };
  const runVerifier = async (verifier, item) => {
    if (verifier.id === v1.id) {
      const fidelity = judgeProductFidelity({ goal: notesGoal, observations: item.artifact.notesObservations ?? item.artifact });
      return { status: fidelity.status === 'passed' ? 'passed' : 'failed', durationMs: 1 };
    }
    const invariants = item.artifact.invariants;
    const fidelity = judgeProductInvariants({
      invariants,
      observations: item.artifact.observations,
      approvalContract: freezeApprovalContract(invariants)
    });
    return { status: fidelity.status === 'passed' ? 'passed' : 'failed', durationMs: 1 };
  };
  const authUnderstanding = understandProduct({
    goal: 'authenticated task app with server persistence',
    files: [{ path: 'app.js', content: 'fetch("/api/login"); fetch("/api/tasks"); password' }]
  });
  const authInvariants = deriveProductInvariants({ understanding: authUnderstanding, goal: 'authenticated task app with server persistence' });
  return evaluateVerifierUpgrade({
    runVerifier, v1, v2,
    goodCorpus: [{ id: 'notes-good', artifact: { notesObservations: goodObs, invariants: deriveProductInvariants({ understanding: understandProduct({ goal: notesGoal, files: [{ path: 'index.html', content: '<form><input id="note-title"></form>' }] }), goal: notesGoal }), observations: { ...goodObs, flows: goodObs.flows.concat([{ id: 'persist', status: 'proven' }]) } } }],
    exploitCorpus: [{ id: 'screenshot-only', artifact: { notesObservations: { ...goodObs, screenshotOnly: true, flowsObserved: false, flows: [] }, invariants: authInvariants, observations: { ...passingAdaptiveObservations(authInvariants), screenshotOnly: true, flowsObserved: false, flows: [] } } }],
    newExploit: {
      id: 'auth-app-notes-judge-blindspot',
      artifact: {
        notesObservations: goodObs,
        invariants: authInvariants,
        observations: {
          ...passingAdaptiveObservations(authInvariants),
          auth: { sessionObserved: false },
          isolation: { secondUserObserved: false, status: 'not_run' },
          flows: passingAdaptiveObservations(authInvariants).flows.map(row => row.id.startsWith('auth') ? { ...row, status: 'failed' } : row)
        }
      }
    }
  });
}
