import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createChatAssetTools } from '../src/core/chat-asset-tools.mjs';
import { createMissionReplaySnapshot } from '../src/core/mission-replay-projection.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { composeAdaptiveResourcePlan } from '../src/runner/chat-policy.mjs';
import { constructionFeedback } from '../src/core/construction-finish-guard.mjs';
import { parseGlbPreviewManifest } from '../src/runner/glb-preview-manifest.mjs';
import { acceptGlbPreviewDelivery } from '../src/runner/glb-preview-delivery.mjs';
import { redactSensitiveText } from '../src/core/secret-redaction.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function coordinatorFor(assets) {
  return {
    async listProjectAssets() { return assets; },
    async getProjectAsset({ assetId }) { return assets.find(asset => asset.assetId === assetId) ?? null; },
    async putProjectAsset(input) {
      const row = {
        ...input,
        sha256: createHash('sha256').update(input.bytes).digest('hex'),
        size: input.bytes.byteLength,
        version: 1,
        objectKey: 'obj-' + input.assetId
      };
      assets.push(row);
      return row;
    }
  };
}

test('stored GLB preview publishes exact PNG bytes without changing the candidate hash', async () => {
  const glb = Buffer.from('glTF-preview-fixture');
  const candidateSha256 = createHash('sha256').update(glb).digest('hex');
  const candidateId = 'candidate-previewfixture000000000001';
  const assets = [{
    assetId: candidateId, path: 'public/assets/' + candidateId + '.glb',
    contentType: 'model/gltf-binary', sha256: candidateSha256, size: glb.length,
    objectKey: 'obj-candidate', scope: 'product'
  }];
  const imageSha256 = createHash('sha256').update(PNG).digest('hex');
  const tools = createChatAssetTools({
    projectId: 'a'.repeat(32),
    projectCoordinator: coordinatorFor(assets),
    bucket: {
      async get(objectKey) {
        const asset = assets.find(item => item.objectKey === objectKey);
        const bytes = asset?.assetId === candidateId ? glb : PNG;
        return { async arrayBuffer() { return bytes; } };
      }
    },
    renderStoredGlbPreview: async ({ candidateSha256: requested, view }) => {
      assert.equal(requested, candidateSha256);
      assert.equal(view, 'three-quarter');
      return {
        status: 'rendered',
        imageBase64: PNG.toString('base64'),
        imageSha256,
        frame: 1,
        camera: 'PreviewCamera',
        renderEngine: 'CYCLES',
        blenderVersion: '4.0.0',
        width: 384,
        height: 384
      };
    }
  });
  const preview = tools.find(tool => tool.name === 'chat_asset_render_preview');
  const result = await preview.execute({ candidateId, candidateSha256 });
  assert.equal(result.status, 'passed');
  assert.equal(result.candidateSha256, candidateSha256);
  assert.equal(result.candidateUnchanged, true);
  assert.equal(result.sha256, imageSha256);
  assert.equal(result.renderingProvenance, 'blender_glb_import');
  assert.equal(result.visualQuality, 'not_run');
  assert.equal(assets.find(asset => asset.assetId === candidateId).sha256, candidateSha256);
  const evidence = tools.find(tool => tool.name === 'chat_asset_render_evidence');
  const verified = await evidence.execute({ candidateId, candidateSha256, viewIds: [result.assetId] });
  assert.equal(verified.inputEvidence, 'verified');
  assert.deepEqual(verified.suppliedViewIds, [result.assetId]);
});

test('render evidence still fails closed when no raster view is stored', async () => {
  const glb = Buffer.from('glTF-preview-fixture');
  const candidateSha256 = createHash('sha256').update(glb).digest('hex');
  const candidateId = 'candidate-previewfixture000000000002';
  const assets = [{
    assetId: candidateId, path: 'public/assets/' + candidateId + '.glb',
    contentType: 'model/gltf-binary', sha256: candidateSha256, size: glb.length,
    objectKey: 'obj-candidate', scope: 'product'
  }];
  const tools = createChatAssetTools({
    projectId: 'a'.repeat(32),
    projectCoordinator: coordinatorFor(assets),
    bucket: { async get() { return { async arrayBuffer() { return glb; } }; } }
  });
  await assert.rejects(
    () => tools.find(tool => tool.name === 'chat_asset_render_evidence').execute({
      candidateId, candidateSha256, viewIds: ['render-missing']
    }),
    /RENDER_VIEW_UNAVAILABLE/
  );
});

test('Mission Replay exposes a failed tool code and safe asset identity', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'replay-tool-failure-run',
    projectId: 'project-alpha',
    missionId: 'mission-alpha'
  });
  await runtime.journal.append({
    kind: 'tool', name: 'chat_asset_render_evidence', status: 'failed',
    input: {
      missionId: 'mission-alpha',
      candidateId: 'candidate-fc7d7a1f044aa20f683d8fd01b625208',
      candidateSha256: 'b'.repeat(64),
      viewIds: ['front'],
      secretNote: 'must-not-leak'
    },
    output: { error: 'RENDER_VIEW_UNAVAILABLE', failureCode: 'RENDER_VIEW_UNAVAILABLE', classification: 'execution_failed' }
  });
  const snapshot = await createMissionReplaySnapshot({ journal: runtime.journal, missionId: 'mission-alpha' });
  assert.deepEqual(snapshot.items[0].diagnostic, {
    failureCode: 'RENDER_VIEW_UNAVAILABLE',
    candidateId: 'candidate-fc7d7a1f044aa20f683d8fd01b625208',
    candidateSha256: 'b'.repeat(64),
    viewIds: ['front']
  });
  assert.equal(JSON.stringify(snapshot).includes('must-not-leak'), false);
});

test('construction budget pressure keeps preview tools and the rest of the authorized catalog', () => {
  const tools = [
    { name: 'chat_asset_render_preview', description: 'preview', capabilities: ['process.execute'] },
    { name: 'chat_asset_inspect', description: 'inspect', capabilities: ['workspace.read'] },
    { name: 'browser_act', description: 'browser', capabilities: ['browser.act'] },
    { name: 'github_inspect_public_source', description: 'github', capabilities: ['github.read'] },
    { name: 'game_asset_generate', description: 'image', capabilities: ['image.generate'] }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Create an original animated creature and a rendered preview',
    budgetPressure: true
  });
  assert.deepEqual(focused.map(tool => tool.name).sort(), tools.map(tool => tool.name).sort());
  assert.equal(focused.some(tool => tool.name === 'chat_asset_render_preview'), true);
  assert.equal(focused.some(tool => tool.name === 'chat_asset_inspect'), true);
});

test('preview delivery accepts the rendered files even when terminal redaction rewrites the manifest path', () => {
  const png = PNG;
  const encoded = png.toString('base64');
  const candidateSha256 = 'b'.repeat(64);
  const manifest = {
    schema: 'nyaninja/glb-preview/v1',
    glbSha256: candidateSha256,
    imageSha256: createHash('sha256').update(png).digest('hex'),
    sourceSha256: createHash('sha256').update(encoded).digest('hex'),
    sourcePath: 'assets/preview/' + candidateSha256 + '/preview.b64',
    frame: 1,
    camera: 'PreviewCamera',
    renderEngine: 'CYCLES',
    blenderVersion: '3.4.1',
    width: 1,
    height: 1
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const encodedBytes = Buffer.from(encoded);
  const file = bytes => ({
    contentBase64: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex')
  });
  const accepted = acceptGlbPreviewDelivery({
    candidateSha256,
    manifestFile: file(manifestBytes),
    encodedFile: file(encodedBytes)
  });
  assert.equal(accepted.status, 'rendered');
  assert.equal(accepted.imageSha256, manifest.imageSha256);
  assert.equal(accepted.imageBase64, encoded);
  const redacted = redactSensitiveText(JSON.stringify(manifest));
  assert.notEqual(redacted, JSON.stringify(manifest));
  assert.equal(parseGlbPreviewManifest(redacted + '\nBlender quit\n')?.sourceSha256, manifest.sourceSha256);
  assert.equal(acceptGlbPreviewDelivery({ candidateSha256, manifestFile: file(manifestBytes), encodedFile: null }).reason, 'GLB_PREVIEW_FILE_MISSING');
});

test('preview delivery accepts PNG bytes captured from the same execution', () => {
  const candidateSha256 = 'a'.repeat(64);
  const manifest = {
    schema: 'nyaninja/glb-preview/v1',
    glbSha256: candidateSha256,
    imageSha256: createHash('sha256').update(PNG).digest('hex'),
    sourceSha256: createHash('sha256').update(PNG).digest('hex'),
    sourcePath: 'assets/preview/' + candidateSha256 + '/preview.png',
    imageBytes: PNG.length,
    contentType: 'image/png'
  };
  const file = bytes => ({
    contentBase64: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length
  });
  const accepted = acceptGlbPreviewDelivery({
    candidateSha256,
    manifestFile: file(Buffer.from(JSON.stringify(manifest))),
    imageFile: file(PNG)
  });
  assert.equal(accepted.status, 'rendered');
  assert.equal(accepted.imageSha256, manifest.imageSha256);
  assert.equal(accepted.contentType, 'image/png');
  const truncated = file(PNG);
  truncated.size = PNG.length + 1;
  assert.equal(acceptGlbPreviewDelivery({
    candidateSha256,
    manifestFile: file(Buffer.from(JSON.stringify(manifest))),
    imageFile: truncated
  }).reason, 'GLB_PREVIEW_FILE_MISSING');
  const corrupted = Buffer.from(PNG);
  corrupted[20] ^= 0xff;
  assert.equal(acceptGlbPreviewDelivery({
    candidateSha256,
    manifestFile: file(Buffer.from(JSON.stringify(manifest))),
    imageFile: file(corrupted)
  }).reason, 'GLB_PREVIEW_OUTPUT_INVALID');
});

test('preview publication captures rendered files inside the same terminal execution', async () => {
  const api = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  const agent = await readFile(new URL('../src/runner/nyaninja-execution-agent.mjs', import.meta.url), 'utf8');
  assert.match(api, /capturePaths = \[previewRoot \+ 'manifest\.json', previewRoot \+ 'preview\.png'\]/);
  assert.match(api, /preview\.png/);
  assert.match(api, /result\?\.capturedFiles/);
  assert.doesNotMatch(api, /readContainerFileQueued/);
  assert.match(agent, /validateCapturePaths\(input\?\.capturePaths\)/);
  assert.match(agent, /capturedFiles\.push\(\{ \.\.\.captured, path \}\)/);
  assert.match(agent, /capturePaths\.length \? \{ capturedFiles, captureError, captureManifest \}/);
  assert.doesNotMatch(agent, /readContainerFileQueued/);
  assert.match(api, /capturedFiles, captureError, \.\.\.publicResult/);
});

test('preview manifest parser ignores the Blender quit trailer', () => {
  const manifest = {
    schema: 'nyaninja/glb-preview/v1',
    glbSha256: 'b'.repeat(64),
    imageSha256: 'c'.repeat(64),
    sourceSha256: 'd'.repeat(64)
  };
  const stdout = [
    'glTF import finished in 0.01s',
    JSON.stringify(manifest),
    '',
    'Blender quit'
  ].join('\n');
  assert.deepEqual(parseGlbPreviewManifest(stdout), manifest);
  assert.equal(parseGlbPreviewManifest('Blender quit\n'), null);
});

test('constrained construction delivery uses the economy model without raising the ceiling', () => {
  const plan = composeAdaptiveResourcePlan({
    message: 'Create an original animated 3D creature with a rendered preview.',
    remainingUsd: 0.54
  });
  assert.equal(plan.model, 'grok-4.3');
  assert.equal(plan.maxOutputTokens, 2048);
  assert.equal(plan.raisesBudgetCeiling, false);
  const hints = constructionFeedback([
    { kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'a', sha256: 'a'.repeat(64) } } },
    { kind: 'tool', name: 'chat_asset_inspect', status: 'ok', output: { assetId: 'a', sha256: 'a'.repeat(64) } }
  ], 'Skapa en interaktiv 3D-modell med gånganimation och rendered preview', ['chat_asset_render_preview', 'chat_asset_revision_brief'], { remainingUsd: 0.54 });
  assert.deepEqual(hints.toolHints, ['chat_asset_render_preview']);
});
