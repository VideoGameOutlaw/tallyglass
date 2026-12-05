// One row of cells, stored as parallel typed arrays.
//   cp: first code point of the cell (0 = never written / erased)
//   fg, bg: colour words (see Color below)
//   fl: style flags, cell-shape flags and the OSC 8 link id in the top 16 bits
// Cells holding more than one code point (combining marks, emoji sequences)
// keep the full cluster string in `clusters`, keyed by column.

export const Color = {
  DEFAULT: 0,
  PALETTE: 0x1000000,
  RGB: 0x2000000,
  palette: (i: number): number => 0x1000000 | (i & 0xff),
  rgb: (r: number, g: number, b: number): number => 0x2000000 | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff),
} as const;

export const F = {
  BOLD: 1,
  FAINT: 2,
  ITALIC: 4,
  UNDERLINE_SHIFT: 3, // 3 bits: 0 none, 1 single, 2 double, 3 curly, 4 dotted, 5 dashed
  UNDERLINE_MASK: 0x38,
  BLINK: 0x40,
  INVERSE: 0x80,
  INVISIBLE: 0x100,
  STRIKE: 0x200,
  WIDE: 0x400, // first half of a two-column character
  SPACER: 0x800, // second half of a two-column character
  PAD: 0x1000, // blank left at the right edge when a wide character wrapped
  STYLE_MASK: 0x3ff,
  LINK_SHIFT: 16,
} as const;

export const LineAttr = { Single: 0, DoubleWidth: 1, DoubleHeightTop: 2, DoubleHeightBottom: 3 } as const;
export type LineAttr = (typeof LineAttr)[keyof typeof LineAttr];

/** The current drawing attributes ("pen"). */
export interface Pen {
  fg: number;
  bg: number;
  /** Style bits (F.STYLE_MASK) plus link id << 16. */
  fl: number;
}

export class Line {
  cols: number;
  cp: Uint32Array;
  fg: Uint32Array;
  bg: Uint32Array;
  fl: Uint32Array;
  clusters: Map<number, string> | null = null;
  /** True when the text continues on the next row because of autowrap (a soft wrap). */
  wrapped = false;
  attr: LineAttr = LineAttr.Single;
  /** Bumped on every change; the renderer redraws rows whose line or version changed. */
  version = 0;

  constructor(cols: number, bg = 0) {
    this.cols = cols;
    this.cp = new Uint32Array(cols);
    this.fg = new Uint32Array(cols);
    this.bg = new Uint32Array(cols);
    this.fl = new Uint32Array(cols);
    if (bg) this.bg.fill(bg);
  }

  /** The cell's text: "" for an empty cell or the spacer half of a wide character. */
  char(x: number): string {
    const c = this.cp[x]!;
    if (c === 0 || this.fl[x]! & F.SPACER) return '';
    return this.clusters?.get(x) ?? String.fromCodePoint(c);
  }

  set(x: number, cp: number, pen: Pen, flags: number): void {
    this.cp[x] = cp;
    this.fg[x] = pen.fg;
    this.bg[x] = pen.bg;
    this.fl[x] = pen.fl | flags;
    if (this.clusters) this.clusters.delete(x);
    this.version++;
  }

  setCluster(x: number, text: string): void {
    (this.clusters ??= new Map()).set(x, text);
    this.version++;
  }

  /** Erases [start, end) to blanks with background `bg` (background colour erase). */
  erase(start: number, end: number, bg: number, fixEdges = true): void {
    if (start < 0) start = 0;
    if (end > this.cols) end = this.cols;
    if (start >= end) return;
    if (fixEdges) this.fixWideEdges(start, end, bg);
    this.cp.fill(0, start, end);
    this.fg.fill(0, start, end);
    this.bg.fill(bg, start, end);
    this.fl.fill(0, start, end);
    if (this.clusters) for (const k of [...this.clusters.keys()]) if (k >= start && k < end) this.clusters.delete(k);
    this.version++;
  }

  /** When [start, end) cuts a wide character in half, the outside half is erased too. */
  fixWideEdges(start: number, end: number, bg: number): void {
    if (start > 0 && this.fl[start]! & F.SPACER) this.blank(start - 1, bg);
    if (end < this.cols && this.fl[end]! & F.SPACER) this.blank(end, bg);
  }

  private blank(x: number, bg: number): void {
    this.cp[x] = 0;
    this.fg[x] = 0;
    this.bg[x] = bg;
    this.fl[x] = 0;
    this.clusters?.delete(x);
  }

  /** Repairs wide/spacer pairs in [start, end) after a partial copy: a half without its partner becomes blank. */
  sanitize(start: number, end: number, bg: number): void {
    start = Math.max(0, start);
    end = Math.min(this.cols, end);
    for (let x = start; x < end; x++) {
      const f = this.fl[x]!;
      if (f & F.WIDE && !(x + 1 < this.cols && this.fl[x + 1]! & F.SPACER)) this.blank(x, bg);
      else if (f & F.SPACER && !(x > 0 && this.fl[x - 1]! & F.WIDE)) this.blank(x, bg);
    }
  }

  /** Inserts n blank cells at x, shifting [x, right] to the right; cells pushed past `right` are lost. */
  insertCells(x: number, n: number, right: number, bg: number): void {
    if (x > right) return;
    n = Math.min(n, right - x + 1);
    this.fixWideEdges(x, x, bg);
    if (right + 1 < this.cols) this.fixWideEdges(right + 1, right + 1, bg);
    this.move(x, x + n, right - x + 1 - n);
    this.erase(x, x + n, bg, false);
    // A wide character whose spacer fell off the right edge loses both halves.
    if (this.fl[right]! & F.WIDE) this.blank(right, bg);
    this.version++;
  }

  /** Deletes n cells at x, shifting [x+n, right] left and filling the gap at `right` with blanks. */
  deleteCells(x: number, n: number, right: number, bg: number): void {
    if (x > right) return;
    n = Math.min(n, right - x + 1);
    this.fixWideEdges(x, x + n, bg);
    if (right + 1 < this.cols) this.fixWideEdges(right + 1, right + 1, bg);
    this.move(x + n, x, right - x + 1 - n);
    this.erase(right + 1 - n, right + 1, bg, false);
    this.version++;
  }

  /** Copies `count` cells from src to dst within this line (handles overlap). */
  move(src: number, dst: number, count: number): void {
    if (count <= 0 || src === dst) return;
    this.cp.copyWithin(dst, src, src + count);
    this.fg.copyWithin(dst, src, src + count);
    this.bg.copyWithin(dst, src, src + count);
    this.fl.copyWithin(dst, src, src + count);
    if (this.clusters) {
      const moved = new Map<number, string>();
      for (const [k, v] of this.clusters) {
        if (k >= src && k < src + count) moved.set(k - src + dst, v);
        else if (k < dst || k >= dst + count) moved.set(k, v);
      }
      this.clusters = moved;
    }
  }

  /** Copies cells [start, end) from another line of the same width into the same columns. */
  copyCells(from: Line, start: number, end: number): void {
    this.cp.set(from.cp.subarray(start, end), start);
    this.fg.set(from.fg.subarray(start, end), start);
    this.bg.set(from.bg.subarray(start, end), start);
    this.fl.set(from.fl.subarray(start, end), start);
    if (this.clusters) for (const k of [...this.clusters.keys()]) if (k >= start && k < end) this.clusters.delete(k);
    if (from.clusters) for (const [k, v] of from.clusters) if (k >= start && k < end) (this.clusters ??= new Map()).set(k, v);
    this.version++;
  }

  /** Copies one cell (including its cluster) from another line. */
  copyCell(from: Line, fx: number, x: number): void {
    this.cp[x] = from.cp[fx]!;
    this.fg[x] = from.fg[fx]!;
    this.bg[x] = from.bg[fx]!;
    this.fl[x] = from.fl[fx]!;
    const cl = from.clusters?.get(fx);
    if (cl !== undefined) (this.clusters ??= new Map()).set(x, cl);
    else this.clusters?.delete(x);
  }

  reset(bg: number): void {
    this.erase(0, this.cols, bg);
    this.wrapped = false;
    this.attr = LineAttr.Single;
  }

  /** Changes the width in place: truncates or pads with blanks. */
  resize(cols: number, bg = 0): void {
    if (cols === this.cols) return;
    const grow = <T extends Uint32Array>(a: T): Uint32Array => {
      const b = new Uint32Array(cols);
      b.set(a.subarray(0, Math.min(cols, a.length)));
      return b;
    };
    const old = this.cols;
    this.cp = grow(this.cp);
    this.fg = grow(this.fg);
    this.bg = grow(this.bg);
    this.fl = grow(this.fl);
    this.cols = cols;
    if (cols > old) this.bg.fill(bg, old);
    else {
      if (this.fl[cols - 1]! & F.WIDE) this.blank(cols - 1, bg);
      if (this.clusters) for (const k of [...this.clusters.keys()]) if (k >= cols) this.clusters.delete(k);
    }
    this.version++;
  }

  /** Index one past the last cell that is not blank (content, colour or flags). */
  contentEnd(): number {
    let e = this.cols;
    while (e > 0 && this.cp[e - 1] === 0 && this.bg[e - 1] === 0 && (this.fl[e - 1]! & ~F.PAD) === 0) e--;
    return e;
  }

  /** Plain text of [start, end); empty cells become spaces; trailing spaces trimmed when asked. */
  text(start = 0, end = this.cols, trimRight = true): string {
    let s = '';
    for (let x = start; x < end; x++) {
      if (this.fl[x]! & F.SPACER) continue;
      s += this.cp[x] === 0 ? ' ' : this.char(x);
    }
    return trimRight ? s.replace(/ +$/, '') : s;
  }
}
