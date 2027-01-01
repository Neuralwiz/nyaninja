import { createMcpOAuthProvider } from './mcp-oauth-server.mjs';
import { mcpConsentHandler } from './mcp-oauth-consent.mjs';
import { handleRepairControlRequest } from './worker-api.mjs';
import { publicRepairControlEnvironment } from './worker-environment.mjs';
import { enforceRateLimit } from './request-rate-limit.mjs';
import { nonCanonicalWorkerHostResponse } from './access-identity.mjs';
import { artifactPathNeedsCanonicalCheck, rawRequestPath, rejectNonCanonicalArtifactRequest } from './artifact-access.mjs';
import { logRedactedArtifactRequest } from './artifact-browser-contract.mjs';

function observeArtifactRequest(request) {
  if (!artifactPathNeedsCanonicalCheck(rawRequestPath(request?.url))) return;
  logRedactedArtifactRequest(request);
}
export { AgentModelGateway } from './agent-model-gateway.mjs';

export { RepairCoordinator } from './repair-coordinator.mjs';
export { NyaNinjaExecutionAgent } from './nyaninja-execution-agent.mjs';
export { NyaNinjaRepairSandbox } from './repair-sandbox-agent.mjs';
export { NyaNinjaChatRunHost } from './chat-run-host.mjs';
// Browser Run reaches the agent's internal hostnames (http://preview.internal/ → its container's dev server) through this entrypoint.
export { InternalHostRouter } from 'agents/browser';

export default {
  async fetch(request, env, ctx) {
    // Inspect the raw request target before WHATWG URL parsing. Encoded dot
    // segments such as %2e%2e are otherwise normalized into a different file.
    if (rejectNonCanonicalArtifactRequest(request)) {
      observeArtifactRequest(request);
      return new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND' }), {
        status: 404, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    observeArtifactRequest(request);
    const url = new URL(request.url);
    // The former standalone FORGE shell created its own browser project and Mission.
    // Keep its static prototype unreachable: asset work now runs only through the
    // active NyaNinja chat Mission and its existing project-owned asset services.
    if (url.pathname === '/asset-studio' || url.pathname.startsWith('/asset-studio/')) {
      return new Response('Asset production is available in the NyaNinja workspace.', {
        status: 410,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    const foreignHost = nonCanonicalWorkerHostResponse(request);
    if (foreignHost) return foreignHost;
    const limited = await enforceRateLimit(request, env);
    if (limited) return limited;

    if (
      env.MCP_OAUTH_ENABLED === 'true' &&
      url.origin === env.STUDIO_PUBLIC_ORIGIN &&
      (
        url.pathname === '/mcp/oauth' ||
        url.pathname.startsWith('/oauth/') ||
        url.pathname.startsWith('/.well-known/oauth-')
      )
    ) {
      if (!env.OAUTH_KV) {
        return new Response('MCP unavailable', {
          status: 503,
          headers: { 'cache-control': 'no-store' }
        });
      }

      const provider = createMcpOAuthProvider({
        origin: env.STUDIO_PUBLIC_ORIGIN,
        consentHandler: mcpConsentHandler
      });

      return provider.fetch(request, env, ctx);
    }

    if (
      url.pathname === '/mcp/oauth' ||
      url.pathname.startsWith('/mcp/oauth/') ||
      url.pathname.startsWith('/oauth/') ||
      url.pathname.startsWith('/.well-known/oauth-')
    ) {
      return new Response('Not found', {
        status: 404,
        headers: { 'cache-control': 'no-store' }
      });
    }

    const publicEnv = publicRepairControlEnvironment(env);
    const result = await handleRepairControlRequest(request, publicEnv);
    if (publicEnv.ARTIFACT_PUBLIC_ORIGIN && url.origin === String(publicEnv.ARTIFACT_PUBLIC_ORIGIN).replace(/\/$/, '')) {
      return result;
    }
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/') || url.pathname === '/health';
    if (result.status === 404 && !isApi && ['GET', 'HEAD'].includes(request.method) &&
        typeof env.ASSETS?.fetch === 'function') {
      const asset = await env.ASSETS.fetch(request);
      if (url.pathname !== '/' && url.pathname !== '/index.html') return asset;
      let configured = '';
      try {
        const candidate = new URL(String(publicEnv.ARTIFACT_PUBLIC_ORIGIN ?? ''));
        if (!candidate.username && !candidate.password && candidate.origin === String(publicEnv.ARTIFACT_PUBLIC_ORIGIN).replace(/\/$/, '')) {
          configured = candidate.origin;
        }
      } catch {}
      const html = (await asset.text()).replace(
        'name="nyaninja-artifact-origin" content=""',
        'name="nyaninja-artifact-origin" content="' + configured + '"'
      );
      return new Response(html, asset);
    }
    return result;
  }
};
