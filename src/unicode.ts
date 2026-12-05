// Character width (wcwidth-style) and the small set of grapheme-cluster rules
// a terminal needs to decide whether a code point starts a new cell.
import { WIDE, ZERO_WIDTH } from './unicode-tables.ts';

function inTable(table: Uint32Array, cp: number): boolean {
  let lo = 0;
  let hi = (table.length >> 1) - 1;
  if (cp < table[0]! || cp > table[table.length - 1]!) return false;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp > table[mid * 2 + 1]!) lo = mid + 1;
    else if (cp < table[mid * 2]!) hi = mid - 1;
    else return true;
  }
  return false;
}

/** Columns a code point occupies: 0 (combining / format), 1, or 2 (East Asian wide or emoji presentation). */
export function charWidth(cp: number): 0 | 1 | 2 {
  if (cp < 0x300) return 1;
  if (inTable(ZERO_WIDTH, cp)) return 0;
  if (inTable(WIDE, cp)) return 2;
  return 1;
}

export const ZWJ = 0x200d;
export const isRegionalIndicator = (cp: number): boolean => cp >= 0x1f1e6 && cp <= 0x1f1ff;
export const isEmojiModifier = (cp: number): boolean => cp >= 0x1f3fb && cp <= 0x1f3ff;

/**
 * Whether `cp` continues the grapheme cluster `prev` (the code points already in
 * the cell). Covers combining marks and format characters (width 0), emoji
 * modifiers, a pictograph after pictograph + ZWJ, and the second regional indicator of a flag.
 */
export function joinsCluster(prev: string, cp: number): boolean {
  if (prev.length === 0) return false;
  if (charWidth(cp) === 0) return true;
  const last = prev.codePointAt(prev.length - 1 - (prev.length >= 2 && isLowSurrogate(prev.charCodeAt(prev.length - 1)) ? 1 : 0))!;
  // UAX #29 GB11: ZWJ joins two pictographs (emoji ZWJ sequences); after any
  // other base the ZWJ only extends that base and the next character starts a new cell.
  if (last === ZWJ) return isPictographic(cp) && isPictographic(prev.codePointAt(0)!);
  if (isEmojiModifier(cp)) return true;
  if (isRegionalIndicator(cp) && isRegionalIndicator(last)) {
    // Pair up: an odd number of indicators so far means this one closes a flag.
    let count = 0;
    for (const ch of prev) if (isRegionalIndicator(ch.codePointAt(0)!)) count++;
    return count % 2 === 1;
  }
  return false;
}

const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
export const isPictographic = (cp: number): boolean => PICTOGRAPHIC.test(String.fromCodePoint(cp));

function isLowSurrogate(u: number): boolean {
  return u >= 0xdc00 && u <= 0xdfff;
}

/** Width of a whole string as the terminal would lay it out (sum over clusters). */
export function stringWidth(s: string): number {
  let w = 0;
  let cluster = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (joinsCluster(cluster, cp)) cluster += ch;
    else {
      cluster = ch;
      w += charWidth(cp);
    }
  }
  return w;
}
