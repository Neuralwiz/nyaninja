import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { chatAssetIntent, chatAssetMessageContinuesMission } from '../src/core/chat-asset-intent.mjs';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { produceChatAsset } from '../src/core/chat-asset-produce.mjs';
import {
  bindChatAssetToOpenGame,
  boundModelRuntimeSource,
  namedProjectMatchesOpenProject,
  openProjectIdentity,
  workspaceLooksLikeGame
} from '../src/core/chat-asset-bind.mjs';
import { createChatAssetTools, chatAssetFromToolReceipts, applyGraphReplacements } from '../src/core/chat-asset-tools.mjs';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { projectChatMessagesFromEvents } from '../src/runner/project-memory-projection.mjs';

const BOSS = 'Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.';

test('chat asset intent leaves game and image requests on their existing routes', () => {
  assert.equal(chatAssetIntent(BOSS)?.action, 'create');
  assert.equal(chatAssetIntent('Skapa ett Diablo-liknande spel'), null);
  assert.equal(chatAssetIntent('Skapa en karaktär i spelet'), null);
  assert.equal(chatAssetIntent('Bygg en boss till spelet'), null);
  assert.equal(chatAssetIntent('Skapa en bild av en slutboss'), null);
  assert.equal(chatAssetIntent('Gör honom dubbelt så stor och ge honom fyra armar.'), null);
  assert.equal(chatAssetIntent('Gör honom dubbelt så stor och ge honom fyra armar.', { focus: true })?.action, 'modify');
  assert.equal(chatAssetIntent('Ändra modellen mdl-abc123 och gör den mindre.', { focus: true })?.action, 'modify');
  assert.equal(chatAssetIntent('Skapa en ny modell av en slutboss.', { focus: true })?.action, 'create');
  assert.equal(chatAssetIntent('Använd den i Eldkrona.', { focus: true })?.action, 'use');
  assert.equal(chatAssetIntent('Använd den i Eldkrona.', { focus: true })?.project, 'Eldkrona');
  assert.equal(chatAssetIntent('Använd webbläsaren och öppna apple.com.', { focus: true }), null);
  assert.equal(chatAssetMessageContinuesMission('Använd den i Eldkrona och fortsätt utveckla spelet.'), true);
  assert.equal(chatAssetMessageContinuesMission('Använd den sparade bossen i Askvakt.'), false);
});

test('a Diablo boss is an armored humanoid, and tentacle horror stays an explicit recipe', () => {
  const boss = validateCreatureGraph(creatureGraphFromBrief(BOSS));
  assert.equal(boss.recipe.kind, 'humanoid');
  assert.equal(boss.recipe.archetype, 'warden');
  assert.equal(boss.name, 'The Abyssal Sovereign');
  assert.equal(boss.recipe.arms, 2);
  const horror = validateCreatureGraph(creatureGraphFromBrief('Skapa en tentakelvarelse med 10 tentakler'));
  assert.equal(horror.recipe.kind, 'horror');
  assert.equal(horror.recipe.tentacles, 10);
  const winged = creatureGraphFromBrief('Skapa en boss med vingar');
  assert.equal(winged.unsupported.some(item => item.field === 'wings'), true);
});

test('factory GLB carries skin, idle and attack clips, and doctor rejects a broken buffer', () => {
  const graph = validateCreatureGraph(creatureGraphFromBrief(BOSS));
  const bytes = exportGlb(buildAsset(graph.recipe));
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'glTF');
  const doctor = inspectChatAssetGlb(bytes, { category: graph.category });
  assert.equal(doctor.status, 'passed');
  assert.equal(doctor.clips.includes('Idle'), true);
  assert.equal(doctor.clips.includes('Attack'), true);
  assert.ok(doctor.joints >= 21);
  assert.ok(doctor.triangles > 500);
  const broken = inspectChatAssetGlb(new Uint8Array([1, 2, 3, 4]));
  assert.equal(broken.status, 'failed');
});

test('each chat change stores a new version and keeps the previous asset id', async () => {
  const saved = [];
  const putProjectAsset = async input => {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1, updatedAt: new Date(Date.now() + saved.length * 1000).toISOString() };
    const index = saved.findIndex(item => item.assetId === row.assetId);
    if (index >= 0) saved[index] = row;
    else saved.push(row);
    return row;
  };
  const created = await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  assert.equal(created.handled, true);
  assert.equal(created.chatAsset.version, 1);
  assert.equal(created.chatAsset.doctor, 'passed');
  assert.equal(created.chatAsset.name, 'The Abyssal Sovereign');
  assert.match(created.chatAsset.path, /^public\/assets\/models\/mdl-[a-f0-9]+\.glb$/);
  assert.equal(saved[0].contentType, 'model/gltf-binary');
  assert.equal(saved[0].expectedSha256, null);

  const modified = await produceChatAsset({
    action: 'modify', message: 'Gör honom dubbelt så stor och ge honom fyra armar.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(modified.chatAsset.version, 2);
  assert.equal(modified.chatAsset.parentId, created.chatAsset.assetId);
  assert.equal(modified.chatAsset.arms, 4);
  assert.equal(modified.chatAsset.name, 'The Abyssal Sovereign');
  assert.notEqual(modified.chatAsset.assetId, created.chatAsset.assetId);
  assert.equal(saved.length, 2);
  assert.match(saved[1].role, /:4:/);

  const heavier = await produceChatAsset({
    action: 'modify', message: 'Gör rörelserna tyngre och mer hotfulla.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(heavier.chatAsset.motion, 'heavy');
  assert.equal(heavier.chatAsset.version, 3);

  const usedWithoutGame = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(usedWithoutGame.status, 'completed_with_caveat');
  assert.match(usedWithoutGame.answer, /kunde inte binda|inget spel|Askvakt/);
  assert.equal(saved.length, 3);

  const older = saved[0];
  const targeted = await produceChatAsset({
    action: 'modify', message: 'Ändra modellen ' + older.assetId + ' och gör den mindre.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(targeted.chatAsset.parentId, older.assetId);
  assert.equal(saved.length, 4);
});

test('an unrelated later message leaves the focused asset revision available', async () => {
  const saved = [];
  const putProjectAsset = async input => {
    const row = { ...input, sha256: 'b'.repeat(64), version: 1, updatedAt: new Date(Date.now() + saved.length * 1000).toISOString() };
    saved.push(row);
    return row;
  };
  const created = await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  assert.equal(created.chatAsset.version, 1);
  const unrelated = await produceChatAsset({
    message: 'Sammanfatta läget kort.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(unrelated, null);
  assert.equal(saved.length, 1);
  const modified = await produceChatAsset({
    action: 'modify', message: 'Gör honom dubbelt så stor och ge honom fyra armar.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(modified.chatAsset.version, 2);
  assert.equal(modified.chatAsset.parentId, created.chatAsset.assetId);
  assert.equal(modified.chatAsset.arms, 4);
  assert.equal(saved.length, 2);
});

test('using a stored model binds the exact hash into the matching open game', async () => {
  const saved = [];
  const writes = [];
  const putProjectAsset = async input => {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1, updatedAt: new Date().toISOString() };
    const index = saved.findIndex(item => item.assetId === row.assetId);
    if (index >= 0) saved[index] = row;
    else saved.push(row);
    return row;
  };
  const created = await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  const files = [{ path: 'index.html', content: '<html><body><canvas id="game"></canvas><script src="game.js"></script></body></html>' }];
  const bound = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files,
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async input => {
      writes.push(input);
      return { path: input.path, sha256: createHash('sha256').update(input.content).digest('hex'), version: 1 };
    }
  });
  assert.equal(bound.status, 'completed_with_caveat');
  assert.equal(bound.chatAsset.bound, true);
  assert.equal(bound.chatAsset.sha256, created.chatAsset.sha256);
  assert.equal(bound.chatAsset.gameplay, 'not_run');
  assert.equal(bound.chatAsset.gameObjectId, 'the-abyssal-sovereign');
  assert.match(bound.answer, /bunden till det öppna spelet/);
  assert.match(bound.answer, /inte verifierat/);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].binding.gameObjectId, 'the-abyssal-sovereign');
  assert.equal(writes.some(item => item.path === 'assets/bound-models.json' && item.content.includes(created.chatAsset.sha256)), true);
  assert.equal(writes.some(item => item.path === 'bound-model.js' && item.content.includes('SHA-256') && item.content.includes('assets/bound-models.json')), true);
  assert.equal(writes.some(item => item.path === 'index.html' && item.content.includes('bound-model.js')), true);
  assert.equal(bound.continueMission, false);

  const continued = await produceChatAsset({
    message: 'Använd den i Eldkrona och fortsätt utveckla spelet.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Eldkrona.',
    files: [{ path: 'index.html', content: '<html><head><title>Eldkrona</title></head><body><canvas id="game"></canvas></body></html>' }],
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async input => {
      writes.push(input);
      return { path: input.path, sha256: createHash('sha256').update(input.content).digest('hex'), version: 1 };
    }
  });
  assert.equal(continued.chatAsset.bound, true);
  assert.equal(continued.continueMission, true);

  const mismatch = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Bygg ett pusselspel.',
    files: [{ path: 'index.html', content: '<html><body>puzzle</body></html>' }],
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async () => { throw new Error('WRITE_SHOULD_NOT_RUN'); }
  });
  assert.match(mismatch.answer, /inte Askvakt/);
  assert.equal(mismatch.chatAsset.bound, undefined);

  const selfNamed = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Använd den sparade bossen i Askvakt.',
    files: [{ path: 'index.html', content: '<html><body>puzzle</body></html>' }],
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async () => { throw new Error('WRITE_SHOULD_NOT_RUN'); }
  });
  assert.match(selfNamed.answer, /inte Askvakt/);
  assert.equal(selfNamed.chatAsset.bound, undefined);

  const noPage = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files: [{ path: 'game.js', content: 'window.Askvakt = true;' }],
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async () => { throw new Error('WRITE_SHOULD_NOT_RUN'); }
  });
  assert.match(noPage.answer, /inget spel/);
  assert.equal(noPage.chatAsset.bound, undefined);
});

test('a second bind keeps the earlier model and the loader checks exact hashes', async () => {
  const saved = [];
  const files = [{ path: 'index.html', content: '<html><head><title>Askvakt</title></head><body><canvas id="game"></canvas></body></html>' }];
  const putProjectAsset = async input => {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1, updatedAt: new Date(Date.now() + saved.length * 1000).toISOString() };
    const index = saved.findIndex(item => item.assetId === row.assetId);
    if (index >= 0) saved[index] = row;
    else saved.push(row);
    return row;
  };
  const writeWorkspaceFile = async input => {
    const current = files.find(file => file.path === input.path);
    if (current) current.content = input.content;
    else files.push({ path: input.path, content: input.content });
    return { path: input.path, sha256: createHash('sha256').update(input.content).digest('hex'), version: 1 };
  };
  const first = await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  const boundFirst = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files,
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile
  });
  assert.equal(boundFirst.chatAsset.bound, true);

  const second = await produceChatAsset({
    action: 'create', message: 'Skapa en tentakelvarelse med 10 tentakler',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  const boundSecond = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files,
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile
  });
  assert.equal(boundSecond.chatAsset.bound, true);
  assert.equal(boundSecond.chatAsset.assetId, second.chatAsset.assetId);
  const manifest = JSON.parse(files.find(file => file.path === 'assets/bound-models.json').content);
  assert.equal(manifest.models.length, 2);
  assert.equal(manifest.models.some(model => model.sha256 === first.chatAsset.sha256), true);
  assert.equal(manifest.models.some(model => model.sha256 === second.chatAsset.sha256), true);
  assert.equal(manifest.models.every(model => model.gameplay === 'not_run'), true);

  const loader = files.find(file => file.path === 'bound-model.js').content;
  const firstBytes = saved.find(item => item.assetId === first.chatAsset.assetId).bytes;
  const secondBytes = saved.find(item => item.assetId === second.chatAsset.assetId).bytes;
  const context = {
    window: {},
    crypto: globalThis.crypto,
    fetch: async url => {
      if (url === 'assets/bound-models.json') {
        return { ok: true, json: async () => manifest };
      }
      const asset = saved.find(item => item.path === url || item.path.replace(/^public\//, '') === url);
      if (!asset) return { ok: false };
      const bytes = asset.assetId === first.chatAsset.assetId ? firstBytes : secondBytes;
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    }
  };
  vm.runInNewContext(loader, context);
  for (let i = 0; i < 40 && context.window.__NYANINJA_BOUND_MODELS__?.status === 'not_run'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.status, 'loaded');
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.models.length, 2);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.models.every(row => row.loaded === true && row.instantiated === false), true);
  const firstBound = manifest.models.find(model => model.assetId === first.chatAsset.assetId);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), false);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.models.find(row => row.assetId === first.chatAsset.assetId).instantiated, false);
  context.window.__NYANINJA_GAMEPLAY__ = {
    snapshot: () => ({ scene: 'playing', boss: { id: firstBound.gameObjectId }, player: { id: firstBound.gameObjectId } })
  };
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), false);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.models.find(row => row.assetId === first.chatAsset.assetId).instantiated, false);
  const scene = { isScene: true, children: [], add(node) { this.children.push(node); node.parent = this; } };
  context.window.scene = scene;
  const placeholder = {
    isMesh: true, visible: true, name: firstBound.gameObjectId,
    userData: { assetId: first.chatAsset.assetId, sha256: first.chatAsset.sha256, gameObjectId: firstBound.gameObjectId },
    geometry: { attributes: { position: { count: 3, array: new Float32Array(9) } } },
    children: []
  };
  scene.add(placeholder);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), false);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.models.find(row => row.assetId === first.chatAsset.assetId).instantiated, false);
  scene.children.length = 0;
  assert.equal(typeof context.window.__NYANINJA_BOUND_MODELS__.instantiate, 'function');
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.instantiate(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), true);
  const detached = scene.children.splice(0, scene.children.length);
  assert.equal(detached.length > 0, true);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), false);
  for (const node of detached) scene.add(node);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, firstBound.gameObjectId, first.chatAsset.sha256), true);
  const instantiated = context.window.__NYANINJA_BOUND_MODELS__.models.find(row => row.assetId === first.chatAsset.assetId);
  assert.equal(instantiated.instantiated, true);
  assert.equal(instantiated.sceneAttached, true);
  assert.ok(instantiated.meshCount > 0);
  const meshes = [];
  const walk = node => { if (!node) return; if (node.isMesh) meshes.push(node); for (const child of node.children || []) walk(child); };
  for (const node of scene.children) walk(node);
  assert.equal(meshes.length > 0, true);
  assert.equal(meshes.every(node => node.userData.assetId === first.chatAsset.assetId && node.userData.sha256 === first.chatAsset.sha256 && node.geometry.attributes.position.count > 3), true);
  assert.equal(context.window.__NYANINJA_BOUND_MODELS__.markInstantiated(first.chatAsset.assetId, 'wrong-object', first.chatAsset.sha256), false);

  const tampered = {
    window: {},
    crypto: globalThis.crypto,
    fetch: async url => {
      if (url === 'assets/bound-models.json') return { ok: true, json: async () => manifest };
      const wrong = new Uint8Array(firstBytes);
      wrong[wrong.length - 1] ^= 1;
      return { ok: true, arrayBuffer: async () => wrong.buffer };
    }
  };
  vm.runInNewContext(boundModelRuntimeSource({ sha256: first.chatAsset.sha256 }), tampered);
  for (let i = 0; i < 40 && tampered.window.__NYANINJA_BOUND_MODELS__?.status === 'not_run'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(tampered.window.__NYANINJA_BOUND_MODELS__.status, 'failed');
  assert.match(String(tampered.window.__NYANINJA_BOUND_MODELS__.reason), /HASH_MISMATCH|NOT_GLB|FETCH_FAILED/);
});

test('project identity uses whole tokens, and a website without a game surface is refused', async () => {
  assert.equal(namedProjectMatchesOpenProject('Askvakt', openProjectIdentity({
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files: [{ path: 'index.html', content: '<html><body><canvas></canvas></body></html>' }]
  })), true);
  assert.equal(namedProjectMatchesOpenProject('Ask', openProjectIdentity({
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files: [{ path: 'game.js', content: 'window.Askvakt = true;' }]
  })), false);
  assert.equal(namedProjectMatchesOpenProject('Askvakt', openProjectIdentity({
    ownerGoal: 'Bygg ett pusselspel.',
    files: [{ path: 'game.js', content: 'window.Askvakt = true;' }]
  })), false);
  assert.equal(workspaceLooksLikeGame([{ path: 'index.html', content: '<html><body>hello</body></html>' }]), false);
  assert.equal(workspaceLooksLikeGame([{ path: 'index.html', content: '<html><body><canvas id="game"></canvas></body></html>' }]), true);

  const saved = [];
  const putProjectAsset = async input => {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1, updatedAt: new Date().toISOString() };
    saved.push(row);
    return row;
  };
  await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  const website = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files: [{ path: 'index.html', content: '<html><head><title>Askvakt</title></head><body>studio notes</body></html>' }],
    putProjectAsset,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    writeWorkspaceFile: async () => { throw new Error('WRITE_SHOULD_NOT_RUN'); }
  });
  assert.match(website.answer, /inget spel/);
  assert.equal(website.chatAsset.bound, undefined);
});

test('a partial workspace write can be retried without dropping the first file', async () => {
  const saved = [];
  const files = [{ path: 'index.html', content: '<html><body><canvas id="game"></canvas></body></html>' }];
  const putProjectAsset = async input => {
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const row = { ...input, sha256, objectKey: 'obj-' + sha256, version: 1, updatedAt: new Date().toISOString() };
    const index = saved.findIndex(item => item.assetId === row.assetId);
    if (index >= 0) saved[index] = row;
    else saved.push(row);
    return row;
  };
  const created = await produceChatAsset({ action: 'create', message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  let writes = 0;
  const failed = await bindChatAssetToOpenGame({
    focus: { ...saved[0], projectId: 'a'.repeat(32) },
    meta: { name: created.chatAsset.name, version: created.chatAsset.version, parentId: null, kind: 'humanoid' },
    requestedProject: 'Askvakt',
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    putProjectAsset,
    writeWorkspaceFile: async input => {
      writes += 1;
      if (writes === 2) throw new Error('DISK_FULL');
      const current = files.find(file => file.path === input.path);
      if (current) current.content = input.content;
      else files.push({ path: input.path, content: input.content });
      return { path: input.path, sha256: createHash('sha256').update(input.content).digest('hex') };
    }
  });
  assert.equal(failed.reason, 'CHAT_ASSET_WORKSPACE_WRITE_FAILED');
  assert.match(failed.answer, /redan skrivits/);
  assert.equal(files.some(file => file.path === 'assets/bound-models.json'), true);
  assert.equal(files.some(file => file.path === 'bound-model.js'), false);

  const retried = await bindChatAssetToOpenGame({
    focus: { ...saved[0], projectId: 'a'.repeat(32) },
    meta: { name: created.chatAsset.name, version: created.chatAsset.version, parentId: null, kind: 'humanoid' },
    requestedProject: 'Askvakt',
    ownerGoal: 'Fortsätt utveckla Askvakt.',
    files,
    readProjectAssetBytes: async asset => saved.find(item => item.assetId === asset.assetId).bytes,
    putProjectAsset,
    writeWorkspaceFile: async input => {
      const current = files.find(file => file.path === input.path);
      if (current) current.content = input.content;
      else files.push({ path: input.path, content: input.content });
      return { path: input.path, sha256: createHash('sha256').update(input.content).digest('hex') };
    }
  });
  assert.equal(retried.chatAsset.bound, true);
  assert.equal(retried.chatAsset.gameplay, 'not_run');
  assert.equal(files.some(file => file.path === 'bound-model.js'), true);
  assert.equal(JSON.parse(files.find(file => file.path === 'assets/bound-models.json').content).models.length, 1);
});

test('the Operator factory tool stores a model without a hardcoded game title', async () => {
  const saved = [];
  const tools = createChatAssetTools({
    projectId: 'a'.repeat(32),
    projectCoordinator: {
      async listProjectAssets() { return saved; },
      async putProjectAsset(input) {
        const row = { ...input, sha256: createHash('sha256').update(input.bytes).digest('hex'), version: 1 };
        saved.push(row);
        return row;
      }
    }
  });
  const produce = tools.find(tool => tool.name === 'chat_asset_produce');
  const refused = await produce.execute({ brief: BOSS, action: 'create' });
  assert.equal(refused.reason, 'GENERAL_CONSTRUCTION_PREFERRED');
  assert.equal(refused.continueMission, true);
  assert.equal(saved.length, 0);
  const created = await produce.execute({
    brief: BOSS,
    action: 'create', recipePrototype: true
  });
  assert.equal(created.status, 'not_run');
  assert.equal(created.continueMission, true);
  assert.equal(saved.length, 0);
});

test('chat history restores the stored model card with the assistant answer', () => {
  const messages = projectChatMessagesFromEvents([
    { eventId: 'u1', type: 'mission.accepted', payload: { goal: BOSS } },
    { eventId: 'r1', type: 'mission.agent_run_started', payload: { runId: 'run-1' } },
    { eventId: 'a1', type: 'mission.assistant_response', payload: {
      runId: 'run-1', message: 'Jag har tagit fram The Abyssal Sovereign.', status: 'completed',
      chatAsset: { assetId: 'mdl-abc', path: 'public/assets/models/mdl-abc.glb', name: 'The Abyssal Sovereign', version: 1 }
    } }
  ]);
  assert.equal(messages[1].chatAsset.path, 'public/assets/models/mdl-abc.glb');
  assert.equal(messages[1].chatAsset.name, 'The Abyssal Sovereign');
});

 test('implicit recipe classification never writes a substitute model', async () => {
  const result = await produceChatAsset({ message: BOSS, assets: [], projectId: 'a'.repeat(32),
    putProjectAsset: async () => { throw Error('UNEXPECTED_WRITE'); } });
  assert.equal(result.reason, 'GENERAL_CONSTRUCTION_REQUIRED');
  assert.equal(result.continueMission, true);
  assert.equal(result.chatAsset, null);
});

test('creative strategy rejects unsupported mandatory requirements and probes unknowns before prototyping', async () => {
  const tools = createChatAssetTools({
    projectId: 'a'.repeat(32),
    projectCoordinator: { async listProjectAssets() { return []; }, async putProjectAsset() { throw new Error('UNEXPECTED_WRITE'); } }
  });
  const review = tools.find(tool => tool.name === 'chat_asset_strategy_review');
  const requirements = [{ id: 'novel-geometry', required: true }, { id: 'motion', required: true }];
  const approaches = [
    { id: 'legacy', available: true, coverage: [{ requirementId: 'novel-geometry', status: 'unsupported', evidence: 'Observed capability limit' }] },
    { id: 'general', available: true, coverage: [{ requirementId: 'novel-geometry', status: 'supported', evidence: 'Observed geometry probe' }] },
    { id: 'external', available: false, coverage: requirements.map(r => ({ requirementId: r.id, status: 'supported', evidence: 'Declared capability' })) }
  ];
  const result = await review.execute({ requirements, approaches });
  assert.equal(result.ranked[0].id, 'general');
  assert.equal(result.next, 'probe_capability');
  assert.equal(result.independentVerification, 'not_run');
  assert.equal((await review.execute({ requirements, approaches: [approaches[0], approaches[2]] })).next, 'discover_alternative');
  approaches[1].coverage.push({ requirementId: 'motion', status: 'supported', evidence: 'Observed motion probe' });
  assert.equal((await review.execute({ requirements, approaches })).next, 'prototype');
  approaches[1].coverage[1].evidence = '';
  assert.equal((await review.execute({ requirements, approaches })).next, 'probe_capability');
});

test('incremental construction receipts retain the new candidate as chat focus', () => {
  const previous = { assetId: 'candidate-old', sha256: 'a'.repeat(64) };
  const revised = { assetId: 'candidate-new', sha256: 'b'.repeat(64), parentId: previous.assetId };
  const receipts = [
    { kind: 'tool', status: 'ok', name: 'chat_asset_compile_graph', output: { chatAsset: previous } },
    { kind: 'tool', status: 'ok', name: 'chat_asset_revise_graph', output: { chatAsset: revised } }
  ];
  assert.deepEqual(chatAssetFromToolReceipts(receipts), revised);
  assert.deepEqual(chatAssetFromToolReceipts([...receipts, {kind:'tool',status:'failed',name:'chat_asset_revise_graph',output:{chatAsset:previous}}]), revised);
});


test('draft animation repair preserves unrelated construction and original input', () => {
  const graph = {name:'original',materials:[{name:'metal'}],joints:[{name:'root'}],primitives:[{kind:'box'}],clips:[{tracks:[{euler:[[0,0,0]]}]}]};
  const before = structuredClone(graph);
  const path = ['clips','0','tracks','0','euler'];
  const value = [[0,0,0],[0,1,0]];
  const repaired = applyGraphReplacements(graph,[{path,value}]);
  assert.deepEqual(graph,before);
  assert.deepEqual(repaired,{...before,clips:[{tracks:[{euler:value}]}]});
  assert.equal(applyGraphReplacements(repaired,[{path,value}]),null);
  assert.throws(()=>applyGraphReplacements(graph,[{path:['clips','__proto__'],value:{}}]),/GRAPH_REVISION_PATH_INVALID/);
  assert.throws(()=>applyGraphReplacements(graph,[{path:['clips','99'],value:{}}]),/GRAPH_REVISION_PATH_MISSING/);
  assert.throws(()=>applyGraphReplacements(graph,[null]),/GRAPH_REVISION_PATH_INVALID/);
});

test('repaired draft is delivered only when a stored asset receipt exists', () => {
  const rejected = {kind:'tool',status:'ok',name:'chat_asset_repair_draft',output:{chatAsset:null,draft:{sha256:'a'.repeat(64)}}};
  const asset = {assetId:'repaired',sha256:'b'.repeat(64)};
  assert.equal(chatAssetFromToolReceipts([rejected]),null);
  assert.deepEqual(chatAssetFromToolReceipts([rejected,{kind:'tool',status:'ok',name:'chat_asset_repair_draft',output:{chatAsset:asset}}]),asset);
});
