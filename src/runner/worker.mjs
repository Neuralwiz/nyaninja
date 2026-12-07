import { handleRepairControlRequest, publicRepairControlEnvironment } from './worker-api.mjs';
import { enforceRateLimit } from './request-rate-limit.mjs';

export { RepairCoordinator } from './repair-coordinator.mjs';
export { NyaNinjaExecutionAgent } from './nyaninja-execution-agent.mjs';
export { NyaNinjaRepairSandbox } from './repair-sandbox-agent.mjs';
export { NyaNinjaChatRunHost } from './chat-run-host.mjs';

export default {
  async fetch(request, env) {
    const limited = await enforceRateLimit(request, env);
    if (limited) return limited;
    return handleRepairControlRequest(request, publicRepairControlEnvironment(env));
  }
};
