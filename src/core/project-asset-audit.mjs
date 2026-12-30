import { createHash } from 'node:crypto';
import { keyedSpriteDrawnRaw } from './game-sprite-delivery.mjs';

const WEB_PATH_PREFIX = 'public/';
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const SPRITE_KINDS = new Set(['character', 'enemy', 'prop', 'vfx']);
function assetWebPath(path) {
  return typeof path === 'string' && path.startsWith(WEB_PATH_PREFIX) ? path.slice(WEB_PATH_PREFIX.length) : null;
}
function resourcePath(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try { return decodeURIComponent(new URL(value, 'https://nyaninja.invalid').pathname).replace(/^\/+/, ''); }
  catch { return null; }
}
function resourceArtifactDigest(value) {
  const path = resourcePath(value);
  const match = path && path.match(/(?:^|\/)artifacts\/([a-f0-9]{64})(?:\/|$)/);
  return match ? match[1] : null;
}
function includesAssetPath(value, webPath, artifactDigest = null) {
  const path = resourcePath(value);
  if (!path || !(path === webPath || path.endsWith('/' + webPath))) return false;
  const observedDigest = resourceArtifactDigest(value);
  return !(observedDigest && typeof artifactDigest === 'string' && observedDigest !== artifactDigest);
}
function sourceAssetReferences(files, manifestFiles = []) {
  const found = new Map();
  const pattern = /(?:public\/)?assets\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|webp|avif|svg|gif|glb|gltf|obj|fbx|wav|mp3|ogg|mp4|webm|woff2)(?:[?#][^\s"'\x60)]*)?/gi;
  const add = (rawPath, sourceFile) => {
    const raw = String(rawPath ?? '').replace(/[),;]+$/,'').split(/[?#]/,1)[0].replace(/^res:\/\//, '');
    const webPath = raw.startsWith('public/') ? raw.slice(7) : raw;
    if (!webPath.startsWith('assets/') || webPath.split('/').some(part=>!part||part==='.'||part==='..')) return;
    const row = found.get(webPath) ?? { path:'public/'+webPath, sourceFiles:[] };
    if (typeof sourceFile === 'string' && !row.sourceFiles.includes(sourceFile) && row.sourceFiles.length < 8) row.sourceFiles.push(sourceFile);
    found.set(webPath,row);
  };
  const manifestConsumer = /(?:public\/)?assets\/(?:asset-manifest|assets\.manifest)\.json(?:[?#][^\s"'\x60)]*)?/i;
  const boundModelConsumer = /(?:public\/)?(?:assets\/)?bound-models\.json(?:[?#][^\s"'\x60)]*)?|(?:^|\/)bound-model\.js(?:[?#][^\s"'\x60)]*)?/i;
  for (const file of files) {
    const content = typeof file?.content === 'string' ? file.content : '';
    for (const match of content.matchAll(pattern)) add(match[0], file.path);
  }
  // Binary assets referenced indirectly through a manifest must be hydrated too, but
  // manifest membership alone is not usage: source code must actually load that manifest.
  const consumers = files.filter(file => typeof file?.content === 'string' && manifestConsumer.test(file.content));
  if (consumers.length && Array.isArray(manifestFiles)) {
    for (const manifestFile of manifestFiles) {
      let manifest;
      try { manifest = JSON.parse(manifestFile?.content ?? ''); } catch { continue; }
      if (!Array.isArray(manifest?.assets)) continue;
      for (const asset of manifest.assets.slice(0, 160)) {
        if (typeof asset?.path !== 'string' || !asset.path.startsWith('public/assets/')) continue;
        for (const consumer of consumers) add(asset.path, consumer.path);
      }
    }
  }
  const boundConsumers = files.filter(file =>
    (typeof file?.path === 'string' && /(?:^|\/)bound-model\.js$/i.test(file.path)) ||
    (typeof file?.content === 'string' && boundModelConsumer.test(file.content)));
  if (boundConsumers.length && Array.isArray(manifestFiles)) {
    for (const manifestFile of manifestFiles) {
      if (!/(?:^|\/)bound-models\.json$/i.test(manifestFile?.path ?? '')) continue;
      let manifest;
      try { manifest = JSON.parse(manifestFile?.content ?? ''); } catch { continue; }
      if (manifest?.schema !== 'nyaninja/bound-models/v1' || !Array.isArray(manifest.models)) continue;
      for (const model of manifest.models.slice(0, 64)) {
        if (typeof model?.path !== 'string' || !model.path.startsWith('public/assets/')) continue;
        for (const consumer of boundConsumers) add(model.path, consumer.path);
      }
    }
  }
  return found;
}

function boundModelRecords(files) {
  const records = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (!/(?:^|\/)bound-models\.json$/i.test(file?.path ?? '') || typeof file?.content !== 'string') continue;
    let manifest;
    try { manifest = JSON.parse(file.content); } catch { continue; }
    if (manifest?.schema !== 'nyaninja/bound-models/v1' || !Array.isArray(manifest.models)) continue;
    for (const model of manifest.models.slice(0, 64)) {
      if (typeof model?.path !== 'string' || typeof model?.sha256 !== 'string' || typeof model?.gameObjectId !== 'string') continue;
      records.push(model);
    }
  }
  return records;
}

/** Exact project asset paths referenced by the current source snapshot. */
export function referencedProjectAssetPaths(files = []) {
  if (!Array.isArray(files)) throw new Error('PROJECT_ASSET_REFERENCE_INPUT_INVALID');
  const source = files.filter(file => typeof file?.path === 'string' &&
    !/(?:^|\/)(?:asset-manifest|assets\.manifest|bound-models)\.json$/i.test(file.path) &&
    /\.(?:mjs|cjs|js|ts|tsx|jsx|html|css|json|jsonc|gd|tscn|tres|godot)$/i.test(file.path))
    .map(file => ({ path: file.path, content: typeof file.content === 'string' ? file.content : '' }));
  const manifestFiles = files.filter(file => typeof file?.path === 'string' &&
    /^(?:assets\/(?:asset-manifest|assets\.manifest|bound-models)\.json)$/i.test(file.path));
  return new Set([...sourceAssetReferences(source, manifestFiles).keys()].map(path => 'public/' + path));
}
function validBinding(binding) {
  return Boolean(binding && typeof binding === 'object' && !Array.isArray(binding) &&
    typeof binding.gameObjectId === 'string' && ID.test(binding.gameObjectId) &&
    (binding.animationState === undefined || (typeof binding.animationState === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(binding.animationState))) &&
    (binding.sequenceId === undefined || (typeof binding.sequenceId === 'string' && ID.test(binding.sequenceId))) &&
    (binding.frameIndex === undefined || (Number.isSafeInteger(binding.frameIndex) && binding.frameIndex >= 0 && binding.frameIndex < 64)) &&
    ((binding.animationState === undefined && binding.sequenceId === undefined && binding.frameIndex === undefined) ||
      (typeof binding.animationState === 'string' && typeof binding.sequenceId === 'string' && Number.isSafeInteger(binding.frameIndex))));
}

function sourceGameObjectIds(files) {
  const ids = new Set();
  for (const file of files) {
    const code = typeof file?.content === 'string' ? file.content : '';
    for (const match of code.matchAll(/\b(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) {
      if (ID.test(match[1])) ids.add(match[1]);
    }
    for (const match of code.matchAll(/\b(?:gameObjectId|objectId|entityId|id)\s*:\s*(['"])([a-z0-9][a-z0-9._-]{1,63})\1/g)) {
      if (ID.test(match[2])) ids.add(match[2]);
    }
    for (const match of code.matchAll(/\b(?:createGameObject|registerGameObject|addGameObject|createEntity|registerEntity|addEntity)\s*\(\s*(['"])([a-z0-9][a-z0-9._-]{1,63})\1/g)) {
      if (ID.test(match[2])) ids.add(match[2]);
    }
    for (const match of code.matchAll(/(?:^|[,{])\s*([a-z0-9][a-z0-9._-]{1,63})\s*:\s*\{/gm)) {
      if (ID.test(match[1])) ids.add(match[1]);
    }
    for (const match of code.matchAll(/\b([a-z0-9][a-z0-9._-]{1,63})\s*\.\s*(?:src|sprite|position|worldX|worldY|x|y)\b/g)) {
      if (ID.test(match[1])) ids.add(match[1]);
    }
  }
  return ids;
}

/**
 * Extract only hash-bound animation frames that NyaKit actually drew in Browser Run snapshots.
 * Repeated observations collapse to one immutable identity; malformed telemetry is ignored.
 */
export function collectRenderedAnimationAssetEvidence(run) {
  const found = new Map();
  for (const scenario of Object.values(run?.scenarios ?? {}).slice(0, 24)) {
    for (const snap of (scenario?.snaps ?? []).slice(0, 16)) {
      const byType = snap?.state?.render?.animationFrames;
      if (!byType || typeof byType !== 'object' || Array.isArray(byType)) continue;
      for (const [entityType, states] of Object.entries(byType).slice(0, 48)) {
        if (!states || typeof states !== 'object' || Array.isArray(states)) continue;
        for (const [animationState, row] of Object.entries(states).slice(0, 24)) {
          if (!Array.isArray(row?.assets)) continue;
          for (const asset of row.assets.slice(0, 64)) {
            if (!asset || typeof asset.assetId !== 'string' || !ID.test(asset.assetId) ||
                typeof asset.sha256 !== 'string' || !HASH.test(asset.sha256) ||
                typeof asset.sequenceId !== 'string' || !ID.test(asset.sequenceId) ||
                !Number.isSafeInteger(asset.frameIndex) || asset.frameIndex < 0 || asset.frameIndex >= 64) continue;
            const key = [asset.assetId, asset.sha256, asset.sequenceId, asset.frameIndex, animationState].join(':');
            if (!found.has(key)) found.set(key, {
              assetId: asset.assetId, sha256: asset.sha256, sequenceId: asset.sequenceId,
              frameIndex: asset.frameIndex, animationState, entityType: String(entityType).slice(0, 48)
            });
            if (found.size >= 512) return [...found.values()];
          }
        }
      }
    }
  }
  return [...found.values()];
}

/**
 * Extract only exact, hash-bound sprite QA rows emitted by NyaKit after an image was
 * loaded, background-processed and normalized. A source URL or successful network
 * request alone is deliberately not treated as visual sprite evidence.
 */
export function collectRenderedSpriteAssetEvidence(run) {
  const found = new Map();
  for (const scenario of Object.values(run?.scenarios ?? {}).slice(0, 24)) {
    for (const snap of (scenario?.snaps ?? []).slice(0, 16)) {
      const assets = snap?.state?.render?.assets;
      if (!Array.isArray(assets)) continue;
      for (const row of assets.slice(0, 40)) {
        const evidence = row?.assetEvidence;
        if (!evidence || typeof evidence.assetId !== 'string' || !ID.test(evidence.assetId) ||
            typeof evidence.sha256 !== 'string' || !HASH.test(evidence.sha256)) continue;
        const key = evidence.assetId + ':' + evidence.sha256 + ':' + (typeof row.url === 'string' ? row.url.slice(0, 320) : '');
        if (!found.has(key)) found.set(key, {
          assetId: evidence.assetId, sha256: evidence.sha256,
          spriteId: typeof row.id === 'string' ? row.id.slice(0, 80) : null,
          kind: typeof row.kind === 'string' ? row.kind.slice(0, 32) : null,
          url: typeof row.url === 'string' ? row.url.slice(0, 320) : null,
          keyed: row.keyed === true, hadAlpha: row.hadAlpha === true,
          edgeOpaqueCoverage: Number.isFinite(row.edgeOpaqueCoverage) ? row.edgeOpaqueCoverage : null,
          canvasCoverage: Number.isFinite(row.canvasCoverage) ? row.canvasCoverage : null,
          issues: Array.isArray(row.issues) ? row.issues.filter(item => typeof item === 'string').slice(0, 8) : []
        });
        if (found.size >= 512) return [...found.values()];
      }
    }
  }
  return [...found.values()];
}

/**
 * Extract only instantiated bound-model identities observed in the running page.
 * A fetched GLB, a matching hash, or manifest membership is not scene use.
 */
export function collectBoundModelRuntimeEvidence(run) {
  const found = new Map();
  const take = row => {
    if (!row || typeof row.assetId !== 'string' || !ID.test(row.assetId) ||
        typeof row.sha256 !== 'string' || !HASH.test(row.sha256) ||
        typeof row.gameObjectId !== 'string' || !ID.test(row.gameObjectId) ||
        row.instantiated !== true || row.sceneAttached !== true || !(Number(row.meshCount) > 0)) return;
    const key = [row.assetId, row.sha256, row.gameObjectId].join(':');
    if (!found.has(key)) found.set(key, {
      assetId: row.assetId, sha256: row.sha256, gameObjectId: row.gameObjectId,
      loaded: row.loaded === true, instantiated: true, sceneAttached: true,
      meshCount: Number(row.meshCount),
      status: typeof row.status === 'string' ? row.status.slice(0, 32) : 'instantiated'
    });
  };
  for (const scenario of Object.values(run?.scenarios ?? {}).slice(0, 24)) {
    const models = Array.isArray(scenario?.boundModels?.models) ? scenario.boundModels.models
      : Array.isArray(scenario?.boundModels) ? scenario.boundModels : [];
    for (const row of models.slice(0, 64)) take(row);
    for (const snap of (scenario?.snaps ?? []).slice(0, 16)) {
      const snapModels = Array.isArray(snap?.state?.boundModels) ? snap.state.boundModels
        : Array.isArray(snap?.state?.boundModels?.models) ? snap.state.boundModels.models : [];
      for (const row of snapModels.slice(0, 64)) take(row);
      if (found.size >= 512) return [...found.values()];
    }
    if (found.size >= 512) return [...found.values()];
  }
  return [...found.values()];
}

/** Stable digest of instantiated bound-model identities for observation binding. */
export function boundModelRuntimeDigest(rows = []) {
  const identities = (Array.isArray(rows) ? rows : [])
    .filter(row => row && typeof row.assetId === 'string' && ID.test(row.assetId) &&
      typeof row.sha256 === 'string' && HASH.test(row.sha256) &&
      typeof row.gameObjectId === 'string' && ID.test(row.gameObjectId) &&
      row.instantiated === true && row.sceneAttached === true && Number(row.meshCount) > 0)
    .map(row => row.assetId + ':' + row.sha256 + ':' + row.gameObjectId)
    .sort();
  return createHash('sha256').update(JSON.stringify(identities)).digest('hex');
}

/**
 * Cross-checks registered assets, stable game-object/animation bindings, source
 * references, packaged build files and Browser Run resource observations.
 * Unbound, orphaned, missing and unused assets fail closed before delivery.
 */
export function auditProjectAssetUsage({ assets = [], workspaceFiles = [], artifactFiles = null, browserEvidence = null } = {}) {
  if (!Array.isArray(assets) || !Array.isArray(workspaceFiles) || (artifactFiles !== null && !Array.isArray(artifactFiles))) {
    throw new Error('PROJECT_ASSET_AUDIT_INPUT_INVALID');
  }
  if (!assets.length && !workspaceFiles.length) return { status:'not_applicable', checked:0, items:[], missingReferences:[] };
  const observedAnimationAssets = (Array.isArray(browserEvidence?.animationAssets) ? browserEvidence.animationAssets : [])
    .filter(row => row && typeof row.assetId === 'string' && ID.test(row.assetId) &&
      typeof row.sha256 === 'string' && HASH.test(row.sha256) &&
      typeof row.sequenceId === 'string' && ID.test(row.sequenceId) &&
      typeof row.animationState === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(row.animationState) &&
      Number.isSafeInteger(row.frameIndex) && row.frameIndex >= 0 && row.frameIndex < 64)
    .slice(0, 512);
  const observedSpriteAssets = (Array.isArray(browserEvidence?.spriteAssets) ? browserEvidence.spriteAssets : [])
    .filter(row => row && typeof row.assetId === 'string' && ID.test(row.assetId) &&
      typeof row.sha256 === 'string' && HASH.test(row.sha256) &&
      typeof row.keyed === 'boolean' && typeof row.hadAlpha === 'boolean' &&
      Array.isArray(row.issues) && row.issues.length <= 8 && row.issues.every(issue => typeof issue === 'string'))
    .slice(0, 512);
  const observedBoundModels = (Array.isArray(browserEvidence?.boundModels) ? browserEvidence.boundModels : [])
    .filter(row => row && typeof row.assetId === 'string' && ID.test(row.assetId) &&
      typeof row.sha256 === 'string' && HASH.test(row.sha256) &&
      typeof row.gameObjectId === 'string' && ID.test(row.gameObjectId) &&
      row.instantiated === true && row.sceneAttached === true && Number(row.meshCount) > 0)
    .slice(0, 512);
  const source = workspaceFiles.filter(file=>typeof file?.path==='string' && !/(?:^|\/)(?:asset-manifest|assets\.manifest|bound-models)\.json$/i.test(file.path) && /\.(?:mjs|cjs|js|ts|tsx|jsx|html|css|json|jsonc)$/i.test(file.path))
    .map(file=>({path:file.path,content:typeof file.content==='string'?file.content:''}));
  const manifestFiles = workspaceFiles.filter(file => typeof file?.path === 'string' &&
    /^(?:assets\/(?:asset-manifest|assets\.manifest|bound-models)\.json)$/i.test(file.path));
  const references = sourceAssetReferences(source, manifestFiles);
  const declaredGameObjects = sourceGameObjectIds(source);
  const boundModels = boundModelRecords(workspaceFiles);
  for (const model of boundModels) {
    if (ID.test(model.gameObjectId)) declaredGameObjects.add(model.gameObjectId);
  }
  const workspaceAssetFiles = workspaceFiles.filter(file => typeof file?.path === 'string' &&
    /^public\/assets\/.+\.(?:svg|png|jpe?g|webp|avif|gif|glb|gltf|obj|fbx|wav|mp3|ogg|mp4|webm|woff2)$/i.test(file.path));
  const workspaceAssetPaths = new Set(workspaceAssetFiles.map(file => file.path.slice(7)));
  if (!assets.length && !references.size && !workspaceAssetFiles.length) return { status:'not_applicable', checked:0, items:[], missingReferences:[] };
  const countValues = values => {
    const counts = new Map();
    for (const value of values) if (typeof value === 'string' && value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const assetIdCounts = countValues(assets.map(asset => asset?.assetId));
  const assetPathCounts = countValues(assets.map(asset => assetWebPath(asset?.path)));
  const registered = new Map();
  const binaryItems = assets.map(asset => {
    const webPath = assetWebPath(asset?.path);
    const metadataIssues = [];
    if (typeof asset?.assetId !== 'string' || !ID.test(asset.assetId)) metadataIssues.push('asset_id_invalid');
    else if (assetIdCounts.get(asset.assetId) > 1) metadataIssues.push('asset_id_duplicate');
    if (!webPath || webPath.split('/').some(part=>!part||part==='.'||part==='..')) metadataIssues.push('asset_path_invalid');
    else if (assetPathCounts.get(webPath) > 1) metadataIssues.push('asset_path_duplicate');
    if (typeof asset?.sha256 !== 'string' || !HASH.test(asset.sha256)) metadataIssues.push('asset_hash_invalid');
    if (metadataIssues.length) {
      return { assetId:asset?.assetId??null,path:asset?.path??null,status:'invalid_metadata',metadataIssues,
        sourceReference:'unknown',buildArtifact:'unknown',browserLoad:'unknown' };
    }
    registered.set(webPath,asset);
    const sourceReferences = references.get(webPath)?.sourceFiles ?? [];
    const scope = asset.scope === 'product' ? 'product' : 'game';
    const binding = scope === 'product' ? 'not_applicable'
      : !validBinding(asset.binding) ? 'unbound'
        : declaredGameObjects.has(asset.binding.gameObjectId) ? 'bound' : 'game_object_not_found';
    const animationBound = scope === 'game' && binding === 'bound' && Boolean(asset.binding?.sequenceId);
    const animationEvidence = observedAnimationAssets;
    const exactAnimationFrame = animationBound && animationEvidence.some(row =>
      row.assetId === asset.assetId && row.sha256 === asset.sha256 &&
      row.sequenceId === asset.binding.sequenceId && row.frameIndex === asset.binding.frameIndex &&
      row.animationState === asset.binding.animationState);
    const sameAssetWrongHash = animationBound && animationEvidence.some(row => row.assetId === asset.assetId && row.sha256 !== asset.sha256);
    const animationUse = !animationBound ? 'not_required' : sameAssetWrongHash ? 'provenance_mismatch'
      : exactAnimationFrame ? 'rendered'
        : browserEvidence?.animationEvidenceStatus === 'inspected' ? 'not_observed' : 'not_run';
    const boundRecord = boundModels.find(model =>
      model.assetId === asset.assetId || assetWebPath(model.path) === webPath);
    const spriteBound = scope === 'game' && SPRITE_KINDS.has(asset.kind) && !boundRecord && !/\.glb$/i.test(webPath);
    const exactSpriteEvidence = spriteBound && observedSpriteAssets.find(row =>
      row.assetId === asset.assetId && row.sha256 === asset.sha256 && includesAssetPath(row.url, webPath));
    const sameSpriteWrongProvenance = spriteBound && observedSpriteAssets.some(row =>
      row.assetId === asset.assetId && (row.sha256 !== asset.sha256 || !includesAssetPath(row.url, webPath)));
    const spriteQualityIssues = exactSpriteEvidence?.issues?.some(issue =>
      ['BACKGROUND_NOT_REMOVED', 'BACKGROUND_REMAINS_AT_EDGE', 'SPRITE_EMPTY_AFTER_KEY',
        'SPRITE_FILLS_FRAME', 'SPRITE_SHEET_LIKELY', 'PIXELS_UNREADABLE'].includes(issue)) === true;
    const spriteUse = !spriteBound ? 'not_required' : sameSpriteWrongProvenance ? 'provenance_mismatch'
      : exactSpriteEvidence ? (spriteQualityIssues || (!exactSpriteEvidence.keyed && !exactSpriteEvidence.hadAlpha) ||
          (Number.isFinite(exactSpriteEvidence.edgeOpaqueCoverage) && exactSpriteEvidence.edgeOpaqueCoverage > 0.08)
        ? 'quality_failed' : 'verified')
        : browserEvidence?.spriteEvidenceStatus === 'inspected' ? 'not_observed' : 'not_run';
    const packagedFile = (artifactFiles??[]).find(file=>
      file?.path==='dist/'+webPath||file?.path==='build/'+webPath||
      (typeof file?.path==='string'&&file.path.endsWith('/'+webPath))||
      (typeof file?.sha256==='string'&&file.sha256===asset.sha256))??null;
    const packagedPath=packagedFile?.path??null;
    const packagedWebPath=packagedPath?.replace(/^(?:dist|build)\//,'')??webPath;
    const failed=[...(browserEvidence?.failedImages??[]),...(browserEvidence?.resourceErrors??[])].some(value=>
      includesAssetPath(value,webPath,browserEvidence?.artifactDigest)||includesAssetPath(value,packagedWebPath,browserEvidence?.artifactDigest));
    const loaded=(browserEvidence?.assetResources??[]).some(value=>
      includesAssetPath(value,webPath,browserEvidence?.artifactDigest)||includesAssetPath(value,packagedWebPath,browserEvidence?.artifactDigest));
    const browserLoad=failed?'failed':loaded?'loaded':
      ['inspected','failed'].includes(browserEvidence?.status)?'not_observed':'not_run';
    const sourceReference=sourceReferences.length?'referenced':'unreferenced';
    const buildArtifact=artifactFiles===null?'not_run':packagedPath?'present':'missing';
    const keyedRaw=keyedSpriteDrawnRaw({asset,assets,workspaceFiles:source});
    const boundHashMismatch = Boolean(boundRecord && HASH.test(boundRecord.sha256) && boundRecord.sha256 !== asset.sha256);
    const boundObjectId = asset.binding?.gameObjectId ?? boundRecord?.gameObjectId ?? null;
    const exactBoundModel = Boolean(boundRecord) && observedBoundModels.some(row =>
      row.assetId === asset.assetId && row.sha256 === asset.sha256 && row.gameObjectId === boundObjectId);
    const sameBoundWrongHash = Boolean(boundRecord) && observedBoundModels.some(row =>
      row.assetId === asset.assetId && row.sha256 !== asset.sha256);
    const boundModelUse = !boundRecord ? 'not_required' : sameBoundWrongHash ? 'provenance_mismatch'
      : exactBoundModel ? 'instantiated'
        : browserEvidence?.boundModelEvidenceStatus === 'inspected' ? 'not_observed' : 'not_run';
    const status=failed?'browser_load_failed':boundHashMismatch?'bound_model_hash_mismatch':keyedRaw?'keyed_sprite_drawn_raw':!sourceReferences.length?'unused':
      scope === 'game' && binding==='unbound'?'unbound':scope === 'game' && binding==='game_object_not_found'?'game_object_not_found':
      animationUse==='provenance_mismatch'?'animation_provenance_mismatch':
      spriteUse==='provenance_mismatch'?'sprite_provenance_mismatch':
      boundModelUse==='provenance_mismatch'?'bound_model_provenance_mismatch':
      spriteUse==='quality_failed'?'sprite_quality_failed':
      artifactFiles!==null&&!packagedPath?'missing_from_build':
      animationUse==='not_observed'||animationUse==='not_run'?'animation_not_observed':
      spriteUse==='not_observed'?'sprite_not_observed':
      boundModelUse==='not_observed'||boundModelUse==='not_run'?'bound_model_not_instantiated':
      artifactFiles===null?'not_observed':loaded?'verified':'not_observed';
    return {assetId:asset.assetId,path:asset.path,kind:asset.kind,sha256:asset.sha256,...(scope === 'product' ? { scope } : {}),binding,gameObjectId:asset.binding?.gameObjectId??null,
      animationState:asset.binding?.animationState??null,sequenceId:asset.binding?.sequenceId??null,
      frameIndex:asset.binding?.frameIndex??null,animationUse,spriteUse,boundModelUse,sourceReference,sourceFiles:sourceReferences,
      buildArtifact,packagedPath,browserLoad,status};
  });
  const workspaceItems = workspaceAssetFiles.map(file => {
    const webPath = file.path.slice(7);
    const sourceFiles = references.get(webPath)?.sourceFiles ?? [];
    const packaged = (artifactFiles ?? []).find(item =>
      item?.path === 'dist/' + webPath || item?.path === 'build/' + webPath ||
      (typeof item?.path === 'string' && item.path.endsWith('/' + webPath)) ||
      (typeof file.sha256 === 'string' && item?.sha256 === file.sha256)) ?? null;
    const packagedWebPath = packaged?.path?.startsWith('dist/') ? packaged.path.slice(5)
      : packaged?.path?.startsWith('build/') ? packaged.path.slice(6) : webPath;
    const failed = [...(browserEvidence?.failedImages ?? []), ...(browserEvidence?.resourceErrors ?? [])]
      .some(value => includesAssetPath(value, webPath, browserEvidence?.artifactDigest) || includesAssetPath(value, packagedWebPath, browserEvidence?.artifactDigest));
    const loaded = (browserEvidence?.assetResources ?? []).some(value =>
      includesAssetPath(value, webPath, browserEvidence?.artifactDigest) || includesAssetPath(value, packagedWebPath, browserEvidence?.artifactDigest));
    const browserLoad = failed ? 'failed' : loaded ? 'loaded' :
      ['inspected','failed'].includes(browserEvidence?.status) ? 'not_observed' : 'not_run';
    const buildArtifact = artifactFiles === null ? 'not_run' : packaged ? 'present' : 'missing';
    const status = failed ? 'browser_load_failed' : !sourceFiles.length ? 'unused' :
      artifactFiles !== null && !packaged ? 'missing_from_build' :
      artifactFiles === null ? 'not_observed' : loaded ? 'verified' : 'not_observed';
    return { assetId:null, path:file.path, kind:'workspace_asset', binding:'not_applicable',
      sourceReference:sourceFiles.length?'referenced':'unreferenced', sourceFiles:sourceFiles.slice(0,8),
      buildArtifact, packagedPath:packaged?.path??null, browserLoad, status };
  });
  const items=[...binaryItems,...workspaceItems];
  const missingReferences=[...references.entries()].filter(([path])=>!registered.has(path)&&!workspaceAssetPaths.has(path)).map(([path,row])=>({
    path:row.path,sourceFiles:row.sourceFiles,status:'missing_asset'
  })).slice(0,100);
  const animationGroups=new Map();
  for(const item of items){
    if(item.status==='unused'||item.binding!=='bound'||!item.sequenceId)continue;
    const key=item.gameObjectId+':'+item.animationState+':'+item.sequenceId;
    const frames=animationGroups.get(key)??[];frames.push(item);animationGroups.set(key,frames);
  }
  for(const frames of animationGroups.values()){
    const indices=frames.map(frame=>frame.frameIndex);
    const ordered=[...indices].sort((a,b)=>a-b);
    if(frames.length<2||ordered[0]!==0||new Set(indices).size!==indices.length||indices.some(index=>index===null)||ordered.some((index,i)=>index!==i)){
      for(const frame of frames){frame.status='invalid_animation_binding';}
    }
  }
  const requiredItems=items.filter(item=>item.status!=='unused');
  const hardFailures=requiredItems.filter(item=>['invalid_metadata','unbound','game_object_not_found','missing_from_build','browser_load_failed','invalid_animation_binding','animation_provenance_mismatch','sprite_quality_failed','sprite_provenance_mismatch','keyed_sprite_drawn_raw','bound_model_hash_mismatch','bound_model_provenance_mismatch'].includes(item.status)).length+missingReferences.length;
  const verified=requiredItems.filter(item=>item.status==='verified').length;
  const inconclusive=requiredItems.length-verified-(hardFailures-missingReferences.length);
  const status=hardFailures?'failed':!items.length&&!missingReferences.length?'not_applicable':requiredItems.length>0&&verified===requiredItems.length&&!missingReferences.length?'verified':'inconclusive';
  return {status,checked:items.length,verified,failed:hardFailures,inconclusive:Math.max(0,inconclusive),unused:items.filter(item=>item.status==='unused').length,
    animationEvidenceStatus: browserEvidence?.animationEvidenceStatus === 'inspected' ? 'inspected' : 'not_run',
    animationEvidenceCount: observedAnimationAssets.length, animationEvidence: observedAnimationAssets,
    spriteEvidenceStatus: browserEvidence?.spriteEvidenceStatus === 'inspected' ? 'inspected' : 'not_run',
    spriteEvidenceCount: observedSpriteAssets.length, spriteEvidence: observedSpriteAssets,
    boundModelEvidenceStatus: browserEvidence?.boundModelEvidenceStatus === 'inspected' ? 'inspected' : 'not_run',
    boundModelEvidenceCount: observedBoundModels.length, boundModelEvidence: observedBoundModels,
    boundModelRuntimeDigest: boundModelRuntimeDigest(observedBoundModels),
    items:items.slice(0,100),missingReferences,omittedCount:Math.max(0,items.length-100)};
}
