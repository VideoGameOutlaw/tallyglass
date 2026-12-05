// 94-character sets that can be designated into G0..G3 (SCS: ESC ( F, ESC ) F, ESC * F, ESC + F).

export const Charset = { ASCII: 0, DEC_SPECIAL: 1, UK: 2 } as const;
export type Charset = (typeof Charset)[keyof typeof Charset];

/** DEC Special Graphics: line drawing and symbols for 0x5f..0x7e. */
const DEC_SPECIAL = ' ◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·';

export function charsetFromFinal(final: number): Charset | -1 {
  switch (String.fromCharCode(final)) {
    case 'B': return Charset.ASCII;
    case '0': return Charset.DEC_SPECIAL;
    case 'A': return Charset.UK;
    default: return -1;
  }
}

/** Maps an ASCII code point through a character set. */
export function mapCharset(set: Charset, cp: number): number {
  if (set === Charset.DEC_SPECIAL && cp >= 0x5f && cp <= 0x7e) return DEC_SPECIAL.codePointAt(cp - 0x5f)!;
  if (set === Charset.UK && cp === 0x23) return 0xa3;
  return cp;
}
