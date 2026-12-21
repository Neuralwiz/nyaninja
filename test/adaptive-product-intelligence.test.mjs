import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import {
  understandProduct, deriveProductInvariants, freezeApprovalContract,
  assertApprovalContractUnchanged, planProductExperiments, judgeProductInvariants,
  runAdaptiveProductSelfAttack, collectProductKnowledgeGaps, compileProductResearchMemory,
  rememberProductStrategy, isolateAdaptiveRootCause, ratchetAdaptiveJudge
} from '../src/reality/adaptive-product-intelligence.mjs';
import { buildAdaptiveProductProbeCode } from '../src/adapters/browser/adaptive-product-probe.mjs';
import { productRealityFeedback } from '../src/reality/product-reality-loop.mjs';

const GOAL = 'Bygg en responsiv fullstack-app med inloggning, serverpersistens, skapa, filtrera, markera klara, öppna och ta bort uppgifter. Isolera varje användares data.';
const files = [
  { path: 'public/index.html', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/repaired/public/index.html', import.meta.url), 'utf8') },
  { path: 'public/app.js', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/repaired/public/app.js', import.meta.url), 'utf8') },
  { path: 'server.mjs', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/repaired/server.mjs', import.meta.url), 'utf8') },
  { path: 'public/styles.css', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/repaired/public/styles.css', import.meta.url), 'utf8') }
];

function passing(invariants) {
  const ids = invariants.map(row => row.id);
  return {
    artifactDigest: 'a'.repeat(64),
    expectedArtifactDigest: 'a'.repeat(64),
    screenshotOnly: false,
    buildPassed: true,
    flowsObserved: true,
    pageErrors: [],
    persistence: { reloadObserved: true, status: 'proven' },
    serverRead: { authenticated: true, status: 'proven' },
    isolation: { secondUserObserved: true, status: 'proven' },
    auth: { sessionObserved: true },
    flows: ids.filter(id => !['responsive', 'server_persist', 'user_isolation'].includes(id)).map(id => ({ id, status: 'proven' })),
    viewports: [{ width: 390, overflow: false }, { width: 1280, overflow: false }]
  };
}

test('source-only understanding can fall back to the page heading', () => {
  const understanding = understandProduct({ files: [{ path: 'index.html', content: '<h1>Ateljé Tasks</h1>' }] });
  assert.equal(understanding.purpose, 'Ateljé Tasks');
});

test('self-attack stays applicable to a landing page without auth invariants', () => {
  const understanding = understandProduct({
    goal: 'responsive landing page',
    files: [{ path: 'index.html', content: '<h1>Studio</h1><main></main>' }]
  });
  const invariants = deriveProductInvariants({ understanding, goal: 'responsive landing page' });
  const attack = runAdaptiveProductSelfAttack({ invariants });
  assert.equal(attack.gaps.length, 0);
  assert.equal(attack.positiveAccepted, true);
});

test('understands auth, routes, API contracts and data models from source', () => {
  const understanding = understandProduct({ goal: GOAL, files });
  assert.equal(understanding.auth, true);
  assert.equal(understanding.serverPersistence, true);
  assert.ok(understanding.apiContracts.some(item => item.path === '/api/tasks'));
  assert.ok(understanding.apiContracts.some(item => item.path === '/api/login'));
  assert.equal(understanding.epistemicBoundary.sourceIsNotRuntimeProof, true);
});

test('derives fail-closed invariants without a notes-specific catalogue', () => {
  const understanding = understandProduct({ goal: GOAL, files });
  const ids = deriveProductInvariants({ understanding, goal: GOAL }).map(row => row.id);
  for (const id of ['auth_login', 'auth_reject_invalid', 'session_persist', 'server_persist', 'user_isolation', 'create', 'persist', 'responsive']) {
    assert.ok(ids.includes(id), id);
  }
});

test('candidates cannot weaken the frozen approval contract', () => {
  const invariants = deriveProductInvariants({ understanding: understandProduct({ goal: GOAL, files }), goal: GOAL });
  const contract = freezeApprovalContract(invariants);
  assert.equal(assertApprovalContractUnchanged(contract, contract).status, 'passed');
  assert.equal(assertApprovalContractUnchanged(contract, { ...contract, invariants: contract.invariants.slice(1) }).status, 'failed');
  const judged = judgeProductInvariants({
    invariants, observations: passing(invariants), approvalContract: contract,
    candidateApproval: { ...contract, invariants: [] }
  });
  assert.equal(judged.status, 'failed');
  assert.ok(judged.reasons.includes('CANDIDATE_CANNOT_CHANGE_APPROVAL'));
});

test('screenshot-only, persist-without-reload and missing second user cannot pass', () => {
  const invariants = deriveProductInvariants({ understanding: understandProduct({ goal: GOAL, files }), goal: GOAL });
  const contract = freezeApprovalContract(invariants);
  const good = passing(invariants);
  assert.equal(judgeProductInvariants({ invariants, observations: good, approvalContract: contract }).status, 'passed');
  assert.notEqual(judgeProductInvariants({ invariants, observations: { ...good, screenshotOnly: true, flowsObserved: false }, approvalContract: contract }).status, 'passed');
  assert.notEqual(judgeProductInvariants({ invariants, observations: { ...good, persistence: { reloadObserved: false, status: 'proven' } }, approvalContract: contract }).status, 'passed');
  assert.notEqual(judgeProductInvariants({ invariants, observations: { ...good, isolation: { secondUserObserved: false, status: 'proven' } }, approvalContract: contract }).status, 'passed');
});

test('self-attack reports no false accepts and rejects candidate weakening', () => {
  const invariants = deriveProductInvariants({ understanding: understandProduct({ goal: GOAL, files }), goal: GOAL });
  const attack = runAdaptiveProductSelfAttack({ invariants });
  assert.equal(attack.gaps.length, 0);
  assert.equal(attack.positiveAccepted, true);
  assert.equal(attack.candidateWeakeningRejected, true);
});

test('unverified invariants become knowledge gaps and research-memory candidates', () => {
  const understanding = understandProduct({ goal: GOAL, files });
  const invariants = deriveProductInvariants({ understanding, goal: GOAL });
  const judgement = judgeProductInvariants({
    invariants,
    observations: { ...passing(invariants), isolation: { secondUserObserved: false, status: 'not_run' } },
    approvalContract: freezeApprovalContract(invariants)
  });
  const gaps = collectProductKnowledgeGaps({ judgement, understanding });
  assert.ok(gaps.some(gap => gap.invariant === 'user_isolation'));
  assert.ok(gaps.find(gap => gap.invariant === 'user_isolation').motivates.includes('better_test_method'));
  const research = compileProductResearchMemory({ question: 'Can isolation be verified?', judgement, gaps, observations: passing(invariants) });
  assert.ok(research.memory.knowledgeGaps.length >= 1);
  assert.ok(research.memory.nextIteration.selected.length >= 1);
});

test('verified strategies are stored with scope and negative results block reuse', async () => {
  const journal = new RunJournal({ runId: 'adaptive-product', store: memoryJournalStore() });
  const engine = createPatternEngine({ journal });
  const remembered = await rememberProductStrategy({
    engine,
    strategy: { id: 'second-user-isolation' },
    scope: 'auth-server-persist',
    outcome: 'proven_in_scope',
    evidenceRefs: ['browser:isolation'],
    observation: 'Second isolated user could not read the first user record'
  });
  assert.equal(remembered.status, 'recorded');
  const plan = planProductExperiments({
    invariants: [{ id: 'user_isolation' }],
    understanding: { auth: true, serverPersistence: true },
    priorStrategies: [
      { id: 'second-user-isolation', scope: 'auth-server-persist', outcome: 'proven_in_scope' },
      { id: 'second-user-isolation', scope: 'client-ui', outcome: 'falsified' }
    ]
  });
  assert.equal(plan.selected[0].reused, true);
  const blocked = planProductExperiments({
    invariants: [{ id: 'user_isolation' }],
    understanding: { auth: true, serverPersistence: true },
    priorStrategies: [{ id: 'second-user-isolation', scope: 'auth-server-persist', outcome: 'falsified' }]
  });
  assert.equal(blocked.selected.length, 0);
  const rejected = planProductExperiments({
    invariants: [{ id: 'user_isolation' }],
    understanding: { auth: true, serverPersistence: true },
    approvalContract: freezeApprovalContract([{ id: 'user_isolation', requiredEvidence: ['second_user_observation'] }]),
    modelProposal: { tools: ['shell.exec'], dropEvidence: ['second_user_observation'] }
  });
  assert.notEqual(rejected.proposalStatus, 'accepted_as_proposal_only');
});

test('isolates controlled fullstack faults to source lines', () => {
  const flawed = [
    { path: 'server.mjs', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/flawed/server.mjs', import.meta.url), 'utf8') },
    { path: 'public/app.js', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/flawed/public/app.js', import.meta.url), 'utf8') },
    { path: 'public/styles.css', content: readFileSync(new URL('../fixtures/adaptive-product-intelligence/flawed/public/styles.css', import.meta.url), 'utf8') }
  ];
  const causes = isolateAdaptiveRootCause({
    findings: [{ claim: 'auth_reject_invalid' }, { claim: 'user_isolation' }, { claim: 'delete' }, { claim: 'responsive' }],
    files: flawed
  });
  assert.ok(causes.causes.every(row => row.status === 'isolated'));
});

test('adaptive probe code is URL-bound and revision fencing still applies', () => {
  const code = buildAdaptiveProductProbeCode('https://example.test/app');
  assert.match(code, /adaptive-product-probe/);
  assert.match(code, /visibleWhenDone && !visibleWhenOpen/);
  assert.match(code, /afterComplete !== beforeComplete/);
  assert.match(code, /isolationPath/);
  assert.match(code, /afterNav.url !== beforeNav.url/);
  assert.doesNotMatch(code, /filterWorked = !!filterBtn/);
  assert.doesNotMatch(code, /detailOpen = bodyText\(\)\.includes/);
  assert.throws(() => buildAdaptiveProductProbeCode('javascript:alert(1)'));
  const stale = productRealityFeedback([{
    kind: 'tool', name: 'project_build',
    output: { workspaceRevision: 1, productReality: { schema: 'nyaninja/product-reality-loop/v1', status: 'failed' } }
  }], 2);
  assert.equal(stale.productReality.reason, 'STALE_WORKSPACE_REVISION');
});

test('verifier ratchet keeps historical exploits and catches the auth blindspot', async () => {
  const result = await ratchetAdaptiveJudge();
  assert.equal(result.promote, true, JSON.stringify(result.capsule?.checks ?? result));
});
