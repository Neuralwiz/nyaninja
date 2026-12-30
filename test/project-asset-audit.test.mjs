import test from 'node:test';
import assert from 'node:assert/strict';
import { auditProjectAssetUsage, collectBoundModelRuntimeEvidence, collectRenderedAnimationAssetEvidence, collectRenderedSpriteAssetEvidence, referencedProjectAssetPaths } from '../src/core/project-asset-audit.mjs';

const assets = [
  { assetId: 'hero-main', path: 'public/assets/hero-main.png', kind: 'character', sha256: 'a'.repeat(64), binding: { gameObjectId: 'hero' } }
];
const workspaceFiles = [
  { path: 'src/game.js', content: "const hero = new Image(); hero.src = '/assets/hero-main.png';" }
];
const artifactFiles = [
  { path: 'dist/index.html' },
  { path: 'dist/assets/hero-main.png' }
];

test('runtime animation evidence is collected only from actually drawn, hash-bound frames', () => {
  const frame = { assetId:'hero-walk-0', sha256:'a'.repeat(64), sequenceId:'hero-walk', frameIndex:0 };
  const stateWith = assets => ({
    render: { animationFrames: { player: { walk: { assets } } } }
  });
  const run = { scenarios: { move: { snaps: [
    { state: stateWith([frame, frame]) },
    { state: stateWith([
      { ...frame, sha256:'invalid' },
      { ...frame, assetId:'../escape' },
      { ...frame, frameIndex:99 },
      { ...frame, frameIndex:1, sha256:'b'.repeat(64) }
    ]) }
  ] } } };
  const evidence = collectRenderedAnimationAssetEvidence(run);
  assert.equal(evidence.length,2);
  assert.deepEqual(evidence.map(row => row.frameIndex).sort(),[0,1]);
  assert.equal(evidence.every(row => row.entityType === 'player' && row.animationState === 'walk'),true);
});

test('asset audit fails closed on duplicate identities, duplicate paths and malformed hashes', () => {
  const duplicateId = auditProjectAssetUsage({
    assets: [assets[0], { ...assets[0], path: 'public/assets/hero-alt.png' }],
    workspaceFiles,
    artifactFiles: [...artifactFiles, { path: 'dist/assets/hero-alt.png' }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png', 'https://preview.example/assets/hero-alt.png'] }
  });
  assert.equal(duplicateId.status, 'failed');
  assert.equal(duplicateId.items.every(item => item.status === 'invalid_metadata' && item.metadataIssues.includes('asset_id_duplicate')), true);

  const duplicatePath = auditProjectAssetUsage({
    assets: [assets[0], { ...assets[0], assetId: 'hero-alt' }],
    workspaceFiles,
    artifactFiles,
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png'] }
  });
  assert.equal(duplicatePath.status, 'failed');
  assert.equal(duplicatePath.items.every(item => item.metadataIssues.includes('asset_path_duplicate')), true);

  const malformedHash = auditProjectAssetUsage({
    assets: [{ ...assets[0], sha256: 'not-a-sha256' }],
    workspaceFiles,
    artifactFiles,
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png'] }
  });
  assert.equal(malformedHash.status, 'failed');
  assert.ok(malformedHash.items[0].metadataIssues.includes('asset_hash_invalid'));
});

test('asset audit verifies source reference, packaged artifact and successful Browser Run resource load', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/hero-main.png?v=123'],
      failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.checked, 1);
  assert.equal(result.verified, 1);
  assert.deepEqual(result.items[0], {
    assetId: 'hero-main',
    path: 'public/assets/hero-main.png',
    kind: 'character',
    sha256: 'a'.repeat(64),
    binding: 'bound',
    gameObjectId: 'hero',
    animationState: null,
    sequenceId: null,
    frameIndex: null,
    animationUse: 'not_required',
    spriteUse: 'not_run',
    boundModelUse: 'not_required',
    sourceReference: 'referenced',
    sourceFiles: ['src/game.js'],
    buildArtifact: 'present',
    packagedPath: 'dist/assets/hero-main.png',
    browserLoad: 'loaded',
    status: 'verified'
  });
});

test('sprite QA is collected from rendered NyaKit snapshots and bound to exact asset hashes', () => {
  const spriteRow = {
    id: 'hero', kind: 'sprite', url: '/assets/hero-main.png',
    assetEvidence: { assetId: 'hero-main', sha256: 'a'.repeat(64) },
    keyed: true, hadAlpha: false, edgeOpaqueCoverage: 0, canvasCoverage: 0.42, issues: []
  };
  const run = { scenarios: { boot: { snaps: [
    { state: { render: { assets: [spriteRow, spriteRow] } } },
    { state: { render: { assets: [{ ...spriteRow, assetEvidence: { assetId: 'hero-main', sha256: 'invalid' } }] } } }
  ] } } };
  const evidence = collectRenderedSpriteAssetEvidence(run);
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].assetId, 'hero-main');
  assert.equal(evidence[0].sha256, 'a'.repeat(64));
  assert.equal(evidence[0].url, '/assets/hero-main.png');
  const multiUrlEvidence = collectRenderedSpriteAssetEvidence({ scenarios: { boot: { snaps: [
    { state: { render: { assets: [spriteRow, { ...spriteRow, url: '/assets/other-image.png' }] } } }
  ] } } });
  assert.equal(multiUrlEvidence.length, 2, 'distinct loaded URLs must not be collapsed into one provenance row');

  const result = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: {
      status: 'inspected', spriteEvidenceStatus: 'inspected', spriteAssets: evidence,
      assetResources: ['https://preview.example/assets/hero-main.png'], failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.items[0].spriteUse, 'verified');
  assert.equal(result.spriteEvidenceCount, 1);
});

test('sprite audit stays inconclusive when the browser loaded an image but NyaKit did not prove its alpha handling', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: {
      status: 'inspected', spriteEvidenceStatus: 'inspected', spriteAssets: [],
      assetResources: ['https://preview.example/assets/hero-main.png'], failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.items[0].status, 'sprite_not_observed');
  assert.equal(result.items[0].spriteUse, 'not_observed');
});

test('sprite audit fails on retained backgrounds and hash-mismatched sprite provenance', () => {
  const base = {
    status: 'inspected', spriteEvidenceStatus: 'inspected',
    assetResources: ['https://preview.example/assets/hero-main.png'], failedImages: [], resourceErrors: []
  };
  const badBackground = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: { ...base, spriteAssets: [{
      assetId: 'hero-main', sha256: 'a'.repeat(64), url: '/assets/hero-main.png', keyed: false, hadAlpha: false,
      edgeOpaqueCoverage: 1, issues: ['BACKGROUND_NOT_REMOVED']
    }] }
  });
  assert.equal(badBackground.status, 'failed');
  assert.equal(badBackground.items[0].status, 'sprite_quality_failed');

  const wrongHash = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: { ...base, spriteAssets: [{
      assetId: 'hero-main', sha256: 'b'.repeat(64), url: '/assets/hero-main.png', keyed: true, hadAlpha: false,
      edgeOpaqueCoverage: 0, issues: []
    }] }
  });
  assert.equal(wrongHash.status, 'failed');
  assert.equal(wrongHash.items[0].status, 'sprite_provenance_mismatch');

  const wrongSource = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: { ...base, spriteAssets: [{
      assetId: 'hero-main', sha256: 'a'.repeat(64), url: '/assets/other-image.png',
      keyed: true, hadAlpha: false, edgeOpaqueCoverage: 0, issues: []
    }] }
  });
  assert.equal(wrongSource.status, 'failed');
  assert.equal(wrongSource.items[0].status, 'sprite_provenance_mismatch');
});

test('asset audit requires exact rendered hash provenance for bound animation frames', () => {
  const animationAssets = [
    { ...assets[0], binding: { gameObjectId:'hero', animationState:'walk', sequenceId:'hero-walk', frameIndex:0 } },
    { ...assets[0], assetId:'hero-walk-1', path:'public/assets/hero-walk-1.png',
      binding: { gameObjectId:'hero', animationState:'walk', sequenceId:'hero-walk', frameIndex:1 }, sha256:'b'.repeat(64) }
  ];
  const animationWorkspace = [{ path:'src/game.js', content:
    "const hero = {}; hero.src='/assets/hero-main.png'; next.src='/assets/hero-walk-1.png';" }];
  const animationBuild = [{ path:'dist/assets/hero-main.png' }, { path:'dist/assets/hero-walk-1.png' }];
  const baseEvidence = {
    status:'inspected',
    assetResources:['https://preview.example/assets/hero-main.png','https://preview.example/assets/hero-walk-1.png'],
    animationEvidenceStatus:'inspected',
    animationAssets:[
      { assetId:'hero-main', sha256:'a'.repeat(64), sequenceId:'hero-walk', frameIndex:0, animationState:'walk' },
      { assetId:'hero-walk-1', sha256:'b'.repeat(64), sequenceId:'hero-walk', frameIndex:1, animationState:'walk' }
    ]
  };
  const verified = auditProjectAssetUsage({ assets:animationAssets, workspaceFiles:animationWorkspace,
    artifactFiles:animationBuild, browserEvidence:baseEvidence });
  assert.equal(verified.status,'verified');
  assert.equal(verified.items.every(item => item.animationUse === 'rendered'),true);
  assert.equal(verified.animationEvidenceStatus,'inspected');
  assert.equal(verified.animationEvidenceCount,2);
  assert.equal(verified.animationEvidence[1].sequenceId,'hero-walk');

  const missingFrame = auditProjectAssetUsage({ assets:animationAssets, workspaceFiles:animationWorkspace,
    artifactFiles:animationBuild, browserEvidence:{ ...baseEvidence, animationAssets:baseEvidence.animationAssets.slice(0,1) } });
  assert.equal(missingFrame.status,'inconclusive');
  assert.equal(missingFrame.items[1].status,'animation_not_observed');
  assert.equal(missingFrame.items[1].animationUse,'not_observed');

  const wrongHash = auditProjectAssetUsage({ assets:animationAssets, workspaceFiles:animationWorkspace,
    artifactFiles:animationBuild, browserEvidence:{ ...baseEvidence, animationAssets:[...baseEvidence.animationAssets,
      { ...baseEvidence.animationAssets[1], sha256:'c'.repeat(64) }] } });
  assert.equal(wrongHash.status,'failed');
  assert.equal(wrongHash.items[1].status,'animation_provenance_mismatch');
  assert.equal(wrongHash.items[1].animationUse,'provenance_mismatch');
});

test('asset audit recognizes fingerprinted build outputs by exact content hash', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles,
    artifactFiles: [{ path: 'dist/assets/hero-main-a81f2.png', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/hero-main-a81f2.png'],
      failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.items[0].buildArtifact, 'present');
  assert.equal(result.items[0].packagedPath, 'dist/assets/hero-main-a81f2.png');
  assert.equal(result.status, 'verified');
});

test('asset audit rejects a syntactically valid binding whose game object does not exist in source', () => {
  const result = auditProjectAssetUsage({
    assets: [{ ...assets[0], binding: { gameObjectId: 'enemy' } }],
    workspaceFiles,
    artifactFiles,
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/hero-main.png'],
      failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.items[0].binding, 'game_object_not_found');
  assert.equal(result.items[0].status, 'game_object_not_found');
});

test('asset audit reports a stored asset that is not selected by current project source', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles: [{ path: 'src/game.js', content: 'const hero = null;' }],
    artifactFiles, browserEvidence: { status: 'inspected', assetResources: [] }
  });
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.items[0].status, 'unused');
});

test('asset audit fails when a referenced asset is omitted from the compiled artifact', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles: [{ path: 'dist/index.html' }],
    browserEvidence: { status: 'inspected', assetResources: [] }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.items[0].status, 'missing_from_build');
});

test('asset audit fails when Browser Run reports the referenced image as failed', () => {
  const result = auditProjectAssetUsage({
    assets, workspaceFiles, artifactFiles,
    browserEvidence: {
      status: 'failed',
      failedImages: ['https://preview.example/assets/hero-main.png'],
      assetResources: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.items[0].browserLoad, 'failed');
  assert.equal(result.items[0].status, 'browser_load_failed');
});

test('asset audit stays inconclusive when build or Browser Run evidence is unavailable', () => {
  const noArtifact = auditProjectAssetUsage({ assets, workspaceFiles, artifactFiles: null, browserEvidence: null });
  assert.equal(noArtifact.status, 'inconclusive');
  assert.equal(noArtifact.items[0].buildArtifact, 'not_run');
  assert.equal(noArtifact.items[0].browserLoad, 'not_run');

  const noBrowserLoad = auditProjectAssetUsage({ assets, workspaceFiles, artifactFiles, browserEvidence: { status: 'inspected', assetResources: [] } });
  assert.equal(noBrowserLoad.status, 'inconclusive');
  assert.equal(noBrowserLoad.items[0].status, 'not_observed');
});

test('asset audit detects missing source references and refuses unbound generated images', () => {
  const missing = auditProjectAssetUsage({
    assets, workspaceFiles: [{ path: 'src/game.js', content: "const enemy = '/assets/missing-enemy.png';" }],
    artifactFiles, browserEvidence: { status: 'inspected', assetResources: [] }
  });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.missingReferences[0].path, 'public/assets/missing-enemy.png');

  const unbound = auditProjectAssetUsage({
    assets: [{ ...assets[0], binding: null }], workspaceFiles, artifactFiles,
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png'] }
  });
  assert.equal(unbound.status, 'failed');
  assert.equal(unbound.items[0].status, 'unbound');
});

test('asset audit rejects duplicate frame indices in a bound animation sequence', () => {
  const result = auditProjectAssetUsage({
    assets: [
      { ...assets[0], binding: { gameObjectId:'hero', animationState:'idle', sequenceId:'hero-idle', frameIndex:0 } },
      { ...assets[0], assetId: 'hero-frame-two', path: 'public/assets/hero-frame-two.png', binding: { gameObjectId:'hero', animationState:'idle', sequenceId:'hero-idle', frameIndex:0 } }
    ],
    workspaceFiles: [{ path: 'src/game.js', content: "hero.src='/assets/hero-main.png'; next.src='/assets/hero-frame-two.png';" }],
    artifactFiles: [{ path: 'dist/assets/hero-main.png' }, { path: 'dist/assets/hero-frame-two.png' }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png','https://preview.example/assets/hero-frame-two.png'] }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.items.every(item => item.status === 'invalid_animation_binding'), true);
});

test('asset audit reports missing references when a project has no registered binary assets', () => {
  const empty=auditProjectAssetUsage({ assets: [], workspaceFiles:[{path:'src/game.js',content:'export const ready = true;'}], artifactFiles });
  assert.equal(empty.status,'not_applicable');
  const missing=auditProjectAssetUsage({ assets: [], workspaceFiles, artifactFiles });
  assert.equal(missing.status,'failed');
  assert.equal(missing.missingReferences[0].path,'public/assets/hero-main.png');
});

test('manifest-driven runtime asset loading hydrates and audits only assets from a manifest the source actually loads', () => {
  const manifest = { schema: 'nyaninja/game-asset-manifest/v1', assets: [
    { id: 'hero-main', path: 'public/assets/hero-main.png', sha256: 'a'.repeat(64) }
  ] };
  const manifestFile = { path: 'assets/asset-manifest.json', content: JSON.stringify(manifest) };
  const sourceFile = { path: 'src/game.js', content: "const hero = {}; fetch('/assets/asset-manifest.json').then(loadManifest);" };
  const manifestWorkspace = [manifestFile, sourceFile];
  assert.deepEqual([...referencedProjectAssetPaths(manifestWorkspace)], ['public/assets/hero-main.png']);
  const result = auditProjectAssetUsage({
    assets: [{ ...assets[0], path: 'public/assets/hero-main.png', sha256: 'a'.repeat(64), binding: { gameObjectId: 'hero' } }],
    workspaceFiles: manifestWorkspace,
    artifactFiles: [{ path: 'dist/assets/hero-main.png', sha256: 'a'.repeat(64) }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png'], failedImages: [], resourceErrors: [] }
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.items[0].sourceReference, 'referenced');
  assert.deepEqual(result.items[0].sourceFiles, ['src/game.js']);
});

test('bound GLB runtime evidence keeps only instantiated hash-bound scene identities', () => {
  const row = {
    assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model',
    loaded: true, instantiated: true, sceneAttached: true, meshCount: 1, status: 'instantiated'
  };
  const evidence = collectBoundModelRuntimeEvidence({ scenarios: { boot: {
    boundModels: { status: 'loaded', models: [
      row, row,
      { ...row, instantiated: false },
      { ...row, sha256: 'invalid' },
      { ...row, assetId: '../escape' },
      { ...row, gameObjectId: 'other-boss', instantiated: true, sceneAttached: true, meshCount: 1 },
      { ...row, gameObjectId: 'loaded-only', instantiated: true, sceneAttached: false, meshCount: 0 }
    ] },
    snaps: [{ state: { boundModels: [{ ...row, gameObjectId: 'snap-boss' }] } }]
  } } });
  assert.deepEqual(evidence.map(item => item.gameObjectId).sort(), ['boss-model', 'other-boss', 'snap-boss']);
  assert.equal(evidence.every(item => item.sha256 === 'a'.repeat(64) && item.instantiated === true), true);
});

test('bound GLB manifests count as runtime references only when the loader is present', () => {
  const glb = {
    assetId: 'boss-1', path: 'public/assets/boss-1.glb', kind: 'prop',
    sha256: 'a'.repeat(64), binding: { gameObjectId: 'boss-model' }
  };
  const manifest = {
    path: 'assets/bound-models.json',
    content: JSON.stringify({
      schema: 'nyaninja/bound-models/v1',
      models: [{ assetId: 'boss-1', path: 'public/assets/boss-1.glb', sha256: 'a'.repeat(64), gameObjectId: 'boss-model' }]
    })
  };
  const unused = auditProjectAssetUsage({
    assets: [glb],
    workspaceFiles: [manifest, { path: 'index.html', content: '<canvas></canvas>' }],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/boss-1.glb'] }
  });
  assert.equal(unused.items[0].status, 'unused');
  assert.deepEqual([...referencedProjectAssetPaths([manifest, { path: 'index.html', content: '<canvas></canvas>' }])], []);

  const loaded = auditProjectAssetUsage({
    assets: [glb],
    workspaceFiles: [
      manifest,
      { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/boss-1.glb'] }
  });
  assert.equal(loaded.items[0].sourceReference, 'referenced');
  assert.equal(loaded.items[0].binding, 'bound');
  assert.equal(loaded.items[0].status, 'bound_model_not_instantiated');
  assert.notEqual(loaded.status, 'verified');
  const loadedOnly = auditProjectAssetUsage({
    assets: [glb],
    workspaceFiles: [
      manifest,
      { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/boss-1.glb'],
      boundModelEvidenceStatus: 'inspected',
      boundModels: [{
        assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model',
        loaded: true, instantiated: false, sceneAttached: false, meshCount: 0
      }]
    }
  });
  assert.equal(loadedOnly.items[0].status, 'bound_model_not_instantiated');
  assert.deepEqual([...referencedProjectAssetPaths([
    manifest,
    { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
  ])], ['public/assets/boss-1.glb']);

  const instantiated = auditProjectAssetUsage({
    assets: [glb],
    workspaceFiles: [
      manifest,
      { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/boss-1.glb'],
      boundModelEvidenceStatus: 'inspected',
      boundModels: [{
        assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model',
        loaded: true, instantiated: true, sceneAttached: true, meshCount: 1
      }]
    }
  });
  assert.equal(instantiated.items[0].boundModelUse, 'instantiated');
  assert.equal(instantiated.items[0].status, 'verified');
  assert.equal(instantiated.status, 'verified');

  const characterGlb = auditProjectAssetUsage({
    assets: [{ ...glb, kind: 'character' }],
    workspaceFiles: [
      manifest,
      { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/public/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/public/assets/boss-1.glb'],
      spriteEvidenceStatus: 'inspected',
      boundModelEvidenceStatus: 'inspected',
      boundModels: [{
        assetId: 'boss-1', sha256: 'a'.repeat(64), gameObjectId: 'boss-model',
        loaded: true, instantiated: true, sceneAttached: true, meshCount: 1
      }]
    }
  });
  assert.equal(characterGlb.items[0].spriteUse, 'not_required');
  assert.equal(characterGlb.items[0].boundModelUse, 'instantiated');
  assert.equal(characterGlb.items[0].status, 'verified');

  const wrongHash = auditProjectAssetUsage({
    assets: [glb],
    workspaceFiles: [
      manifest,
      { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/boss-1.glb'],
      boundModelEvidenceStatus: 'inspected',
      boundModels: [{
        assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model',
        loaded: true, instantiated: true, sceneAttached: true, meshCount: 1
      }]
    }
  });
  assert.equal(wrongHash.items[0].status, 'bound_model_provenance_mismatch');
  assert.equal(wrongHash.status, 'failed');
});

test('bound GLB hash mismatch fails closed', () => {
  const result = auditProjectAssetUsage({
    assets: [{
      assetId: 'boss-1', path: 'public/assets/boss-1.glb', kind: 'prop',
      sha256: 'a'.repeat(64), binding: { gameObjectId: 'boss-model' }
    }],
    workspaceFiles: [
      { path: 'assets/bound-models.json', content: JSON.stringify({
        schema: 'nyaninja/bound-models/v1',
        models: [{ assetId: 'boss-1', path: 'public/assets/boss-1.glb', sha256: 'b'.repeat(64), gameObjectId: 'boss-model' }]
      }) },
      { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
    ],
    artifactFiles: [{ path: 'dist/assets/boss-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/boss-1.glb'] }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.items[0].status, 'bound_model_hash_mismatch');
});

test('asset manifest membership alone does not count as a runtime source reference', () => {
  const result=auditProjectAssetUsage({
    assets,
    workspaceFiles:[{path:'assets/asset-manifest.json',content:JSON.stringify({assets:[{path:'public/assets/hero-main.png'}]})}],
    artifactFiles,
    browserEvidence:{status:'inspected',assetResources:['https://preview.example/assets/hero-main.png']}
  });
  assert.equal(result.status,'inconclusive');
  assert.equal(result.items[0].status,'unused');
});

test('asset audit rejects an animation sequence that contains only one frame', () => {
  const result=auditProjectAssetUsage({
    assets:[{...assets[0],binding:{gameObjectId:'hero',animationState:'idle',sequenceId:'hero-idle',frameIndex:0}}],
    workspaceFiles,
    artifactFiles,
    browserEvidence:{status:'inspected',assetResources:['https://preview.example/assets/hero-main.png']}
  });
  assert.equal(result.status,'failed');
  assert.equal(result.items[0].status,'invalid_animation_binding');
});

test('asset audit recognizes referenced workspace SVG assets without treating them as missing R2 assets', () => {
  const result=auditProjectAssetUsage({
    assets:[],
    workspaceFiles:[
      {path:'src/game.js',content:"background.src='/assets/crypt-ruins.svg';"},
      {path:'public/assets/crypt-ruins.svg',content:'<svg></svg>',sha256:'c'.repeat(64)}
    ],
    artifactFiles:[{path:'dist/assets/crypt-ruins.svg',sha256:'c'.repeat(64)}],
    browserEvidence:{status:'inspected',assetResources:['https://preview.example/assets/crypt-ruins.svg']}
  });
  assert.equal(result.status,'verified');
  assert.equal(result.missingReferences.length,0);
  assert.equal(result.items[0].kind,'workspace_asset');
  assert.equal(result.items[0].status,'verified');
});

test('asset audit detects unused text workspace artwork before delivery', () => {
  const result=auditProjectAssetUsage({
    assets:[],
    workspaceFiles:[{path:'public/assets/unused-prop.svg',content:'<svg></svg>',sha256:'d'.repeat(64)}],
    artifactFiles:[{path:'dist/assets/unused-prop.svg',sha256:'d'.repeat(64)}],
    browserEvidence:{status:'inspected',assetResources:[]}
  });
  assert.equal(result.status,'inconclusive');
  assert.equal(result.items[0].status,'unused');
});

test('asset audit verifies product-scoped visuals without inventing game-object bindings', () => {
  const result = auditProjectAssetUsage({
    assets: [{
      assetId: 'landing-hero', scope: 'product', path: 'public/assets/landing-hero.png',
      kind: 'background', sha256: 'e'.repeat(64), binding: null
    }],
    workspaceFiles: [{ path: 'src/site.js', content: "hero.src = '/assets/landing-hero.png';" }],
    artifactFiles: [{ path: 'dist/index.html' }, { path: 'dist/assets/landing-hero.png', sha256: 'e'.repeat(64) }],
    browserEvidence: {
      status: 'inspected',
      assetResources: ['https://preview.example/assets/landing-hero.png'],
      failedImages: [], resourceErrors: []
    }
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.items[0].scope, 'product');
  assert.equal(result.items[0].binding, 'not_applicable');
  assert.equal(result.items[0].status, 'verified');
});

test('unused project assets do not enter the current build gate', () => {
  const result = auditProjectAssetUsage({
    assets: [assets[0], { ...assets[0], assetId: 'old-enemy', path: 'public/assets/old-enemy.png', binding: { gameObjectId: 'legacy-enemy' } }],
    workspaceFiles, artifactFiles,
    browserEvidence: { status: 'inspected', assetResources: ['https://preview.example/assets/hero-main.png'], failedImages: [], resourceErrors: [] }
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.verified, 1);
  assert.equal(result.unused, 1);
  assert.equal(result.items[1].status, 'unused');
});

test('a bound chat GLB is referenced when the game loader names its exact path', () => {
  const sha256 = 'b'.repeat(64);
  const result = auditProjectAssetUsage({
    assets: [{
      assetId: 'mdl-boss', path: 'public/assets/models/mdl-boss.glb', kind: 'enemy',
      sha256, binding: { gameObjectId: 'the-abyssal-sovereign' }, contentType: 'model/gltf-binary'
    }],
    workspaceFiles: [
      { path: 'index.html', content: '<html><body><script src="bound-model.js"></script></body></html>' },
      { path: 'bound-model.js', content: 'fetch("assets/models/mdl-boss.glb"); const gameObjectId = "the-abyssal-sovereign";' },
      { path: 'game.js', content: 'const the_abyssal_sovereign = { id: "the-abyssal-sovereign" };' }
    ]
  });
  assert.equal(result.items[0].sourceReference, 'referenced');
  assert.equal(result.items[0].binding, 'bound');
  assert.notEqual(result.items[0].status, 'verified');
});

test('asset audit matches a redacted artifact-relative GLB path and rejects a different digest', () => {
  const digest = 'd'.repeat(64);
  const otherDigest = 'e'.repeat(64);
  const glb = {
    assetId: 'hero-1', path: 'public/assets/models/hero-1.glb', kind: 'character',
    sha256: 'a'.repeat(64), binding: { gameObjectId: 'hero' }
  };
  const workspaceFiles = [
    { path: 'assets/bound-models.json', content: JSON.stringify({
      schema: 'nyaninja/bound-models/v1',
      models: [{ assetId: 'hero-1', path: 'public/assets/models/hero-1.glb', sha256: 'a'.repeat(64), gameObjectId: 'hero' }]
    }) },
    { path: 'index.html', content: '<canvas></canvas><script src="bound-model.js"></script>' },
    { path: 'bound-model.js', content: 'fetch("assets/bound-models.json")' }
  ];
  const boundModels = [{
    assetId: 'hero-1', sha256: 'a'.repeat(64), gameObjectId: 'hero',
    loaded: true, instantiated: true, sceneAttached: true, meshCount: 1
  }];
  const exactPath = 'v1/projects/' + 'a'.repeat(32) + '/artifacts/' + digest + '/dist/public/assets/models/hero-1.glb';
  const otherPath = 'v1/projects/' + 'a'.repeat(32) + '/artifacts/' + otherDigest + '/dist/public/assets/models/hero-1.glb';
  const exact = auditProjectAssetUsage({
    assets: [glb], workspaceFiles,
    artifactFiles: [{ path: 'dist/public/assets/models/hero-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected', artifactDigest: digest, assetResources: [exactPath],
      boundModelEvidenceStatus: 'inspected', boundModels
    }
  });
  assert.equal(exact.items[0].browserLoad, 'loaded');
  assert.equal(exact.items[0].status, 'verified');
  const other = auditProjectAssetUsage({
    assets: [glb], workspaceFiles,
    artifactFiles: [{ path: 'dist/public/assets/models/hero-1.glb', sha256: 'a'.repeat(64) }],
    browserEvidence: {
      status: 'inspected', artifactDigest: digest, assetResources: [otherPath],
      boundModelEvidenceStatus: 'inspected', boundModels
    }
  });
  assert.equal(other.items[0].browserLoad, 'not_observed');
  assert.notEqual(other.items[0].status, 'verified');
});

test('Godot script and scene sources participate in exact project asset reference discovery', () => {
  const refs = referencedProjectAssetPaths([
    { path: 'scripts/player.gd', content: 'const HERO_TEXTURE = "res://public/assets/hero-main.png"' },
    { path: 'scenes/level.tscn', content: '[ext_resource type="Texture2D" path="res://public/assets/hero-main.png" id="1"]' },
    { path: 'resources/world.tres', content: 'texture = ExtResource("res://public/assets/world.png")' }
  ]);
  assert.deepEqual([...refs].sort(), [
    'public/assets/hero-main.png',
    'public/assets/world.png'
  ]);
});
