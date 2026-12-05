const WEB_PATH_PREFIX = 'public/';

function assetWebPath(path) {
  return typeof path === 'string' && path.startsWith(WEB_PATH_PREFIX)
    ? path.slice(WEB_PATH_PREFIX.length)
    : null;
}

function resourcePath(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    return decodeURIComponent(new URL(value, 'https://nyaninja.invalid').pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
}

function includesAssetPath(value, webPath) {
  const path = resourcePath(value);
  return Boolean(path && (path === webPath || path.endsWith('/' + webPath)));
}

/**
 * Audits binary project assets against source references, captured build files,
 * and actual Browser Run resource observations. Missing observations stay unknown.
 */
export function auditProjectAssetUsage({ assets = [], workspaceFiles = [], artifactFiles = null, browserEvidence = null } = {}) {
  if (!Array.isArray(assets) || !Array.isArray(workspaceFiles) || (artifactFiles !== null && !Array.isArray(artifactFiles))) {
    throw new Error('PROJECT_ASSET_AUDIT_INPUT_INVALID');
  }
  if (!assets.length) return { status: 'not_applicable', checked: 0, items: [] };

  const source = workspaceFiles.map(file => ({
    path: file?.path,
    content: typeof file?.content === 'string' ? file.content : ''
  }));
  const artifactAvailable = Array.isArray(artifactFiles);
  const browserStatus = browserEvidence?.status;
  const observedResources = Array.isArray(browserEvidence?.assetResources) ? browserEvidence.assetResources : [];
  const failedResources = [
    ...(Array.isArray(browserEvidence?.failedImages) ? browserEvidence.failedImages : []),
    ...(Array.isArray(browserEvidence?.resourceErrors) ? browserEvidence.resourceErrors : [])
  ];

  const items = assets.map(asset => {
    const webPath = assetWebPath(asset?.path);
    if (!webPath || webPath.split('/').some(part => !part || part === '.' || part === '..')) {
      return { assetId: asset?.assetId ?? null, status: 'invalid_metadata', sourceReference: 'unknown', buildArtifact: 'unknown', browserLoad: 'unknown' };
    }
    const sourceReferences = source.filter(file => file.content.includes(webPath) || file.content.includes(asset.path))
      .map(file => file.path).filter(path => typeof path === 'string').slice(0, 8);
    const packagedFile = (artifactFiles ?? []).find(file =>
      file?.path === 'dist/' + webPath || file?.path === 'build/' + webPath ||
      (typeof file?.path === 'string' && file.path.endsWith('/' + webPath)) ||
      (typeof file?.sha256 === 'string' && file.sha256 === asset.sha256)
    ) ?? null;
    const packagedPath = packagedFile?.path ?? null;
    const packagedWebPath = packagedPath?.replace(/^(?:dist|build)\//, '') ?? webPath;
    const failed = failedResources.some(value =>
      includesAssetPath(value, webPath) || includesAssetPath(value, packagedWebPath)
    );
    const loaded = observedResources.some(value =>
      includesAssetPath(value, webPath) || includesAssetPath(value, packagedWebPath)
    );
    const browserLoad = failed ? 'failed' : loaded ? 'loaded'
      : browserStatus === 'inspected' || browserStatus === 'failed' ? 'not_observed' : 'not_run';
    const sourceReference = sourceReferences.length ? 'referenced' : 'unreferenced';
    const buildArtifact = !artifactAvailable ? 'not_run' : packagedPath ? 'present' : 'missing';
    const status = failed ? 'browser_load_failed'
      : !sourceReferences.length ? 'unreferenced'
      : artifactAvailable && !packagedPath ? 'missing_from_build'
      : !artifactAvailable ? 'not_observed'
      : loaded ? 'verified'
      : 'not_observed';
    return {
      assetId: asset.assetId,
      path: asset.path,
      kind: asset.kind,
      sourceReference,
      sourceFiles: sourceReferences,
      buildArtifact,
      packagedPath,
      browserLoad,
      status
    };
  });

  const hardFailures = items.filter(item =>
    ['invalid_metadata', 'unreferenced', 'missing_from_build', 'browser_load_failed'].includes(item.status)
  ).length;
  const verified = items.filter(item => item.status === 'verified').length;
  const status = hardFailures > 0 ? 'failed'
    : verified === items.length ? 'verified'
      : 'inconclusive';
  return {
    status,
    checked: items.length,
    verified,
    failed: hardFailures,
    inconclusive: items.length - verified - hardFailures,
    items: items.slice(0, 100),
    omittedCount: Math.max(0, items.length - 100)
  };
}
