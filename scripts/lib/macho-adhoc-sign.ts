/**
 * Linux-side Mach-O 64-bit little-endian ad-hoc CodeDirectory signer and verifier.
 *
 * `bun build --compile --target=bun-darwin-x64` on Linux leaves Bun's original notarized
 * signature attached after mutating load commands and inserting `__BUN`, leaving dozens of
 * SHA-256 page mismatches that macOS Gatekeeper / AMFI rejects as "file is damaged".
 *
 * This module builds a clean Apple CS_SuperBlob containing a v0x20400 ad-hoc linker-signed
 * CS_CodeDirectory (CS_ADHOC | CS_LINKER_SIGNED, SHA-256, 4096-byte pages, execSeg fields)
 * covering [0, codeLimit), updates LC_CODE_SIGNATURE and __LINKEDIT before hashing page 0,
 * and verifies every page hash back.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const MH_MAGIC_64 = 0xfeedfacf;
const MH_HEADER_SIZE = 32;
const MH_EXECUTE = 2;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;
const LC_CODE_SIGNATURE_SIZE = 16;

const CS_MAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const CS_MAGIC_CODEDIRECTORY = 0xfade0c02;
const CSSLOT_CODEDIRECTORY = 0;

const CS_CD_VERSION = 0x00020400;
const CS_CD_HEADER_SIZE = 88;
const CS_ADHOC = 0x00000002;
const CS_LINKER_SIGNED = 0x00020000;
const CS_FLAGS_ADHOC_LINKER = CS_ADHOC | CS_LINKER_SIGNED; // 0x20002
const CS_HASHTYPE_SHA256 = 2;
const CS_HASH_SIZE_SHA256 = 32;
const CS_PAGE_SIZE_LOG2 = 12; // 4096 bytes
const CS_PAGE_SIZE = 1 << CS_PAGE_SIZE_LOG2;
const CS_EXECSEG_MAIN_BINARY = 0x1n;

const SUPERBLOB_HEADER_SIZE = 12 + 8; // magic + length + count + 1 index entry
const LINKEDIT_VM_ALIGN = 0x4000n; // 16 KiB (valid on both arm64 16K and x64 4K)

export interface MachOVerifyResult {
  ok: boolean;
  ident: string;
  adhoc: boolean;
  pages: number;
  mismatches: number;
  error?: string;
}

interface Segment64 {
  cmdOffset: number;
  name: string;
  vmaddr: bigint;
  vmsize: bigint;
  fileoff: bigint;
  filesize: bigint;
  nsects: number;
}

interface CodeSigCmd {
  cmdOffset: number;
  dataoff: number;
  datasize: number;
}

interface ParsedMachO {
  filetype: number;
  ncmds: number;
  sizeofcmds: number;
  text: Segment64 | null;
  linkedit: Segment64 | null;
  codeSig: CodeSigCmd | null;
  minSectionOffset: number;
}

function alignUp(n: number, align: number): number {
  const rem = n % align;
  return rem === 0 ? n : n + (align - rem);
}

function alignUpBigInt(n: bigint, align: bigint): bigint {
  const rem = n % align;
  return rem === 0n ? n : n + (align - rem);
}

function parseMachO64(buf: Buffer): ParsedMachO {
  if (buf.length < MH_HEADER_SIZE) {
    throw new Error(`Buffer too small for Mach-O 64-bit header (${buf.length} bytes).`);
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== MH_MAGIC_64) {
    throw new Error(`Not a 64-bit little-endian Mach-O binary (magic 0x${magic.toString(16)}).`);
  }
  const filetype = buf.readUInt32LE(12);
  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);
  if (MH_HEADER_SIZE + sizeofcmds > buf.length) {
    throw new Error(`Mach-O load commands extend past EOF (${MH_HEADER_SIZE + sizeofcmds} > ${buf.length}).`);
  }

  let off = MH_HEADER_SIZE;
  let text: Segment64 | null = null;
  let linkedit: Segment64 | null = null;
  let codeSig: CodeSigCmd | null = null;
  let minSectionOffset = buf.length;

  for (let i = 0; i < ncmds; i++) {
    if (off + 8 > MH_HEADER_SIZE + sizeofcmds) {
      throw new Error(`Truncated load command #${i} at offset ${off}.`);
    }
    const cmd = buf.readUInt32LE(off);
    const cmdsize = buf.readUInt32LE(off + 4);
    if (cmdsize < 8 || off + cmdsize > MH_HEADER_SIZE + sizeofcmds) {
      throw new Error(`Invalid load command #${i} size ${cmdsize} at offset ${off}.`);
    }

    if (cmd === LC_SEGMENT_64) {
      if (cmdsize < 72) throw new Error(`LC_SEGMENT_64 too small (${cmdsize}).`);
      const name = buf.subarray(off + 8, off + 24).toString('utf8').replace(/\0.*$/, '');
      const seg: Segment64 = {
        cmdOffset: off,
        name,
        vmaddr: buf.readBigUInt64LE(off + 24),
        vmsize: buf.readBigUInt64LE(off + 32),
        fileoff: buf.readBigUInt64LE(off + 40),
        filesize: buf.readBigUInt64LE(off + 48),
        nsects: buf.readUInt32LE(off + 64),
      };
      if (name === '__TEXT') text = seg;
      if (name === '__LINKEDIT') linkedit = seg;

      // Track earliest non-zero section file offset (needed if inserting LC_CODE_SIGNATURE).
      let sectOff = off + 72;
      for (let s = 0; s < seg.nsects && sectOff + 80 <= off + cmdsize; s++) {
        const sFileOff = buf.readUInt32LE(sectOff + 48);
        if (sFileOff > 0 && sFileOff < minSectionOffset) minSectionOffset = sFileOff;
        sectOff += 80;
      }
    } else if (cmd === LC_CODE_SIGNATURE) {
      if (cmdsize < LC_CODE_SIGNATURE_SIZE) {
        throw new Error(`LC_CODE_SIGNATURE too small (${cmdsize}).`);
      }
      codeSig = {
        cmdOffset: off,
        dataoff: buf.readUInt32LE(off + 8),
        datasize: buf.readUInt32LE(off + 12),
      };
    }

    off += cmdsize;
  }

  return { filetype, ncmds, sizeofcmds, text, linkedit, codeSig, minSectionOffset };
}

/**
 * Replaces (or appends) the Mach-O embedded code signature with a valid ad-hoc linker-signed
 * SHA-256 CodeDirectory over [0, codeLimit), updating LC_CODE_SIGNATURE and __LINKEDIT cleanly.
 */
export function signMachOAdhoc(buf: Buffer, identifier: string): Buffer {
  if (!identifier || identifier.includes('\0')) {
    throw new Error('Code signature identifier must be a non-empty string without NUL bytes.');
  }
  const parsed = parseMachO64(buf);
  const { linkedit, text, codeSig } = parsed;
  if (!linkedit) {
    throw new Error('Mach-O binary has no __LINKEDIT segment.');
  }

  let sigOff: number;
  let insertCodeSigAt: number | null = null;

  if (codeSig) {
    const oldEnd = codeSig.dataoff + codeSig.datasize;
    if (oldEnd > buf.length) {
      throw new Error(`Existing LC_CODE_SIGNATURE extends past EOF (${oldEnd} > ${buf.length}).`);
    }
    if (oldEnd !== buf.length) {
      throw new Error(`Refusing to sign Mach-O with ${buf.length - oldEnd} trailing bytes after LC_CODE_SIGNATURE.`);
    }
    if (BigInt(codeSig.dataoff) < linkedit.fileoff) {
      throw new Error(`LC_CODE_SIGNATURE dataoff (${codeSig.dataoff}) precedes __LINKEDIT (${linkedit.fileoff}).`);
    }
    sigOff = alignUp(codeSig.dataoff, 16);
  } else {
    const linkeditEnd = Number(linkedit.fileoff + linkedit.filesize);
    if (linkeditEnd !== buf.length) {
      throw new Error(`__LINKEDIT does not end at EOF (${linkeditEnd} != ${buf.length}).`);
    }
    const headerEnd = MH_HEADER_SIZE + parsed.sizeofcmds;
    if (headerEnd + LC_CODE_SIGNATURE_SIZE > parsed.minSectionOffset) {
      throw new Error('Not enough header padding to insert LC_CODE_SIGNATURE.');
    }
    insertCodeSigAt = headerEnd;
    sigOff = alignUp(buf.length, 16);
  }

  const identBytes = Buffer.from(identifier, 'utf8');
  const identOffset = CS_CD_HEADER_SIZE;
  const hashOffset = identOffset + identBytes.length + 1; // NUL-terminated identifier
  const nCodeSlots = Math.ceil(sigOff / CS_PAGE_SIZE);
  const cdLength = hashOffset + nCodeSlots * CS_HASH_SIZE_SHA256;
  const superBlobLength = SUPERBLOB_HEADER_SIZE + cdLength;

  const outSize = sigOff + superBlobLength;
  const out = Buffer.alloc(outSize);

  // Copy everything strictly before the code signature (preserves __TEXT, __DATA, __BUN, and __LINKEDIT tables).
  const copyLen = codeSig ? codeSig.dataoff : buf.length;
  buf.copy(out, 0, 0, copyLen);

  // Patch Mach-O header and load commands BEFORE hashing so page 0 hashes the final header bytes.
  if (insertCodeSigAt !== null) {
    out.writeUInt32LE(parsed.ncmds + 1, 16);
    out.writeUInt32LE(parsed.sizeofcmds + LC_CODE_SIGNATURE_SIZE, 20);
    out.writeUInt32LE(LC_CODE_SIGNATURE, insertCodeSigAt);
    out.writeUInt32LE(LC_CODE_SIGNATURE_SIZE, insertCodeSigAt + 4);
    out.writeUInt32LE(sigOff, insertCodeSigAt + 8);
    out.writeUInt32LE(superBlobLength, insertCodeSigAt + 12);
  } else if (codeSig) {
    out.writeUInt32LE(sigOff, codeSig.cmdOffset + 8);
    out.writeUInt32LE(superBlobLength, codeSig.cmdOffset + 12);
  }

  const newLinkeditFileSize = BigInt(outSize) - linkedit.fileoff;
  const newLinkeditVmSize = alignUpBigInt(newLinkeditFileSize, LINKEDIT_VM_ALIGN);
  out.writeBigUInt64LE(newLinkeditVmSize, linkedit.cmdOffset + 32);
  out.writeBigUInt64LE(newLinkeditFileSize, linkedit.cmdOffset + 48);

  // Build CS_SuperBlob header (big-endian).
  out.writeUInt32BE(CS_MAGIC_EMBEDDED_SIGNATURE, sigOff);
  out.writeUInt32BE(superBlobLength, sigOff + 4);
  out.writeUInt32BE(1, sigOff + 8); // count = 1
  out.writeUInt32BE(CSSLOT_CODEDIRECTORY, sigOff + 12);
  out.writeUInt32BE(SUPERBLOB_HEADER_SIZE, sigOff + 16);

  // Build CS_CodeDirectory header (v0x20400, big-endian).
  const cdOff = sigOff + SUPERBLOB_HEADER_SIZE;
  out.writeUInt32BE(CS_MAGIC_CODEDIRECTORY, cdOff);
  out.writeUInt32BE(cdLength, cdOff + 4);
  out.writeUInt32BE(CS_CD_VERSION, cdOff + 8);
  out.writeUInt32BE(CS_FLAGS_ADHOC_LINKER, cdOff + 12);
  out.writeUInt32BE(hashOffset, cdOff + 16);
  out.writeUInt32BE(identOffset, cdOff + 20);
  out.writeUInt32BE(0, cdOff + 24); // nSpecialSlots
  out.writeUInt32BE(nCodeSlots, cdOff + 28);
  if (sigOff <= 0xffffffff) {
    out.writeUInt32BE(sigOff, cdOff + 32); // codeLimit
    out.writeBigUInt64BE(0n, cdOff + 56); // codeLimit64
  } else {
    out.writeUInt32BE(0, cdOff + 32);
    out.writeBigUInt64BE(BigInt(sigOff), cdOff + 56);
  }
  out[cdOff + 36] = CS_HASH_SIZE_SHA256;
  out[cdOff + 37] = CS_HASHTYPE_SHA256;
  out[cdOff + 38] = 0; // platform
  out[cdOff + 39] = CS_PAGE_SIZE_LOG2;
  out.writeUInt32BE(0, cdOff + 40); // spare2
  out.writeUInt32BE(0, cdOff + 44); // scatterOffset
  out.writeUInt32BE(0, cdOff + 48); // teamOffset
  out.writeUInt32BE(0, cdOff + 52); // spare3

  const execSegBase = text ? text.fileoff : 0n;
  const execSegLimit = text ? text.filesize : 0n;
  const execSegFlags = parsed.filetype === MH_EXECUTE ? CS_EXECSEG_MAIN_BINARY : 0n;
  out.writeBigUInt64BE(execSegBase, cdOff + 64);
  out.writeBigUInt64BE(execSegLimit, cdOff + 72);
  out.writeBigUInt64BE(execSegFlags, cdOff + 80);

  // Write NUL-terminated identifier.
  identBytes.copy(out, cdOff + identOffset);
  out[cdOff + identOffset + identBytes.length] = 0;

  // Compute SHA-256 hash for every 4096-byte page in [0, sigOff).
  let dst = cdOff + hashOffset;
  for (let i = 0; i < nCodeSlots; i++) {
    const start = i * CS_PAGE_SIZE;
    const end = Math.min(start + CS_PAGE_SIZE, sigOff);
    const digest = createHash('sha256').update(out.subarray(start, end)).digest();
    digest.copy(out, dst);
    dst += CS_HASH_SIZE_SHA256;
  }

  return out;
}

/**
 * Verifies a 64-bit Mach-O binary's embedded CodeDirectory signature across every code page.
 * Returns `{ ok, ident, adhoc, pages, mismatches, error? }`.
 */
export function verifyMachOAdhoc(buf: Buffer): MachOVerifyResult {
  const fail = (error: string, partial: Partial<MachOVerifyResult> = {}): MachOVerifyResult => ({
    ok: false,
    ident: partial.ident ?? '',
    adhoc: partial.adhoc ?? false,
    pages: partial.pages ?? 0,
    mismatches: partial.mismatches ?? 0,
    error,
  });

  let parsed: ParsedMachO;
  try {
    parsed = parseMachO64(buf);
  } catch (e) {
    return fail((e as Error).message);
  }

  const { linkedit, codeSig } = parsed;
  if (!linkedit) return fail('Missing __LINKEDIT segment.');
  if (!codeSig) return fail('Missing LC_CODE_SIGNATURE load command.');

  const { dataoff: csOff, datasize: csSize } = codeSig;
  if (csSize < 12 || csOff + csSize > buf.length) {
    return fail(`LC_CODE_SIGNATURE out of bounds (off=${csOff}, size=${csSize}, file=${buf.length}).`);
  }

  const sbMagic = buf.readUInt32BE(csOff);
  if (sbMagic !== CS_MAGIC_EMBEDDED_SIGNATURE) {
    return fail(`Invalid SuperBlob magic 0x${sbMagic.toString(16)}.`);
  }
  const sbLen = buf.readUInt32BE(csOff + 4);
  const sbCount = buf.readUInt32BE(csOff + 8);
  if (sbLen > csSize || 12 + sbCount * 8 > sbLen) {
    return fail(`Invalid SuperBlob length/count (len=${sbLen}, count=${sbCount}, datasize=${csSize}).`);
  }

  let cdRelOff: number | null = null;
  for (let i = 0; i < sbCount; i++) {
    const slotType = buf.readUInt32BE(csOff + 12 + i * 8);
    const slotOff = buf.readUInt32BE(csOff + 16 + i * 8);
    if (slotType === CSSLOT_CODEDIRECTORY) {
      cdRelOff = slotOff;
      break;
    }
  }
  if (cdRelOff === null) return fail('SuperBlob has no CodeDirectory slot (type 0).');

  const cdOff = csOff + cdRelOff;
  if (cdOff + 44 > csOff + sbLen) return fail('CodeDirectory header truncated.');
  const cdMagic = buf.readUInt32BE(cdOff);
  if (cdMagic !== CS_MAGIC_CODEDIRECTORY) {
    return fail(`Invalid CodeDirectory magic 0x${cdMagic.toString(16)}.`);
  }
  const cdLen = buf.readUInt32BE(cdOff + 4);
  if (cdLen < 44 || cdOff + cdLen > csOff + sbLen) {
    return fail(`Invalid CodeDirectory length (${cdLen}).`);
  }

  const version = buf.readUInt32BE(cdOff + 8);
  const flags = buf.readUInt32BE(cdOff + 12);
  const hashOffset = buf.readUInt32BE(cdOff + 16);
  const identOffset = buf.readUInt32BE(cdOff + 20);
  const nCodeSlots = buf.readUInt32BE(cdOff + 28);
  const codeLimit32 = buf.readUInt32BE(cdOff + 32);
  const hashSize = buf[cdOff + 36];
  const hashType = buf[cdOff + 37];
  const pageSizeLog2 = buf[cdOff + 39];

  const adhoc = (flags & CS_ADHOC) !== 0;

  if (identOffset < 44 || identOffset >= cdLen) {
    return fail(`CodeDirectory identOffset (${identOffset}) out of bounds.`, { adhoc });
  }
  const identStart = cdOff + identOffset;
  const identEnd = buf.indexOf(0, identStart);
  if (identEnd < 0 || identEnd >= cdOff + cdLen) {
    return fail('Unterminated CodeDirectory identifier.', { adhoc });
  }
  const ident = buf.subarray(identStart, identEnd).toString('utf8');

  let codeLimit = codeLimit32;
  if (codeLimit === 0 && version >= 0x20300 && cdLen >= 64) {
    codeLimit = Number(buf.readBigUInt64BE(cdOff + 56));
  }

  if (hashType !== CS_HASHTYPE_SHA256 || hashSize !== CS_HASH_SIZE_SHA256) {
    return fail(`Unsupported hashType=${hashType} hashSize=${hashSize} (expected SHA-256).`, { ident, adhoc });
  }
  if (pageSizeLog2 === 0 || pageSizeLog2 > 20) {
    return fail(`Unsupported pageSizeLog2=${pageSizeLog2}.`, { ident, adhoc });
  }
  const pageSize = 1 << pageSizeLog2;
  const expectedPages = Math.ceil(codeLimit / pageSize);
  if (nCodeSlots !== expectedPages) {
    return fail(`CodeDirectory nCodeSlots=${nCodeSlots} does not match expected ${expectedPages}.`, { ident, adhoc, pages: nCodeSlots });
  }
  if (hashOffset + nCodeSlots * hashSize > cdLen) {
    return fail('CodeDirectory hash array extends past CodeDirectory.', { ident, adhoc, pages: nCodeSlots });
  }
  if (codeLimit > buf.length) {
    return fail(`codeLimit (${codeLimit}) exceeds file length (${buf.length}).`, { ident, adhoc, pages: nCodeSlots });
  }

  let mismatches = 0;
  for (let i = 0; i < nCodeSlots; i++) {
    const start = i * pageSize;
    const end = Math.min(start + pageSize, codeLimit);
    const actual = createHash('sha256').update(buf.subarray(start, end)).digest();
    const expected = buf.subarray(cdOff + hashOffset + i * hashSize, cdOff + hashOffset + (i + 1) * hashSize);
    if (!actual.equals(expected)) mismatches++;
  }

  const errors: string[] = [];
  if (!adhoc) errors.push(`signature is not ad-hoc (flags=0x${flags.toString(16)})`);
  if (codeLimit !== csOff) errors.push(`codeLimit (${codeLimit}) != LC_CODE_SIGNATURE dataoff (${csOff})`);
  if (csOff + csSize !== buf.length) errors.push(`LC_CODE_SIGNATURE does not end at EOF (${csOff + csSize} != ${buf.length})`);
  if (BigInt(csOff + csSize) !== linkedit.fileoff + linkedit.filesize) {
    errors.push(`__LINKEDIT end (${linkedit.fileoff + linkedit.filesize}) != signature end (${csOff + csSize})`);
  }
  if (linkedit.vmsize < linkedit.filesize) {
    errors.push(`__LINKEDIT vmsize (${linkedit.vmsize}) < filesize (${linkedit.filesize})`);
  }
  if (mismatches > 0) errors.push(`${mismatches}/${nCodeSlots} page SHA-256 mismatch(es)`);

  if (errors.length > 0) {
    return { ok: false, ident, adhoc, pages: nCodeSlots, mismatches, error: errors.join('; ') };
  }
  return { ok: true, ident, adhoc, pages: nCodeSlots, mismatches: 0 };
}

/** Signs a Mach-O file on disk in place and verifies the written bytes. */
export function signMachOFile(filePath: string, identifier: string): MachOVerifyResult {
  const mode = fs.statSync(filePath).mode & 0o777;
  const raw = fs.readFileSync(filePath);
  const signed = signMachOAdhoc(raw, identifier);
  const res = verifyMachOAdhoc(signed);
  if (!res.ok) {
    throw new Error(`Ad-hoc signing verification failed for ${filePath}: ${res.error ?? 'unknown error'}`);
  }
  const tmp = `${filePath}.signing-${process.pid}`;
  fs.writeFileSync(tmp, signed, { mode: mode || 0o755 });
  fs.renameSync(tmp, filePath);
  return res;
}
