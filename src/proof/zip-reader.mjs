import { inflateRawSync } from 'node:zlib';

export const ZIP_LIMITS = Object.freeze({
  archiveBytes: 32 * 1024 * 1024,
  files: 64,
  fileBytes: 8 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  compressionRatio: 100,
  pathDepth: 8
});

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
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
function fail(code) { throw new Error(code); }
function safeName(raw) {
  let name;
  try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { fail('PROOF_ZIP_FILENAME_ENCODING_INVALID'); }
  if (!name || name.includes('\\') || name.includes('\0') || name.includes(':') || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.endsWith('/')) fail('PROOF_ZIP_PATH_INVALID');
  const parts = name.split('/');
  if (parts.length > ZIP_LIMITS.pathDepth || parts.some(part => !part || part === '.' || part === '..' || /[\x00-\x1f\x7f]/.test(part) || part.endsWith('.') || part.endsWith(' ') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail('PROOF_ZIP_PATH_TRAVERSAL');
  if (parts.some(part => part.normalize('NFC') !== part)) fail('PROOF_ZIP_PATH_NONCANONICAL');
  return name;
}

/**
 * Read a ZIP entirely in memory. No archive bytes are written to disk before
 * every central-directory record, path, bound, local header, payload and CRC
 * has been validated. Symlinks and ZIP64/multi-disk archives are unsupported.
 */
export function readSafeZip(input, limits = ZIP_LIMITS) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length < 22 || bytes.length > limits.archiveBytes) fail('PROOF_ZIP_ARCHIVE_SIZE_INVALID');
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= min; offset--) {
    if (bytes.readUInt32LE(offset) === EOCD) {
      const commentLength = bytes.readUInt16LE(offset + 20);
      if (commentLength === 0 && offset + 22 === bytes.length) { eocd = offset; break; }
    }
  }
  if (eocd < 0) fail('PROOF_ZIP_EOCD_MISSING');
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskCount = bytes.readUInt16LE(eocd + 8);
  const count = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  if (disk || centralDisk || diskCount !== count || count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) fail('PROOF_ZIP_MULTIDISK_OR_ZIP64_UNSUPPORTED');
  if (count < 1 || count > limits.files || centralOffset + centralSize !== eocd) fail('PROOF_ZIP_DIRECTORY_BOUNDS_INVALID');

  const records = [];
  const names = new Set();
  const foldedNames = new Set();
  let cursor = centralOffset;
  let totalSize = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > eocd || bytes.readUInt32LE(cursor) !== CENTRAL) fail('PROOF_ZIP_CENTRAL_ENTRY_INVALID');
    const madeBy = bytes.readUInt16LE(cursor + 4);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const startDisk = bytes.readUInt16LE(cursor + 34);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (extraLength !== 0 || commentLength !== 0) fail('PROOF_ZIP_EXTRA_METADATA_UNSUPPORTED');
    if (end > eocd || startDisk !== 0 || !nameLength || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) fail('PROOF_ZIP_CENTRAL_ENTRY_BOUNDS_INVALID');
    const name = safeName(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const foldedName = name.toLowerCase();
    if (names.has(name) || foldedNames.has(foldedName)) fail('PROOF_ZIP_DUPLICATE_ENTRY');
    names.add(name);
    foldedNames.add(foldedName);
    // Reject encryption, patched data, masked headers and unknown flag bits.
    if ((flags & (1 | 0x20 | 0x40 | 0x2000)) !== 0 || (flags & ~0x080e) !== 0) fail('PROOF_ZIP_FLAGS_UNSUPPORTED');
    if (method !== 0 && method !== 8) fail('PROOF_ZIP_COMPRESSION_UNSUPPORTED');
    if (uncompressedSize > limits.fileBytes || compressedSize > limits.archiveBytes) fail('PROOF_ZIP_FILE_SIZE_LIMIT');
    totalSize += uncompressedSize;
    if (totalSize > limits.totalBytes) fail('PROOF_ZIP_TOTAL_SIZE_LIMIT');
    if (uncompressedSize > 0 && (compressedSize === 0 || uncompressedSize / compressedSize > limits.compressionRatio)) fail('PROOF_ZIP_COMPRESSION_RATIO_LIMIT');
    const host = madeBy >>> 8;
    const mode = externalAttributes >>> 16;
    const fileType = mode & 0xf000;
    if (host === 3 && (fileType === 0xa000 || (fileType !== 0 && fileType !== 0x8000))) fail('PROOF_ZIP_SYMLINK_OR_SPECIAL_FILE');
    records.push({ name, flags, method, crc, compressedSize, uncompressedSize, localOffset, mode });
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) fail('PROOF_ZIP_DIRECTORY_SIZE_MISMATCH');

  const sortedOffsets = [...records].sort((a, b) => a.localOffset - b.localOffset);
  if (sortedOffsets[0].localOffset !== 0) fail('PROOF_ZIP_PREFIX_DATA_UNSUPPORTED');
  const output = new Map();
  for (let index = 0; index < sortedOffsets.length; index++) {
    const record = sortedOffsets[index];
    const offset = record.localOffset;
    if (offset + 30 > centralOffset || bytes.readUInt32LE(offset) !== LOCAL) fail('PROOF_ZIP_LOCAL_HEADER_INVALID');
    const flags = bytes.readUInt16LE(offset + 6);
    const method = bytes.readUInt16LE(offset + 8);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const nameEnd = offset + 30 + nameLength;
    if (extraLength !== 0) fail('PROOF_ZIP_EXTRA_METADATA_UNSUPPORTED');
    const dataStart = nameEnd + extraLength;
    const dataEnd = dataStart + record.compressedSize;
    if (dataStart > centralOffset || dataEnd > centralOffset || flags !== record.flags || method !== record.method) fail('PROOF_ZIP_LOCAL_CENTRAL_MISMATCH');
    const localName = safeName(bytes.subarray(offset + 30, nameEnd));
    if (localName !== record.name) fail('PROOF_ZIP_LOCAL_FILENAME_MISMATCH');
    const localCrc = bytes.readUInt32LE(offset + 14);
    const localCompressed = bytes.readUInt32LE(offset + 18);
    const localUncompressed = bytes.readUInt32LE(offset + 22);
    if (record.flags & 0x08) {
      if ((localCrc && localCrc !== record.crc) || (localCompressed && localCompressed !== record.compressedSize) ||
          (localUncompressed && localUncompressed !== record.uncompressedSize)) fail('PROOF_ZIP_LOCAL_CENTRAL_MISMATCH');
    } else if (localCrc !== record.crc || localCompressed !== record.compressedSize || localUncompressed !== record.uncompressedSize) {
      fail('PROOF_ZIP_LOCAL_CENTRAL_MISMATCH');
    }
    const nextOffset = sortedOffsets[index + 1]?.localOffset ?? centralOffset;
    if (dataEnd > nextOffset) fail('PROOF_ZIP_ENTRY_OVERLAP');
    let recordEnd = dataEnd;
    if (record.flags & 0x08) {
      let descriptor = dataEnd;
      if (descriptor + 4 <= nextOffset && bytes.readUInt32LE(descriptor) === 0x08074b50) descriptor += 4;
      if (descriptor + 12 > nextOffset || bytes.readUInt32LE(descriptor) !== record.crc ||
          bytes.readUInt32LE(descriptor + 4) !== record.compressedSize ||
          bytes.readUInt32LE(descriptor + 8) !== record.uncompressedSize) fail('PROOF_ZIP_DATA_DESCRIPTOR_INVALID');
      recordEnd = descriptor + 12;
    }
    if (recordEnd !== nextOffset) fail('PROOF_ZIP_ENTRY_GAP_OR_OVERLAP');
    const compressed = bytes.subarray(dataStart, dataEnd);
    let content;
    try {
      content = record.method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: limits.fileBytes });
    } catch { fail('PROOF_ZIP_DECOMPRESSION_FAILED'); }
    if (content.length !== record.uncompressedSize || crc32(content) !== record.crc) fail('PROOF_ZIP_CONTENT_INTEGRITY_INVALID');
    output.set(record.name, content);
  }
  return output;
}
