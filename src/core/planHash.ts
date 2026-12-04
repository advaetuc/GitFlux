const FNV1A_32_OFFSET = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;

function hashByte(hash: number, byte: number): number {
  return Math.imul((hash ^ byte) >>> 0, FNV1A_32_PRIME) >>> 0;
}

/**
 * Pure FNV-1a 32-bit hash over UTF-8 bytes of `input`, returned as 8 lowercase hex digits.
 */
export function fnv1a32(input: string): string {
  let hash = FNV1A_32_OFFSET;

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      hash = hashByte(hash, code);
    } else if (code < 0x800) {
      hash = hashByte(hash, 0xc0 | (code >> 6));
      hash = hashByte(hash, 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        hash = hashByte(hash, 0xf0 | (cp >> 18));
        hash = hashByte(hash, 0x80 | ((cp >> 12) & 0x3f));
        hash = hashByte(hash, 0x80 | ((cp >> 6) & 0x3f));
        hash = hashByte(hash, 0x80 | (cp & 0x3f));
        i++;
      } else {
        hash = hashByte(hash, 0xe0 | (code >> 12));
        hash = hashByte(hash, 0x80 | ((code >> 6) & 0x3f));
        hash = hashByte(hash, 0x80 | (code & 0x3f));
      }
    } else {
      hash = hashByte(hash, 0xe0 | (code >> 12));
      hash = hashByte(hash, 0x80 | ((code >> 6) & 0x3f));
      hash = hashByte(hash, 0x80 | (code & 0x3f));
    }
  }

  return hash.toString(16).padStart(8, "0");
}
