/**
 * Import an existing game into a NyaNinja project, one file at a time.
 *
 * The owner picks a game folder in Studio (for example a Frankstudio title). Source text goes into
 * the project's durable workspace through the same write policy and CAS as every agent edit; images,
 * audio and fonts under public/assets/ go into the project's R2 asset store, which project builds
 * hydrate automatically. Nothing is built, run or saved here: the owner asks NyaNinja to build it,
 * and the normal build, Browser Run and save path decides what actually works.
 *
 *   PUT /v1/projects/:id/import/file   JSON {path, text}
 *   PUT /v1/projects/:id/import/asset?path=public/assets/…   raw bytes, content-type of the file
 */
import { createHash } from 'node:crypto';

export const IMPORT_TEXT_MAX_BYTES = 256 * 1024;
export const IMPORT_ASSET_MAX_BYTES = 24 * 1024 * 1024;
const ASSET_KIND = { 'image/png': 'ui', 'image/jpeg': 'background', 'image/webp': 'ui', 'image/avif': 'ui', 'audio/mpeg': 'audio', 'audio/ogg': 'audio', 'audio/wav': 'audio', 'video/mp4': 'video', 'font/woff2': 'font', 'model/gltf-binary': 'model' };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const code = error => { const value = String(error?.message ?? ''); return /^[A-Z0-9_]{3,80}$/.test(value) ? value : 'PROJECT_IMPORT_FAILED'; };

async function readBody(request, max) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new Error('PROJECT_IMPORT_TOO_LARGE');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > max) throw new Error('PROJECT_IMPORT_TOO_LARGE');
  return bytes;
}

/** A stable asset id per path, so importing the same folder again replaces instead of duplicating. */
export function importAssetId(path) {
  return 'import-' + createHash('sha256').update(String(path)).digest('hex').slice(0, 24);
}

export async function handleProjectImport(request, { projectId, project, kind }) {
  try {
    if (kind === 'file') {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return json(415, { ok: false, error: 'PROJECT_IMPORT_JSON_REQUIRED' });
      const bytes = await readBody(request, IMPORT_TEXT_MAX_BYTES * 2 + 4096);
      let body;
      try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { return json(400, { ok: false, error: 'PROJECT_IMPORT_JSON_INVALID' }); }
      const { path, text } = body ?? {};
      if (typeof path !== 'string' || typeof text !== 'string') return json(400, { ok: false, error: 'PROJECT_IMPORT_FILE_INVALID' });
      if (new TextEncoder().encode(text).byteLength > IMPORT_TEXT_MAX_BYTES) return json(413, { ok: false, error: 'PROJECT_WORKSPACE_FILE_TOO_LARGE' });
      const current = await project.readWorkspaceFile({ path, maxChars: 1 });
      const written = await project.writeWorkspaceFile({ path, content: text, mode: current ? 'replace' : 'create', expectedSha256: current?.sha256 ?? null });
      return json(200, { ok: true, path: written?.path ?? path, sha256: written?.sha256 ?? null, replaced: Boolean(current) });
    }
    if (kind === 'asset') {
      const path = new URL(request.url).searchParams.get('path') ?? '';
      const contentType = String(request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!ASSET_KIND[contentType]) return json(415, { ok: false, error: 'PROJECT_ASSET_CONTENT_TYPE_UNSUPPORTED' });
      const bytes = await readBody(request, IMPORT_ASSET_MAX_BYTES);
      const assetId = importAssetId(path);
      const current = await project.getProjectAsset({ projectId, assetId });
      const stored = await project.putProjectAsset({
        projectId, assetId, kind: ASSET_KIND[contentType], role: 'Importerad fil ' + path.slice('public/assets/'.length, 160),
        path, contentType, bytes, scope: 'product', expectedSha256: current?.sha256 ?? null
      });
      return json(200, { ok: true, path, sha256: stored?.sha256 ?? null, replaced: Boolean(current) });
    }
    return json(404, { ok: false, error: 'PROJECT_IMPORT_ROUTE_NOT_FOUND' });
  } catch (error) {
    const reason = code(error);
    const status = reason === 'PROJECT_IMPORT_TOO_LARGE' || reason.endsWith('_TOO_LARGE') || reason === 'PROJECT_ASSET_SIZE_INVALID' ? 413
      : /_(INVALID|DENIED|MISMATCH|UNSUPPORTED|LIMIT|QUOTA)$/.test(reason) || reason.startsWith('PROJECT_WRITE') ? 400 : 503;
    return json(status, { ok: false, error: reason });
  }
}
