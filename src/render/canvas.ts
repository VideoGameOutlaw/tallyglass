// Canvas 2D renderer. Glyphs are drawn once into an atlas canvas and copied
// with drawImage afterwards; only rows whose line object, line version,
// cursor or selection changed since the last frame are repainted. A
// visually hidden mirror holds the screen text for screen readers, and a
// polite live region announces changed rows at most twice a second.
import { Color, F, LineAttr, type Line } from '../line.ts';
import { Selection } from '../selection.ts';
import type { Terminal } from '../terminal.ts';

export interface Theme {
  foreground: string;
  background: string;
  cursor: string;
  selection: string;
  /** The 16 ANSI colours. */
  ansi: string[];
}

export const defaultTheme: Theme = {
  foreground: '#d8dee9',
  background: '#14171c',
  cursor: '#f5c06f',
  selection: 'rgba(120, 160, 255, 0.35)',
  ansi: ['#1d2128', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#c8ccd4',
    '#5c6370', '#ff7a85', '#b5e890', '#ffd68a', '#82c4ff', '#de9bf0', '#7fd6e0', '#ffffff'],
};

export interface RendererOptions {
  fontFamily?: string;
  fontSize?: number;
  theme?: Theme;
  /**
   * Element that receives the accessibility mirror: one div per screen row
   * (not live, so redraws are not read out) plus a polite live region that
   * announces the text of changed rows, batched and capped (see ANNOUNCE_*).
   */
  mirror?: HTMLElement;
}

function paletteCss(theme: Theme, i: number): string {
  if (i < 16) return theme.ansi[i]!;
  if (i < 232) {
    const n = i - 16;
    const v = (k: number): number => (k === 0 ? 0 : 55 + k * 40);
    return `rgb(${v(Math.floor(n / 36))},${v(Math.floor(n / 6) % 6)},${v(n % 6)})`;
  }
  const g = 8 + (i - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

/** The live region speaks at most this often, and at most this many of the latest changed rows. */
export const ANNOUNCE_INTERVAL_MS = 500;
export const ANNOUNCE_MAX_ROWS = 6;

interface Slot {
  x: number;
  y: number;
  w: number;
}

/**
 * A glyph cache: one canvas holding pre-rendered glyphs, cleared when full.
 * Every slot has a transparent margin of GAP pixels on all sides, so the
 * bilinear filter of a 2x-scaled copy (double-width and double-height lines)
 * samples transparency at a glyph's edge, never a neighbouring glyph or the
 * clamped atlas border; without it the same row could look different
 * depending on where in the atlas its glyphs happened to land.
 */
const GAP = 2;

class GlyphAtlas {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly map = new Map<string, Slot>();
  private nextX = GAP;
  private nextY = GAP;
  private readonly size = 1024;
  private readonly cellW: number;
  private readonly cellH: number;
  private readonly font: (bold: boolean, italic: boolean) => string;
  private readonly baseline: number;
  hits = 0;
  misses = 0;

  constructor(cellW: number, cellH: number, baseline: number, font: (bold: boolean, italic: boolean) => string) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    this.ctx = this.canvas.getContext('2d')!;
    this.cellW = cellW;
    this.cellH = cellH;
    this.baseline = baseline;
    this.font = font;
  }

  get(text: string, bold: boolean, italic: boolean, color: string, cells: number): Slot {
    const key = `${text}\u0000${bold ? 1 : 0}${italic ? 1 : 0}${cells}${color}`;
    const hit = this.map.get(key);
    if (hit) {
      this.hits++;
      return hit;
    }
    this.misses++;
    const w = Math.ceil(this.cellW * cells);
    if (this.nextX + w + GAP > this.size) {
      this.nextX = GAP;
      this.nextY += this.cellH + GAP;
    }
    if (this.nextY + this.cellH + GAP > this.size) {
      this.ctx.clearRect(0, 0, this.size, this.size);
      this.map.clear();
      this.nextX = GAP;
      this.nextY = GAP;
    }
    const slot = { x: this.nextX, y: this.nextY, w };
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.rect(slot.x, slot.y, w, this.cellH);
    c.clip();
    c.font = this.font(bold, italic);
    c.fillStyle = color;
    c.textBaseline = 'alphabetic';
    // Squeeze glyphs that are wider than their cells (some emoji fonts).
    const m = c.measureText(text).width;
    const scale = m > w ? w / m : 1;
    c.translate(slot.x, slot.y + this.baseline);
    c.scale(scale, 1);
    c.fillText(text, 0, 0);
    c.restore();
    this.map.set(key, slot);
    this.nextX += w + GAP;
    return slot;
  }
}

export class CanvasRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly selection = new Selection();
  cellW = 0;
  cellH = 0;
  /** Rows repainted in the last render() call. */
  lastRepaint = 0;
  private term: Terminal;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly theme: Theme;
  private readonly fontFamily: string;
  private readonly fontSize: number;
  private dpr = 1;
  private atlas!: GlyphAtlas;
  private drawn: { line: Line | null; version: number; key: string }[] = [];
  private readonly mirror: HTMLElement | undefined;
  private mirrorRows: HTMLElement | null = null;
  private live: HTMLElement | null = null;
  private pending: string[] = [];
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  private drawnCols = 0;
  private drawnRows = 0;

  constructor(canvas: HTMLCanvasElement, term: Terminal, opts: RendererOptions = {}) {
    this.canvas = canvas;
    this.term = term;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.theme = opts.theme ?? defaultTheme;
    this.fontFamily = opts.fontFamily ?? 'Menlo, Consolas, "DejaVu Sans Mono", monospace';
    this.fontSize = opts.fontSize ?? 14;
    this.mirror = opts.mirror;
    this.measure();
  }

  /** Swap the terminal (e.g. when a recording restarts). Forces a full repaint. */
  setTerminal(term: Terminal): void {
    this.term = term;
    this.selection.clear();
    this.measure();
  }

  private font(bold: boolean, italic: boolean): string {
    return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${this.fontSize * this.dpr}px ${this.fontFamily}`;
  }

  /** Measures the cell size and sizes the canvas to the terminal. */
  measure(): void {
    this.dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
    const c = this.ctx;
    c.font = this.font(false, false);
    const m = c.measureText('W');
    this.cellW = Math.ceil(m.width);
    this.cellH = Math.ceil(this.fontSize * this.dpr * 1.25);
    const baseline = Math.round(this.cellH * 0.78);
    this.atlas = new GlyphAtlas(this.cellW, this.cellH, baseline, (b, i) => this.font(b, i));
    this.canvas.width = this.cellW * this.term.cols;
    this.canvas.height = this.cellH * this.term.rows;
    this.drawn = [];
    // Absolute line numbers do not survive a resize (rows are re-made), so a selection cannot either.
    if (this.term.cols !== this.drawnCols || this.term.rows !== this.drawnRows) this.selection.clear();
    this.drawnCols = this.term.cols;
    this.drawnRows = this.term.rows;
    if (this.mirror) {
      if (!this.mirrorRows || !this.live) {
        this.mirrorRows = document.createElement('div');
        this.live = document.createElement('div');
        this.live.setAttribute('aria-live', 'polite');
        this.live.setAttribute('aria-atomic', 'true');
        this.mirror.replaceChildren(this.mirrorRows, this.live);
      }
      this.mirrorRows.replaceChildren(...Array.from({ length: this.term.rows }, () => document.createElement('div')));
    }
  }

  /** Queues a changed row for the live region; only the latest ANNOUNCE_MAX_ROWS are kept. */
  private announce(text: string): void {
    if (!text.trim()) return;
    this.pending.push(text);
    if (this.pending.length > ANNOUNCE_MAX_ROWS) this.pending.shift();
    this.announceTimer ??= setTimeout(() => {
      this.announceTimer = null;
      if (this.live) this.live.textContent = this.pending.join('\n');
      this.pending = [];
    }, ANNOUNCE_INTERVAL_MS);
  }

  /** Cell under a client-space point (for mouse selection), in absolute buffer rows. */
  cellAt(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = this.canvas.width / r.width;
    const sy = this.canvas.height / r.height;
    const x = Math.max(0, Math.min(this.term.cols - 1, Math.floor(((clientX - r.left) * sx) / this.cellW)));
    const y = Math.max(0, Math.min(this.term.rows - 1, Math.floor(((clientY - r.top) * sy) / this.cellH)));
    return { x, y: y + this.term.buf.ybase + this.term.buf.lineBase };
  }

  /** Mouse selection: drag for characters, double click for words, triple for lines, alt+drag for a rectangle. */
  attachSelection(onChange?: (text: string) => void): void {
    let dragging = false;
    this.canvas.addEventListener('mousedown', (e) => {
      const p = this.cellAt(e.clientX, e.clientY);
      const mode = e.altKey ? 'block' : e.detail === 2 ? 'word' : e.detail >= 3 ? 'line' : 'normal';
      this.selection.start(p, mode);
      dragging = true;
      this.render();
    });
    this.canvas.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      this.selection.extend(this.cellAt(e.clientX, e.clientY));
      this.render();
    });
    globalThis.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      onChange?.(this.selection.text(this.term.buf));
    });
  }

  private css(color: number, fallback: string): string {
    if (color === Color.DEFAULT) return fallback;
    if (color & Color.RGB) return `rgb(${(color >> 16) & 255},${(color >> 8) & 255},${color & 255})`;
    return paletteCss(this.theme, color & 255);
  }

  /** Repaints the rows that changed. Returns how many were repainted. */
  render(): number {
    const t = this.term;
    const b = t.buf;
    if (this.canvas.width !== this.cellW * t.cols || this.canvas.height !== this.cellH * t.rows) this.measure();
    let count = 0;
    const selActive = this.selection.active;
    for (let y = 0; y < t.rows; y++) {
      const line = b.line(y);
      const abs = b.lineBase + b.ybase + y;
      const cursorHere = t.modes.cursorVisible && b.y === y ? `c${b.x}${t.cursorStyle}` : '';
      let selKey = '';
      if (selActive) {
        const r = this.selection.range(b);
        if (r && abs >= r.start.y && abs <= r.end.y) selKey = `s${r.start.x},${r.start.y},${r.end.x},${r.end.y},${this.selection.mode}`;
      }
      const key = `${cursorHere}|${selKey}|${t.modes.reverseVideo ? 1 : 0}`;
      const prev = this.drawn[y];
      if (prev && prev.line === line && prev.version === line.version && prev.key === key) continue;
      this.drawRow(line, y, abs);
      this.drawn[y] = { line, version: line.version, key };
      if (this.mirror) {
        const el = this.mirrorRows?.children[y];
        const text = line.text();
        if (el && el.textContent !== text) {
          el.textContent = text;
          this.announce(text);
        }
      }
      count++;
    }
    this.lastRepaint = count;
    return count;
  }

  private drawRow(line: Line, y: number, abs: number): void {
    const c = this.ctx;
    const t = this.term;
    const { cellW, cellH } = this;
    const top = y * cellH;
    const th = this.theme;
    const rv = t.modes.reverseVideo;
    const defFg = rv ? th.background : th.foreground;
    const defBg = rv ? th.foreground : th.background;
    c.save();
    c.fillStyle = defBg;
    c.fillRect(0, top, this.canvas.width, cellH);
    c.beginPath();
    c.rect(0, top, this.canvas.width, cellH);
    c.clip();
    // Draw in row-local coordinates. Double-width lines are scaled 2x across;
    // double-height halves are scaled 2x both ways and clipped to their half.
    c.translate(0, top);
    if (line.attr !== LineAttr.Single) {
      const tall = line.attr !== LineAttr.DoubleWidth;
      c.scale(2, tall ? 2 : 1);
      if (line.attr === LineAttr.DoubleHeightBottom) c.translate(0, -cellH / 2);
    }
    const cols = line.attr === LineAttr.Single ? t.cols : t.cols >> 1;
    for (let x = 0; x < cols; x++) {
      const f = line.fl[x]!;
      if (f & F.SPACER) continue;
      const cells = f & F.WIDE ? 2 : 1;
      let fg = this.css(line.fg[x]!, defFg);
      let bg = this.css(line.bg[x]!, defBg);
      if (f & F.BOLD && line.fg[x]! & Color.PALETTE && (line.fg[x]! & 255) < 8) fg = paletteCss(th, (line.fg[x]! & 255) + 8);
      if (f & F.INVERSE) [fg, bg] = [bg, fg];
      const px = x * cellW;
      if (bg !== defBg) {
        c.fillStyle = bg;
        c.fillRect(px, 0, cellW * cells, cellH);
      }
      if (this.selection.active && this.selection.contains(t.buf, x, abs)) {
        c.fillStyle = th.selection;
        c.fillRect(px, 0, cellW * cells, cellH);
      }
      const text = line.char(x);
      if (text && text !== ' ' && !(f & F.INVISIBLE)) {
        const slot = this.atlas.get(text, (f & F.BOLD) !== 0, (f & F.ITALIC) !== 0, fg, cells);
        c.globalAlpha = f & F.FAINT ? 0.55 : 1;
        c.drawImage(this.atlas.canvas, slot.x, slot.y, slot.w, cellH, px, 0, slot.w, cellH);
        c.globalAlpha = 1;
      }
      const ul = (f & F.UNDERLINE_MASK) >> F.UNDERLINE_SHIFT;
      if (ul || f & F.STRIKE) this.decorate(px, 0, cellW * cells, ul, (f & F.STRIKE) !== 0, fg);
    }
    c.restore();
    // Cursor (drawn unscaled, on top).
    const b = t.buf;
    if (t.modes.cursorVisible && b.y === y) {
      const scale = line.attr === LineAttr.Single ? 1 : 2;
      const px = b.x * cellW * scale;
      c.fillStyle = th.cursor;
      if (t.cursorStyle === 'block') {
        c.globalAlpha = 0.6;
        c.fillRect(px, top, cellW * scale, cellH);
        c.globalAlpha = 1;
      } else if (t.cursorStyle === 'underline') c.fillRect(px, top + cellH - 2 * this.dpr, cellW * scale, 2 * this.dpr);
      else c.fillRect(px, top, 2 * this.dpr, cellH);
    }
  }

  private decorate(px: number, top: number, w: number, ul: number, strike: boolean, color: string): void {
    const c = this.ctx;
    const lw = Math.max(1, Math.round(this.dpr));
    const yb = top + this.cellH - 2 * lw;
    c.strokeStyle = color;
    c.lineWidth = lw;
    c.beginPath();
    if (ul === 1 || ul === 2) {
      c.moveTo(px, yb + 0.5);
      c.lineTo(px + w, yb + 0.5);
      if (ul === 2) {
        c.moveTo(px, yb - 2 * lw + 0.5);
        c.lineTo(px + w, yb - 2 * lw + 0.5);
      }
    } else if (ul === 3) {
      // Curly: a zigzag with a 4-pixel period.
      const step = 2 * lw;
      for (let x = 0; x <= w; x += step) c.lineTo(px + x, yb + ((x / step) % 2 ? -lw : lw));
    } else if (ul === 4 || ul === 5) {
      c.setLineDash(ul === 4 ? [lw, lw] : [3 * lw, 2 * lw]);
      c.moveTo(px, yb + 0.5);
      c.lineTo(px + w, yb + 0.5);
    }
    if (strike) {
      c.moveTo(px, top + this.cellH / 2);
      c.lineTo(px + w, top + this.cellH / 2);
    }
    c.stroke();
    c.setLineDash([]);
  }

  /** Atlas statistics for the demo's status line. */
  atlasStats(): { hits: number; misses: number } {
    return { hits: this.atlas.hits, misses: this.atlas.misses };
  }
}
