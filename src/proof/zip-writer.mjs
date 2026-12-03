import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function validPath(name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.endsWith('/') ||
      name.includes('\0') || /^[a-zA-Z]:/.test(name) || name.split('/').length > 8 || name.split('/').some(part => !part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)/i.test(part)) || name.normalize('NFC') !== name) {
    throw new Error('PROOF_ZIP_WRITE_PATH_INVALID');
  }
  return Buffer.from(name, 'utf8');
}

/** Minimal deterministic ZIP writer for bounded regular files only. */
export function writeProofZip(entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 64) throw new Error('PROOF_ZIP_WRITE_ENTRY_COUNT_INVALID');
  const names = new Set();
  const foldedNames = new Set();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  let totalSize = 0;
  for (const entry of [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const name = validPath(entry.name);
    const foldedName = entry.name.toLowerCase();
    if (names.has(entry.name) || foldedNames.has(foldedName)) throw new Error('PROOF_ZIP_WRITE_DUPLICATE_PATH');
    names.add(entry.name);
    foldedNames.add(foldedName);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    if (data.length > 8 * 1024 * 1024) throw new Error('PROOF_ZIP_WRITE_FILE_TOO_LARGE');
    totalSize += data.length;
    if (totalSize > 32 * 1024 * 1024) throw new Error('PROOF_ZIP_WRITE_TOTAL_SIZE_LIMIT');
    totalSize += data.length;
    if (totalSize > 32 * 1024 * 1024) throw new Error('PROOF_ZIP_WRITE_TOTAL_SIZE_LIMIT');
    const deflated = deflateRawSync(data, { level: 9 });
    const method = deflated.length > 0 && data.length / deflated.length <= 100 ? 8 : 0;
    const compressed = method === 8 ? deflated : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralBytes = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.size, 8);
  end.writeUInt16LE(names.size, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  const archive = Buffer.concat([...localParts, centralBytes, end]);
  if (archive.length > 32 * 1024 * 1024) throw new Error('PROOF_ZIP_WRITE_ARCHIVE_SIZE_LIMIT');
  return archive;
}
