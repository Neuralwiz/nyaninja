import { handleRepairControlRequest } from './worker-api.mjs';

export { RepairCoordinator } from './repair-coordinator.mjs';

export default {
  fetch(request, env) {
    return handleRepairControlRequest(request, env);
  }
};
