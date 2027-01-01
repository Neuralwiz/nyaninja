import { EXECUTION_CAPACITY_SCRIPT } from './terminal-session.mjs';

const fields = ['cpuSlots', 'activeCpuProcesses', 'availableMemoryBytes',
  'diskFreeBytes', 'diskTotalBytes', 'runnerSlots', 'activeRunnerJobs'];

// No ensureContainer, workspace import, snapshot restore or caller-controlled argv.
export function createCapacityReader(getContainer, now = Date.now) {
  const pending = new WeakMap();
  async function measure(container) {
    const process = await container.exec([
      '/usr/bin/timeout', '--kill-after=1', '4', 'python3', '-I', '-S', '-c', EXECUTION_CAPACITY_SCRIPT
    ], { cwd: '/workspace' });
    const output = await process.output();
    if (output.exitCode !== 0 || output.stdout.byteLength > 8192) throw new Error('CAPACITY_READ_FAILED');
    const raw = JSON.parse(new TextDecoder().decode(output.stdout));
    const at = now();
    if (!container.running || !Number.isSafeInteger(raw?.observedAtMs) ||
        raw.observedAtMs > at + 1000 || at - raw.observedAtMs > 15000 ||
        fields.some(key => !Number.isSafeInteger(raw[key]) || raw[key] < 0) ||
        !raw.cpuSlots || !raw.diskTotalBytes || raw.diskFreeBytes > raw.diskTotalBytes) {
      throw new Error('CAPACITY_INVALID');
    }
    return { status: 'running', observedAtMs: raw.observedAtMs,
      ...Object.fromEntries(fields.map(key => [key, raw[key]])) };
  }

  return async function read() {
    const container = getContainer();
    if (container?.running === false) return { status: 'stopped', observedAtMs: now() };
    if (container?.running !== true) throw new Error('CAPACITY_UNAVAILABLE');
    if (!pending.has(container)) {
      pending.set(container, measure(container).finally(() => pending.delete(container)));
    }
    const measurement = await pending.get(container);
    if (getContainer() !== container || container.running !== true) throw new Error('CAPACITY_INVALID');
    return measurement;
  };
}
