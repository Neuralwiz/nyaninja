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

function harness({ failAbsorb = false, failRebindAfter = null, failSettle = false } = {}) {
  const coordinators = new Map();
  let rebindCount = 0;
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
            touchOwnerWorkspaceSession: input => workspace.touch(input.session),
            listOwnerWorkspaceSessions: input => workspace.listSessions(input.session),
            revokeOwnerWorkspaceSession: input => workspace.revokeSession(input.session, input.sessionId),
            startOwnerWorkspacePairing: input => workspace.startPairing(input.session),
            exportOwnerWorkspaceForMerge: input => workspace.exportForMerge(input.session),
            absorbOwnerWorkspace: input => {
              if (failAbsorb) throw new Error('OWNER_WORKSPACE_MERGE_INCOMPLETE');
              return input.session
                ? workspace.absorb(input.session, input.incoming, input)
                : workspace.absorbTrusted(input.incoming, input);
            },
            issueOwnerWorkspaceSession: input => workspace.issueSession(input.workspaceId),
            markOwnerWorkspaceMerged: input => workspace.markMerged(input.session, input.survivingWorkspaceId),
            beginOwnerWorkspaceOutgoingMerge: input => workspace.beginOutgoingMerge(input.session, input),
            ownerWorkspaceOutgoingMerge: input => workspace.outgoingMerge(input.session),
            rememberOwnerWorkspaceRecovery: input => directory.rememberRecovery(input),
            lookupOwnerWorkspaceRecovery: input => directory.lookupRecovery(input),
            lookupOwnerWorkspaceAccount: input => directory.lookupAccount(input),
            bindOwnerWorkspaceAccount: input => directory.bindAccount(input),
            rememberOwnerWorkspacePairing: input => directory.rememberPairing(input),
            consumeOwnerWorkspacePairing: input => directory.consumePairing(input),
            beginOwnerWorkspacePairingMerge: input => directory.beginPairingMerge(input),
            beginOwnerWorkspaceRecoveryMerge: input => directory.beginRecoveryMerge(input),
            recordOwnerWorkspaceMergeProgress: input => directory.recordMergeProgress(input),
            settleOwnerWorkspaceMerge: input => directory.settleMerge(input),
            ownerWorkspacePairingBlocked: input => directory.pairingBlocked(input),
            noteOwnerWorkspacePairingFailure: input => directory.notePairingFailure(input),
            authorizeProjectAccess: input => project.authorize(input),
            bindProjectWorkspace: input => project.bindWorkspace(input),
            rebindProjectWorkspace: input => {
              if (failRebindAfter != null && rebindCount >= failRebindAfter) {
                rebindCount += 1;
                return { bound: false, reason: 'PROJECT_WORKSPACE_REBIND_FAILED' };
              }
              rebindCount += 1;
              return project.rebindWorkspace(input);
            },
            settleProjectWorkspaceBinding: input => {
              if (failSettle) return { settled: false, reason: 'PROJECT_WORKSPACE_SETTLE_FAILED' };
              return project.settleWorkspaceBinding(input);
            },
            getProjectWorkspaceId: input => project.getWorkspaceId(input),
            getProjectWorkspaceBinding: input => project.getWorkspaceBinding(input)
          });
        }
        return coordinators.get(name);
      }
    }
  };
  env.clearFaults = () => {
    failAbsorb = false;
    failRebindAfter = null;
    failSettle = false;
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

function projectFixture(index) {
  return {
    projectId: index.toString(16).padStart(32, '0'),
    projectKey: (index + 1000).toString(16).padStart(64, '0'),
    title: 'Projekt ' + index,
    createdAt: Date.now()
  };
}

async function openWorkspace(env) {
  const created = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }), env);
  return { cookie: cookieFrom(created), body: await created.json() };
}

async function claimProjects(env, cookie, projects) {
  const response = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/claim', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projects })
  }), env);
  return { response, body: await response.json() };
}

async function resolveProject(env, cookie, project) {
  return resolveWorkspaceProjectKey(new Request('https://nyaninja.example/v1/projects/' + project.projectId + '/missions', {
    headers: { cookie }
  }), env, project.projectId);
}

async function pairDevices(env, { failAbsorb = false, failRebindAfter = null } = {}) {
  const phone = await openWorkspace(env);
  const desktop = await openWorkspace(env);
  const phoneProject = projectFixture(1);
  const desktopProject = projectFixture(2);
  const desktopProjectB = projectFixture(6);
  assert.equal((await claimProjects(env, phone.cookie, [phoneProject])).response.status, 200);
  assert.equal((await claimProjects(env, desktop.cookie, [desktopProject, desktopProjectB])).response.status, 200);
  const started = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/start', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: phone.cookie }, body: '{}'
  }), env);
  const pairing = await started.json();
  return { phone, desktop, phoneProject, desktopProject, desktopProjectB, code: pairing.code, failAbsorb, failRebindAfter };
}

test('pairing keeps source access after absorb failure and the consumed code can resume', async () => {
  const env = harness({ failAbsorb: true });
  const devices = await pairDevices(env);
  const failed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: devices.desktop.cookie },
    body: JSON.stringify({ code: devices.code })
  }), env);
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).error, 'OWNER_WORKSPACE_MERGE_INCOMPLETE');
  assert.equal(await resolveProject(env, devices.desktop.cookie, devices.desktopProject), devices.desktopProject.projectKey);
  assert.equal(await resolveProject(env, devices.phone.cookie, devices.phoneProject), devices.phoneProject.projectKey);
  env.clearFaults();
  const resumed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: devices.desktop.cookie },
    body: JSON.stringify({ code: devices.code })
  }), env);
  const resumedBody = await resumed.json();
  assert.equal(resumed.status, 200);
  assert.deepEqual(resumedBody.projects.map(item => item.title).sort(), ['Projekt 1', 'Projekt 2', 'Projekt 6']);
  const mergedCookie = cookieFrom(resumed);
  assert.equal(await resolveProject(env, mergedCookie, devices.phoneProject), devices.phoneProject.projectKey);
  assert.equal(await resolveProject(env, mergedCookie, devices.desktopProject), devices.desktopProject.projectKey);
});

test('partial rebind leaves both projects reachable and retry finishes the merge', async () => {
  const env = harness({ failRebindAfter: 1 });
  const devices = await pairDevices(env);
  const failed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: devices.desktop.cookie },
    body: JSON.stringify({ code: devices.code })
  }), env);
  assert.equal(failed.status, 503);
  assert.equal(await resolveProject(env, devices.desktop.cookie, devices.desktopProject), devices.desktopProject.projectKey);
  assert.equal(await resolveProject(env, devices.desktop.cookie, devices.desktopProjectB), devices.desktopProjectB.projectKey);
  assert.equal(await resolveProject(env, devices.phone.cookie, devices.phoneProject), devices.phoneProject.projectKey);
  env.clearFaults();
  const resumed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: devices.desktop.cookie },
    body: JSON.stringify({ code: devices.code })
  }), env);
  assert.equal(resumed.status, 200);
  const mergedCookie = cookieFrom(resumed);
  assert.equal(await resolveProject(env, mergedCookie, devices.desktopProject), devices.desktopProject.projectKey);
  assert.equal(await resolveProject(env, mergedCookie, devices.desktopProjectB), devices.desktopProjectB.projectKey);
  assert.equal(await resolveProject(env, mergedCookie, devices.phoneProject), devices.phoneProject.projectKey);
});

test('recovery merge failure does not open a fresh session that drops the current projects', async () => {
  const env = harness({ failAbsorb: true });
  const phone = await openWorkspace(env);
  const desktop = await openWorkspace(env);
  const phoneProject = projectFixture(3);
  const desktopProject = projectFixture(4);
  await claimProjects(env, phone.cookie, [phoneProject]);
  await claimProjects(env, desktop.cookie, [desktopProject]);
  const failed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/recover', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: desktop.cookie },
    body: JSON.stringify({ recoveryKey: phone.body.recoveryKey })
  }), env);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('set-cookie'), null);
  assert.equal(await resolveProject(env, desktop.cookie, desktopProject), desktopProject.projectKey);
  env.clearFaults();
  const recovered = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/recover', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: desktop.cookie },
    body: JSON.stringify({ recoveryKey: phone.body.recoveryKey })
  }), env);
  const recoveredBody = await recovered.json();
  assert.equal(recovered.status, 200);
  assert.equal(recoveredBody.projects.length, 2);
});

test('concurrent claims keep the first workspace and leave the project accessible', async () => {
  const env = harness();
  const first = await openWorkspace(env);
  const second = await openWorkspace(env);
  const project = projectFixture(5);
  const claimed = await claimProjects(env, first.cookie, [project]);
  assert.equal(claimed.response.status, 200);
  const conflict = await claimProjects(env, second.cookie, [project]);
  assert.equal(conflict.response.status, 200);
  assert.equal(conflict.body.conflicts[0].reason, 'PROJECT_WORKSPACE_CONFLICT');
  assert.equal(await resolveProject(env, first.cookie, project), project.projectKey);
  assert.equal(await resolveProject(env, second.cookie, project), null);
});

test('more than 64 combined projects merge without dropping either library', async () => {
  const env = harness();
  const phone = await openWorkspace(env);
  const desktop = await openWorkspace(env);
  const phoneProjects = Array.from({ length: 40 }, (_, index) => projectFixture(100 + index));
  const desktopProjects = Array.from({ length: 40 }, (_, index) => projectFixture(200 + index));
  assert.equal((await claimProjects(env, phone.cookie, phoneProjects)).body.projects.length, 40);
  assert.equal((await claimProjects(env, desktop.cookie, desktopProjects)).body.projects.length, 40);
  const started = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/start', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: phone.cookie }, body: '{}'
  }), env);
  const pairing = await started.json();
  const merged = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: desktop.cookie },
    body: JSON.stringify({ code: pairing.code })
  }), env);
  const mergedBody = await merged.json();
  assert.equal(merged.status, 200);
  assert.equal(mergedBody.projects.length, 80);
  assert.equal(mergedBody.projectLimit, 256);
  const cookie = cookieFrom(merged);
  assert.equal(await resolveProject(env, cookie, phoneProjects[0]), phoneProjects[0].projectKey);
  assert.equal(await resolveProject(env, cookie, desktopProjects[39]), desktopProjects[39].projectKey);
});

test('claim reports the project capacity instead of dropping existing projects', async () => {
  const store = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const created = store.create({ workspaceId: 'a'.repeat(32) });
  const session = { workspaceId: created.workspaceId, sessionId: created.sessionId, sessionSecret: created.sessionSecret };
  const projects = Array.from({ length: 256 }, (_, index) => ({
    projectId: index.toString(16).padStart(32, '0'),
    projectKey: (index + 1).toString(16).padStart(64, '0'),
    title: 'P' + index
  }));
  assert.equal(store.claim(session, projects).snapshot.projects.length, 256);
  assert.throws(() => store.claim(session, [{
    projectId: 'f'.repeat(32),
    projectKey: 'e'.repeat(64),
    title: 'Overflow'
  }]), /OWNER_WORKSPACE_PROJECT_LIMIT/);
  assert.equal(store.read(session, { includeKeys: true }).projects.length, 256);
});

test('recording the same active conversation does not bump the workspace revision', () => {
  const store = createOwnerWorkspaceStore({ storage: memoryStorage(), encryptionKey });
  const created = store.create({ workspaceId: 'a'.repeat(32) });
  const session = { workspaceId: created.workspaceId, sessionId: created.sessionId, sessionSecret: created.sessionSecret };
  const projectId = 'b'.repeat(32);
  store.claim(session, [{ projectId, projectKey: 'c'.repeat(64), title: 'Delat' }]);
  const first = store.setActive(session, { projectId, missionId: 'mission-1' });
  const second = store.setActive(session, { projectId, missionId: 'mission-1' });
  assert.equal(second.revision, first.revision);
  assert.equal(second.active.missionId, 'mission-1');
});

test('a paired device can be disconnected without dropping the shared projects', async () => {
  const env = harness();
  const phone = await openWorkspace(env);
  const desktop = await openWorkspace(env);
  const phoneProject = projectFixture(7);
  const desktopProject = projectFixture(8);
  await claimProjects(env, phone.cookie, [phoneProject]);
  await claimProjects(env, desktop.cookie, [desktopProject]);
  const started = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/start', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: phone.cookie }, body: '{}'
  }), env);
  const pairing = await started.json();
  const merged = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: desktop.cookie },
    body: JSON.stringify({ code: pairing.code })
  }), env);
  const mergedCookie = cookieFrom(merged);
  const listed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/devices', {
    headers: { cookie: phone.cookie }
  }), env);
  const listedBody = await listed.json();
  assert.equal(listed.status, 200);
  assert.equal(listedBody.devices.length, 2);
  const other = listedBody.devices.find(item => item.current !== true);
  const revoked = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/devices/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: phone.cookie },
    body: JSON.stringify({ sessionId: other.sessionId })
  }), env);
  assert.equal(revoked.status, 200);
  const denied = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace', {
    headers: { cookie: mergedCookie }
  }), env);
  assert.equal(denied.status, 401);
  assert.equal(await resolveProject(env, mergedCookie, phoneProject), null);
  assert.equal(await resolveProject(env, phone.cookie, phoneProject), phoneProject.projectKey);
  assert.equal(await resolveProject(env, phone.cookie, desktopProject), desktopProject.projectKey);
  const isolated = await openWorkspace(env);
  assert.equal(await resolveProject(env, isolated.cookie, phoneProject), null);
});

test('pairing failures are rate limited without accepting an unknown code', async () => {
  const env = harness();
  const desktop = await openWorkspace(env);
  let last = null;
  for (let attempt = 0; attempt < 9; attempt += 1) {
    last = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: desktop.cookie, 'cf-connecting-ip': '203.0.113.9' },
      body: JSON.stringify({ code: 'ABCDEFGH' })
    }), env);
  }
  assert.equal(last.status, 429);
  assert.equal((await last.json()).error, 'OWNER_WORKSPACE_PAIRING_RATE_LIMITED');
});

function enableAccess(env) {
  env.ACCESS_AUD = 'a'.repeat(64);
  env.ACCESS_TEAM_DOMAIN = 'blue-paper-daba.cloudflareaccess.com';
  env.verifyAccessIdentity = async () => 'neuralviz@outlook.com';
  return env;
}

test('an Access login opens the same workspace on every device and retires pairing', async () => {
  const env = harness();
  const browser = await openWorkspace(env);
  const projectId = '9'.repeat(32);
  const projectKey = '8'.repeat(64);
  await claimProjects(env, browser.cookie, [{ projectId, projectKey, title: 'Befintligt', createdAt: Date.now() }]);
  enableAccess(env);
  const adopted = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: browser.cookie },
    body: '{}'
  }), env);
  const adoptedBody = await adopted.json();
  assert.equal(adopted.status, 200);
  assert.equal(adoptedBody.account, true);
  assert.equal(adoptedBody.created, false);
  assert.equal(adoptedBody.workspaceId, browser.body.workspaceId);
  assert.equal(adoptedBody.recoveryKey, undefined);

  const phone = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }), env);
  const phoneBody = await phone.json();
  assert.equal(phone.status, 200);
  assert.equal(phoneBody.workspaceId, browser.body.workspaceId);
  assert.equal(phoneBody.projects[0].projectKey, projectKey);
  assert.equal(await resolveWorkspaceProjectKey(new Request('https://nyaninja.example/projects', {
    headers: { cookie: cookieFrom(phone) }
  }), env, projectId), projectKey);

  const anonymous = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }), { ...env, verifyAccessIdentity: async () => null });
  assert.equal(anonymous.status, 401);
  const pairing = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/pair/start', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: browser.cookie }, body: '{}'
  }), env);
  assert.equal(pairing.status, 410);
  const recovery = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/recover', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recoveryKey: 'a'.repeat(64) })
  }), env);
  assert.equal(recovery.status, 410);
});


test('active project publish rejects an unclaimed project, then succeeds after claim; stale settings conflict', async () => {
  const env = harness();
  const created = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  }), env);
  const cookie = cookieFrom(created);
  const projectId = '1'.repeat(32);
  const projectKey = '2'.repeat(64);
  const unknown = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/active', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projectId, missionId: null })
  }), env);
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, 'OWNER_WORKSPACE_PROJECT_UNKNOWN');
  const claimed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/claim', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projects: [{ projectId, projectKey, title: '', createdAt: Date.now() }] })
  }), env);
  assert.equal(claimed.status, 200);
  const active = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/active', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ projectId, missionId: null })
  }), env);
  assert.equal(active.status, 200);
  const snapshot = await active.json();
  const stale = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ railOpen: true, expectedRevision: snapshot.revision - 1 })
  }), env);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, 'OWNER_WORKSPACE_REVISION_CONFLICT');
  const fresh = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ railOpen: true, expectedRevision: snapshot.revision })
  }), env);
  assert.equal(fresh.status, 200);
});

test('reopening an authenticated account reuses the existing browser session', async () => {
  const env = harness();
  enableAccess(env);
  const open = cookie => handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/session', { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: '{}' }), env);
  const first = await open();
  assert.equal(first.status, 200);
  const cookie = cookieFrom(first);
  const initial = await first.json();
  const second = await open(cookie);
  assert.equal(second.status, 200);
  const reopened = await second.json();
  assert.equal(reopened.workspaceId, initial.workspaceId);
  assert.equal(reopened.sessionId, initial.sessionId);
  const listed = await handleOwnerWorkspaceRequest(new Request('https://nyaninja.example/v1/workspace/devices', { headers: { cookie } }), env);
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).devices.length, 1);
});
