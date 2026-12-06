import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signMachOAdhoc, signMachOFile, verifyMachOAdhoc } from '../../scripts/lib/macho-adhoc-sign.js';

/**
 * Builds a minimal valid 64-bit little-endian Mach-O executable with __TEXT, __BUN,
 * __LINKEDIT, and optionally an existing LC_CODE_SIGNATURE blob.
 */
function buildSyntheticMachO(opts: {
  textSize?: number;
  bunPayload?: Buffer;
  linkeditDataSize?: number;
  withCodeSig?: boolean;
  existingSigBytes?: Buffer;
  trailingAfterSig?: number;
} = {}): Buffer {
  const textSize = opts.textSize ?? 0x4000;
  const bunPayload = opts.bunPayload ?? Buffer.from('BUN-PAYLOAD-MARKER-1234567890');
  const bunSize = Math.ceil(bunPayload.length / 0x4000) * 0x4000;
  const linkeditDataSize = opts.linkeditDataSize ?? 256;
  const withCodeSig = opts.withCodeSig ?? true;
  const existingSigBytes = withCodeSig ? (opts.existingSigBytes ?? Buffer.alloc(128, 0xaa)) : Buffer.alloc(0);
  const trailingAfterSig = opts.trailingAfterSig ?? 0;

  const textOff = 0;
  const bunOff = textOff + textSize;
  const linkeditOff = bunOff + bunSize;
  const sigOff = linkeditOff + linkeditDataSize;
  const linkeditFilesize = linkeditDataSize + existingSigBytes.length;
  const totalSize = linkeditOff + linkeditFilesize + trailingAfterSig;

  const buf = Buffer.alloc(totalSize);
  // Fill __TEXT body with deterministic non-zero bytes after header region
  for (let i = 0x1000; i < textSize; i++) buf[i] = (i * 31) & 0xff;
  // Write __BUN payload
  bunPayload.copy(buf, bunOff);
  // Fill __LINKEDIT symbol/string table region
  for (let i = 0; i < linkeditDataSize; i++) buf[linkeditOff + i] = (i * 17 + 3) & 0xff;
  if (withCodeSig) existingSigBytes.copy(buf, sigOff);

  const ncmds = withCodeSig ? 4 : 3;
  // 3 * LC_SEGMENT_64 (72 bytes each) + optional LC_CODE_SIGNATURE (16 bytes)
  const sizeofcmds = 3 * 72 + (withCodeSig ? 16 : 0);

  // Mach-O 64-bit header
  buf.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.writeUInt32LE(0, 8);
  buf.writeUInt32LE(2, 12); // MH_EXECUTE
  buf.writeUInt32LE(ncmds, 16);
  buf.writeUInt32LE(sizeofcmds, 20);
  buf.writeUInt32LE(0, 24);
  buf.writeUInt32LE(0, 28);

  const writeSeg = (off: number, name: string, vmaddr: bigint, vmsize: bigint, fileoff: bigint, filesize: bigint) => {
    buf.writeUInt32LE(0x19, off); // LC_SEGMENT_64
    buf.writeUInt32LE(72, off + 4);
    buf.write(name, off + 8, 16, 'utf8');
    buf.writeBigUInt64LE(vmaddr, off + 24);
    buf.writeBigUInt64LE(vmsize, off + 32);
    buf.writeBigUInt64LE(fileoff, off + 40);
    buf.writeBigUInt64LE(filesize, off + 48);
    buf.writeUInt32LE(0, off + 64); // nsects
  };

  let off = 32;
  writeSeg(off, '__TEXT', 0x100000000n, BigInt(textSize), 0n, BigInt(textSize));
  off += 72;
  writeSeg(off, '__BUN', 0x100000000n + BigInt(textSize), BigInt(bunSize), BigInt(bunOff), BigInt(bunSize));
  off += 72;
  const linkeditVmsize = BigInt(Math.ceil(linkeditFilesize / 0x4000) * 0x4000);
  writeSeg(off, '__LINKEDIT', 0x100000000n + BigInt(textSize + bunSize), linkeditVmsize, BigInt(linkeditOff), BigInt(linkeditFilesize));
  off += 72;

  if (withCodeSig) {
    buf.writeUInt32LE(0x1d, off); // LC_CODE_SIGNATURE
    buf.writeUInt32LE(16, off + 4);
    buf.writeUInt32LE(sigOff, off + 8);
    buf.writeUInt32LE(existingSigBytes.length, off + 12);
  }

  return buf;
}

describe('macho-adhoc-sign', () => {
  it('signs a 64-bit Mach-O binary, verifies every page, and preserves __BUN payload', () => {
    const bunPayload = Buffer.from('TERMBOT-EMBEDDED-BUN-BUNDLE-CONTENT-9876543210');
    const raw = buildSyntheticMachO({ bunPayload });

    // Before signing, the placeholder signature is invalid
    const before = verifyMachOAdhoc(raw);
    expect(before.ok).toBe(false);

    const signed = signMachOAdhoc(raw, 'dev.maastor.termbot');
    const after = verifyMachOAdhoc(signed);
    expect(after).toEqual({
      ok: true,
      ident: 'dev.maastor.termbot',
      adhoc: true,
      pages: Math.ceil((0x4000 + 0x4000 + 256) / 4096),
      mismatches: 0,
    });

    // __BUN payload bytes are untouched (starts at textSize = 0x4000)
    expect(signed.subarray(0x4000, 0x4000 + bunPayload.length).equals(bunPayload)).toBe(true);

    // __LINKEDIT vmsize is 16 KiB aligned and >= filesize
    const linkeditCmdOff = 32 + 72 * 2;
    const vmsize = signed.readBigUInt64LE(linkeditCmdOff + 32);
    const filesize = signed.readBigUInt64LE(linkeditCmdOff + 48);
    expect(vmsize % 0x4000n).toBe(0n);
    expect(vmsize >= filesize).toBe(true);
  });

  it('inserts LC_CODE_SIGNATURE cleanly when signing an unsigned Mach-O', () => {
    const raw = buildSyntheticMachO({ withCodeSig: false });
    expect(verifyMachOAdhoc(raw).ok).toBe(false);

    const signed = signMachOAdhoc(raw, 'dev.maastor.maestro');
    const res = verifyMachOAdhoc(signed);
    expect(res.ok).toBe(true);
    expect(res.ident).toBe('dev.maastor.maestro');
    expect(res.adhoc).toBe(true);
    expect(res.mismatches).toBe(0);
    expect(signed.readUInt32LE(16)).toBe(4); // ncmds incremented from 3 to 4
  });

  it('detects single-byte tampering across pages and non-adhoc flags', () => {
    const raw = buildSyntheticMachO();
    const signed = signMachOAdhoc(raw, 'dev.maastor.termbot');
    expect(verifyMachOAdhoc(signed).ok).toBe(true);

    // Flip a byte in page 1 (__TEXT) and page 4 (__BUN)
    const tampered = Buffer.from(signed);
    tampered[0x1234] ^= 0xff;
    tampered[0x4010] ^= 0x01;
    const res = verifyMachOAdhoc(tampered);
    expect(res.ok).toBe(false);
    expect(res.mismatches).toBe(2);
    expect(res.error).toContain('2/');

    // Clear CS_ADHOC bit in CodeDirectory flags
    const csOff = signed.readUInt32LE(32 + 72 * 3 + 8);
    const cdOff = csOff + signed.readUInt32BE(csOff + 16);
    const nonAdhoc = Buffer.from(signed);
    nonAdhoc.writeUInt32BE(0x10000, cdOff + 12); // CS_RUNTIME without CS_ADHOC
    const nonAdhocRes = verifyMachOAdhoc(nonAdhoc);
    expect(nonAdhocRes.ok).toBe(false);
    expect(nonAdhocRes.adhoc).toBe(false);
    expect(nonAdhocRes.mismatches).toBe(0);
    expect(nonAdhocRes.error).toContain('not ad-hoc');
  });

  it('re-signing an already signed binary is idempotent and changes identifier cleanly', () => {
    const raw = buildSyntheticMachO();
    const first = signMachOAdhoc(raw, 'old.ident');
    const second = signMachOAdhoc(first, 'dev.maastor.termbot');
    const third = signMachOAdhoc(second, 'dev.maastor.termbot');
    expect(verifyMachOAdhoc(second).ok).toBe(true);
    expect(verifyMachOAdhoc(second).ident).toBe('dev.maastor.termbot');
    expect(third.equals(second)).toBe(true);
  });

  it('refuses non-Mach-O buffers, empty identifiers, and trailing data after LC_CODE_SIGNATURE', () => {
    expect(() => signMachOAdhoc(Buffer.from('not a mach-o'), 'dev.maastor.termbot')).toThrow(/Mach-O/);
    expect(verifyMachOAdhoc(Buffer.from('not a mach-o')).ok).toBe(false);
    expect(() => signMachOAdhoc(buildSyntheticMachO(), '')).toThrow(/identifier/);
    expect(() => signMachOAdhoc(buildSyntheticMachO({ trailingAfterSig: 64 }), 'dev.maastor.termbot')).toThrow(/trailing bytes/);
  });

  it('rejects a CodeDirectory with cdLen < 44 cleanly without reading out of bounds', () => {
    const raw = buildSyntheticMachO();
    const signed = signMachOAdhoc(raw, 'dev.maastor.termbot');
    const csOff = signed.readUInt32LE(32 + 72 * 3 + 8);
    const cdOff = csOff + signed.readUInt32BE(csOff + 16);
    const malformed = Buffer.from(signed);
    malformed.writeUInt32BE(20, cdOff + 4); // cdLen = 20 (< 44)
    const res = verifyMachOAdhoc(malformed);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/CodeDirectory length/i);
  });

  it('signMachOFile signs on disk, preserves executable mode, and verifies', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'macho-sign-test-'));
    try {
      const file = path.join(dir, 'termbot');
      fs.writeFileSync(file, buildSyntheticMachO(), { mode: 0o755 });
      const res = signMachOFile(file, 'dev.maastor.termbot');
      expect(res.ok).toBe(true);
      expect(verifyMachOAdhoc(fs.readFileSync(file)).ok).toBe(true);
      expect(fs.statSync(file).mode & 0o111).not.toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
