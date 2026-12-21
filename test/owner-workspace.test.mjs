import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  createOwnerWorkspaceDirectoryStore,
  createOwnerWorkspaceStore,
  ownerWorkspaceCookieHeader,
  ownerWorkspaceSessionFromRequest
} from '../src/runner/owner-workspace.mjs';
import { createProjectOwnerAccessStore } from '../src/runner/project-access.mjs';
import { handleOwnerWorkspaceRequest, resolveWorkspaceProjectKey } from '../src/runner/owner-workspace-http.mjs';
import { ownerWorkspaceCoordinatorName, OWNER_WORKSPACE_DIRECTORY } from '../src/runner/owner-workspace.mjs';

const encryptionKey = randomBytes(32).toString('base64');

function memoryStorage() {
  const values = new Map();
  return {
    kv: {
      get: key => values.get(key),
      put: (key, value) => values.set(key, structuredClone(value))
    },
    transactionSync: fn => fn()
  };
}

test('owner workspace claims local projects, returns the same keys, and rejects a conflicting key', () => {
  const store = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const created = store.create({ workspaceId: 'a'.repeat(32) });
  const session = { workspaceId: created.workspaceId, sessionId: created.sessionId, sessionSecret: created.sessionSecret };
  const projectId = 'b'.repeat(32);
  const projectKey = 'c'.repeat(64);
  const claimed = store.claim(session, [{ projectId, projectKey, title: 'Lantern Tide', createdAt: 1_700_000_000_000 }]);
  assert.equal(claimed.snapshot.projects.length, 1);
  assert.equal(claimed.snapshot.projects[0].projectKey, projectKey);
  assert.equal(store.projectKey(session, projectId), projectKey);
  assert.throws(() => store.claim(session, [{ projectId, projectKey: 'd'.repeat(64), title: 'Annat' }]), /OWNER_WORKSPACE_PROJECT_KEY_CONFLICT/);
  const again = store.read(session, { includeKeys: true });
  assert.equal(again.projects[0].title, 'Lantern Tide');
  assert.equal(again.projects[0].projectKey, projectKey);
});

test('pairing merges two device workspaces without dropping either project', () => {
  const directory = createOwnerWorkspaceDirectoryStore({ storage: memoryStorage() });
  const phone = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const desktop = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const phoneCreated = phone.create({ workspaceId: '1'.repeat(32) });
  const desktopCreated = desktop.create({ workspaceId: '2'.repeat(32) });
  const phoneSession = { workspaceId: phoneCreated.workspaceId, sessionId: phoneCreated.sessionId, sessionSecret: phoneCreated.sessionSecret };
  const desktopSession = { workspaceId: desktopCreated.workspaceId, sessionId: desktopCreated.sessionId, sessionSecret: desktopCreated.sessionSecret };
  phone.claim(phoneSession, [{ projectId: 'a'.repeat(32), projectKey: 'b'.repeat(64), title: 'Telefonspel' }]);
  desktop.claim(desktopSession, [{ projectId: 'c'.repeat(32), projectKey: 'd'.repeat(64), title: 'Datorspel' }]);
  const pairing = phone.startPairing(phoneSession);
  directory.rememberPairing(pairing);
  assert.equal(directory.consumePairing({ code: pairing.code }), phoneCreated.workspaceId);
  const incoming = desktop.exportForMerge(desktopSession);
  const issued = phone.issueSession(phoneCreated.workspaceId);
  const merged = phone.absorb(
    { workspaceId: issued.workspaceId, sessionId: issued.sessionId, sessionSecret: issued.sessionSecret },
    incoming
  );
  desktop.markMerged(desktopSession, phoneCreated.workspaceId);
  assert.deepEqual(merged.projects.map(item => item.title).sort(), ['Datorspel', 'Telefonspel']);
  assert.equal(phone.authorize(desktopSession).authorized, false);
});

test('workspace cookie round-trips and recovery lookup stays hashed', () => {
  const header = ownerWorkspaceCookieHeader('a'.repeat(32), 'b'.repeat(16), 'c'.repeat(64));
  const request = new Request('https://nyaninja.example/', { headers: { cookie: header.split(';')[0] } });
  assert.deepEqual(ownerWorkspaceSessionFromRequest(request), {
    workspaceId: 'a'.repeat(32), sessionId: 'b'.repeat(16), sessionSecret: 'c'.repeat(64)
  });
  const directory = createOwnerWorkspaceDirectoryStore({ storage: memoryStorage() });
  const store = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const created = store.create({ workspaceId: 'a'.repeat(32) });
  directory.rememberRecovery({ recoverySha256: created.recoverySha256, workspaceId: created.workspaceId });
  assert.equal(directory.lookupRecovery({ recoveryKey: created.recoveryKey }), created.workspaceId);
  assert.equal(directory.lookupRecovery({ recoveryKey: 'd'.repeat(64) }), null);
});

function harness() {
  const coordinators = new Map();
  const env = {
    REPAIR_COORDINATOR: {
      getByName(name) {
        if (!coordinators.has(name)) {
          const storage = memoryStorage();
          const workspace = createOwnerWorkspaceStore({ storage, encryptionKey });
          const directory = createOwnerWorkspaceDirectoryStore({ storage });
          const project = createProjectOwnerAccessStore({ storage });
          coordinators.set(name, {
            createOwnerWorkspace: input => workspace.create(input),
            authorizeOwnerWorkspace: session => workspace.authorize(session),
            readOwnerWorkspace: input => workspace.read(input.session, input),
            ownerWorkspaceProjectKey: input => workspace.projectKey(input.session, input.projectId),
            claimOwnerWorkspaceProjects: input => workspace.claim(input.session, input.projects),
            updateOwnerWorkspaceSettings: input => workspace.updateSettings(input.session, input),
            setOwnerWorkspaceActive: input => workspace.setActive(input.session, input),
            startOwnerWorkspacePairing: input => workspace.startPairing(input.session),
            exportOwnerWorkspaceForMerge: input => workspace.exportForMerge(input.session),
            absorbOwnerWorkspace: input => workspace.absorb(input.session, input.incoming),
            issueOwnerWorkspaceSession: input => workspace.issueSession(input.workspaceId),
            markOwnerWorkspaceMerged: input => workspace.markMerged(input.session, input.survivingWorkspaceId),
            rememberOwnerWorkspaceRecovery: input => directory.rememberRecovery(input),
            lookupOwnerWorkspaceRecovery: input => directory.lookupRecovery(input),
            rememberOwnerWorkspacePairing: input => directory.rememberPairing(input),
            consumeOwnerWorkspacePairing: input => directory.consumePairing(input),
            authorizeProjectAccess: input => project.authorize(input),
            bindProjectWorkspace: input => project.bindWorkspace(input),
            rebindProjectWorkspace: input => project.rebindWorkspace(input),
            getProjectWorkspaceId: input => project.getWorkspaceId(input)
          });
        }
        return coordinators.get(name);
      }
    }
  };
  return env;
}

function cookieFrom(response) {
  return response.headers.get('set-cookie')?.split(';')[0] ?? '';
}

test('workspace HTTP session claims a browser project and a second device can recover it', async () => {
  const env = harness();
  const created = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }), env);
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.created, true);
  assert.match(createdBody.recoveryKey, /^[a-f0-9]{64}$/);
  const cookie = cookieFrom(created);
  const projectId = 'e'.repeat(32);
  const projectKey = 'f'.repeat(64);
  const claimed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/claim', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projects: [{ projectId, projectKey, title: 'Askvakt', createdAt: Date.now() }] })
  }), env);
  const claimedBody = await claimed.json();
  assert.equal(claimed.status, 200);
  assert.equal(claimedBody.projects[0].projectKey, projectKey);

  const recovered = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/recover', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recoveryKey: createdBody.recoveryKey })
  }), env);
  const recoveredBody = await recovered.json();
  assert.equal(recovered.status, 200);
  assert.equal(recoveredBody.projects[0].projectId, projectId);
  assert.equal(recoveredBody.projects[0].projectKey, projectKey);

  const resolved = await resolveWorkspaceProjectKey(new Request('https://nyaninja.example/v1/projects/' + projectId + '/missions', {
    headers: { cookie: cookieFrom(recovered) }
  }), env, projectId);
  assert.equal(resolved, projectKey);
  assert.equal(ownerWorkspaceCoordinatorName(createdBody.workspaceId).startsWith('owner-workspace-v1:'), true);
  assert.equal(OWNER_WORKSPACE_DIRECTORY, 'owner-workspace-directory-v1');
});
