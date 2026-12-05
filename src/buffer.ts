// A screen buffer: a ring of lines whose last `rows` entries are the visible
// screen and whose earlier entries are scrollback. Scrolling the whole screen
// up is a push onto the ring, so the line that leaves the top becomes history
// for free; when the ring is full the oldest history line is overwritten.
import { F, Line } from './line.ts';

export class Ring {
  private arr: (Line | undefined)[];
  private start = 0;
  length = 0;
  cap: number;

  constructor(cap: number) {
    this.cap = cap;
    this.arr = new Array(cap);
  }

  get(i: number): Line {
    return this.arr[(this.start + i) % this.cap]!;
  }

  set(i: number, line: Line): void {
    this.arr[(this.start + i) % this.cap] = line;
  }

  /** Appends; when full, drops the oldest line and returns true. */
  push(line: Line): boolean {
    if (this.length < this.cap) {
      this.arr[(this.start + this.length) % this.cap] = line;
      this.length++;
      return false;
    }
    this.arr[this.start] = line;
    this.start = (this.start + 1) % this.cap;
    return true;
  }

  toArray(): Line[] {
    const out: Line[] = [];
    for (let i = 0; i < this.length; i++) out.push(this.get(i));
    return out;
  }

  /** Replaces the contents (keeping only the newest `cap` lines). */
  reset(lines: Line[], cap: number): void {
    this.cap = cap;
    this.arr = new Array(cap);
    this.start = 0;
    this.length = 0;
    for (const l of lines.slice(Math.max(0, lines.length - cap))) this.push(l);
  }
}

/** Kitty keyboard flag stack depth per screen; a push onto a full stack drops the oldest entry. */
const KITTY_STACK = 16;

export interface SavedCursor {
  x: number;
  y: number;
  pendingWrap: boolean;
  fg: number;
  bg: number;
  fl: number;
  originMode: boolean;
  charsets: number[];
  gl: number;
}

export class Buffer {
  readonly lines: Ring;
  cols: number;
  rows: number;
  readonly scrollback: number;
  x = 0;
  y = 0;
  pendingWrap = false;
  saved: SavedCursor | null = null;
  top = 0;
  bottom: number;
  left = 0;
  right: number;
  /**
   * Lines dropped from the top of the ring so far. Ring index i is absolute
   * line number lineBase + i; absolute numbers stay on their text while the
   * ring evicts old history (selections use them).
   */
  lineBase = 0;
  /** Kitty keyboard protocol flags and their push/pop stack; each screen keeps its own. */
  kittyFlags = 0;
  kittyStack: number[] = [];

  constructor(cols: number, rows: number, scrollback: number) {
    this.cols = cols;
    this.rows = rows;
    this.scrollback = scrollback;
    this.bottom = rows - 1;
    this.right = cols - 1;
    this.lines = new Ring(rows + scrollback);
    for (let i = 0; i < rows; i++) this.lines.push(new Line(cols));
  }

  /** Ring index of the top screen row. */
  get ybase(): number {
    return this.lines.length - this.rows;
  }

  line(y: number): Line {
    return this.lines.get(this.ybase + y);
  }

  /** Number of history lines above the screen. */
  get historyLength(): number {
    return this.ybase;
  }

  /** Kitty keyboard protocol: CSI > flags u. Returns the new flags. */
  pushKittyFlags(flags: number): number {
    this.kittyStack.push(this.kittyFlags);
    if (this.kittyStack.length > KITTY_STACK) this.kittyStack.shift();
    return flags;
  }

  /** CSI < n u: pops n entries (an empty stack yields 0). Returns the new flags. */
  popKittyFlags(n: number): number {
    let flags = this.kittyFlags;
    for (let i = 0; i < n; i++) flags = this.kittyStack.pop() ?? 0;
    return flags;
  }

  setKittyFlags(flags: number): void {
    this.kittyFlags = flags & 0x1f;
  }

  /** The line with absolute number `abs`, or undefined when it was evicted or does not exist yet. */
  lineAt(abs: number): Line | undefined {
    const i = abs - this.lineBase;
    return i >= 0 && i < this.lines.length ? this.lines.get(i) : undefined;
  }

  clearHistory(): void {
    const screen: Line[] = [];
    for (let y = 0; y < this.rows; y++) screen.push(this.line(y));
    this.lineBase += this.ybase;
    this.lines.reset(screen, this.rows + this.scrollback);
  }

  /** Replaces every line with `rows` blank ones (RIS). */
  clearAll(): void {
    this.lineBase += this.lines.length;
    this.lines.reset([], this.rows + this.scrollback);
    for (let i = 0; i < this.rows; i++) this.lines.push(new Line(this.cols));
  }

  /** ED: 0 cursor to end, 1 start to cursor, 2 whole screen, 3 history. */
  eraseDisplay(mode: number, bg: number): void {
    const wipe = (y: number): void => this.line(y).reset(bg);
    if (mode === 0) {
      this.line(this.y).erase(this.x, this.cols, bg);
      this.line(this.y).wrapped = false;
      for (let y = this.y + 1; y < this.rows; y++) wipe(y);
    } else if (mode === 1) {
      for (let y = 0; y < this.y; y++) wipe(y);
      this.line(this.y).erase(0, this.x + 1, bg);
      if (this.y > 0) this.line(this.y - 1).wrapped = false;
    } else if (mode === 2) {
      for (let y = 0; y < this.rows; y++) wipe(y);
    } else if (mode === 3) {
      this.clearHistory();
    }
  }

  /** EL: 0 cursor to end, 1 start to cursor, 2 whole line. */
  eraseLine(mode: number, bg: number): void {
    const line = this.line(this.y);
    if (mode === 0) {
      line.erase(this.x, this.cols, bg);
      line.wrapped = false;
    } else if (mode === 1) line.erase(0, this.x + 1, bg);
    else if (mode === 2) {
      line.erase(0, this.cols, bg);
      line.wrapped = false;
    }
  }

  /** DECIC / DECDC: inserts or deletes n columns at the cursor inside the scroll region. */
  insertDeleteColumns(n: number, insert: boolean, bg: number): void {
    for (let y = this.top; y <= this.bottom; y++) {
      const line = this.line(y);
      if (insert) line.insertCells(this.x, n, this.right, bg);
      else line.deleteCells(this.x, n, this.right, bg);
    }
  }

  /** DECALN: fills the screen with E, resets the margins and homes the cursor. */
  alignmentPattern(): void {
    this.resetMargins();
    for (let y = 0; y < this.rows; y++) {
      const line = this.line(y);
      line.reset(0);
      line.cp.fill(0x45);
    }
    this.x = 0;
    this.y = 0;
    this.pendingWrap = false;
  }

  /**
   * Scrolls rows [top, bottom] x columns [left, right] up by n, filling the
   * bottom with blank lines in background `bg`. A full-screen scroll pushes the
   * departing lines into history when `keepHistory` is set.
   */
  scrollUp(n: number, bg: number, keepHistory: boolean): void {
    const { top, bottom, left, right } = this;
    const fullWidth = left === 0 && right === this.cols - 1;
    n = Math.min(n, bottom - top + 1);
    if (fullWidth && top === 0 && bottom === this.rows - 1 && keepHistory) {
      for (let i = 0; i < n; i++) {
        // When history is full, the oldest line is about to be dropped: reuse it.
        const recycled = this.lines.length === this.lines.cap ? this.lines.get(0) : null;
        if (recycled) recycled.reset(bg);
        if (this.lines.push(recycled ?? new Line(this.cols, bg))) this.lineBase++;
      }
      return;
    }
    if (fullWidth) {
      const base = this.ybase;
      for (let y = top; y <= bottom; y++) {
        if (y + n <= bottom) this.lines.set(base + y, this.lines.get(base + y + n));
        else this.lines.set(base + y, new Line(this.cols, bg));
      }
      return;
    }
    for (let y = top; y <= bottom; y++) {
      const dst = this.line(y);
      if (y + n <= bottom) {
        dst.fixWideEdges(left, right + 1, bg);
        dst.copyCells(this.line(y + n), left, right + 1);
        dst.sanitize(left - 1, right + 2, bg);
      } else dst.erase(left, right + 1, bg);
    }
  }

  /** Scrolls the region down by n, inserting blank lines at the top. */
  scrollDown(n: number, bg: number): void {
    const { top, bottom, left, right } = this;
    n = Math.min(n, bottom - top + 1);
    if (left === 0 && right === this.cols - 1) {
      const base = this.ybase;
      for (let y = bottom; y >= top; y--) {
        if (y - n >= top) this.lines.set(base + y, this.lines.get(base + y - n));
        else this.lines.set(base + y, new Line(this.cols, bg));
      }
      return;
    }
    for (let y = bottom; y >= top; y--) {
      const dst = this.line(y);
      if (y - n >= top) {
        dst.fixWideEdges(left, right + 1, bg);
        dst.copyCells(this.line(y - n), left, right + 1);
        dst.sanitize(left - 1, right + 2, bg);
      } else dst.erase(left, right + 1, bg);
    }
  }

  resetMargins(): void {
    this.top = 0;
    this.bottom = this.rows - 1;
    this.left = 0;
    this.right = this.cols - 1;
  }

  /**
   * Resizes. With `reflow`, soft-wrapped lines are joined and re-wrapped at the
   * new width (wide characters never split) and the cursor keeps its place in
   * the text; otherwise rows are truncated or padded.
   */
  resize(cols: number, rows: number, reflow: boolean): void {
    let all = this.lines.toArray();
    let cursorAbs = this.ybase + this.y;
    let cx = this.x;
    let top = this.ybase;
    if (cols !== this.cols) {
      if (reflow) {
        // Map the cursor and the old top-of-screen row through the rewrap.
        const r = rewrap(all, this.cols, cols, [[cursorAbs, cx], [top, 0]]);
        all = r.lines;
        [cursorAbs, cx] = r.points[0]!;
        top = r.points[1]![0];
      } else for (const l of all) l.resize(cols);
    }
    // Keep the old top row at the top of the screen unless the cursor would leave
    // it; blank rows below the cursor are trimmed or added at the bottom, and
    // only when the cursor would fall into history is content below it dropped.
    if (cursorAbs >= top + rows) top = cursorAbs - rows + 1;
    if (cursorAbs < top) top = cursorAbs;
    const isBlank = (l: Line): boolean => l.contentEnd() === 0 && !l.wrapped;
    while (all.length < top + rows) all.push(new Line(cols));
    while (all.length > top + rows && all.length - 1 > cursorAbs && isBlank(all[all.length - 1]!)) all.pop();
    while (all.length > rows && cursorAbs < all.length - rows) all.pop();
    const cap = rows + this.scrollback;
    const dropped = Math.max(0, all.length - cap);
    // Rows were re-made: start a new numbering past every old one so stale
    // absolute numbers (selections) find nothing instead of the wrong text.
    this.lineBase += this.lines.length + dropped;
    this.lines.reset(all, cap);
    this.cols = cols;
    this.rows = rows;
    cursorAbs -= dropped;
    this.y = Math.max(0, Math.min(rows - 1, cursorAbs - this.ybase));
    this.x = Math.max(0, Math.min(cols - 1, cx));
    this.pendingWrap = false;
    this.resetMargins();
    if (this.saved) {
      this.saved.x = Math.min(this.saved.x, cols - 1);
      this.saved.y = Math.min(this.saved.y, rows - 1);
    }
  }
}

interface Rewrapped {
  lines: Line[];
  /** The input points, moved to where their cells landed. */
  points: [number, number][];
}

/**
 * Joins soft-wrapped rows into logical lines and wraps them again at `cols`.
 * Each point [row, col] is mapped to the new position of the cell it named; a
 * point past the end of the text keeps its distance from the end.
 */
export function rewrap(old: Line[], oldCols: number, cols: number, points: [number, number][]): Rewrapped {
  const out: Line[] = [];
  const mapped: [number, number][] = points.map(() => [0, 0]);
  let i = 0;
  while (i < old.length) {
    // Gather one logical line: rows i..j where every row but the last is soft-wrapped.
    let j = i;
    while (j < old.length - 1 && old[j]!.wrapped) j++;
    const group = old.slice(i, j + 1);
    // Flatten cells, dropping PAD cells and trailing blanks of the last row.
    const cells: [Line, number][] = [];
    const pointCell = points.map(() => -1);
    for (let k = 0; k < group.length; k++) {
      const l = group[k]!;
      const end = k === group.length - 1 ? l.contentEnd() : oldCols;
      for (let x = 0; x < end; x++) {
        points.forEach(([pr, pc], n) => {
          if (pr === i + k && pc === x) pointCell[n] = cells.length;
        });
        if (l.fl[x]! & F.PAD) continue;
        cells.push([l, x]);
      }
      points.forEach(([pr, pc], n) => {
        if (pr === i + k && pointCell[n]! < 0) pointCell[n] = cells.length + Math.max(0, pc - end);
      });
    }
    let line = new Line(cols);
    line.attr = group[0]!.attr;
    out.push(line);
    let x = 0;
    for (let c = 0; c < cells.length; c++) {
      const [src, sx] = cells[c]!;
      if (src.fl[sx]! & F.SPACER && x === 0) continue; // orphaned spacer
      const wide = (src.fl[sx]! & F.WIDE) !== 0;
      const need = wide && cols > 1 ? 2 : 1;
      if (x + need > cols) {
        if (wide && x < cols) line.fl[x] = F.PAD;
        line.wrapped = true;
        line = new Line(cols);
        out.push(line);
        x = 0;
      }
      pointCell.forEach((pcell, n) => {
        if (pcell === c) mapped[n] = [out.length - 1, x];
      });
      line.copyCell(src, sx, x);
      x++;
    }
    pointCell.forEach((pcell, n) => {
      if (pcell < cells.length || pcell < 0) return;
      // Past the end of the text: keep the distance, wrapping onto new rows.
      let row = out.length - 1;
      let col = x + (pcell - cells.length);
      while (col >= cols) {
        col -= cols;
        row++;
        if (row >= out.length) out.push(new Line(cols));
      }
      mapped[n] = [row, col];
    });
    i = j + 1;
  }
  return { lines: out, points: mapped };
}
