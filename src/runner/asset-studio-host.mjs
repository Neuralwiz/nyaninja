export function isAssetStudioHostRequest(request) {
  try {
    const url = new URL(request.url);
    return url.hostname === 'asset.cryptchat.chat' &&
      !url.pathname.startsWith('/api/') &&
      !url.pathname.startsWith('/v1/') &&
      url.pathname !== '/health';
  } catch { return false; }
}

export function assetStudioStaticPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') ||
      pathname.includes('\\') || pathname.split('/').some(part => part === '..')) {
    throw new Error('ASSET_STUDIO_PATH_INVALID');
  }
  if (pathname.startsWith('/fonts/')) return pathname;\n  return pathname === '/' ? '/asset-studio/index.html' : '/asset-studio' + pathname;
}

export async function serveAssetStudioStaticRequest(request, env) {
  if (!isAssetStudioHostRequest(request)) return null;
  if (typeof env?.ASSETS?.fetch !== 'function') {
    return new Response('Asset Studio static assets are not configured.', {
      status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
    });
  }
  const url = new URL(request.url);
  try { url.pathname = assetStudioStaticPath(url.pathname); }
  catch {
    return new Response('Invalid Asset Studio path.', { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  return env.ASSETS.fetch(new Request(url, request));
}
