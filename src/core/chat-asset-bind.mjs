/**
 * Bind one stored chat GLB into the open project workspace.
 * The bind records the exact asset hash and a loader that fetches those bytes.
 * It does not claim that the model is drawn, animated in combat, or gameplay-verified.
 */
import { createHash } from 'node:crypto';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';
import { chatAssetIntent } from './chat-asset-intent.mjs';

const CURRENT_PROJECT = /^(spelet|game|projektet|project|det|this)$/i;
const GAME_PAGE = /(?:^|\/)index\.html$/i;
const GAME_SOURCE = /\.(?:html|js|mjs|css)$/i;

export function chatAssetGameObjectId(name, assetId) {
  const slug = String(name || '')
    .normalize('NFKD')
    .replace(/[åÅ]/g, 'a').replace(/[äÄ]/g, 'a').replace(/[öÖ]/g, 'o')
    .replace(/[^\w]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 64);
  if (/^[a-z0-9][a-z0-9._-]{1,63}$/.test(slug)) return slug;
  return typeof assetId === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId) ? assetId : 'chat-model';
}

export function openProjectHaystack({ ownerGoal = '', files = [] } = {}) {
  const parts = [String(ownerGoal || '')];
  for (const file of Array.isArray(files) ? files.slice(0, 40) : []) {
    if (typeof file?.path === 'string') parts.push(file.path);
    if (typeof file?.content === 'string') parts.push(file.content.slice(0, 4000));
  }
  return parts.join('\n').toLowerCase();
}

export function namedProjectMatchesOpenProject(requested, haystack) {
  if (!requested || CURRENT_PROJECT.test(requested)) return true;
  return String(haystack || '').includes(String(requested).toLowerCase());
}

export function projectIdentityGoal(ownerGoal = '', message = '') {
  const goal = String(ownerGoal || '').trim();
  if (!goal) return '';
  if (message && goal === String(message).trim()) return '';
  if (chatAssetIntent(goal, { focus: true })?.action === 'use') return '';
  return goal;
}

export function workspaceLooksLikeGame(files = []) {
  return (Array.isArray(files) ? files : []).some(file =>
    typeof file?.path === 'string' && (GAME_PAGE.test(file.path) || GAME_SOURCE.test(file.path)));
}

export function boundModelRuntimeSource(binding) {
  const spec = {
    schema: 'nyaninja/bound-model/v1',
    assetId: binding.assetId,
    path: binding.webPath,
    sha256: binding.sha256,
    gameObjectId: binding.gameObjectId,
    clips: Array.isArray(binding.clips) ? binding.clips.slice(0, 8) : []
  };
  return '/* NyaNinja bound model loader. Exact hash ' + spec.sha256 + '. Do not regenerate. */\n' +
    '(function () {\n' +
    '  var spec = ' + JSON.stringify(spec) + ';\n' +
    '  var state = { schema: spec.schema, assetId: spec.assetId, path: spec.path, sha256: spec.sha256, gameObjectId: spec.gameObjectId, loaded: false, status: "not_run" };\n' +
    '  window.__NYANINJA_BOUND_MODEL__ = state;\n' +
    '  fetch(spec.path, { cache: "no-store" }).then(function (res) {\n' +
    '    if (!res.ok) throw new Error("BOUND_MODEL_FETCH_FAILED");\n' +
    '    return res.arrayBuffer();\n' +
    '  }).then(function (buf) {\n' +
    '    var bytes = new Uint8Array(buf);\n' +
    '    if (bytes.length < 4 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "glTF") throw new Error("BOUND_MODEL_NOT_GLB");\n' +
    '    state.loaded = true;\n' +
    '    state.status = "loaded";\n' +
    '    state.bytes = bytes.length;\n' +
    '  }).catch(function (error) {\n' +
    '    state.loaded = false;\n' +
    '    state.status = "failed";\n' +
    '    state.reason = String(error && error.message || error).slice(0, 80);\n' +
    '  });\n' +
    '})();\n';
}

export function boundModelsManifest(binding) {
  return JSON.stringify({
    schema: 'nyaninja/bound-models/v1',
    models: [{
      assetId: binding.assetId,
      path: 'public/' + binding.webPath,
      sha256: binding.sha256,
      gameObjectId: binding.gameObjectId,
      version: binding.version,
      clips: binding.clips,
      doctor: 'passed',
      gameplay: 'not_run'
    }]
  }, null, 2) + '\n';
}

function fileByPath(files, path) {
  return (Array.isArray(files) ? files : []).find(file => file?.path === path) || null;
}

function fileSha256(file) {
  if (typeof file?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256)) return file.sha256;
  if (typeof file?.content === 'string') return createHash('sha256').update(file.content).digest('hex');
  return null;
}

function insertBoundModelScript(html) {
  if (typeof html !== 'string') return null;
  if (/bound-model\.js/.test(html)) return html;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, '<script src="bound-model.js"></script>\n</body>');
  return html + '\n<script src="bound-model.js"></script>\n';
}

async function writeWorkspaceText(writeWorkspaceFile, files, path, content) {
  const current = fileByPath(files, path);
  return writeWorkspaceFile({
    path,
    content,
    mode: current ? 'replace' : 'create',
    expectedSha256: current ? fileSha256(current) : null
  });
}

export async function bindChatAssetToOpenGame({
  focus,
  meta,
  requestedProject = null,
  ownerGoal = '',
  message = '',
  files = [],
  readProjectAssetBytes,
  putProjectAsset,
  writeWorkspaceFile
} = {}) {
  if (!focus?.assetId || !focus?.sha256 || !focus?.path) {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_FOCUS_MISSING', answer: 'Ingen sparad modell finns att binda. Inget har ändrats.' };
  }
  if (typeof readProjectAssetBytes !== 'function' || typeof putProjectAsset !== 'function' || typeof writeWorkspaceFile !== 'function') {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_BIND_ADAPTERS_MISSING', answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Jag kunde inte binda den till spelet i den här körningen.' };
  }
  const haystack = openProjectHaystack({ ownerGoal: projectIdentityGoal(ownerGoal, message), files });
  if (!namedProjectMatchesOpenProject(requestedProject, haystack)) {
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_PROJECT_MISMATCH',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Det öppna projektet är inte ' + requestedProject + ', så jag har inte bundit modellen dit.'
    };
  }
  const page = fileByPath(files, 'index.html');
  if (!workspaceLooksLikeGame(files) || !page || typeof page.content !== 'string') {
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_GAME_WORKSPACE_MISSING',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Det öppna projektet har inget spel att binda modellen till ännu.'
    };
  }

  const bytes = await readProjectAssetBytes(focus);
  if (!(bytes instanceof Uint8Array) || createHash('sha256').update(bytes).digest('hex') !== focus.sha256) {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_HASH_MISMATCH', answer: 'Den sparade modellens bytes matchar inte den registrerade hashen. Inget har bundits.' };
  }
  const doctor = inspectChatAssetGlb(bytes, { category: meta.kind === 'horror' || focus.kind === 'enemy' ? 'boss' : 'character' });
  if (doctor.status !== 'passed') {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_DOCTOR_FAILED', answer: 'Den sparade modellen klarar inte Asset Doctor (' + doctor.errors.join(', ') + '). Den bands inte in i spelet.' };
  }

  const gameObjectId = chatAssetGameObjectId(meta.name, focus.assetId);
  const rebound = await putProjectAsset({
    projectId: focus.projectId,
    scope: focus.scope === 'product' ? 'game' : (focus.scope || 'game'),
    assetId: focus.assetId,
    kind: focus.kind,
    role: focus.role,
    path: focus.path,
    binding: { gameObjectId },
    contentType: focus.contentType,
    bytes,
    expectedSha256: focus.sha256
  });
  if (rebound?.sha256 !== focus.sha256) {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_REBIND_HASH_CHANGED', answer: 'Bindningen ändrade modellens hash. Jag stoppade innan spelet skrevs om.' };
  }

  const webPath = String(focus.path).replace(/^public\//, '');
  const binding = {
    assetId: focus.assetId,
    webPath,
    sha256: focus.sha256,
    gameObjectId,
    version: meta.version,
    clips: doctor.clips
  };
  const writes = [];
  try {
    writes.push(await writeWorkspaceText(writeWorkspaceFile, files, 'assets/bound-models.json', boundModelsManifest(binding)));
    writes.push(await writeWorkspaceText(writeWorkspaceFile, files, 'bound-model.js', boundModelRuntimeSource(binding)));
    const nextHtml = insertBoundModelScript(page.content);
    if (nextHtml !== page.content) {
      writes.push(await writeWorkspaceFile({
        path: 'index.html',
        content: nextHtml,
        mode: 'replace',
        expectedSha256: fileSha256(page)
      }));
    }
  } catch (error) {
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_WORKSPACE_WRITE_FAILED',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Bindningen till spelets filer misslyckades (' + String(error?.message ?? 'WRITE_FAILED').slice(0, 80) + '). Gameplay är inte verifierat.'
    };
  }

  return {
    status: 'completed_with_caveat',
    reason: null,
    answer: meta.name + ' är bunden till det öppna spelet med hash ' + focus.sha256 +
      ' och spelobjektet ' + gameObjectId + '. Spelets laddare hämtar exakt den filen. Jag har inte verifierat att modellen syns eller används i striden.',
    chatAsset: {
      assetId: focus.assetId,
      path: focus.path,
      sha256: focus.sha256,
      version: meta.version,
      parentId: meta.parentId,
      name: meta.name,
      clips: doctor.clips,
      triangles: doctor.triangles,
      joints: doctor.joints,
      doctor: doctor.status,
      gameObjectId,
      bound: true,
      gameplay: 'not_run'
    },
    binding,
    writes
  };
}
