import test from 'node:test';
import assert from 'node:assert/strict';
import { composeRenderReuseIdentity, inspectRenderReuse } from '../src/core/render-reuse.mjs';
import { assessAcquiredCapabilityValidity } from '../src/core/capability-validity.mjs';
import { proposeApplicationTechnique, techniqueApplicability } from '../src/core/application-learning.mjs';
import { assessCreativeVisualsIndependently, CREATIVE_CRITIC_DIMENSIONS } from '../src/core/creative-visual-critic.mjs';
import { exposeToolSchemas } from '../src/core/tool-schema-exposure.mjs';

const sha = 'a'.repeat(64), another = 'b'.repeat(64);
const rendered = (size = 256) => composeRenderReuseIdentity({
  inputSha256: sha, view: 'front', environmentDigest: another,
  implementationId: 'render-v1', width: size, height: size
});
const record = { ...rendered(256), artifactSha256: sha, artifactSize: 1024 };

test('render reuse rejects a changed resolution even when scene and camera match', () => {
  assert.equal(inspectRenderReuse(record, rendered(256), { sha256: sha, size: 1024 }).reuse, true);
  assert.equal(inspectRenderReuse(record, rendered(256)).reason, 'RENDER_REUSE_ARTIFACT_UNOBSERVED');
  assert.deepEqual(inspectRenderReuse(record, rendered(2048)).reason, 'RENDER_REUSE_DIMENSIONS_CHANGED');
  assert.equal(inspectRenderReuse({ ...record, width: undefined }, rendered(256)).reuse, false);
  assert.equal(inspectRenderReuse({ ...record, digest: another }, rendered(256)).reason, 'RENDER_REUSE_IDENTITY_CHANGED');
  assert.equal(inspectRenderReuse(record, rendered(256), { sha256: another, size: 1024 }).reuse, false);
});

test('environment-bound capabilities require both current and previous environment evidence', () => {
  const pkg = { executableDigest: sha, environmentDigest: another };
  // Existing digest-bound capabilities remain eligible when genome observation
  // is not part of this evaluation; caller still checks exact environment digest.
  assert.equal(assessAcquiredCapabilityValidity({ pkg }).applicable, true);
  const missing = assessAcquiredCapabilityValidity({ pkg, environmentGenome: { schema: 'observed' } });
  assert.equal(missing.applicable, false);
  assert.equal(missing.status, 'needs_reverification');
  assert.equal(missing.reason, 'ENVIRONMENT_IDENTITY_MISSING');
  assert.equal(assessAcquiredCapabilityValidity({ pkg, previousGenome: { schema: 'stored' } }).applicable, false);
  assert.equal(assessAcquiredCapabilityValidity({ pkg: { executableDigest: sha } }).applicable, true);
});

test('version-bound technique cannot claim applicability without a current toolchain version', () => {
  const technique = proposeApplicationTechnique({
    applicationId: 'app', operationId: 'op', evidenceDigests: [sha], toolchainVersion: '1.2.3'
  });
  assert.equal(techniqueApplicability(technique, { applicationId: 'app' }).reason, 'TOOLCHAIN_VERSION_UNKNOWN');
  assert.equal(techniqueApplicability(technique, { applicationId: 'app', toolchainVersion: '2.0.0' }).reason, 'TOOLCHAIN_MISMATCH');
  assert.equal(techniqueApplicability(technique, { applicationId: 'app', toolchainVersion: '1.2.3' }).applicable, true);
});

test('the model-visible compact schema preserves conditional, tuple and bound constraints', () => {
  const schema = {
    type: 'object', additionalProperties: false, required: ['action'],
    oneOf: [{ properties: { action: { const: 'add' } } }, { properties: { action: { const: 'remove' } } }],
    properties: {
      action: { type: 'string', description: 'A'.repeat(150) },
      args: { type: 'array', minItems: 2, maxItems: 4, prefixItems: [{ type: 'integer' }, { type: 'string' }] },
      options: { anyOf: [{ type: 'null' }, { type: 'object', dependentRequired: { x: ['y'] } }] }
    }
  };
  const [tool] = exposeToolSchemas([{ name: 'generic_tool', description: 'X'.repeat(230), inputSchema: schema }], { contextPressure: true });
  assert.deepEqual(tool.inputSchema.oneOf, schema.oneOf);
  assert.equal(tool.inputSchema.properties.args.minItems, 2);
  assert.deepEqual(tool.inputSchema.properties.args.prefixItems, schema.properties.args.prefixItems);
  assert.deepEqual(tool.inputSchema.properties.options.anyOf, schema.properties.options.anyOf);
  assert.equal(tool.inputSchema.properties.action.description.length, 80);
});

test('visual success cannot be attested when generator identity is absent', () => {
  const render = { view: 'front', sha256: sha };
  const verdict = assessCreativeVisualsIndependently({
    renders: [render], assessedRenders: [render],
    sceneDigest: sha, workspaceRevision: 7,
    assessmentSceneDigest: sha, assessmentWorkspaceRevision: 7,
    assessorId: 'reviewer', generatorId: null,
    assessment: {
      visualQuality: 'passed',
      dimensions: Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, 'passed'])),
      findings: []
    }
  });
  assert.notEqual(verdict.status, 'passed');
  assert.equal(verdict.reason, 'GENERATOR_CANNOT_ATTEST_AESTHETICS');
});
