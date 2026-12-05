// Streaming UTF-8 decoder. Invalid input becomes U+FFFD following the
// WHATWG "maximal subpart" rule: each maximal prefix of a valid sequence that
// cannot be completed produces exactly one replacement character, and the byte
// that broke the sequence is examined again as the start of a new one.

export const REPLACEMENT = 0xfffd;

export class Utf8Decoder {
  private need = 0; // continuation bytes still expected
  private cp = 0; // code point under construction
  private lower = 0x80; // allowed range for the next continuation byte
  private upper = 0xbf;

  /** Decodes `bytes` into `out` starting at index 0; returns the count written. */
  decode(bytes: Uint8Array, out: Uint32Array): number {
    let n = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (this.need === 0) {
        if (b < 0x80) {
          out[n++] = b;
        } else if (b >= 0xc2 && b <= 0xdf) {
          this.need = 1;
          this.cp = b & 0x1f;
        } else if (b >= 0xe0 && b <= 0xef) {
          if (b === 0xe0) this.lower = 0xa0; // no overlong 3-byte forms
          if (b === 0xed) this.upper = 0x9f; // no UTF-16 surrogates
          this.need = 2;
          this.cp = b & 0x0f;
        } else if (b >= 0xf0 && b <= 0xf4) {
          if (b === 0xf0) this.lower = 0x90; // no overlong 4-byte forms
          if (b === 0xf4) this.upper = 0x8f; // nothing above U+10FFFF
          this.need = 3;
          this.cp = b & 0x07;
        } else {
          out[n++] = REPLACEMENT;
        }
        continue;
      }
      if (b < this.lower || b > this.upper) {
        // Broken sequence: emit one replacement, then reprocess this byte.
        this.reset();
        out[n++] = REPLACEMENT;
        i--;
        continue;
      }
      this.lower = 0x80;
      this.upper = 0xbf;
      this.cp = (this.cp << 6) | (b & 0x3f);
      if (--this.need === 0) out[n++] = this.cp;
    }
    return n;
  }

  /** True while a multi-byte sequence is incomplete. */
  get pending(): boolean {
    return this.need !== 0;
  }

  /** Ends the stream: an incomplete sequence becomes one replacement. */
  flush(out: Uint32Array): number {
    if (this.need === 0) return 0;
    this.reset();
    out[0] = REPLACEMENT;
    return 1;
  }

  private reset(): void {
    this.need = 0;
    this.cp = 0;
    this.lower = 0x80;
    this.upper = 0xbf;
  }
}
