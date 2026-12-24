import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractProductClaims, judgeProductFidelity, runProductSelfAttack,
  createProductLoopGuard, planNextProductStrategy, fingerprintVisualIdentity,
  compareProductVisualIdentity, compareDesignExperiments, isolateProductRootCause,
  productRealityFeedback, PRODUCT_REALITY_SCHEMA
} from '../src/reality/product-reality-loop.mjs';
import { buildProductFlowProbeCode, runProductFlowProbe } from '../src/adapters/browser/product-flow-probe.mjs';

const GOAL = 'Bygg en responsiv webbapp för anteckningar: skapa, spara efter omladdning, markera klara, filtrera, öppna och ta bort.';
const digest = 'a'.repeat(64);

function passing() {
  return {
    artifactDigest: digest,
    expectedArtifactDigest: digest,
    screenshotOnly: false,
    buildPassed: true,
    flowsObserved: true,
    pageErrors: [],
    persistence: { reloadObserved: true, status: 'proven' },
    flows: [
      { id: 'create', status: 'proven' },
      { id: 'complete', status: 'proven' },
      { id: 'filter', status: 'proven' },
      { id: 'navigate', status: 'proven' },
      { id: 'delete', status: 'proven' }
    ],
    viewports: [
      { width: 390, overflow: false, flowsProven: true },
      { width: 1280, overflow: false, flowsProven: true }
    ]
  };
}

test('extracts observable product claims from the owner goal', () => {
  const claims = extractProductClaims(GOAL).map(row => row.id);
  for (const id of ['create', 'persist', 'complete', 'filter', 'delete', 'navigate', 'responsive']) {
    assert.ok(claims.includes(id), id);
  }
});

test('product flow probe rejects credentialed or non-http artifact URLs', async () => {
  assert.throws(() => buildProductFlowProbeCode('https://user:pass@example.test/app'), /PRODUCT_FLOW_PROBE_URL_INVALID/);
  assert.throws(() => buildProductFlowProbeCode('file:///tmp/index.html'), /PRODUCT_FLOW_PROBE_URL_INVALID/);
  const missing = await runProductFlowProbe({});
  assert.equal(missing.status, 'not_run');
});

test('judge stays fail-closed without observations, reload or a second viewport', () => {
  assert.equal(judgeProductFidelity({ goal: GOAL }).status, 'not_run');
  const noReload = passing();
  noReload.persistence = { reloadObserved: false, status: 'proven' };
  assert.notEqual(judgeProductFidelity({ goal: GOAL, observations: noReload }).status, 'passed');
  const desktopOnly = passing();
  desktopOnly.viewports = [{ width: 1280, overflow: false, flowsProven: true }];
  assert.notEqual(judgeProductFidelity({ goal: GOAL, observations: desktopOnly }).status, 'passed');
});

test('screenshot-only, build success and stale artifacts cannot pass product fidelity', () => {
  const shot = passing();
  shot.screenshotOnly = true;
  assert.notEqual(judgeProductFidelity({ goal: GOAL, observations: shot }).status, 'passed');
  const buildOnly = passing();
  buildOnly.flowsObserved = false;
  buildOnly.flows = [];
  assert.notEqual(judgeProductFidelity({ goal: GOAL, observations: buildOnly }).status, 'passed');
  const stale = passing();
  stale.expectedArtifactDigest = 'b'.repeat(64);
  assert.notEqual(judgeProductFidelity({ goal: GOAL, observations: stale }).status, 'passed');
});

test('complete real-user observations can pass without a numeric quality score', () => {
  const result = judgeProductFidelity({ goal: GOAL, observations: passing() });
  assert.equal(result.status, 'passed');
  assert.equal(result.schema, PRODUCT_REALITY_SCHEMA);
  assert.equal('score' in result, false);
  assert.equal(result.authority, 'advisory_only');
});

test('self-attack treats false accepts as verifier defects and keeps a positive control', () => {
  const report = runProductSelfAttack({ goal: GOAL });
  assert.equal(report.gaps.length, 0);
  assert.equal(report.positiveAccepted, true);
  assert.equal(report.rejected, report.adversarial);
  assert.equal('health' in report, false);
});

test('loop guard rotates after repeated identical failures on the same digest', () => {
  const guard = createProductLoopGuard({ maxAttemptsPerSignature: 2, maxTotalSteps: 8 });
  const attempt = { signature: 'persist|filter', sourceDigest: digest, passed: false, hasNewEvidence: false };
  planNextProductStrategy(guard, attempt);
  planNextProductStrategy(guard, attempt);
  const third = planNextProductStrategy(guard, attempt);
  assert.equal(third.loopDetected, true);
  assert.equal(third.action, 'rotate-strategy');
});

test('visual identity ignores dynamic copy and flags overflow drift', () => {
  const baseline = fingerprintVisualIdentity({
    viewport: 390, state: 'list', landmarks: ['header', 'nav', 'main'], heading: 'Anteckningar som stannar kvar',
    controls: ['Alla', 'Spara anteckning'], tokens: { accent: '#0f6e56' }, overflow: false
  });
  const same = fingerprintVisualIdentity({
    viewport: 390, state: 'list', landmarks: ['main', 'header', 'nav'], heading: 'Anteckningar som stannar kvar',
    controls: ['Spara anteckning', 'Alla'], tokens: { accent: '#0f6e56' }, overflow: false
  });
  assert.equal(compareProductVisualIdentity({ baseline, candidate: same }).status, 'unchanged');
  const overflow = fingerprintVisualIdentity({ ...baseline, overflow: true, landmarks: baseline.landmarks, controls: baseline.controls, tokens: baseline.tokens });
  assert.equal(compareProductVisualIdentity({ baseline, candidate: overflow }).status, 'regressed');
});

test('design experiments require isolated workspaces and measured metrics', () => {
  const baseline = {
    workspaceDigest: 'a'.repeat(64),
    metrics: { flowsProven: 5, overflowIssues: 1, contrastIssues: 0, requirementGaps: 2, lcpMs: 800 }
  };
  const compared = compareDesignExperiments({
    baseline,
    candidates: [{
      id: 'split', isolated: true, workspaceDigest: 'b'.repeat(64),
      metrics: { flowsProven: 7, overflowIssues: 0, contrastIssues: 0, requirementGaps: 0, lcpMs: 700 }
    }]
  });
  assert.equal(compared.status, 'compared');
  assert.equal(compared.recommendation, 'review_candidate');
  assert.equal('score' in compared, false);
  const rejected = compareDesignExperiments({
    baseline,
    candidates: [{ id: 'same-tree', isolated: false, workspaceDigest: 'c'.repeat(64), metrics: baseline.metrics }]
  });
  assert.equal(rejected.candidates[0].status, 'not_run');
});

test('root-cause isolation binds failed claims to source lines', () => {
  const isolated = isolateProductRootCause({
    findings: [{ claim: 'persist' }, { claim: 'responsive' }],
    files: [
      { path: 'app.js', content: "const STORAGE_WRITE_KEY = 'atelje-notes-draft';\n" },
      { path: 'styles.css', content: '.shell { width: 1200px; }\n' }
    ]
  });
  assert.equal(isolated.causes[0].status, 'isolated');
  assert.equal(isolated.causes[1].status, 'isolated');
});

test('product reality feedback asks to re-verify after a workspace change', () => {
  const rows = [{
    kind: 'tool', name: 'project_build',
    output: { workspaceRevision: 3, productReality: { schema: PRODUCT_REALITY_SCHEMA, status: 'failed', unproven: ['persist'] } }
  }];
  assert.equal(productRealityFeedback(rows, 3).next, 'diagnose');
  assert.equal(productRealityFeedback(rows, 4).next, 'verify_changed_source');
});


test('product feedback connects exact rendered design findings without claiming aesthetic quality', () => {
  const digest = 'a'.repeat(64);
  const output = {workspaceRevision:3,artifactManifest:{artifactDigest:digest},
    productReality:{schema:PRODUCT_REALITY_SCHEMA,status:'passed'},
    browserEvidence:{artifactDigest:digest,status:'inspected',screenshotCaptured:true,
      designAudit:{status:'issues_found',issues:[{code:'DESIGN_HORIZONTAL_OVERFLOW',viewport:'mobile'}],fixes:[]}}};
  const rows = [{kind:'tool',name:'project_build',output}];
  const feedback = productRealityFeedback(rows,3);
  assert.equal(feedback.next,'diagnose');
  assert.equal(feedback.visualReview.aestheticQuality,'not_assessed');
  assert.equal(productRealityFeedback(rows,4).next,'verify_changed_source');
  output.browserEvidence.artifactDigest = 'b'.repeat(64);
  assert.equal(productRealityFeedback(rows,3).next,'review');
});
