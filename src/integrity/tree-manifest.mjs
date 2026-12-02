import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

export const MANIFEST_SCHEMA = 'nyaninja/tree-manifest/v1';
const DEFAULT_IGNORES = new Set(['.git','node_modules','.wrangler','.nyaninja','.nyaninja-work','coverage','dist','build','.next','.turbo']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function normalizeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('PATH_INVALID');
  const normalized = value.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) throw new Error('PATH_ABSOLUTE');
  const parts = normalized.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error('PATH_TRAVERSAL');
  return parts.join('/');
}

/** Deterministic SHA-256 inventory. Symlinks are recorded, never followed. */
export async function createTreeManifest(root, { ignore = DEFAULT_IGNORES } = {}) {
  const entries = [], skipped = [];
  async function walk(directory, prefix = '') {
    for (const name of (await readdir(directory)).sort((a,b) => a.localeCompare(b,'en'))) {
      if (ignore.has(name)) continue;
      const absolute = path.join(directory,name);
      const relative = normalizeRelative(prefix ? prefix+'/'+name : name);
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) skipped.push({path:relative,reason:'symlink'});
      else if (stat.isDirectory()) await walk(absolute,relative);
      else if (stat.isFile()) {
        const bytes = await readFile(absolute);
        entries.push({path:relative,kind:'file',size:bytes.byteLength,sha256:sha256(bytes)});
      } else skipped.push({path:relative,reason:'special-file'});
    }
  }
  await walk(path.resolve(root));
  entries.sort((a,b)=>a.path.localeCompare(b.path,'en'));
  skipped.sort((a,b)=>a.path.localeCompare(b.path,'en'));
  return {schema:MANIFEST_SCHEMA,algorithm:'sha256',entries,skipped};
}

export function compareTreeManifests(expected, actual) {
  if (expected?.schema!==MANIFEST_SCHEMA || actual?.schema!==MANIFEST_SCHEMA) throw new Error('MANIFEST_SCHEMA_UNSUPPORTED');
  const before=new Map(expected.entries.map(x=>[x.path,x])), after=new Map(actual.entries.map(x=>[x.path,x]));
  const missing=[...before.keys()].filter(k=>!after.has(k)).sort();
  const unexpected=[...after.keys()].filter(k=>!before.has(k)).sort();
  const changed=[...before.keys()].filter(k=>after.has(k)&&(before.get(k).sha256!==after.get(k).sha256||before.get(k).size!==after.get(k).size))
    .sort().map(k=>({path:k,expected:before.get(k).sha256,actual:after.get(k).sha256}));
  return {ok:!missing.length&&!unexpected.length&&!changed.length,missing,unexpected,changed};
}
