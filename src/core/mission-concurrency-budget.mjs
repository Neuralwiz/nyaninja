const fail = code => { throw new Error(code); };
const isCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 64;
const absentOptional = value => value === undefined || value === null;
const MAX_TELEMETRY_AGE_MS = 15_000;

/** Hard execution caps shared by Mission scheduling and the Linux terminal adapter. */
export const MAX_RUNNING_JOBS = 6;
export const MAX_TERMINAL_BATCH_PARALLELISM = 4;

/**
 * Derive a conservative task concurrency cap from trusted runtime telemetry.
 * Missing CPU occupancy, identity or a fresh observation is an error.
 * Callers must fail closed; absent measurements are not idle capacity.
 */
export function deriveMissionConcurrencyBudget({
  telemetry, planMaxParallelism, expectedRuntimeId = null, nowMs = Date.now(), maxAgeMs = MAX_TELEMETRY_AGE_MS
} = {}) {
  if (!Number.isInteger(planMaxParallelism) || planMaxParallelism < 1 || planMaxParallelism > 4) {
    fail('MISSION_CONCURRENCY_PLAN_LIMIT_INVALID');
  }
  if (!telemetry || typeof telemetry !== 'object' || Array.isArray(telemetry) ||
      !Number.isInteger(telemetry.cpuSlots) || telemetry.cpuSlots < 1 || telemetry.cpuSlots > 64 ||
      !Number.isSafeInteger(telemetry.availableMemoryBytes) || telemetry.availableMemoryBytes < 1 ||
      !Number.isSafeInteger(telemetry.memoryPerTaskBytes) || telemetry.memoryPerTaskBytes < 1 ||
      !Number.isInteger(telemetry.activeCpuProcesses) || !isCount(telemetry.activeCpuProcesses) ||
      typeof telemetry.runtimeId !== 'string' || !telemetry.runtimeId.trim() || telemetry.runtimeId.length > 160 ||
      !Number.isSafeInteger(telemetry.observedAtMs) || telemetry.observedAtMs < 1) {
    fail('MISSION_CONCURRENCY_TELEMETRY_INVALID');
  }
  if (typeof expectedRuntimeId === 'string' && expectedRuntimeId && telemetry.runtimeId !== expectedRuntimeId) {
    fail('MISSION_CONCURRENCY_TELEMETRY_IDENTITY_MISMATCH');
  }
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 ||
      telemetry.observedAtMs > nowMs + 1_000 || nowMs - telemetry.observedAtMs > maxAgeMs) {
    fail('MISSION_CONCURRENCY_TELEMETRY_STALE');
  }
  const activeCpuProcesses = telemetry.activeCpuProcesses;
  if ((telemetry.runnerSlots !== undefined && !isCount(telemetry.runnerSlots)) ||
      (telemetry.modelSlots !== undefined && !isCount(telemetry.modelSlots)) ||
      (telemetry.apiSlots !== undefined && !isCount(telemetry.apiSlots)) ||
      (!absentOptional(telemetry.cpuPressure) && (!Number.isFinite(telemetry.cpuPressure) || telemetry.cpuPressure < 0 || telemetry.cpuPressure > 1)) ||
      (!absentOptional(telemetry.memoryPressure) && (!Number.isFinite(telemetry.memoryPressure) || telemetry.memoryPressure < 0 || telemetry.memoryPressure > 1)) ||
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
    source: 'resource-telemetry',
    runtimeId: telemetry.runtimeId,
    observedAtMs: telemetry.observedAtMs
  });
}
