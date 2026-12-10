/**
 * asset_pack_publish: finish the project's generated art into a pack and deliver it in the chat.
 * Finished files, the contact sheet, the manifest and the ZIP are stored in the project's own R2
 * namespace (asset-packs/<projectId>/<packId>/…) and served only to the project's owner.
 */
import { createHash } from 'node:crypto';
import { buildAssetPack } from '../core/asset-pack.mjs';

const PACK_ID = /^[a-z0-9][a-z0-9-]{2,60}$/;
const PACK_FILE = /^(?:(?:symbols|backgrounds|source)\/)?[a-z0-9][a-z0-9._-]{0,80}\.(?:png|jpg|webp|avif|json|txt|zip)$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', json: 'application/json', txt: 'text/plain; charset=utf-8', zip: 'application/zip' };
const keyFor = (projectId, packId, file) => 'asset-packs/' + projectId + '/' + packId + '/' + file;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const assetPackUrl = (projectId, packId, file) => '/v1/projects/' + encodeURIComponent(projectId) + '/asset-packs/' + packId + '/' + file;

export function createAssetPackTool({ env, projectId, projectCoordinator, emit = () => {} }) {
  return {
    name: 'asset_pack_publish',
    description: 'Deliver generated art as a finished asset pack in the chat. Takes project assets (by assetId, or all game assets when omitted), finishes each the same way — background removed when it sits on a plain backdrop, trimmed, centred in a square with an even margin, resized (256/512/1024) — keeps full scenes whole, adds a contact sheet, manifest (roles, sizes, SHA-256), README, the untouched sources and a ZIP, and shows the pack to the owner as a gallery with downloads. For standalone sprites and icons that need cut-out, use a plain flat background; keep environments and full-scene artwork intact. Include the returned downloadUrl in your answer.',
    risk: 'write', version: '1.0.0',
    capabilities: ['workspace.write'], effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 2, maxLength: 100 },
        assetIds: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' } },
        size: { type: 'integer', enum: [256, 512, 1024] },
        includeSources: { type: 'boolean' },
        styleNote: { type: 'string', maxLength: 400 }
      },
      required: ['title'], additionalProperties: false
    },
    execute: async ({ title, assetIds = null, size = 512, includeSources = true, styleNote = '' } = {}) => {
      if (typeof env.GAME_ASSETS?.get !== 'function' || typeof env.GAME_ASSETS?.put !== 'function') return { ok: false, error: 'PROJECT_ASSET_BUCKET_NOT_CONFIGURED' };
      const all = (await projectCoordinator.listProjectAssets({ projectId })) ?? [];
      const wanted = assetIds ? assetIds.map(id => all.find(asset => asset.assetId === id) ?? { assetId: id, missing: true }) : all.filter(asset => asset.scope !== 'product').slice(0, 40);
      const missing = wanted.filter(asset => asset.missing).map(asset => asset.assetId);
      if (missing.length) return { ok: false, error: 'ASSET_PACK_ASSETS_NOT_FOUND', missing, hint: 'Use game_asset_list for the exact asset ids.' };
      if (!wanted.length) return { ok: false, error: 'ASSET_PACK_EMPTY', hint: 'Generate the game-specific art first with game_asset_generate_set; use slot_asset_plan only after slot math and slot-domain intent are confirmed, then publish the pack.' };
      emit({ type: 'asset_pack.started', title, count: wanted.length });
      const items = [];
      for (const asset of wanted) {
        if (typeof asset.assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(asset.assetId) ||
            typeof asset.objectKey !== 'string' || !asset.objectKey.startsWith('projects/' + projectId + '/assets/') ||
            typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256) ||
            !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > 24 * 1024 * 1024) {
          return { ok: false, error: 'ASSET_PACK_METADATA_INVALID', assetId: asset.assetId ?? null };
        }
        const object = await env.GAME_ASSETS.get(asset.objectKey);
        if (!object) return { ok: false, error: 'ASSET_PACK_OBJECT_MISSING', assetId: asset.assetId };
        if (object.size !== asset.size || object.customMetadata?.projectId !== projectId ||
            object.customMetadata?.sha256 !== asset.sha256) {
          return { ok: false, error: 'ASSET_PACK_OBJECT_INTEGRITY_FAILED', assetId: asset.assetId };
        }
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (bytes.byteLength !== asset.size || sha256(bytes) !== asset.sha256) {
          return { ok: false, error: 'ASSET_PACK_OBJECT_INTEGRITY_FAILED', assetId: asset.assetId };
        }
        items.push({ assetId: asset.assetId, role: asset.role ?? null, kind: asset.kind ?? null, contentType: asset.contentType, bytes, sha256: asset.sha256 });
      }
      const pack = await buildAssetPack({ title, items, size, includeSources, styleNote });
      const put = (file, bytes, contentType) => env.GAME_ASSETS.put(keyFor(projectId, pack.packId, file), bytes, { httpMetadata: { contentType }, customMetadata: { projectId, sha256: sha256(bytes) } });
      for (const file of pack.files) if (file.name !== 'README.txt' && !file.name.startsWith('source/')) await put(file.name, file.bytes, file.contentType);
      await put('pack.zip', pack.zip, 'application/zip');
      const result = {
        ok: true, packId: pack.packId, title: pack.manifest.title, count: pack.items.length, size,
        downloadUrl: assetPackUrl(projectId, pack.packId, 'pack.zip'), zipBytes: pack.zip.length,
        contactSheetUrl: pack.contactSheet ? assetPackUrl(projectId, pack.packId, 'contact-sheet.png') : null,
        items: pack.items.map(item => ({ assetId: item.assetId, role: item.role, file: item.file, url: assetPackUrl(projectId, pack.packId, item.file), width: item.width, height: item.height, transparent: item.transparent, finishing: item.finishing })),
        skipped: pack.skipped
      };
      emit({ type: 'asset_pack.ready', ...result });
      return { ...result, note: 'The owner sees the pack as a gallery in the chat. Put the download link in the answer as a Markdown link, e.g. [Ladda ner ' + result.title + ' (.zip)](' + result.downloadUrl + ').' };
    }
  };
}

/** GET /v1/projects/:id/asset-packs/:packId/<file> — owner-only, from the project's R2 namespace. */
export async function serveAssetPackFile(env, projectId, packId, file) {
  if (!PACK_ID.test(packId || '') || !PACK_FILE.test(file || '') || file.includes('..')) return new Response(JSON.stringify({ ok: false, error: 'ASSET_PACK_PATH_INVALID' }), { status: 400, headers: { 'content-type': 'application/json' } });
  if (typeof env.GAME_ASSETS?.get !== 'function') return new Response(JSON.stringify({ ok: false, error: 'PROJECT_ASSET_BUCKET_NOT_CONFIGURED' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const object = await env.GAME_ASSETS.get(keyFor(projectId, packId, file));
  if (!object || object.customMetadata?.projectId !== projectId) return new Response(JSON.stringify({ ok: false, error: 'ASSET_PACK_FILE_NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } });
  const ext = file.split('.').pop();
  return new Response(object.body, { status: 200, headers: {
    'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff',
    ...(ext === 'zip' ? { 'content-disposition': 'attachment; filename="' + packId + '.zip"' } : {})
  } });
}
