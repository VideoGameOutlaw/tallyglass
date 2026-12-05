// Plain-text views of the screen, used by tests, golden files and the
// differential test against xterm.js.
import { Color, F, LineAttr } from './line.ts';
import type { Terminal } from './terminal.ts';

/** Screen rows as text, trailing spaces trimmed. Wide characters appear once. */
export function screenLines(term: Terminal): string[] {
  const out: string[] = [];
  for (let y = 0; y < term.rows; y++) out.push(term.buf.line(y).text());
  return out;
}

export function screenText(term: Terminal): string {
  return screenLines(term).join('\n');
}

/** History lines (oldest first) followed by the screen. */
export function allLines(term: Terminal): string[] {
  const b = term.buf;
  const out: string[] = [];
  for (let i = 0; i < b.lines.length; i++) out.push(b.lines.get(i).text());
  return out;
}

const ATTR_NAMES = ['DWL', 'DHT', 'DHB'];

/**
 * A golden dump: a ruler, each row between bars (so trailing blanks are visible),
 * line markers (w = soft-wrapped, DWL/DHT/DHB = line size) and the cursor.
 */
export function goldenDump(term: Terminal): string {
  const b = term.buf;
  const rows: string[] = [];
  let ruler = '';
  for (let x = 0; x < term.cols; x++) ruler += x % 10 === 0 ? String((x / 10) % 10) : x % 5 === 0 ? '+' : '-';
  rows.push(`   ${ruler}`);
  for (let y = 0; y < term.rows; y++) {
    const line = b.line(y);
    const marks: string[] = [];
    if (line.wrapped) marks.push('w');
    if (line.attr !== LineAttr.Single) marks.push(ATTR_NAMES[line.attr - 1]!);
    rows.push(`${String(y + 1).padStart(2)}|${line.text(0, term.cols, false)}|${marks.length ? ' ' + marks.join(' ') : ''}`);
  }
  rows.push(`cursor ${b.y + 1},${b.x + 1}${b.pendingWrap ? ' pending-wrap' : ''}${term.isAltScreen ? ' alt' : ''}`);
  return rows.join('\n') + '\n';
}

export interface CellAttrs {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  /** -1 default, 0..255 palette, or 0x1000000 + rgb. */
  fg: number;
  bg: number;
}

function colorKey(c: number): number {
  if (c === Color.DEFAULT) return -1;
  if (c & Color.RGB) return 0x1000000 + (c & 0xffffff);
  return c & 0xff;
}

export function cellAttrs(term: Terminal, x: number, y: number): CellAttrs {
  const l = term.buf.line(y);
  const f = l.fl[x]!;
  return {
    bold: (f & F.BOLD) !== 0,
    italic: (f & F.ITALIC) !== 0,
    underline: (f & F.UNDERLINE_MASK) !== 0,
    inverse: (f & F.INVERSE) !== 0,
    fg: colorKey(l.fg[x]!),
    bg: colorKey(l.bg[x]!),
  };
}
