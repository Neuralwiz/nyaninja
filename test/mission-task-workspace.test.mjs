import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';
import { createMissionTaskWorkspace, integrateMissionTaskWorkspaceResult } from '../src/core/mission-task-workspace.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    list({ prefix = '' } = {}) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

const identity = { missionId: 'mission-1', planDigest: 'a'.repeat(64) };

test('mission tasks receive immutable base snapshots and integrate only reviewed candidates', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const original = await store.writeFile({
    path: 'src/app.js', content: 'export const version = 1;',
    mode: 'create', expectedSha256: null
  });
  const taskWorkspace = await createMissionTaskWorkspace({
    workspaceStore: store, ...identity, taskId: 'implement-ui'
  });
  assert.equal(taskWorkspace.baseRevision, 1);
  assert.equal(taskWorkspace.snapshot.files[0].content, 'export const version = 1;');

  let reviewed = null;
  const integrated = await integrateMissionTaskWorkspaceResult({
    workspaceStore: store,
    taskWorkspace,
    edits: [{
      path: 'src/app.js', op: 'replace', expectedSha256: original.sha256,
      content: 'export const version = 2;'
    }],
    reviewCandidate: async input => {
      reviewed = input;
      return { status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'subninja-skeptic' };
    }
  });
  assert.equal(integrated.status, 'integrated');
  assert.equal(integrated.baseRevision, 1);
  assert.equal(integrated.revision, 2);
  assert.match(reviewed.candidateDigest, /^[a-f0-9]{64}$/);
  assert.equal((await store.readFile({ path: 'src/app.js' })).content, 'export const version = 2;');
});

test('mission task integration rejects unreviewed candidates without changing project files', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const original = await store.writeFile({
    path: 'src/app.js', content: 'export const version = 1;',
    mode: 'create', expectedSha256: null
  });
  const taskWorkspace = await createMissionTaskWorkspace({
    workspaceStore: store, ...identity, taskId: 'implement-ui'
  });
  const result = await integrateMissionTaskWorkspaceResult({
    workspaceStore: store,
    taskWorkspace,
    edits: [{ path: 'src/app.js', op: 'replace', expectedSha256: original.sha256, content: 'export const version = 9;' }],
    reviewCandidate: async () => ({ status: 'not_run', reviewer: 'subninja-skeptic' })
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'MISSION_TASK_CANDIDATE_REVIEW_NOT_PASSED');
  assert.equal((await store.getSnapshot()).revision, 1);
  assert.equal((await store.readFile({ path: 'src/app.js' })).content, 'export const version = 1;');
});

test('parallel mission task workspaces safely rebase disjoint reviewed edits', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const first = await store.writeFile({ path: 'src/one.js', content: 'one', mode: 'create', expectedSha256: null });
  const second = await store.writeFile({ path: 'src/two.js', content: 'two', mode: 'create', expectedSha256: null });
  const [taskA, taskB] = await Promise.all([
    createMissionTaskWorkspace({ workspaceStore: store, ...identity, taskId: 'task-a' }),
    createMissionTaskWorkspace({ workspaceStore: store, ...identity, taskId: 'task-b' })
  ]);
  const approve = async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'subninja-architect' });
  const [resultA, resultB] = await Promise.all([
    integrateMissionTaskWorkspaceResult({
      workspaceStore: store, taskWorkspace: taskA,
      edits: [{ path: 'src/one.js', op: 'replace', expectedSha256: first.sha256, content: 'one changed' }],
      reviewCandidate: approve
    }),
    integrateMissionTaskWorkspaceResult({
      workspaceStore: store, taskWorkspace: taskB,
      edits: [{ path: 'src/two.js', op: 'replace', expectedSha256: second.sha256, content: 'two changed' }],
      reviewCandidate: approve
    })
  ]);
  assert.equal(resultA.status, 'integrated');
  assert.equal(resultB.status, 'integrated');
  assert.ok(resultA.rebased || resultB.rebased, 'one concurrent disjoint edit must rebase against the other committed revision');
  assert.equal(resultA.baseRevision, taskA.baseRevision);
  assert.equal(resultB.baseRevision, taskB.baseRevision);
  assert.equal((await store.readFile({ path: 'src/one.js' })).content, 'one changed');
  assert.equal((await store.readFile({ path: 'src/two.js' })).content, 'two changed');
});

test('parallel mission task workspaces reject rebasing when a touched file changed', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const original = await store.writeFile({ path: 'src/shared.js', content: 'base', mode: 'create', expectedSha256: null });
  const [taskA, taskB] = await Promise.all([
    createMissionTaskWorkspace({ workspaceStore: store, ...identity, taskId: 'writer-a' }),
    createMissionTaskWorkspace({ workspaceStore: store, ...identity, taskId: 'writer-b' })
  ]);
  const approve = async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'subninja-architect' });
  const resultA = await integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace: taskA,
    edits: [{ path: 'src/shared.js', op: 'replace', expectedSha256: original.sha256, content: 'writer A' }],
    reviewCandidate: approve
  });
  const resultB = await integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace: taskB,
    edits: [{ path: 'src/shared.js', op: 'replace', expectedSha256: original.sha256, content: 'writer B' }],
    reviewCandidate: approve
  });
  assert.equal(resultA.status, 'integrated');
  assert.equal(resultB.status, 'stale');
  assert.equal(resultB.reason, 'MISSION_TASK_WORKSPACE_BASE_STALE');
  assert.equal((await store.readFile({ path: 'src/shared.js' })).content, 'writer A');
});

test('mission task workspace rejects candidate edits not based on its pinned file hashes', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  await store.writeFile({ path: 'src/app.js', content: 'safe', mode: 'create', expectedSha256: null });
  const taskWorkspace = await createMissionTaskWorkspace({
    workspaceStore: store, ...identity, taskId: 'inspect'
  });
  await assert.rejects(() => integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace,
    edits: [{ path: 'src/app.js', op: 'replace', expectedSha256: '0'.repeat(64), content: 'unsafe' }],
    reviewCandidate: async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'reviewer' })
  }), /MISSION_TASK_WORKSPACE_BASE_HASH_MISMATCH/);
});


test('task integration revalidates the full snapshot manifest and rejects mutated workspace material', async () => {
  const store = createDurableObjectProjectWorkspaceStore({ storage: fakeStorage() });
  const original = await store.writeFile({
    path: 'src/app.js', content: 'trusted', mode: 'create', expectedSha256: null
  });
  const taskWorkspace = await createMissionTaskWorkspace({
    workspaceStore: store, ...identity, taskId: 'tamper-check'
  });
  taskWorkspace.snapshot.files[0].content = 'tampered';
  await assert.rejects(() => integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace,
    edits: [{ path: 'src/app.js', op: 'replace', expectedSha256: original.sha256, content: 'untrusted' }],
    reviewCandidate: async input => ({ status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'reviewer' })
  }), /MISSION_TASK_WORKSPACE_SNAPSHOT_FILE_INVALID/);
  assert.equal((await store.readFile({ path: 'src/app.js' })).content, 'trusted');
});


test('Mission task workspace integration rejects stale and malformed Mission leases atomically', async () => {
  const storage = fakeStorage();
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  const original = await store.writeFile({
    path: 'src/app.js', content: 'export const version = 1;',
    mode: 'create', expectedSha256: null
  });
  const taskWorkspace = await createMissionTaskWorkspace({
    workspaceStore: store, ...identity, taskId: 'stale-writer'
  });
  const leaseKey = 'nyaninja:mission-run-lease:' +
    createHash('sha256').update(identity.missionId).digest('hex');
  const lease = {
    missionId: identity.missionId, runId: 'run-old', attemptId: 'attempt-old',
    generation: 1, status: 'running',
    leaseExpiresAt: new Date(Date.now() + 120_000).toISOString()
  };
  const missionFence = {
    missionId: identity.missionId, runId: 'run-old', attemptId: 'attempt-old', generation: 1
  };
  const edits = content => [{
    path: 'src/app.js', op: 'replace', expectedSha256: original.sha256, content
  }];
  const reviewCandidate = async input => ({
    status: 'passed', candidateDigest: input.candidateDigest, reviewer: 'independent-reviewer'
  });

  storage.kv.put(leaseKey, { ...lease, runId: 'run-new', attemptId: 'attempt-new', generation: 2 });
  await assert.rejects(() => integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace, missionFence,
    edits: edits('export const version = 2;'), reviewCandidate
  }), /MISSION_RUN_LEASE_LOST/);
  assert.equal((await store.getSnapshot()).revision, 1);

  storage.kv.put(leaseKey, { ...lease, leaseExpiresAt: 'not-a-date' });
  await assert.rejects(() => integrateMissionTaskWorkspaceResult({
    workspaceStore: store, taskWorkspace, missionFence,
    edits: edits('export const version = 3;'), reviewCandidate
  }), /MISSION_RUN_LEASE_LOST/);
  assert.equal((await store.getSnapshot()).revision, 1);
  assert.equal((await store.readFile({ path: 'src/app.js' })).content, 'export const version = 1;');
});
