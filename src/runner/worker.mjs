import { handleRepairControlRequest } from './worker-api.mjs';
import { publicRepairControlEnvironment } from './worker-environment.mjs';
import { enforceRateLimit } from './request-rate-limit.mjs';
import { nonCanonicalWorkerHostResponse } from './access-identity.mjs';
export { AgentModelGateway } from './agent-model-gateway.mjs';

export { RepairCoordinator } from './repair-coordinator.mjs';
export { NyaNinjaExecutionAgent } from './nyaninja-execution-agent.mjs';
export { NyaNinjaRepairSandbox } from './repair-sandbox-agent.mjs';
export { NyaNinjaChatRunHost } from './chat-run-host.mjs';
// Browser Run reaches the agent's internal hostnames (http://preview.internal/ → its container's dev server) through this entrypoint.
export { InternalHostRouter } from 'agents/browser';

export default {
  async fetch(request, env) {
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
    const result = await handleRepairControlRequest(request, publicRepairControlEnvironment(env));
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/') || url.pathname === '/health';
    if (result.status === 404 && !isApi && ['GET', 'HEAD'].includes(request.method) &&
        typeof env.ASSETS?.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return result;
  }
};
