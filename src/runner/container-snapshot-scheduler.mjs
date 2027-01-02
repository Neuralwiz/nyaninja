/**
 * Dirty-tracked container snapshots. Consecutive terminal commands skip a full
 * snapshot when a durable snapshot already exists; a flush is guaranteed after
 * idle debounce, max dirty age, explicit checkpoint, or container stop.
 */

export const SNAPSHOT_DEBOUNCE_MS = 1_500;
export const SNAPSHOT_MAX_DIRTY_MS = 8_000;
export const CONTAINER_SNAPSHOT_NAME = 'nyaninja-workspace';

export function createContainerSnapshotScheduler({
  takeSnapshot,
  persistSnapshot,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = id => clearTimeout(id),
  waitUntil = null,
  debounceMs = SNAPSHOT_DEBOUNCE_MS,
  maxDirtyMs = SNAPSHOT_MAX_DIRTY_MS
} = {}) {
  if (typeof takeSnapshot !== 'function' || typeof persistSnapshot !== 'function') {
    throw new Error('CONTAINER_SNAPSHOT_SCHEDULER_INVALID');
  }

  let dirty = false;
  let lastSnapshotAt = 0;
  let lastResult = null;
  let timer = null;
  let settleTimer = null;
  let inFlight = null;
  let dirtySince = 0;
  let dirtyGeneration = 0;

  const mark = () => {
    dirty = true;
    dirtyGeneration += 1;
    if (!dirtySince) dirtySince = now();
  };

  const clearTimer = () => {
    if (timer != null) {
      cancel(timer);
      settleTimer?.({ status: 'superseded' });
      settleTimer = null;
      timer = null;
    }
  };

  const runFlush = async ({ force = false } = {}) => {
    if (inFlight) return inFlight;
    if (!dirty && !force) {
      return lastResult ?? { status: 'clean', workspacePersistence: lastSnapshotAt ? 'durable' : 'unknown', snapshotSize: lastResult?.snapshotSize ?? null };
    }
    const startedGeneration = dirtyGeneration;
    inFlight = (async () => {
      try {
        const snapshot = await takeSnapshot();
        if (typeof snapshot?.id !== 'string' || !snapshot.id.trim()) throw new Error('SNAPSHOT_ID_MISSING');
        await persistSnapshot(snapshot);
        if (dirtyGeneration === startedGeneration) {
          dirty = false;
          dirtySince = 0;
        }
        lastSnapshotAt = now();
        lastResult = {
          status: 'durable',
          workspacePersistence: 'durable',
          snapshotSize: snapshot?.size ?? null,
          snapshotId: snapshot?.id ?? null
        };
        return lastResult;
      } catch (error) {
        lastResult = {
          status: 'snapshot_failed',
          workspacePersistence: 'snapshot_failed',
          snapshotSize: null,
          reason: String(error?.message ?? 'SNAPSHOT_FAILED').slice(0, 120)
        };
        return lastResult;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  const armDebounce = () => {
    clearTimer();
    const pending = new Promise(resolve => {
      settleTimer = resolve;
      timer = schedule(() => {
        settleTimer = null;
        timer = null;
        resolve(runFlush());
      }, debounceMs);
    });
    if (typeof waitUntil === 'function') waitUntil(pending);
    return pending;
  };

  return {
    markDirty() {
      mark();
    },
    isDirty() {
      return dirty === true;
    },
    lastSnapshotAt() {
      return lastSnapshotAt;
    },
    async afterMutation() {
      mark();
      if (inFlight) {
        await inFlight;
        if (dirty) return runFlush({ force: true });
      }
      const age = lastSnapshotAt ? now() - lastSnapshotAt : Number.POSITIVE_INFINITY;
      const dirtyAge = dirtySince ? now() - dirtySince : 0;
      if (lastResult?.status === 'snapshot_failed' || !lastSnapshotAt || age >= maxDirtyMs || dirtyAge >= maxDirtyMs) {
        clearTimer();
        return runFlush({ force: true });
      }
      armDebounce();
      return {
        status: 'deferred',
        workspacePersistence: 'deferred',
        snapshotSize: lastResult?.snapshotSize ?? null,
        snapshotId: lastResult?.snapshotId ?? null
      };
    },
    async flush({ force = false } = {}) {
      clearTimer();
      if (inFlight) await inFlight;
      const result = await runFlush({ force: force || dirty });
      if (dirty) return runFlush({ force: true });
      return result;
    },
    async flushIfDirty() {
      if (inFlight) await inFlight;
      if (!dirty) return lastResult ?? { status: 'clean', workspacePersistence: lastSnapshotAt ? 'durable' : 'unknown', snapshotSize: null };
      return this.flush({ force: true });
    }
  };
}
