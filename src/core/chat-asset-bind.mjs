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
const GAME_SCRIPT = /(?:^|\/)(?:game|main)\.(?:js|mjs)$/i;
const MANIFEST_PATH = 'assets/bound-models.json';
const LOADER_PATH = 'bound-model.js';
const SHA256 = /^[a-f0-9]{64}$/;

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

function identityTokens(value) {
  return String(value || '')
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean);
}

export function openProjectIdentity({ ownerGoal = '', files = [] } = {}) {
  const parts = [String(ownerGoal || '')];
  for (const file of Array.isArray(files) ? files : []) {
    if (typeof file?.path === 'string') parts.push(file.path);
    if (typeof file?.path === 'string' && GAME_PAGE.test(file.path) && typeof file.content === 'string') {
      const title = file.content.match(/<title[^>]*>([^<]*)<\/title>/i);
      if (title) parts.push(title[1]);
    }
  }
  return parts.join('\n');
}

/** @deprecated Use openProjectIdentity. Kept so older callers still resolve a name. */
export function openProjectHaystack(input = {}) {
  return openProjectIdentity(input).toLowerCase();
}

export function namedProjectMatchesOpenProject(requested, identity) {
  if (!requested || CURRENT_PROJECT.test(requested)) return true;
  return identityTokens(identity).includes(String(requested).normalize('NFC').toLowerCase());
}

export function projectIdentityGoal(ownerGoal = '', message = '') {
  const goal = String(ownerGoal || '').trim();
  if (!goal) return '';
  if (message && goal === String(message).trim()) return '';
  if (chatAssetIntent(goal, { focus: true })?.action === 'use') return '';
  return goal;
}

export function workspaceLooksLikeGame(files = []) {
  const rows = Array.isArray(files) ? files : [];
  const page = rows.find(file => typeof file?.path === 'string' && GAME_PAGE.test(file.path));
  if (!page || typeof page.content !== 'string') return false;
  if (/<canvas[\s>]/i.test(page.content)) return true;
  if (rows.some(file => typeof file?.path === 'string' && GAME_SCRIPT.test(file.path))) return true;
  return rows.some(file => file?.path === MANIFEST_PATH || file?.path === LOADER_PATH);
}

function webPathOf(path) {
  return String(path || '').replace(/^public\//, '');
}

function validBoundModel(model) {
  return Boolean(
    model &&
    typeof model.assetId === 'string' && model.assetId &&
    typeof model.path === 'string' && model.path &&
    typeof model.sha256 === 'string' && SHA256.test(model.sha256) &&
    typeof model.gameObjectId === 'string' && model.gameObjectId
  );
}

export function parseBoundModelsManifest(content) {
  if (typeof content !== 'string' || !content.trim()) return { ok: false, models: [] };
  try {
    const parsed = JSON.parse(content);
    if (parsed?.schema !== 'nyaninja/bound-models/v1' || !Array.isArray(parsed.models)) {
      return { ok: false, models: [] };
    }
    if (!parsed.models.every(validBoundModel)) return { ok: false, models: [] };
    return { ok: true, models: parsed.models };
  } catch {
    return { ok: false, models: [] };
  }
}

export function mergeBoundModels(existing, binding) {
  const next = {
    assetId: binding.assetId,
    path: 'public/' + webPathOf(binding.webPath || binding.path),
    sha256: binding.sha256,
    gameObjectId: binding.gameObjectId,
    version: binding.version,
    clips: binding.clips,
    doctor: 'passed',
    gameplay: 'not_run'
  };
  const kept = (Array.isArray(existing) ? existing : []).filter(model => model.assetId !== next.assetId);
  return [...kept, next];
}

export function boundModelsManifest(bindingOrModels) {
  const models = Array.isArray(bindingOrModels)
    ? bindingOrModels
    : mergeBoundModels([], bindingOrModels);
  return JSON.stringify({
    schema: 'nyaninja/bound-models/v1',
    models
  }, null, 2) + '\n';
}

export function boundModelRuntimeSource(binding = {}) {
  const latest = typeof binding?.sha256 === 'string' ? binding.sha256 : '';
  return '/* NyaNinja bound model loader. Exact hashes from assets/bound-models.json.' +
    (latest ? ' Latest ' + latest + '.' : '') +
    ' Do not regenerate. */\n' +
    '(function () {\n' +
    '  var state = { schema: "nyaninja/bound-models/v1", models: [], loaded: false, status: "not_run" };\n' +
    '  window.__NYANINJA_BOUND_MODELS__ = state;\n' +
    '  window.__NYANINJA_BOUND_MODEL__ = state;\n' +
    '  function fail(reason) {\n' +
    '    state.loaded = false;\n' +
    '    state.status = "failed";\n' +
    '    state.reason = String(reason || "BOUND_MODEL_FAILED").slice(0, 80);\n' +
    '  }\n' +
    '  function hex(buf) {\n' +
    '    return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");\n' +
    '  }\n' +
    '  function loadOne(spec) {\n' +
    '    var requested = String(spec.path || "");\n' +
    '    var stripped = requested.replace(/^public\\//, "");\n' +
    '    var path = requested;\n' +
    '    var row = { assetId: spec.assetId, path: path, sha256: spec.sha256, gameObjectId: spec.gameObjectId, loaded: false, instantiated: false, status: "not_run" };\n' +
    '    state.models.push(row);\n' +
    '    return fetch(requested, { cache: "no-store" }).then(function (res) {\n' +
    '      if (res && res.ok) { row.path = requested; return res; }\n' +
    '      if (stripped && stripped !== requested) return fetch(stripped, { cache: "no-store" }).then(function (fallback) {\n' +
    '        if (fallback && fallback.ok) { row.path = stripped; return fallback; }\n' +
    '        throw new Error("BOUND_MODEL_FETCH_FAILED");\n' +
    '      });\n' +
    '      throw new Error("BOUND_MODEL_FETCH_FAILED");\n' +
    '    }).then(function (res) {\n' +
    '      return res.arrayBuffer();\n' +
    '    }).then(function (buf) {\n' +
    '      var bytes = new Uint8Array(buf);\n' +
    '      if (bytes.length < 4 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "glTF") throw new Error("BOUND_MODEL_NOT_GLB");\n' +
    '      if (!crypto || !crypto.subtle) throw new Error("BOUND_MODEL_HASH_UNAVAILABLE");\n' +
    '      return crypto.subtle.digest("SHA-256", buf).then(function (digest) {\n' +
    '        if (hex(digest) !== spec.sha256) throw new Error("BOUND_MODEL_HASH_MISMATCH");\n' +
    '        row.loaded = true;\n' +
    '        row.status = "loaded";\n' +
    '        row.bytes = bytes.length;\n' +
    '        row.buffer = bytes;\n' +
    '        row.instantiated = false;\n' +
    '        row.sceneAttached = false;\n' +
    '        row.meshCount = 0;\n' +
    '        return row;\n' +
    '      });\n' +
    '    }).catch(function (error) {\n' +
    '      row.loaded = false;\n' +
    '      row.status = "failed";\n' +
    '      row.reason = String(error && error.message || error).slice(0, 80);\n' +
    '      throw error;\n' +
    '    });\n' +
    '  }\n' +
    '  function u32(bytes, offset) {\n' +
    '    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;\n' +
    '  }\n' +
    '  function parseGlbMeshes(bytes) {\n' +
    '    try {\n' +
    '      if (!bytes || bytes.length < 28) return [];\n' +
    '      var jsonLen = u32(bytes, 12);\n' +
    '      if (u32(bytes, 16) !== 0x4e4f534a || jsonLen < 2 || 20 + jsonLen > bytes.length) return [];\n' +
    '      var json = "";\n' +
    '      for (var i = 0; i < jsonLen; i++) json += String.fromCharCode(bytes[20 + i]);\n' +
    '      var doc = JSON.parse(json);\n' +
    '      var bin = null;\n' +
    '      var binAt = 20 + jsonLen;\n' +
    '      if (binAt + 8 <= bytes.length && u32(bytes, binAt + 4) === 0x004e4942) {\n' +
    '        var binLen = u32(bytes, binAt);\n' +
    '        if (binAt + 8 + binLen <= bytes.length) bin = bytes.subarray(binAt + 8, binAt + 8 + binLen);\n' +
    '      }\n' +
    '      var meshes = [];\n' +
    '      var list = Array.isArray(doc.meshes) ? doc.meshes : [];\n' +
    '      for (var m = 0; m < list.length; m++) {\n' +
    '        var prims = Array.isArray(list[m].primitives) ? list[m].primitives : [];\n' +
    '        for (var p = 0; p < prims.length; p++) {\n' +
    '          var positions = readPositions(doc, bin, prims[p] && prims[p].attributes && prims[p].attributes.POSITION);\n' +
    '          var indices = readIndices(doc, bin, prims[p] && prims[p].indices);\n' +
    '          if (positions && positions.length >= 9) meshes.push({ mesh: m, positions: positions, vertexCount: positions.length / 3, indices: indices, indexCount: indices ? indices.length : 0, material: Number.isInteger(prims[p] && prims[p].material) ? prims[p].material : null });\n' +
    '        }\n' +
    '      }\n' +
    '      return meshes;\n' +
    '    } catch (e) { return []; }\n' +
    '  }\n' +
    '  function parseGlbDoc(bytes) {\n' +
    '    try {\n' +
    '      if (!bytes || bytes.length < 28) return null;\n' +
    '      var jsonLen = u32(bytes, 12);\n' +
    '      if (u32(bytes, 16) !== 0x4e4f534a || jsonLen < 2 || 20 + jsonLen > bytes.length) return null;\n' +
    '      var json = "";\n' +
    '      for (var i = 0; i < jsonLen; i++) json += String.fromCharCode(bytes[20 + i]);\n' +
    '      var doc = JSON.parse(json);\n' +
    '      var bin = null;\n' +
    '      var binAt = 20 + jsonLen;\n' +
    '      if (binAt + 8 <= bytes.length && u32(bytes, binAt + 4) === 0x004e4942) {\n' +
    '        var binLen = u32(bytes, binAt);\n' +
    '        if (binAt + 8 + binLen <= bytes.length) bin = bytes.subarray(binAt + 8, binAt + 8 + binLen);\n' +
    '      }\n' +
    '      return { doc: doc, bin: bin };\n' +
    '    } catch (e) { return null; }\n' +
    '  }\n' +
    '  function pbrDigest(color, metallic, roughness) {\n' +
    '    var text = JSON.stringify([color, metallic, roughness]);\n' +
    '    var hash = 2166136261;\n' +
    '    for (var i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }\n' +
    '    return (hash >>> 0).toString(16);\n' +
    '  }\n' +
    '  function glbMaterials(doc) {\n' +
    '    return (Array.isArray(doc && doc.materials) ? doc.materials : []).slice(0, 8).map(function (item, index) {\n' +
    '      var pbr = item && item.pbrMetallicRoughness || {};\n' +
    '      var color = Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor.slice(0, 4) : [1, 1, 1, 1];\n' +
    '      var metallic = Number.isFinite(pbr.metallicFactor) ? pbr.metallicFactor : 1;\n' +
    '      var roughness = Number.isFinite(pbr.roughnessFactor) ? pbr.roughnessFactor : 1;\n' +
    '      var named = item && typeof item.name === "string" && item.name;\n' +
    '      return { name: named || ("material-" + index + "-" + pbrDigest(color, metallic, roughness)), color: color, metallic: metallic, roughness: roughness };\n' +
    '    });\n' +
    '  }\n' +
    '  function readFloats(doc, bin, index) {\n' +
    '    var acc = doc && doc.accessors && doc.accessors[index];\n' +
    '    var view = acc && doc.bufferViews && doc.bufferViews[acc.bufferView];\n' +
    '    var comps = acc && acc.type === "SCALAR" ? 1 : acc && acc.type === "VEC3" ? 3 : acc && acc.type === "VEC4" ? 4 : 0;\n' +
    '    if (!acc || !view || !bin || acc.componentType !== 5126 || !comps || !(acc.count > 0)) return null;\n' +
    '    var start = (view.byteOffset || 0) + (acc.byteOffset || 0);\n' +
    '    var stride = view.byteStride || comps * 4;\n' +
    '    if (start < 0 || start + (acc.count - 1) * stride + comps * 4 > (view.byteOffset || 0) + view.byteLength || (view.byteOffset || 0) + view.byteLength > bin.byteLength) return null;\n' +
    '    var out = new Float32Array(acc.count * comps);\n' +
    '    var dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);\n' +
    '    for (var i = 0; i < acc.count; i++) {\n' +
    '      var at = start + i * stride;\n' +
    '      for (var c = 0; c < comps; c++) out[i * comps + c] = dv.getFloat32(at + c * 4, true);\n' +
    '    }\n' +
    '    return { data: out, comps: comps, count: acc.count };\n' +
    '  }\n' +
    '  function sampleTrack(track, time) {\n' +
    '    if (!track || !track.times || !track.values) return null;\n' +
    '    var times = track.times.data;\n' +
    '    var values = track.values.data;\n' +
    '    var comps = track.values.comps;\n' +
    '    var last = track.times.count - 1;\n' +
    '    if (last < 0) return null;\n' +
    '    if (time <= times[0]) return Array.prototype.slice.call(values, 0, comps);\n' +
    '    if (time >= times[last]) return Array.prototype.slice.call(values, last * comps, last * comps + comps);\n' +
    '    var i = 0;\n' +
    '    while (i < last && times[i + 1] < time) i += 1;\n' +
    '    var span = times[i + 1] - times[i];\n' +
    '    var u = span > 0 ? (time - times[i]) / span : 0;\n' +
    '    var out = [];\n' +
    '    for (var c = 0; c < comps; c++) out.push(values[i * comps + c] + (values[(i + 1) * comps + c] - values[i * comps + c]) * u);\n' +
    '    if (comps === 4) {\n' +
    '      var n = Math.hypot(out[0], out[1], out[2], out[3]) || 1;\n' +
    '      out = out.map(function (v) { return v / n; });\n' +
    '    }\n' +
    '    return out;\n' +
    '  }\n' +
    '  function applyClip(objects, clip, time) {\n' +
    '    var tracks = clip && Array.isArray(clip.tracks) ? clip.tracks : [];\n' +
    '    for (var i = 0; i < tracks.length; i++) {\n' +
    '      var target = objects && objects[tracks[i].node];\n' +
    '      var sample = sampleTrack(tracks[i], time);\n' +
    '      if (!target || !sample) continue;\n' +
    '      if (tracks[i].path === "translation") target.position = sample;\n' +
    '      else if (tracks[i].path === "rotation") target.rotation = sample;\n' +
    '      else if (tracks[i].path === "scale") target.scale = sample;\n' +
    '    }\n' +
    '  }\n' +
    '  function clipDuration(doc, bin, clip) {\n' +
    '    var duration = 0;\n' +
    '    var samplers = Array.isArray(clip && clip.samplers) ? clip.samplers : [];\n' +
    '    for (var i = 0; i < samplers.length; i++) {\n' +
    '      var acc = doc.accessors && doc.accessors[samplers[i] && samplers[i].input];\n' +
    '      if (acc && Array.isArray(acc.max) && Number.isFinite(acc.max[0])) duration = Math.max(duration, acc.max[0]);\n' +
    '      else if (acc && bin && acc.componentType === 5126 && acc.count > 0) {\n' +
    '        var view = doc.bufferViews && doc.bufferViews[acc.bufferView];\n' +
    '        if (!view) continue;\n' +
    '        var at = (view.byteOffset || 0) + (acc.byteOffset || 0) + (acc.count - 1) * (view.byteStride || 4);\n' +
    '        if (at + 4 <= bin.byteLength) duration = Math.max(duration, new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getFloat32(at, true));\n' +
    '      }\n' +
    '    }\n' +
    '    return duration;\n' +
    '  }\n' +
    '  function glbClips(doc, bin) {\n' +
    '    return (Array.isArray(doc && doc.animations) ? doc.animations : []).slice(0, 16).map(function (clip, index) {\n' +
    '      var tracks = [];\n' +
    '      var channels = Array.isArray(clip && clip.channels) ? clip.channels : [];\n' +
    '      var samplers = Array.isArray(clip && clip.samplers) ? clip.samplers : [];\n' +
    '      for (var c = 0; c < channels.length; c++) {\n' +
    '        var path = channels[c] && channels[c].target && channels[c].target.path;\n' +
    '        var node = channels[c] && channels[c].target && channels[c].target.node;\n' +
    '        var sampler = samplers[channels[c] && channels[c].sampler];\n' +
    '        if (path !== "translation" && path !== "rotation" && path !== "scale") continue;\n' +
    '        var times = sampler ? readFloats(doc, bin, sampler.input) : null;\n' +
    '        var values = sampler ? readFloats(doc, bin, sampler.output) : null;\n' +
    '        if (times && values && Number.isInteger(node) && node >= 0) tracks.push({ path: path, node: node, times: times, values: values });\n' +
    '      }\n' +
    '      var extras = clip && clip.extras && typeof clip.extras === "object" ? clip.extras : {};\n' +
    '      var events = [];\n' +
    '      var rawEvents = Array.isArray(extras.events) ? extras.events : [];\n' +
    '      for (var e = 0; e < rawEvents.length && events.length < 32; e++) {\n' +
    '        var item = rawEvents[e];\n' +
    '        if (!item || typeof item.name !== "string" || !item.name || !Number.isFinite(item.time) || item.time < 0) continue;\n' +
    '        events.push({ name: item.name.slice(0, 32), time: item.time });\n' +
    '      }\n' +
    '      return { name: typeof clip.name === "string" && clip.name ? clip.name : ("clip-" + index), duration: clipDuration(doc, bin, clip), tracks: tracks, events: events, loop: extras.loop !== false };\n' +
    '    });\n' +
    '  }\n' +
    '  function isHitEvent(name) {\n' +
    '    return name === "hit" || name === "attack" || name === "strike";\n' +
    '  }\n' +
    '  function isHitEndEvent(name) {\n' +
    '    return name === "hit_end" || name === "recover" || name === "attack_end";\n' +
    '  }\n' +
    '  function hostPoint(host) {\n' +
    '    var p = host && host.position;\n' +
    '    if (Array.isArray(p) && p.length >= 3) return p;\n' +
    '    if (p && Number.isFinite(p.x)) return [p.x, p.y || 0, p.z || 0];\n' +
    '    return [0, 0, 0];\n' +
    '  }\n' +
    '  function overlapsHurtbox(attacker, target) {\n' +
    '    if (!attacker || !target) return false;\n' +
    '    var a = hostPoint(attacker);\n' +
    '    var b = hostPoint(target);\n' +
    '    var ar = Number.isFinite(attacker.hitboxRadius) ? attacker.hitboxRadius : 0.75;\n' +
    '    var br = Number.isFinite(target.hurtboxRadius) ? target.hurtboxRadius : (Number.isFinite(target.radius) ? target.radius : 0.5);\n' +
    '    var dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];\n' +
    '    return (dx * dx + dy * dy + dz * dz) <= (ar + br) * (ar + br);\n' +
    '  }\n' +
    '  function consumeHostCues(host) {\n' +
    '    var kit = typeof window !== "undefined" ? window.NyaKit : null;\n' +
    '    if (!host) return;\n' +
    '    if (host.pendingSfx && kit && typeof kit.sfx === "function") {\n' +
    '      kit.sfx(host.pendingSfx === "sfx" ? "hit" : host.pendingSfx);\n' +
    '      host.consumedSfx = (host.consumedSfx || 0) + 1;\n' +
    '      host.lastConsumedSfx = host.pendingSfx;\n' +
    '      host.pendingSfx = null;\n' +
    '    }\n' +
    '    if (host.pendingVfx && kit && kit.particles && typeof kit.particles.emit === "function") {\n' +
    '      kit.particles.emit(0, 0, { count: 8 });\n' +
    '      if (typeof kit.drawVfxEntity === "function") kit.drawVfxEntity(String(host.pendingVfx));\n' +
    '      host.consumedVfx = (host.consumedVfx || 0) + 1;\n' +
    '      host.lastConsumedVfx = host.pendingVfx;\n' +
    '      host.pendingVfx = null;\n' +
    '    }\n' +
    '  }\n' +
    '  function deactivateHitboxes(hosts) {\n' +
    '    for (var h = 0; h < hosts.length; h++) {\n' +
    '      if (!hosts[h]) continue;\n' +
    '      hosts[h].hitboxActive = false;\n' +
    '      hosts[h].hitApplied = false;\n' +
    '    }\n' +
    '  }\n' +
    '  function resolveHitboxes(hosts) {\n' +
    '    var extras = typeof window !== "undefined" && Array.isArray(window.__NYANINJA_HURTBOXES__) ? window.__NYANINJA_HURTBOXES__ : [];\n' +
    '    for (var h = 0; h < hosts.length; h++) {\n' +
    '      var attacker = hosts[h];\n' +
    '      if (!attacker || attacker.hitboxActive !== true || attacker.hitApplied === true) continue;\n' +
    '      var targets = extras.slice();\n' +
    '      for (var o = 0; o < hosts.length; o++) if (hosts[o] && hosts[o] !== attacker && Number.isFinite(hosts[o].hp)) targets.push(hosts[o]);\n' +
    '      for (var t = 0; t < targets.length; t++) {\n' +
    '        var target = targets[t];\n' +
    '        if (!target || !Number.isFinite(target.hp) || !overlapsHurtbox(attacker, target)) continue;\n' +
    '        var damage = Number.isFinite(attacker.attackDamage) ? attacker.attackDamage : 10;\n' +
    '        target.hp = Math.max(0, target.hp - damage);\n' +
    '        attacker.hitApplied = true;\n' +
    '        attacker.lastDamage = damage;\n' +
    '        attacker.lastHitTarget = target.id || target.name || "target";\n' +
    '        break;\n' +
    '      }\n' +
    '    }\n' +
    '  }\n' +
    '  function applyAnimationEvent(hosts, event, cycle) {\n' +
    '    var name = event && event.name;\n' +
    '    for (var h = 0; h < hosts.length; h++) {\n' +
    '      var host = hosts[h];\n' +
    '      if (!host) continue;\n' +
    '      if (!Array.isArray(host.firedAnimationEvents)) host.firedAnimationEvents = [];\n' +
    '      host.firedAnimationEvents.push({ name: name, time: event.time, cycle: cycle || 0 });\n' +
    '      if (host.firedAnimationEvents.length > 32) host.firedAnimationEvents.shift();\n' +
    '      host.lastAnimationEvent = name;\n' +
    '      if (isHitEvent(name)) {\n' +
    '        host.hitboxActive = true;\n' +
    '        host.hitApplied = false;\n' +
    '      }\n' +
    '      if (isHitEndEvent(name)) {\n' +
    '        host.hitboxActive = false;\n' +
    '        host.hitApplied = false;\n' +
    '      }\n' +
    '      if (name === "sfx" || isHitEvent(name)) host.pendingSfx = isHitEvent(name) ? "hit" : name;\n' +
    '      if (name === "vfx" || isHitEvent(name)) host.pendingVfx = isHitEvent(name) ? "hit" : name;\n' +
    '      consumeHostCues(host);\n' +
    '    }\n' +
    '    resolveHitboxes(hosts);\n' +
    '  }\n' +
    '  function fireClipEvents(hosts, clip, previous, now, duration, cycle, includeStart) {\n' +
    '    var events = clip && Array.isArray(clip.events) ? clip.events : [];\n' +
    '    var fired = clip._fired || (clip._fired = {});\n' +
    '    for (var i = 0; i < events.length; i++) {\n' +
    '      var event = events[i];\n' +
    '      var key = String(cycle || 0) + ":" + i + ":" + event.name + ":" + event.time;\n' +
    '      if (fired[key]) continue;\n' +
    '      var crossed = false;\n' +
    '      if (includeStart && event.time === 0 && now >= 0 && previous < 0) crossed = true;\n' +
    '      else if (duration > 0 && now < previous) crossed = event.time > previous || event.time <= now;\n' +
    '      else crossed = event.time > previous && event.time <= now;\n' +
    '      if (!crossed) continue;\n' +
    '      fired[key] = true;\n' +
    '      applyAnimationEvent(hosts, event, cycle);\n' +
    '    }\n' +
    '  }\n' +
    '  function currentClip(clips, player) {\n' +
    '    return clips.find(function (item) { return item.name === player.clip; }) || clips[0];\n' +
    '  }\n' +
    '  function startClip(hosts, clips, objects, player, name) {\n' +
    '    var clip = clips.find(function (item) { return item.name === name; }) || clips[0];\n' +
    '    deactivateHitboxes(hosts);\n' +
    '    player.clip = clip.name;\n' +
    '    player.time = 0;\n' +
    '    player.pose = 0;\n' +
    '    player.cycle = 0;\n' +
    '    player.running = true;\n' +
    '    clip._fired = {};\n' +
    '    for (var h = 0; h < hosts.length; h++) if (hosts[h]) hosts[h].firedAnimationEvents = [];\n' +
    '    applyClip(objects, clip, 0);\n' +
    '    fireClipEvents(hosts, clip, -1, 0, clip.duration, 0, true);\n' +
    '  }\n' +
    '  function advanceClip(hosts, clips, objects, player, dt) {\n' +
    '    if (!player.running) return;\n' +
    '    var clip = currentClip(clips, player);\n' +
    '    var speed = Number.isFinite(player.speed) && player.speed > 0 ? player.speed : 1;\n' +
    '    var step = Math.max(0, Number(dt) || 0) * speed;\n' +
    '    if (step > 1) step = 1;\n' +
    '    var duration = clip.duration;\n' +
    '    var previous = player.time;\n' +
    '    var next = previous + step;\n' +
    '    var looping = clip.loop !== false;\n' +
    '    var guard = 0;\n' +
    '    while (looping && duration > 0 && next >= duration && guard < 8) {\n' +
    '      fireClipEvents(hosts, clip, previous, duration, duration, player.cycle, false);\n' +
    '      deactivateHitboxes(hosts);\n' +
    '      player.cycle += 1;\n' +
    '      clip._fired = {};\n' +
    '      previous = -1;\n' +
    '      next -= duration;\n' +
    '      fireClipEvents(hosts, clip, -1, 0, duration, player.cycle, true);\n' +
    '      guard += 1;\n' +
    '    }\n' +
    '    if (!looping && duration > 0 && next >= duration) {\n' +
    '      next = duration;\n' +
    '      player.time = next;\n' +
    '      player.pose = next;\n' +
    '      applyClip(objects, clip, next);\n' +
    '      fireClipEvents(hosts, clip, previous, next, duration, player.cycle, false);\n' +
    '      deactivateHitboxes(hosts);\n' +
    '      player.running = false;\n' +
    '      resolveHitboxes(hosts);\n' +
    '      return;\n' +
    '    }\n' +
    '    player.time = next;\n' +
    '    player.pose = player.time;\n' +
    '    applyClip(objects, clip, player.time);\n' +
    '    fireClipEvents(hosts, clip, previous, player.time, duration, player.cycle, false);\n' +
    '    resolveHitboxes(hosts);\n' +
    '  }\n' +
    '  function bindClipPlayer(hosts, clips, objects) {\n' +
    '    if (!hosts || !hosts.length || !clips.length) return;\n' +
    '    var bound = clips.every(function (clip) { return (clip.tracks || []).every(function (track) { return Boolean(objects && objects[track.node]); }); });\n' +
    '    var player = { clips: clips.map(function (clip) { return { name: clip.name, duration: clip.duration, events: clip.events || [], loop: clip.loop !== false }; }), clip: clips[0].name, time: 0, pose: 0, bound: bound, running: true, speed: 1, cycle: 0 };\n' +
    '    for (var h = 0; h < hosts.length; h++) {\n' +
    '      hosts[h].animations = player.clips;\n' +
    '      hosts[h].animationPlayer = player;\n' +
    '      hosts[h].hitboxActive = false;\n' +
    '      hosts[h].hitApplied = false;\n' +
    '      hosts[h].firedAnimationEvents = [];\n' +
    '      hosts[h].consumedSfx = 0;\n' +
    '      hosts[h].consumedVfx = 0;\n' +
    '    }\n' +
    '    player.play = function (name) { startClip(hosts, clips, objects, player, name || player.clip); };\n' +
    '    player.stop = function () { player.running = false; deactivateHitboxes(hosts); };\n' +
    '    player.setSpeed = function (speed) { player.speed = Number.isFinite(speed) && speed > 0 ? speed : 1; };\n' +
    '    player.step = function (dt) { advanceClip(hosts, clips, objects, player, dt); };\n' +
    '    startClip(hosts, clips, objects, player, clips[0].name);\n' +
    '    var last = 0;\n' +
    '    function tick(now) {\n' +
    '      if (!player.running) return;\n' +
    '      var dt = last ? (now - last) / 1000 : 1 / 60;\n' +
    '      last = now || 0;\n' +
    '      advanceClip(hosts, clips, objects, player, dt);\n' +
    '      if (player.running && typeof requestAnimationFrame === "function") requestAnimationFrame(tick);\n' +
    '    }\n' +
    '    if (typeof requestAnimationFrame === "function") requestAnimationFrame(tick);\n' +
    '  }\n' +
    '  function readPositions(doc, bin, index) {\n' +
    '    var acc = doc && doc.accessors && doc.accessors[index];\n' +
    '    var view = acc && doc.bufferViews && doc.bufferViews[acc.bufferView];\n' +
    '    if (!acc || !view || !bin || acc.componentType !== 5126 || acc.type !== "VEC3" || !(acc.count > 0)) return null;\n' +
    '    var start = (view.byteOffset || 0) + (acc.byteOffset || 0);\n' +
    '    var stride = view.byteStride || 12;\n' +
    '    if (start < 0 || start + (acc.count - 1) * stride + 12 > (view.byteOffset || 0) + view.byteLength || (view.byteOffset || 0) + view.byteLength > bin.byteLength) return null;\n' +
    '    var out = new Float32Array(acc.count * 3);\n' +
    '    var dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);\n' +
    '    for (var i = 0; i < acc.count; i++) {\n' +
    '      var at = start + i * stride;\n' +
    '      out[i * 3] = dv.getFloat32(at, true);\n' +
    '      out[i * 3 + 1] = dv.getFloat32(at + 4, true);\n' +
    '      out[i * 3 + 2] = dv.getFloat32(at + 8, true);\n' +
    '    }\n' +
    '    return out;\n' +
    '  }\n' +
    '  function readIndices(doc, bin, index) {\n' +
    '    if (index == null) return null;\n' +
    '    var acc = doc && doc.accessors && doc.accessors[index];\n' +
    '    var view = acc && doc.bufferViews && doc.bufferViews[acc.bufferView];\n' +
    '    if (!acc || !view || !bin || acc.type !== "SCALAR" || !(acc.count > 0)) return null;\n' +
    '    var size = acc.componentType === 5123 ? 2 : acc.componentType === 5125 ? 4 : acc.componentType === 5121 ? 1 : 0;\n' +
    '    if (!size) return null;\n' +
    '    var start = (view.byteOffset || 0) + (acc.byteOffset || 0);\n' +
    '    var stride = view.byteStride || size;\n' +
    '    if (start < 0 || start + (acc.count - 1) * stride + size > (view.byteOffset || 0) + view.byteLength || (view.byteOffset || 0) + view.byteLength > bin.byteLength) return null;\n' +
    '    var out = new Uint32Array(acc.count);\n' +
    '    var dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);\n' +
    '    for (var i = 0; i < acc.count; i++) {\n' +
    '      var at = start + i * stride;\n' +
    '      out[i] = size === 1 ? dv.getUint8(at) : size === 2 ? dv.getUint16(at, true) : dv.getUint32(at, true);\n' +
    '    }\n' +
    '    return out;\n' +
    '  }\n' +
    '  function isSceneGraph(obj) {\n' +
    '    return Boolean(obj && typeof obj === "object" && Array.isArray(obj.children));\n' +
    '  }\n' +
    '  function liveScene() {\n' +
    '    if (isSceneGraph(window.scene)) return window.scene;\n' +
    '    if (isSceneGraph(window.__NYANINJA_SCENE__)) return window.__NYANINJA_SCENE__;\n' +
    '    return null;\n' +
    '  }\n' +
    '  function geometryMatches(node, mesh) {\n' +
    '    var pos = node && node.geometry && node.geometry.attributes && node.geometry.attributes.position;\n' +
    '    var idx = node && node.geometry && node.geometry.index;\n' +
    '    if (!pos || !mesh || !(mesh.vertexCount > 0)) return false;\n' +
    '    var vertexCount = pos.count > 0 ? pos.count : (pos.array ? pos.array.length / 3 : 0);\n' +
    '    var indexCount = idx && idx.count > 0 ? idx.count : (idx && idx.array ? idx.array.length : 0);\n' +
    '    if (vertexCount !== mesh.vertexCount) return false;\n' +
    '    if (mesh.indexCount > 0 && indexCount !== mesh.indexCount) return false;\n' +
    '    return node.visible !== false;\n' +
    '  }\n' +
    '  function countSceneMeshes(scene, row) {\n' +
    '    var n = 0;\n' +
    '    var meshes = row && row.buffer ? parseGlbMeshes(row.buffer) : [];\n' +
    '    function walk(node) {\n' +
    '      if (!node || typeof node !== "object") return;\n' +
    '      var id = (node.userData && node.userData.assetId) || node.assetId;\n' +
    '      var hash = (node.userData && node.userData.sha256) || node.sha256;\n' +
    '      var objectId = (node.userData && node.userData.gameObjectId) || node.gameObjectId || node.name;\n' +
    '      if (id === row.assetId && hash === row.sha256 && objectId === row.gameObjectId) {\n' +
    '        for (var i = 0; i < meshes.length; i++) if (geometryMatches(node, meshes[i])) { n += 1; break; }\n' +
    '      }\n' +
    '      var kids = node.children;\n' +
    '      if (Array.isArray(kids)) for (var k = 0; k < kids.length; k++) walk(kids[k]);\n' +
    '    }\n' +
    '    walk(scene);\n' +
    '    return n;\n' +
    '  }\n' +
    '  function attachRow(row, scene) {\n' +
    '    if (!row || !scene || row.loaded !== true || !row.buffer) return false;\n' +
    '    var meshes = parseGlbMeshes(row.buffer);\n' +
    '    if (!meshes.length) return false;\n' +
    '    var parsed = parseGlbDoc(row.buffer);\n' +
    '    var materials = parsed ? glbMaterials(parsed.doc) : [];\n' +
    '    var clips = parsed ? glbClips(parsed.doc, parsed.bin) : [];\n' +
    '    var specs = parsed && Array.isArray(parsed.doc.nodes) ? parsed.doc.nodes : [];\n' +
    '    var objects = [];\n' +
    '    var hosts = [];\n' +
    '    function meshNode(mesh, gltfIndex) {\n' +
    '      return {\n' +
    '        isMesh: true, type: "Mesh", name: row.gameObjectId, visible: true, gltfNode: gltfIndex,\n' +
    '        assetId: row.assetId, sha256: row.sha256, gameObjectId: row.gameObjectId,\n' +
    '        material: mesh.material == null ? null : (materials[mesh.material] || null),\n' +
    '        position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],\n' +
    '        userData: { assetId: row.assetId, sha256: row.sha256, gameObjectId: row.gameObjectId, vertexCount: mesh.vertexCount, indexCount: mesh.indexCount, material: mesh.material },\n' +
    '        geometry: { attributes: { position: { count: mesh.vertexCount, array: mesh.positions } }, index: mesh.indices ? { count: mesh.indexCount, array: mesh.indices } : null },\n' +
    '        children: []\n' +
    '      };\n' +
    '    }\n' +
    '    function addRoot(node) {\n' +
    '      if (typeof scene.add === "function") scene.add(node);\n' +
    '      else scene.children.push(node);\n' +
    '    }\n' +
    '    if (!specs.length) {\n' +
    '      for (var i = 0; i < meshes.length; i++) {\n' +
    '        var flat = meshNode(meshes[i], null);\n' +
    '        hosts.push(flat);\n' +
    '        addRoot(flat);\n' +
    '      }\n' +
    '    } else {\n' +
    '      var childOf = {};\n' +
    '      for (var n = 0; n < specs.length; n++) {\n' +
    '        var spec = specs[n] || {};\n' +
    '        var prims = meshes.filter(function (mesh) { return mesh.mesh === spec.mesh; });\n' +
    '        var object = prims.length === 1 ? meshNode(prims[0], n) : {\n' +
    '          isMesh: false, type: "Object3D", name: typeof spec.name === "string" ? spec.name : row.gameObjectId, visible: true, gltfNode: n,\n' +
    '          assetId: row.assetId, sha256: row.sha256, gameObjectId: row.gameObjectId,\n' +
    '          position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: []\n' +
    '        };\n' +
    '        if (Array.isArray(spec.translation)) object.position = spec.translation.slice(0, 3);\n' +
    '        if (Array.isArray(spec.rotation)) object.rotation = spec.rotation.slice(0, 4);\n' +
    '        if (Array.isArray(spec.scale)) object.scale = spec.scale.slice(0, 3);\n' +
    '        if (prims.length > 1) for (var p = 0; p < prims.length; p++) object.children.push(meshNode(prims[p], null));\n' +
    '        objects[n] = object;\n' +
    '        hosts.push(object);\n' +
    '      }\n' +
    '      for (var n = 0; n < specs.length; n++) {\n' +
    '        var kids = Array.isArray(specs[n] && specs[n].children) ? specs[n].children : [];\n' +
    '        for (var k = 0; k < kids.length; k++) {\n' +
    '          if (!objects[kids[k]] || !objects[n]) continue;\n' +
    '          objects[n].children.push(objects[kids[k]]);\n' +
    '          objects[kids[k]].parent = objects[n];\n' +
    '          childOf[kids[k]] = true;\n' +
    '        }\n' +
    '      }\n' +
    '      var roots = parsed.doc.scenes && parsed.doc.scenes[parsed.doc.scene || 0] && parsed.doc.scenes[parsed.doc.scene || 0].nodes;\n' +
    '      if (!Array.isArray(roots) || !roots.length) roots = specs.map(function (_spec, index) { return index; }).filter(function (index) { return !childOf[index]; });\n' +
    '      for (var r = 0; r < roots.length; r++) if (objects[roots[r]]) addRoot(objects[roots[r]]);\n' +
    '    }\n' +
    '    bindClipPlayer(hosts, clips, objects);\n' +
    '    return true;\n' +
    '  }\n' +
    '  function clearInstantiation(row) {\n' +
    '    if (!row) return;\n' +
    '    row.instantiated = false;\n' +
    '    row.sceneAttached = false;\n' +
    '    row.meshCount = 0;\n' +
    '    if (row.loaded === true) row.status = "loaded";\n' +
    '  }\n' +
    '  state.instantiate = function (assetId, gameObjectId, sha256) {\n' +
    '    var row = state.models.find(function (item) { return item.assetId === assetId && item.gameObjectId === gameObjectId; });\n' +
    '    if (!row || row.loaded !== true || typeof row.sha256 !== "string" || row.sha256.length !== 64) return false;\n' +
    '    if (typeof sha256 === "string" && sha256 !== row.sha256) return false;\n' +
    '    var scene = liveScene();\n' +
    '    if (!scene) return false;\n' +
    '    if (countSceneMeshes(scene, row) > 0) return true;\n' +
    '    return attachRow(row, scene);\n' +
    '  };\n' +
    '  state.markInstantiated = function (assetId, gameObjectId, sha256) {\n' +
    '    var row = state.models.find(function (item) { return item.assetId === assetId && item.gameObjectId === gameObjectId; });\n' +
    '    if (!row || row.loaded !== true || typeof row.sha256 !== "string" || row.sha256.length !== 64) return false;\n' +
    '    if (typeof sha256 === "string" && sha256 !== row.sha256) return false;\n' +
    '    var scene = liveScene();\n' +
    '    if (!scene) { clearInstantiation(row); return false; }\n' +
    '    var meshCount = countSceneMeshes(scene, row);\n' +
    '    if (!(meshCount > 0)) { clearInstantiation(row); return false; }\n' +
    '    row.meshCount = meshCount;\n' +
    '    row.sceneAttached = true;\n' +
    '    row.instantiated = true;\n' +
    '    row.status = "instantiated";\n' +
    '    return true;\n' +
    '  };\n' +
    '  state.observeScene = function () {\n' +
    '    state.models.forEach(function (row) {\n' +
    '      if (row.loaded === true) state.markInstantiated(row.assetId, row.gameObjectId, row.sha256);\n' +
    '    });\n' +
    '    return state.models;\n' +
    '  };\n' +
    '  fetch("assets/bound-models.json", { cache: "no-store" }).then(function (res) {\n' +
    '    if (!res.ok) throw new Error("BOUND_MODEL_MANIFEST_FAILED");\n' +
    '    return res.json();\n' +
    '  }).then(function (manifest) {\n' +
    '    var models = manifest && manifest.schema === "nyaninja/bound-models/v1" && Array.isArray(manifest.models) ? manifest.models : [];\n' +
    '    if (!models.length) throw new Error("BOUND_MODEL_MANIFEST_EMPTY");\n' +
    '    return Promise.all(models.map(loadOne));\n' +
    '  }).then(function () {\n' +
    '    state.loaded = state.models.length > 0 && state.models.every(function (row) { return row.loaded; });\n' +
    '    state.status = state.loaded ? "loaded" : "failed";\n' +
    '    state.models.forEach(function (row) { if (row.loaded === true) state.instantiate(row.assetId, row.gameObjectId, row.sha256); });\n' +
    '    state.observeScene();\n' +
    '  }).catch(function (error) {\n' +
    '    fail(error && error.message || error);\n' +
    '  });\n' +
    '})();\n';
}

function fileByPath(files, path) {
  return (Array.isArray(files) ? files : []).find(file => file?.path === path) || null;
}

function fileSha256(file) {
  if (typeof file?.sha256 === 'string' && SHA256.test(file.sha256)) return file.sha256;
  if (typeof file?.content === 'string') return createHash('sha256').update(file.content).digest('hex');
  return null;
}

function insertBoundModelScript(html) {
  if (typeof html !== 'string') return null;
  if (/bound-model\.js/.test(html)) return html;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, '<script src="bound-model.js"></script>\n</body>');
  return html + '\n<script src="bound-model.js"></script>\n';
}

function rememberWrite(files, path, content) {
  const current = fileByPath(files, path);
  if (current) {
    current.content = content;
    current.sha256 = createHash('sha256').update(content).digest('hex');
    return;
  }
  files.push({ path, content, sha256: createHash('sha256').update(content).digest('hex') });
}

async function writeWorkspaceText(writeWorkspaceFile, files, path, content) {
  const current = fileByPath(files, path);
  if (current && current.content === content) {
    return { path, skipped: true, sha256: fileSha256(current) };
  }
  const written = await writeWorkspaceFile({
    path,
    content,
    mode: current ? 'replace' : 'create',
    expectedSha256: current ? fileSha256(current) : null
  });
  rememberWrite(files, path, content);
  return written;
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
  const workspace = (Array.isArray(files) ? files : []).map(file => ({ ...file }));
  const identity = openProjectIdentity({ ownerGoal: projectIdentityGoal(ownerGoal, message), files: workspace });
  if (!namedProjectMatchesOpenProject(requestedProject, identity)) {
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_PROJECT_MISMATCH',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Det öppna projektet är inte ' + requestedProject + ', så jag har inte bundit modellen dit.'
    };
  }
  const page = fileByPath(workspace, 'index.html');
  if (!workspaceLooksLikeGame(workspace) || !page || typeof page.content !== 'string') {
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_GAME_WORKSPACE_MISSING',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Det öppna projektet har inget spel att binda modellen till ännu.'
    };
  }

  const existingManifest = fileByPath(workspace, MANIFEST_PATH);
  let priorModels = [];
  if (existingManifest) {
    const parsed = parseBoundModelsManifest(existingManifest.content);
    if (!parsed.ok) {
      return {
        status: 'completed_with_caveat',
        reason: 'CHAT_ASSET_MANIFEST_INVALID',
        answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Den befintliga bindningslistan är ogiltig, så jag har inte skrivit över tidigare modeller.'
      };
    }
    priorModels = parsed.models;
  }

  const bytes = await readProjectAssetBytes(focus);
  if (!(bytes instanceof Uint8Array) || createHash('sha256').update(bytes).digest('hex') !== focus.sha256) {
    return { status: 'completed_with_caveat', reason: 'CHAT_ASSET_HASH_MISMATCH', answer: 'Den sparade modellens bytes matchar inte den registrerade hashen. Inget har bundits.' };
  }
  const doctor = inspectChatAssetGlb(bytes, {
    category: meta.kind === 'horror' || focus.kind === 'enemy' ? 'boss' : 'character',
    profile: focus.scope === 'product' || String(focus.role || '').startsWith('candidate') ? 'generic' : 'rigged-character'
  });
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

  const webPath = webPathOf(focus.path);
  const binding = {
    assetId: focus.assetId,
    webPath,
    sha256: focus.sha256,
    gameObjectId,
    version: meta.version,
    clips: doctor.clips
  };
  const models = mergeBoundModels(priorModels, binding);
  const writes = [];
  try {
    writes.push(await writeWorkspaceText(writeWorkspaceFile, workspace, MANIFEST_PATH, boundModelsManifest(models)));
    writes.push(await writeWorkspaceText(writeWorkspaceFile, workspace, LOADER_PATH, boundModelRuntimeSource(binding)));
    const nextHtml = insertBoundModelScript(page.content);
    if (nextHtml !== page.content) {
      writes.push(await writeWorkspaceFile({
        path: 'index.html',
        content: nextHtml,
        mode: 'replace',
        expectedSha256: fileSha256(page)
      }));
      rememberWrite(workspace, 'index.html', nextHtml);
    }
  } catch (error) {
    const written = writes.map(item => item?.path).filter(Boolean);
    return {
      status: 'completed_with_caveat',
      reason: 'CHAT_ASSET_WORKSPACE_WRITE_FAILED',
      answer: meta.name + ' är sparad med hash ' + focus.sha256 + '. Bindningen till spelets filer misslyckades (' + String(error?.message ?? 'WRITE_FAILED').slice(0, 80) + ')' +
        (written.length ? ' efter att ' + written.join(', ') + ' redan skrivits' : '') +
        '. Ett nytt försök kan fortsätta från de filerna. Gameplay är inte verifierat.',
      writes
    };
  }

  return {
    status: 'completed_with_caveat',
    reason: null,
    answer: meta.name + ' är bunden till det öppna spelet med hash ' + focus.sha256 +
      ' och spelobjektet ' + gameObjectId + '. Spelets laddare hämtar exakt den filen och kontrollerar hashen. Jag har inte verifierat att modellen syns eller används i striden.',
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
