import test from 'node:test';
import assert from 'node:assert/strict';
import { chatAssetIntent } from '../src/core/chat-asset-intent.mjs';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { produceChatAsset } from '../src/core/chat-asset-produce.mjs';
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
    const row = { ...input, sha256: 'a'.repeat(64), version: 1, updatedAt: new Date(Date.now() + saved.length * 1000).toISOString() };
    saved.push(row);
    return row;
  };
  const created = await produceChatAsset({ message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
  assert.equal(created.handled, true);
  assert.equal(created.chatAsset.version, 1);
  assert.equal(created.chatAsset.doctor, 'passed');
  assert.equal(created.chatAsset.name, 'The Abyssal Sovereign');
  assert.match(created.chatAsset.path, /^public\/assets\/models\/mdl-[a-f0-9]+\.glb$/);
  assert.equal(saved[0].contentType, 'model/gltf-binary');
  assert.equal(saved[0].expectedSha256, null);

  const modified = await produceChatAsset({
    message: 'Gör honom dubbelt så stor och ge honom fyra armar.',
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
    message: 'Gör rörelserna tyngre och mer hotfulla.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(heavier.chatAsset.motion, 'heavy');
  assert.equal(heavier.chatAsset.version, 3);

  const used = await produceChatAsset({
    message: 'Använd den sparade bossen i Askvakt.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(used.status, 'completed_with_caveat');
  assert.match(used.answer, /inte byggt in/);
  assert.equal(used.chatAsset.doctor, null);
  assert.deepEqual(used.chatAsset.clips, []);
  assert.equal(saved.length, 3);

  const older = saved[0];
  const targeted = await produceChatAsset({
    message: 'Ändra modellen ' + older.assetId + ' och gör den mindre.',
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
  const created = await produceChatAsset({ message: BOSS, assets: [], projectId: 'a'.repeat(32), putProjectAsset });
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
    message: 'Gör honom dubbelt så stor och ge honom fyra armar.',
    assets: saved,
    projectId: 'a'.repeat(32),
    putProjectAsset
  });
  assert.equal(modified.chatAsset.version, 2);
  assert.equal(modified.chatAsset.parentId, created.chatAsset.assetId);
  assert.equal(modified.chatAsset.arms, 4);
  assert.equal(saved.length, 2);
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
