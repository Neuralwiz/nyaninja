import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  createOwnerWorkspaceDirectoryStore,
  createOwnerWorkspaceStore,
  OWNER_WORKSPACE_DIRECTORY,
  ownerWorkspaceCoordinatorName
} from '../src/runner/owner-workspace.mjs';
import { createProjectOwnerAccessStore } from '../src/runner/project-access.mjs';
import { handleOwnerWorkspaceRequest, resolveWorkspaceProjectKey } from '../src/runner/owner-workspace-http.mjs';
import { handleOwnerAccountRequest } from '../src/runner/owner-account-http.mjs';
import { base64url, encodeCbor, verifyAuthentication, verifyRegistration } from '../src/runner/webauthn.mjs';

const encryptionKey = randomBytes(32).toString('base64');
const origin = 'https://nyaninja.example';
const rpId = 'nyaninja.example';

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

function harness() {
  const coordinators = new Map();
  return {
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
            absorbOwnerWorkspace: input => input.session
              ? workspace.absorb(input.session, input.incoming, input)
              : workspace.absorbTrusted(input.incoming, input),
            issueOwnerWorkspaceSession: input => workspace.issueSession(input.workspaceId),
            markOwnerWorkspaceMerged: input => workspace.markMerged(input.session, input.survivingWorkspaceId),
            beginOwnerWorkspaceOutgoingMerge: input => workspace.beginOutgoingMerge(input.session, input),
            ownerWorkspaceOutgoingMerge: input => workspace.outgoingMerge(input.session),
            bindOwnerWorkspace: input => workspace.bindOwner(input.session),
            bindOwnerWorkspaceTrusted: input => workspace.bindOwnerTrusted(input.workspaceId),
            rememberOwnerWorkspaceRecovery: input => directory.rememberRecovery(input),
            lookupOwnerWorkspaceRecovery: input => directory.lookupRecovery(input),
            rememberOwnerWorkspacePairing: input => directory.rememberPairing(input),
            consumeOwnerWorkspacePairing: input => directory.consumePairing(input),
            beginOwnerWorkspacePairingMerge: input => directory.beginPairingMerge(input),
            beginOwnerWorkspaceRecoveryMerge: input => directory.beginRecoveryMerge(input),
            recordOwnerWorkspaceMergeProgress: input => directory.recordMergeProgress(input),
            settleOwnerWorkspaceMerge: input => directory.settleMerge(input),
            ownerWorkspacePairingBlocked: input => directory.pairingBlocked(input),
            noteOwnerWorkspacePairingFailure: input => directory.notePairingFailure(input),
            readOwnerAccount: () => directory.readAccount(),
            ensureOwnerAccountUserId: () => directory.ensureUserId(),
            beginOwnerAccountChallenge: input => directory.beginChallenge(input),
            consumeOwnerAccountChallenge: input => directory.consumeChallenge(input),
            enrollOwnerAccount: input => directory.enrollAccount(input),
            addOwnerPasskey: input => directory.addPasskey(input),
            findOwnerPasskey: input => directory.findPasskey(input),
            updateOwnerPasskeySignCount: input => directory.updatePasskeySignCount(input),
            authorizeProjectAccess: input => project.authorize(input),
            bindProjectWorkspace: input => project.bindWorkspace(input),
            rebindProjectWorkspace: input => project.rebindWorkspace(input),
            settleProjectWorkspaceBinding: input => project.settleWorkspaceBinding(input),
            getProjectWorkspaceId: input => project.getWorkspaceId(input),
            getProjectWorkspaceBinding: input => project.getWorkspaceBinding(input)
          });
        }
        return coordinators.get(name);
      }
    }
  };
}

function cookieFrom(response) {
  return response.headers.get('set-cookie')?.split(';')[0] ?? '';
}

function coseKey(jwk) {
  return new Map([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(jwk.x, 'base64url')],
    [-3, Buffer.from(jwk.y, 'base64url')]
  ]);
}

function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(32);
  let signCount = 0;
  const rpIdHash = createHash('sha256').update(rpId).digest();

  function authData({ attested }) {
    signCount += 1;
    const flags = Buffer.from([attested ? 0x45 : 0x05]);
    const count = Buffer.alloc(4);
    count.writeUInt32BE(signCount);
    if (!attested) return Buffer.concat([rpIdHash, flags, count]);
    const cose = encodeCbor(coseKey(jwk));
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(credentialId.length);
    return Buffer.concat([rpIdHash, flags, count, Buffer.alloc(16), idLength, credentialId, cose]);
  }

  return {
    credentialId: base64url(credentialId),
    register(challenge) {
      const clientDataJSON = base64url(Buffer.from(JSON.stringify({
        type: 'webauthn.create', challenge, origin
      })));
      const attestationObject = base64url(encodeCbor(new Map([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData({ attested: true })]
      ])));
      return { challenge, clientDataJSON, attestationObject };
    },
    login(challenge) {
      const clientDataJSON = Buffer.from(JSON.stringify({
        type: 'webauthn.get', challenge, origin
      }));
      const authenticatorData = authData({ attested: false });
      const signature = sign('sha256', Buffer.concat([
        authenticatorData, createHash('sha256').update(clientDataJSON).digest()
      ]), privateKey);
      return {
        challenge,
        credentialId: base64url(credentialId),
        clientDataJSON: base64url(clientDataJSON),
        authenticatorData: base64url(authenticatorData),
        signature: base64url(signature)
      };
    }
  };
}

async function jsonRequest(handler, env, path, { method = 'GET', cookie = '', body = null } = {}) {
  const response = await handler(new Request(origin + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      origin
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  }), env);
  return { response, body: await response.json(), cookie: cookieFrom(response) || cookie };
}

async function openAndClaim(env, project) {
  const created = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace/session', {
    method: 'POST', body: {}
  });
  const claimed = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace/claim', {
    method: 'POST', cookie: created.cookie, body: { projects: [project] }
  });
  return { cookie: created.cookie, claimed: claimed.body, recoveryKey: created.body.recoveryKey };
}

function projectFixture(index) {
  return {
    projectId: index.toString(16).padStart(32, '0'),
    projectKey: (index + 1000).toString(16).padStart(64, '0'),
    title: 'Projekt ' + index,
    createdAt: Date.now()
  };
}

test('software passkey registration and login verify against the relying party', () => {
  const device = authenticator();
  const challenge = base64url(randomBytes(32));
  const registered = verifyRegistration({
    ...device.register(challenge), origin, rpId
  });
  assert.equal(registered.credentialId, device.credentialId);
  const assertion = device.login(challenge);
  const verified = verifyAuthentication({
    ...assertion, origin, rpId, publicKeyJwk: registered.publicKeyJwk, signCount: registered.signCount
  });
  assert.equal(verified.signCount > registered.signCount, true);
});

test('owner enrollment keeps existing projects and blocks anonymous workspace creation', async () => {
  const env = harness();
  const project = projectFixture(11);
  const owner = await openAndClaim(env, project);
  const before = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account', { cookie: owner.cookie });
  assert.equal(before.body.canEnroll, true);
  assert.equal(before.body.loginRequired, false);

  const empty = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace/session', {
    method: 'POST', body: {}
  });
  const denied = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/register/options', {
    method: 'POST', cookie: empty.cookie, body: {}
  });
  assert.equal(denied.response.status, 401);
  assert.equal(denied.body.error, 'OWNER_ACCOUNT_ENROLL_REQUIRED');

  const device = authenticator();
  const options = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/register/options', {
    method: 'POST', cookie: owner.cookie, body: {}
  });
  assert.equal(options.response.status, 200);
  const enrolled = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/register', {
    method: 'POST', cookie: owner.cookie, body: device.register(options.body.publicKey.challenge)
  });
  assert.equal(enrolled.response.status, 200);
  assert.equal(enrolled.body.projects[0].projectKey, project.projectKey);

  const visitor = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace/session', {
    method: 'POST', body: {}
  });
  assert.equal(visitor.response.status, 401);
  assert.equal(visitor.body.error, 'OWNER_ACCOUNT_LOGIN_REQUIRED');

  const pairing = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace/pair/start', {
    method: 'POST', cookie: owner.cookie, body: {}
  });
  assert.equal(pairing.response.status, 410);

  const resolved = await resolveWorkspaceProjectKey(new Request(origin + '/v1/projects/' + project.projectId + '/missions', {
    headers: { cookie: owner.cookie }
  }), env, project.projectId);
  assert.equal(resolved, project.projectKey);
  assert.equal(OWNER_WORKSPACE_DIRECTORY, 'owner-workspace-directory-v1');
  assert.equal(ownerWorkspaceCoordinatorName(enrolled.body.workspaceId).startsWith('owner-workspace-v1:'), true);
});

test('passkey login on a new device restores the owner workspace and merges leftover local projects', async () => {
  const env = harness();
  const ownerProject = projectFixture(21);
  const leftoverProject = projectFixture(22);
  const owner = await openAndClaim(env, ownerProject);
  const leftover = await openAndClaim(env, leftoverProject);
  const device = authenticator();
  const options = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/register/options', {
    method: 'POST', cookie: owner.cookie, body: {}
  });
  await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/register', {
    method: 'POST', cookie: owner.cookie, body: device.register(options.body.publicKey.challenge)
  });
  const loginOptions = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/login/options', {
    method: 'POST', body: {}
  });
  const loggedIn = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/login', {
    method: 'POST',
    cookie: leftover.cookie,
    body: device.login(loginOptions.body.publicKey.challenge)
  });
  assert.equal(loggedIn.response.status, 200);
  assert.deepEqual(loggedIn.body.projects.map(item => item.title).sort(), ['Projekt 21', 'Projekt 22']);
  const resolvedOwner = await resolveWorkspaceProjectKey(new Request(origin + '/v1/projects/' + ownerProject.projectId + '/missions', {
    headers: { cookie: loggedIn.cookie }
  }), env, ownerProject.projectId);
  const resolvedLeftover = await resolveWorkspaceProjectKey(new Request(origin + '/v1/projects/' + leftoverProject.projectId + '/missions', {
    headers: { cookie: loggedIn.cookie }
  }), env, leftoverProject.projectId);
  assert.equal(resolvedOwner, ownerProject.projectKey);
  assert.equal(resolvedLeftover, leftoverProject.projectKey);

  const replay = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/passkey/login', {
    method: 'POST',
    body: device.login(loginOptions.body.publicKey.challenge)
  });
  assert.equal(replay.response.status, 401);

  const loggedOut = await jsonRequest(handleOwnerAccountRequest, env, '/v1/account/logout', {
    method: 'POST', cookie: loggedIn.cookie, body: {}
  });
  assert.equal(loggedOut.response.status, 200);
  const locked = await jsonRequest(handleOwnerWorkspaceRequest, env, '/v1/workspace', {
    cookie: loggedIn.cookie
  });
  assert.equal(locked.response.status, 401);
});
