import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CREATIVE_CRITIC_DIMENSIONS, assessCreativeVisualsIndependently } from '../src/core/creative-visual-critic.mjs';
import { creativeRealityFeedback } from '../src/core/creative-reality-feedback.mjs';
import { createCreativeVisualAssessor, renderDataUrl } from '../src/runner/creative-visual-assessor.mjs';

const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const renders = ['front', 'side'].map(view => ({ view, sha256 }));
const images = renders.map(render => ({ ...render, dataUrl: renderDataUrl(bytes) }));
const sceneDigest = 'a'.repeat(64);
const workspaceRevision = 7;
const assessment = { visualQuality: 'passed', dimensions: Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, 'passed'])), findings: [] };
const input = { renders, images, sceneDigest, workspaceRevision };
function mockedAssessor() {
  const calls = { reserve: 0, fetch: 0, settle: 0 };
  const assess = createCreativeVisualAssessor({
    apiKey: 'test-only',
    costBudget: {
      reserve: async () => { calls.reserve++; return { reserved: true }; },
      settle: async () => { calls.settle++; }
    },
    fetchImpl: async (_url, request) => {
      calls.fetch++;
      calls.body = JSON.parse(request.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(assessment) } }], usage: { cost_in_usd_ticks: 0 } }) };
    }
  });
  return { assess, calls };
}
function critic(extra = {}) {
  return assessCreativeVisualsIndependently({
    renders, sceneDigest, workspaceRevision, assessment,
    assessorId: 'independent', generatorId: 'operator',
    assessedRenders: renders, assessmentSceneDigest: sceneDigest,
    assessmentWorkspaceRevision: workspaceRevision, ...extra
  });
}
test('incomplete, duplicated, mislabelled and tampered images never reserve or call provider', async () => {
  for (const bad of [
    images.slice(0, 1),
    [images[0], images[0]],
    [images[0], { ...images[1], view: 'back' }],
    [images[0], { ...images[1], dataUrl: renderDataUrl(Buffer.from('tampered')) }]
  ]) {
    const { assess, calls } = mockedAssessor();
    const result = await assess({ ...input, images: bad });
    assert.equal(result.assessment, null);
    assert.deepEqual(calls, { reserve: 0, fetch: 0, settle: 0 });
  }
});
test('more than four views do not silently truncate independent evidence', async () => {
  const { assess, calls } = mockedAssessor();
  const many = ['front', 'side', 'back', 'ground', 'hero'].map(view => ({ ...images[0], view }));
  const result = await assess({ ...input, renders: many, images: many });
  assert.equal(result.assessment?.visualQuality, 'passed');
  assert.equal(calls.body.messages[0].content.filter(item => item.type === 'image_url').length, 5);
  const overflow = Array.from({ length: 13 }, (_, index) => ({ ...images[0], view: 'view' + index }));
  const refused = mockedAssessor();
  assert.equal((await refused.assess({ ...input, renders: overflow, images: overflow })).assessment, null);
  assert.equal(refused.calls.reserve, 0);
});
test('duplicate visual-assessor reservations never dispatch a second paid critic call', async () => {
  let fetches = 0;
  const assess = createCreativeVisualAssessor({
    apiKey: 'test-only',
    costBudget: {
      reserve: async () => ({ reserved: true, duplicate: true }),
      settle: async () => { throw new Error('must not settle'); }
    },
    fetchImpl: async () => { fetches++; return { ok: true, json: async () => ({}) }; }
  });
  const result = await assess(input);
  assert.equal(result.assessment, null);
  assert.equal(result.reason, 'MISSION_COST_CEILING_EXCEEDED');
  assert.equal(fetches, 0);
});
test('provider adapter binds actual images and original scene context outside model JSON', async () => {
  const { assess, calls } = mockedAssessor();
  const result = await assess(input);
  assert.deepEqual(result.assessedRenders, renders);
  assert.equal(result.sceneDigest, sceneDigest);
  assert.equal(result.workspaceRevision, workspaceRevision);
  assert.equal(calls.body.messages[0].content.filter(x => x.type === 'image_url').length, 2);
  assert.equal(calls.settle, 1);
  assert.equal(critic().status, 'passed');
});
test('critic rejects partial or stale assessment coverage rather than certifying unseen views', () => {
  for (const extra of [
    { assessedRenders: null },
    { assessedRenders: renders.slice(0, 1) },
    { assessmentSceneDigest: 'b'.repeat(64) },
    { assessmentWorkspaceRevision: 8 },
    { assessedRenders: [renders[0], renders[0]] }
  ]) {
    assert.equal(critic(extra).visualQuality, 'not_run');
  }
});
test('critic rejects a finding attributed to a view not seen by the assessor', () => {
  assert.equal(critic({ assessment: { ...assessment, findings: [{ dimension: 'silhouette', renderSha256: sha256, view: 'back', observation: 'unseen defect' }] } }).status, 'not_run');
});

test('Operator feedback cannot promote a naked or stale quality claim', () => {
  const output = {
    workspaceRevision, observation: { sceneDigest }, renders,
    independentVisualAssessment: 'passed', critic: critic()
  };
  const feedback = out => creativeRealityFeedback([{ kind: 'tool', name: 'application_visual_observe', status: 'ok', output: out }], workspaceRevision);
  assert.equal(feedback(output).visualQuality, 'passed');
  assert.equal(feedback({ ...output, critic: null }).visualQuality, 'not_run');
  assert.equal(feedback({ ...output, critic: { ...output.critic, sceneDigest: 'c'.repeat(64) } }).visualQuality, 'not_run');
  assert.equal(feedback({ ...output, renders: renders.slice(0, 1) }).visualQuality, 'not_run');
});
