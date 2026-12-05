// Text selection over a buffer (history + screen). Points use absolute line
// numbers (Buffer.lineBase + ring index), so a selection stays on its text
// while new output scrolls and while a full ring evicts old history; the part
// of a selection whose lines were evicted is dropped. Modes: character ranges, whole words (double click), whole
// lines (triple click) and rectangles (alt + drag).
import type { Buffer } from './buffer.ts';
import { F } from './line.ts';

export type SelectionMode = 'normal' | 'word' | 'line' | 'block';
export interface Point {
  x: number;
  y: number;
}

const SEPARATORS = ' \t()[]{}<>\'"`,;|';

function isWordCell(buf: Buffer, y: number, x: number): boolean {
  const line = buf.lineAt(y);
  if (!line || x < 0 || x >= line.cols) return false;
  if (line.fl[x]! & F.SPACER) return isWordCell(buf, y, x - 1);
  const ch = line.char(x);
  return ch !== '' && !SEPARATORS.includes(ch);
}

export class Selection {
  anchor: Point | null = null;
  head: Point | null = null;
  mode: SelectionMode = 'normal';

  start(p: Point, mode: SelectionMode = 'normal'): void {
    this.anchor = { ...p };
    this.head = { ...p };
    this.mode = mode;
  }

  extend(p: Point): void {
    if (this.anchor) this.head = { ...p };
  }

  clear(): void {
    this.anchor = this.head = null;
  }

  get active(): boolean {
    return this.anchor !== null;
  }

  /** Normalised [start, end] inclusive in absolute line numbers, expanded for word and line modes; null when nothing selectable remains. */
  range(buf: Buffer): { start: Point; end: Point } | null {
    if (!this.anchor || !this.head) return null;
    const a = this.anchor;
    const h = this.head;
    const first = buf.lineBase;
    const last = buf.lineBase + buf.lines.length - 1;
    let start: Point;
    let end: Point;
    if (this.mode === 'block') {
      start = { x: Math.min(a.x, h.x), y: Math.min(a.y, h.y) };
      end = { x: Math.max(a.x, h.x), y: Math.max(a.y, h.y) };
    } else {
      const before = a.y < h.y || (a.y === h.y && a.x <= h.x);
      start = { ...(before ? a : h) };
      end = { ...(before ? h : a) };
    }
    // Clip to the lines that still exist.
    if (end.y < first || start.y > last) return null;
    if (start.y < first) start = { x: this.mode === 'block' ? start.x : 0, y: first };
    if (end.y > last) end = { x: this.mode === 'block' ? end.x : buf.cols - 1, y: last };
    if (this.mode === 'block') return { start, end };
    if (this.mode === 'line') {
      // Whole logical lines: extend across soft wraps in both directions.
      while (start.y > first && buf.lineAt(start.y - 1)!.wrapped) start.y--;
      while (end.y < last && buf.lineAt(end.y)!.wrapped) end.y++;
      start.x = 0;
      end.x = buf.cols - 1;
    } else if (this.mode === 'word') {
      if (isWordCell(buf, start.y, start.x)) while (start.x > 0 && isWordCell(buf, start.y, start.x - 1)) start.x--;
      if (isWordCell(buf, end.y, end.x)) while (end.x < buf.cols - 1 && isWordCell(buf, end.y, end.x + 1)) end.x++;
    }
    return { start, end };
  }

  contains(buf: Buffer, x: number, y: number): boolean {
    const r = this.range(buf);
    if (!r) return false;
    if (y < r.start.y || y > r.end.y) return false;
    if (this.mode === 'block') return x >= r.start.x && x <= r.end.x;
    if (y === r.start.y && x < r.start.x) return false;
    if (y === r.end.y && x > r.end.x) return false;
    return true;
  }

  /** Selected text. Soft-wrapped rows join without a newline; block mode keeps one row per line. */
  text(buf: Buffer): string {
    const r = this.range(buf);
    if (!r) return '';
    let out = '';
    for (let y = r.start.y; y <= r.end.y; y++) {
      const line = buf.lineAt(y)!;
      const block = this.mode === 'block';
      const from = block || y === r.start.y ? r.start.x : 0;
      const to = block || y === r.end.y ? r.end.x + 1 : line.cols;
      const soft = !block && line.wrapped && y < r.end.y;
      out += line.text(from, to, !soft);
      if (y < r.end.y && !soft) out += '\n';
    }
    return out;
  }
}
