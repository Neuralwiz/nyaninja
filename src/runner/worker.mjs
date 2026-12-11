import { handleRepairControlRequest } from './worker-api.mjs';
import { publicRepairControlEnvironment } from './worker-environment.mjs';
import { enforceRateLimit } from './request-rate-limit.mjs';
import { serveAssetStudioStaticRequest } from './asset-studio-host.mjs';
export { AgentModelGateway } from './agent-model-gateway.mjs';

export { RepairCoordinator } from './repair-coordinator.mjs';
export { NyaNinjaExecutionAgent } from './nyaninja-execution-agent.mjs';
export { NyaNinjaRepairSandbox } from './repair-sandbox-agent.mjs';
export { NyaNinjaChatRunHost } from './chat-run-host.mjs';
// Browser Run reaches the agent's internal hostnames (http://preview.internal/ → its container's dev server) through this entrypoint.
export { InternalHostRouter } from 'agents/browser';

export default {
  async fetch(request, env) {
    const assetStudio = await serveAssetStudioStaticRequest(request, env);
    if (assetStudio) return assetStudio;
    const limited = await enforceRateLimit(request, env);
    if (limited) return limited;
    const result = await handleRepairControlRequest(request, publicRepairControlEnvironment(env));
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/') || url.pathname === '/health';
    if (result.status === 404 && !isApi && ['GET', 'HEAD'].includes(request.method) &&
        typeof env.ASSETS?.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return result;
  }
};
