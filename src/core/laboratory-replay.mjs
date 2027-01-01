import { MAX_TERMINAL_BATCH_PARALLELISM } from './mission-concurrency-budget.mjs';

// Historical measurements only. Never copy raw runner output, job identities or paths.
const count = n => Number.isSafeInteger(n) && n >= 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function batchMeasurements(output) {
  const commands = output?.commands;
  const metrics = output?.telemetry;
  if (!Array.isArray(commands) || commands.length < 2 || commands.length > 6 ||
      !commands.every(item => typeof item?.success === 'boolean') || !metrics) return null;
  const { wallTimeMs, peakConcurrency, configuredParallelism, totalCommandDurationMs,
    timedOutCount, truncatedOutputCount } = metrics;
  if (![wallTimeMs, peakConcurrency, configuredParallelism, totalCommandDurationMs,
        timedOutCount, truncatedOutputCount].every(count) ||
      peakConcurrency < 1 || peakConcurrency > Math.min(configuredParallelism, commands.length) ||
      configuredParallelism > MAX_TERMINAL_BATCH_PARALLELISM ||
      timedOutCount !== commands.filter(item => item.timedOut === true).length ||
      truncatedOutputCount !== commands.filter(item => item.outputTruncated === true).length ||
      commands.some(item => item.success && item.timedOut === true)) return null;
  return { wallTimeMs, peakConcurrency, configuredParallelism, totalCommandDurationMs,
    timedOutCount, truncatedOutputCount };
}

export function laboratoryReplay(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok') return null;
  const out = entry.output;
  if (entry.name === 'terminal_batch' && out?.schema === 'nyaninja/terminal-batch-result/v1') {
    const metrics = batchMeasurements(out);
    if (!metrics || !count(out.workspaceRevision)) return null;
    const failedCount = out.commands.filter(item => !item.success).length;
    if (out.status !== (failedCount ? 'partial' : 'completed')) return null;
    return {
      source: 'recorded_batch', workspaceRevision: out.workspaceRevision,
      commandCount: out.commands.length, failedCount, ...metrics
    };
  }
  if (entry.name !== 'computer_observe' || out?.schema !== 'nyaninja/linux-computer-observation/v1' ||
      !digest(out.digest) || !count(out.cpuSlots) || out.cpuSlots < 1 ||
      !count(out.availableMemoryBytes) || !count(out.diskFreeBytes) ||
      !count(out.diskTotalBytes) || out.diskFreeBytes > out.diskTotalBytes) return null;
  return {
    source: 'recorded_observation', digest: out.digest,
    workspaceRevision: count(out.workspaceRevision) ? out.workspaceRevision : null,
    cpuSlots: out.cpuSlots, availableMemoryBytes: out.availableMemoryBytes,
    diskFreeBytes: out.diskFreeBytes, activeRunnerJobs: count(out.activeRunnerJobs) ? out.activeRunnerJobs : null,
    restoredFromSnapshot: typeof out.restoredFromSnapshot === 'boolean' ? out.restoredFromSnapshot : null
  };
}
