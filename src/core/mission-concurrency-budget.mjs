const fail = code => { throw new Error(code); };
const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 64;

/**
 * Derive a conservative task concurrency cap from trusted runtime telemetry.
 * Missing required CPU/memory measurements are errors; callers must fail closed.
 */
export function deriveMissionConcurrencyBudget({ telemetry, planMaxParallelism } = {}) {
  if (!Number.isInteger(planMaxParallelism) || planMaxParallelism < 1 || planMaxParallelism > 4) {
    fail('MISSION_CONCURRENCY_PLAN_LIMIT_INVALID');
  }
  if (!telemetry || typeof telemetry !== 'object' || Array.isArray(telemetry) ||
      !Number.isInteger(telemetry.cpuSlots) || telemetry.cpuSlots < 1 || telemetry.cpuSlots > 64 ||
      !Number.isSafeInteger(telemetry.availableMemoryBytes) || telemetry.availableMemoryBytes < 1 ||
      !Number.isSafeInteger(telemetry.memoryPerTaskBytes) || telemetry.memoryPerTaskBytes < 1) {
    fail('MISSION_CONCURRENCY_TELEMETRY_INVALID');
  }
  const activeCpuProcesses = telemetry.activeCpuProcesses ?? 0;
  if (!isCount(activeCpuProcesses) ||
      (telemetry.runnerSlots !== undefined && !isCount(telemetry.runnerSlots)) ||
      (telemetry.modelSlots !== undefined && !isCount(telemetry.modelSlots)) ||
      (telemetry.apiSlots !== undefined && !isCount(telemetry.apiSlots)) ||
      (telemetry.cpuPressure !== undefined && (!Number.isFinite(telemetry.cpuPressure) || telemetry.cpuPressure < 0 || telemetry.cpuPressure > 1)) ||
      (telemetry.memoryPressure !== undefined && (!Number.isFinite(telemetry.memoryPressure) || telemetry.memoryPressure < 0 || telemetry.memoryPressure > 1)) ||
      (telemetry.diskFreeBytes !== undefined && (!Number.isSafeInteger(telemetry.diskFreeBytes) || telemetry.diskFreeBytes < 0)) ||
      (telemetry.diskPerTaskBytes !== undefined && (!Number.isSafeInteger(telemetry.diskPerTaskBytes) || telemetry.diskPerTaskBytes < 1))) {
    fail('MISSION_CONCURRENCY_TELEMETRY_INVALID');
  }
  if ((telemetry.diskFreeBytes !== undefined) !== (telemetry.diskPerTaskBytes !== undefined)) {
    fail('MISSION_CONCURRENCY_TELEMETRY_INVALID');
  }
  const caps = [
    planMaxParallelism,
    Math.max(0, telemetry.cpuSlots - activeCpuProcesses),
    Math.floor(telemetry.availableMemoryBytes / telemetry.memoryPerTaskBytes)
  ];
  if (telemetry.diskFreeBytes !== undefined) {
    caps.push(Math.floor(telemetry.diskFreeBytes / telemetry.diskPerTaskBytes));
  }
  for (const key of ['runnerSlots', 'modelSlots', 'apiSlots']) {
    if (telemetry[key] !== undefined) caps.push(telemetry[key]);
  }
  let maxParallelism = Math.min(4, ...caps);
  if ((telemetry.cpuPressure ?? 0) >= 0.9 || (telemetry.memoryPressure ?? 0) >= 0.9) {
    maxParallelism = Math.min(maxParallelism, 1);
  }
  return Object.freeze({
    maxParallelism,
    source: 'resource-telemetry'
  });
}
