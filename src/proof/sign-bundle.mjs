import { sign, createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { readSafeZip } from './zip-reader.mjs';
import { writeProofZip } from './zip-writer.mjs';
import { PROOF_BUNDLE_SCHEMA } from './inspect-bundle.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

/** Attach an Ed25519 signature using a private key held outside the bundle. */
export function signProofBundleArchive(archive, { keyId, privateKey } = {}) {
  if (typeof keyId !== 'string' || !keyId.trim() || !privateKey) throw new Error('PROOF_SIGNING_KEY_REQUIRED');
  const files = readSafeZip(archive);
  const manifestBytes = files.get('bundle.manifest.json');
  if (!manifestBytes) throw new Error('PROOF_BUNDLE_MANIFEST_MISSING');
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new Error('PROOF_BUNDLE_MANIFEST_JSON_INVALID'); }
  if (manifest.schema !== PROOF_BUNDLE_SCHEMA || !Array.isArray(manifest.entries) || !/^[a-f0-9]{64}$/.test(manifest.rootSha256 ?? '')) throw new Error('PROOF_BUNDLE_MANIFEST_INVALID');
  const { rootSha256: unsignedRootSha256, ...unsignedManifestBody } = manifest;
  if (sha256(canonicalJson(unsignedManifestBody)) !== unsignedRootSha256) throw new Error('PROOF_BUNDLE_ROOT_DIGEST_INVALID');
  const listed = new Set();
  for (const entry of manifest.entries) {
    if (!entry || typeof entry.path !== 'string' || listed.has(entry.path) || !Number.isSafeInteger(entry.size) || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) throw new Error('PROOF_BUNDLE_ENTRY_INVALID');
    listed.add(entry.path);
    const content = files.get(entry.path);
    if (!content || content.length !== entry.size || sha256(content) !== entry.sha256) throw new Error('PROOF_BUNDLE_PAYLOAD_DIGEST_INVALID');
  }
  const payloadNames = [...files.keys()].filter(name => name !== 'bundle.manifest.json' && name !== 'bundle.signature').sort();
  if (canonicalJson(payloadNames) !== canonicalJson([...listed].sort())) throw new Error('PROOF_BUNDLE_PAYLOAD_SET_INVALID');
  const { rootSha256: ignoredRoot, ...manifestBody } = manifest;
  const signedManifestBody = { ...manifestBody, signature: { algorithm: 'Ed25519', keyId } };
  const rootSha256 = sha256(canonicalJson(signedManifestBody));
  const signature = sign(null, Buffer.from(rootSha256, 'hex'), privateKey).toString('base64') + '\n';
  const signedManifest = { ...signedManifestBody, rootSha256 };
  const entries = [
    { name: 'bundle.manifest.json', data: JSON.stringify(signedManifest, null, 2) + '\n' },
    { name: 'bundle.signature', data: signature },
    ...[...files].filter(([name]) => name !== 'bundle.manifest.json' && name !== 'bundle.signature').map(([name, data]) => ({ name, data }))
  ];
  return { archive: writeProofZip(entries), rootSha256, keyId };
}
