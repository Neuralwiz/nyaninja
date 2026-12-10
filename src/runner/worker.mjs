import { handleRepairControlRequest, publicRepairControlEnvironment } from './worker-api.mjs';
import { serveAssetStudioStaticRequest } from './asset-studio-host.mjs';

// Browser Run reaches the agent's internal hostnames (http://preview.internal/ → its container's dev server) through this entrypoint.
export { InternalHostRouter } from 'agents/browser';

export default {
  async fetch(request, env) {
    const assetStudio = await serveAssetStudioStaticRequest(request, env);
    if (assetStudio) return assetStudio;
    const limited = await enforceRateLimit(request, env);
    if (limited) return limited;
    return handleRepairControlRequest(request, publicRepairControlEnvironment(env));
  }
};
