import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCreativeAcceptanceLevels } from '../src/core/creative-acceptance-levels.mjs';
import { judgeCreativeRevision } from '../src/core/creative-revision-loop.mjs';

const ready = {
  visualQuality: 'passed', independentVisualAssessment: 'passed',
  animationQuality: 'passed', requirementSatisfaction: 'passed',
  technicalArtifactValidity: 'passed', productionReadiness: 'passed'
};

test('a visual pass needs an independent pass regardless of technical status', () => {
  for (const technicalArtifactValidity of ['passed', 'failed', 'not_run']) {
    const { levels } = projectCreativeAcceptanceLevels({
      ...ready, technicalArtifactValidity, independentVisualAssessment: 'not_run'
    });
    assert.equal(levels.visualQuality, 'not_run');
    assert.equal(levels.productionReadiness, 'not_run');
  }
});

test('readiness requires technical validity even with independent visual evidence', () => {
  for (const technicalArtifactValidity of ['failed', 'unknown', 'not_run', 'needs_human']) {
    assert.equal(projectCreativeAcceptanceLevels({ ...ready, technicalArtifactValidity }).levels.productionReadiness, 'not_run');
  }
  assert.equal(projectCreativeAcceptanceLevels(ready).levels.productionReadiness, 'passed');
});

function pair() {
  const before = { sceneDigest: 'a'.repeat(64), defects: [{}], workspaceRevision: 1,
    views: [{ status: 'measured', view: 'front', sha256: 'b'.repeat(64) }] };
  const after = { sceneDigest: 'c'.repeat(64), defects: [], workspaceRevision: 2,
    views: [{ status: 'measured', view: 'front', sha256: 'd'.repeat(64) }] };
  const verdict = (obs, status) => ({
    sceneDigest: obs.sceneDigest, renderSha256: [obs.views[0].sha256], assessedRenders: obs.views.map(v => ({ view: v.view, sha256: v.sha256 })), workspaceRevision: obs.workspaceRevision,
    independentVisualAssessment: status, visualQuality: status
  });
  return { before, after, significant: true,
    independentBefore: verdict(before, 'failed'), independentAfter: verdict(after, 'passed') };
}

test('a paired assessment can demonstrate improvement', () => {
  assert.equal(judgeCreativeRevision(pair()).accepted, true);
});

test('incomplete or contradictory comparisons never certify improvement', () => {
  for (const mutate of [
    p => { p.independentBefore = null; },
    p => { p.independentAfter = null; },
    p => { p.independentAfter.workspaceRevision = 1; },
    p => { p.independentAfter.sceneDigest = p.before.sceneDigest; },
    p => { p.independentAfter.assessedRenders = p.independentBefore.assessedRenders; },
    p => { p.independentAfter.independentVisualAssessment = 'failed'; },
    p => { p.after.views[0].view = 'side'; },
    p => { p.after.views[0].status = 'failed'; },
    p => { p.after.defects = [{}, {}]; }
  ]) {
    const input = pair();
    mutate(input);
    assert.equal(judgeCreativeRevision(input).accepted, false, String(mutate));
  }
});
