// The terminal: parser actions in, screen state out. Control functions follow
// the DEC VT510 reference and xterm's ctlseqs; where they disagree this file
// says which one it follows.
import { Buffer } from './buffer.ts';
import { Charset, charsetFromFinal, mapCharset } from './charsets.ts';
import { F, Line, LineAttr, type Pen } from './line.ts';
import { Parser, type Params, type ParserHandler } from './parser.ts';
import { applySgr } from './sgr.ts';
import { defaultModes, modeState, type Modes, type MouseProtocol } from './modes.ts';
import { handleOsc, settingReport } from './strings.ts';
import { charWidth, joinsCluster } from './unicode.ts';
import { TabStops } from './tabs.ts';
import { Utf8Decoder } from './utf8.ts';

export type { Modes, MouseProtocol } from './modes.ts';

export interface TerminalOptions {
  cols?: number;
  rows?: number;
  /** Lines of history kept for the primary screen (default 1000). */
  scrollback?: number;
  /** Allow OSC 52 to set the clipboard (default false: requests are parsed and counted, never applied). */
  allowClipboardWrite?: boolean;
  /** Bytes the terminal sends back to the host: DSR/DA replies, mouse and focus reports. */
  onData?: (data: string) => void;
  onTitle?: (title: string) => void;
  onBell?: () => void;
  onClipboard?: (selection: string, text: string) => void;
}

export type CursorStyle = 'block' | 'underline' | 'bar';

const ESC = '\x1b';
/** Longest DCS request kept (DECRQSS requests are a few bytes). */
const MAX_DCS = 64;

export class Terminal implements ParserHandler {
  cols: number;
  rows: number;
  readonly normal: Buffer;
  alt: Buffer;
  buf: Buffer;
  pen: Pen = { fg: 0, bg: 0, fl: 0 };
  modes: Modes = defaultModes();
  charsets: Charset[] = [Charset.ASCII, Charset.ASCII, Charset.ASCII, Charset.ASCII];
  gl = 0;
  cursorStyle: CursorStyle = 'block';
  title = '';
  iconName = '';
  /** OSC 8 targets; a cell's link id (fl >> 16) is index + 1. */
  readonly links: string[] = [];
  /** OSC 52 set-clipboard requests seen (applied only when allowClipboardWrite). */
  clipboardRequests = 0;
  readonly parser: Parser;
  readonly options: TerminalOptions;
  /** OSC 8 target -> link id. */
  readonly linkIds = new Map<string, number>();
  private readonly tabs: TabStops;
  private singleShift = -1;
  private lastChar = 0;
  // The cell written last, so that a following combining mark or emoji
  // modifier can join its grapheme cluster. lastText is filled lazily.
  private lastLine: Line | null = null;
  private lastX = 0;
  private lastCp = 0;
  private readonly decoder = new Utf8Decoder();
  private cpBuf = new Uint32Array(4096);
  /** Data of the DCS string being received, or null when it is not one we answer. */
  private dcs: string | null = null;

  constructor(opts: TerminalOptions = {}) {
    this.options = opts;
    this.cols = Math.max(2, opts.cols ?? 80);
    this.rows = Math.max(1, opts.rows ?? 24);
    this.normal = new Buffer(this.cols, this.rows, opts.scrollback ?? 1000);
    this.alt = new Buffer(this.cols, this.rows, 0);
    this.buf = this.normal;
    this.tabs = new TabStops(this.cols);
    this.parser = new Parser(this);
  }

  get isAltScreen(): boolean {
    return this.buf === this.alt;
  }

  /** Feeds output from the host. Strings are encoded as UTF-8 first. */
  write(data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    // One more slot than bytes: a sequence left incomplete by the previous chunk
    // can turn into U+FFFD before every byte of this chunk decodes to a code point.
    if (this.cpBuf.length < bytes.length + 1) this.cpBuf = new Uint32Array(bytes.length + 1);
    const n = this.decoder.decode(bytes, this.cpBuf);
    this.parser.parse(this.cpBuf, n);
  }

  /** Feeds already-decoded code points (used by the replay inspector). */
  writeCodePoints(cps: Uint32Array, len = cps.length): void {
    this.parser.parse(cps, len);
  }

  private reply(s: string): void {
    this.options.onData?.(s);
  }

  // ---- geometry helpers -------------------------------------------------

  /** Columns usable on the cursor's row: half the width on double-width lines. */
  private rowCols(y: number = this.buf.y): number {
    return this.buf.line(y).attr === LineAttr.Single ? this.cols : this.cols >> 1;
  }

  /** Right edge for printing and CUF: the right margin when the cursor is inside it. */
  private rightEdge(): number {
    const b = this.buf;
    const edge = b.x <= b.right ? b.right : this.cols - 1;
    return Math.min(edge, this.rowCols() - 1);
  }

  private leftEdge(): number {
    return this.buf.x >= this.buf.left ? this.buf.left : 0;
  }

  private inMargins(): boolean {
    const b = this.buf;
    return b.y >= b.top && b.y <= b.bottom && b.x >= b.left && b.x <= b.right;
  }

  private clampX(): void {
    const max = this.rowCols() - 1;
    if (this.buf.x > max) this.buf.x = max;
  }

  // ---- printing -----------------------------------------------------------

  print(data: Uint32Array, start: number, end: number): void {
    const b = this.buf;
    const m = this.modes;
    let i = start;
    while (i < end) {
      const cp = data[i]!;
      // Slow path: anything that may be wide, combining, mapped, inserted or part of a cluster.
      if (cp >= 0x300 || this.gl !== 0 || this.charsets[0] !== Charset.ASCII || this.singleShift >= 0 || m.insert || (this.lastLine && this.lastCp >= 0x300)) {
        this.printChar(cp);
        i++;
        continue;
      }
      // Fast path: a run of narrow characters written straight into the row arrays.
      if (b.pendingWrap && m.autowrap) {
        b.line(b.y).wrapped = true;
        b.x = this.leftEdge();
        this.index();
      }
      b.pendingWrap = false;
      const right = this.rightEdge();
      const max = Math.min(end, i + (right - b.x + 1));
      let j = i + 1;
      while (j < max && data[j]! < 0x300) j++;
      const n = j - i;
      const x = b.x;
      const line = b.line(b.y);
      line.fixWideEdges(x, x + n, this.pen.bg);
      line.cp.set(data.subarray(i, j), x);
      line.fg.fill(this.pen.fg, x, x + n);
      line.bg.fill(this.pen.bg, x, x + n);
      line.fl.fill(this.pen.fl, x, x + n);
      if (line.clusters) for (let k = x; k < x + n; k++) line.clusters.delete(k);
      line.version++;
      this.lastLine = line;
      this.lastX = x + n - 1;
      this.lastCp = data[j - 1]!;
      this.lastChar = this.lastCp;
      b.x = x + n;
      if (b.x > right) {
        // The last-column flag is set even with DECAWM off (as in xterm); only
        // the wrap itself depends on DECAWM, checked when the next character comes.
        b.x = right;
        b.pendingWrap = true;
      }
      i = j;
    }
  }

  private printChar(cp: number): void {
    const set = this.singleShift >= 0 ? this.charsets[this.singleShift]! : this.charsets[this.gl]!;
    this.singleShift = -1;
    if (cp < 0x80 && set !== Charset.ASCII) cp = mapCharset(set, cp);
    const b = this.buf;
    const last = this.lastLine;
    if (last && (cp >= 0x300 || this.lastCp === 0x200d)) {
      const text = last.char(this.lastX);
      if (joinsCluster(text, cp)) {
        last.setCluster(this.lastX, text + String.fromCodePoint(cp));
        this.lastCp = cp;
        return;
      }
    }
    const w = charWidth(cp);
    if (w === 0) {
      // A combining mark with no cluster to join attaches to the cell left of the cursor.
      let x = b.pendingWrap ? b.x : b.x - 1;
      const line = b.line(b.y);
      if (x >= 0 && line.fl[x]! & F.SPACER) x--;
      if (x >= 0 && line.cp[x] !== 0) {
        line.setCluster(x, line.char(x) + String.fromCodePoint(cp));
        this.lastLine = line;
        this.lastX = x;
        this.lastCp = cp;
      }
      return;
    }
    if (b.pendingWrap && this.modes.autowrap) {
      b.line(b.y).wrapped = true;
      b.x = this.leftEdge();
      this.index();
    }
    b.pendingWrap = false;
    let right = this.rightEdge();
    if (w === 2 && b.x >= right) {
      if (right <= this.leftEdge()) return; // a one-column region cannot hold it
      if (!this.modes.autowrap) return;
      const line = b.line(b.y);
      line.erase(b.x, b.x + 1, this.pen.bg);
      line.fl[b.x] = F.PAD;
      line.wrapped = true;
      b.x = this.leftEdge();
      this.index();
      right = this.rightEdge();
    }
    const line = b.line(b.y);
    if (this.modes.insert) line.insertCells(b.x, w, right, this.pen.bg);
    line.fixWideEdges(b.x, b.x + w, this.pen.bg);
    line.set(b.x, cp, this.pen, w === 2 ? F.WIDE : 0);
    if (w === 2) line.set(b.x + 1, 0, this.pen, F.SPACER);
    this.lastLine = line;
    this.lastX = b.x;
    this.lastCp = cp;
    this.lastChar = cp;
    b.x += w;
    if (b.x > right) {
      b.x = right;
      b.pendingWrap = true;
    }
  }

  // ---- C0 / C1 controls ---------------------------------------------------

  execute(code: number): void {
    this.lastLine = null;
    this.lastChar = 0;
    const b = this.buf;
    switch (code) {
      case 0x07: this.options.onBell?.(); break;
      case 0x08: // BS
        b.pendingWrap = false;
        if (b.x > this.leftEdge()) b.x--;
        break;
      case 0x09: this.tab(1); break;
      case 0x0a: case 0x0b: case 0x0c:
        this.index();
        if (this.modes.newline) b.x = this.leftEdge();
        b.pendingWrap = false;
        break;
      case 0x0d: b.x = this.leftEdge(); b.pendingWrap = false; break;
      case 0x0e: this.gl = 1; break; // SO
      case 0x0f: this.gl = 0; break; // SI
      case 0x84: this.index(); b.pendingWrap = false; break; // IND
      case 0x85: b.x = this.leftEdge(); this.index(); b.pendingWrap = false; break; // NEL
      case 0x88: this.tabs.set(b.x); break; // HTS
      case 0x8d: this.reverseIndex(); break; // RI
      case 0x8e: this.singleShift = 2; break; // SS2
      case 0x8f: this.singleShift = 3; break; // SS3
      default: break;
    }
  }

  /** IND: down one row, scrolling the region when at its bottom margin. */
  index(): void {
    const b = this.buf;
    if (b.y === b.bottom) {
      if (b.x >= b.left && b.x <= b.right) b.scrollUp(1, this.pen.bg, b === this.normal);
    } else if (b.y < this.rows - 1) b.y++;
  }

  private reverseIndex(): void {
    const b = this.buf;
    b.pendingWrap = false;
    if (b.y === b.top) {
      if (b.x >= b.left && b.x <= b.right) b.scrollDown(1, this.pen.bg);
    } else if (b.y > 0) b.y--;
  }

  private tab(n: number): void {
    const b = this.buf;
    const right = this.rightEdge();
    // At the right edge HT does nothing and keeps a pending wrap, as xterm does.
    if (b.x < right) b.pendingWrap = false;
    b.x = this.tabs.next(b.x, n, right);
  }

  private backTab(n: number): void {
    const b = this.buf;
    const left = this.leftEdge();
    b.pendingWrap = false;
    b.x = this.tabs.prev(b.x, n, left);
  }

  // ---- ESC sequences ------------------------------------------------------

  escDispatch(inter: number, final: number): void {
    this.lastLine = null;
    this.lastChar = 0;
    const ch = String.fromCharCode(final);
    if (inter === 0) {
      switch (ch) {
        case '7': this.saveCursor(); return;
        case '8': this.restoreCursor(); return;
        case 'D': this.execute(0x84); return;
        case 'E': this.execute(0x85); return;
        case 'H': this.execute(0x88); return;
        case 'M': this.reverseIndex(); return;
        case 'N': this.singleShift = 2; return;
        case 'O': this.singleShift = 3; return;
        case 'n': this.gl = 2; return; // LS2
        case 'o': this.gl = 3; return; // LS3
        case 'c': this.fullReset(); return;
        case '=': this.modes.appKeypad = true; return;
        case '>': this.modes.appKeypad = false; return;
        default: return;
      }
    }
    const i = String.fromCharCode(inter & 0xff);
    if (inter <= 0xff && '()*+'.includes(i)) {
      const set = charsetFromFinal(final);
      if (set >= 0) this.charsets['()*+'.indexOf(i)] = set as Charset;
      return;
    }
    if (inter === 0x23) {
      switch (ch) {
        case '8': this.buf.alignmentPattern(); return;
        case '3': this.setLineAttr(LineAttr.DoubleHeightTop); return;
        case '4': this.setLineAttr(LineAttr.DoubleHeightBottom); return;
        case '5': this.setLineAttr(LineAttr.Single); return;
        case '6': this.setLineAttr(LineAttr.DoubleWidth); return;
      }
    }
  }

  private setLineAttr(attr: LineAttr): void {
    const line = this.buf.line(this.buf.y);
    if (attr !== LineAttr.Single && line.attr === LineAttr.Single) line.erase(this.cols >> 1, this.cols, 0);
    line.attr = attr;
    line.version++;
    this.clampX();
  }

  saveCursor(): void {
    const b = this.buf;
    b.saved = {
      x: b.x, y: b.y, pendingWrap: b.pendingWrap, fg: this.pen.fg, bg: this.pen.bg, fl: this.pen.fl,
      originMode: this.modes.origin, charsets: [...this.charsets], gl: this.gl,
    };
  }

  restoreCursor(): void {
    const b = this.buf;
    const s = b.saved;
    if (!s) {
      b.x = 0;
      b.y = 0;
      b.pendingWrap = false;
      this.modes.origin = false;
      this.pen = { fg: 0, bg: 0, fl: this.pen.fl & ~F.STYLE_MASK };
      return;
    }
    b.x = Math.min(s.x, this.cols - 1);
    b.y = Math.min(s.y, this.rows - 1);
    b.pendingWrap = s.pendingWrap;
    this.pen = { fg: s.fg, bg: s.bg, fl: s.fl };
    this.modes.origin = s.originMode;
    this.charsets = [...s.charsets] as Charset[];
    this.gl = s.gl;
  }

  fullReset(): void {
    this.normal.clearAll();
    this.normal.setKittyFlags(0);
    this.normal.kittyStack = [];
    this.alt = new Buffer(this.cols, this.rows, 0);
    for (const buf of [this.normal, this.alt]) {
      buf.x = 0;
      buf.y = 0;
      buf.pendingWrap = false;
      buf.saved = null;
      buf.resetMargins();
    }
    this.buf = this.normal;
    this.softReset();
    this.modes = defaultModes();
    this.tabs.reset(this.cols);
    this.title = '';
    this.cursorStyle = 'block';
    this.dcs = null;
  }

  /** DECSTR. Autowrap stays on, as in xterm (the VT510 manual turns it off). */
  private softReset(): void {
    const m = this.modes;
    m.insert = false;
    m.origin = false;
    m.cursorVisible = true;
    m.appCursor = false;
    m.appKeypad = false;
    m.leftRightMargins = false;
    this.buf.resetMargins();
    this.pen = { fg: 0, bg: 0, fl: 0 };
    this.charsets = [Charset.ASCII, Charset.ASCII, Charset.ASCII, Charset.ASCII];
    this.gl = 0;
    this.singleShift = -1;
    this.buf.saved = null;
  }

  // ---- OSC / DCS ----------------------------------------------------------

  oscDispatch(data: string): void {
    this.lastLine = null;
    handleOsc(this, data);
  }

  /** Only DECRQSS (DCS $ q Pt ST) is answered; other DCS strings are parsed and dropped. */
  dcsHook(p: Params, prefix: number, inter: number, final: number): void {
    this.lastLine = null;
    this.dcs = prefix === 0 && p.length === 0 && inter === 0x24 && final === 0x71 ? '' : null;
  }

  dcsPut(data: Uint32Array, start: number, end: number): void {
    if (this.dcs === null) return;
    if (this.dcs.length + end - start > MAX_DCS) this.dcs = null;
    else this.dcs += String.fromCodePoint(...data.subarray(start, end));
  }

  dcsUnhook(): void {
    if (this.dcs === null) return;
    const setting = settingReport(this, this.dcs);
    this.dcs = null;
    // xterm's convention: 1 = valid request, 0 = invalid (the VT510 manual has them swapped).
    this.reply(setting === null ? `${ESC}P0$r${ESC}\\` : `${ESC}P1$r${setting}${ESC}\\`);
  }

  // ---- CSI ----------------------------------------------------------------

  csiDispatch(p: Params, prefix: number, inter: number, final: number): void {
    this.lastLine = null;
    // REP repeats only a graphic character that came immediately before it
    // (ECMA-48 leaves REP after a control function undefined; xterm ignores it).
    const repeat = this.lastChar;
    this.lastChar = 0;
    const b = this.buf;
    const n = p.get(0, 1);
    const ch = String.fromCharCode(final);
    if (prefix === 0x3f) return this.csiPrivate(p, inter, ch);
    if (prefix === 0x3e) {
      if (ch === 'c' && p.raw(0) <= 0) this.reply(`${ESC}[>0;10;1c`); // DA2: VT100-class, firmware 10, no options
      else if (ch === 'm' && p.raw(0) === 4) this.modes.modifyOtherKeys = Math.max(0, Math.min(2, p.raw(1))); // XTMODKEYS
      else if (ch === 'n' && p.raw(0) === 4) this.modes.modifyOtherKeys = 0;
      else if (ch === 'u' && inter === 0) this.setKittyFlags(this.buf.pushKittyFlags(Math.max(0, p.raw(0))));
      return;
    }
    if (prefix === 0x3c) {
      if (ch === 'u' && inter === 0) this.setKittyFlags(this.buf.popKittyFlags(p.get(0, 1)));
      return;
    }
    if (prefix === 0x3d) {
      if (ch === 'u' && inter === 0) {
        const flags = Math.max(0, p.raw(0));
        const mode = p.get(1, 1);
        const cur = this.buf.kittyFlags;
        if (mode >= 1 && mode <= 3) this.setKittyFlags(mode === 1 ? flags : mode === 2 ? cur | flags : cur & ~flags);
      }
      return;
    }
    if (prefix !== 0) return;
    if (inter === 0x24 && ch === 'p') return this.reportMode(p.raw(0), false);
    if (inter === 0x21 && ch === 'p') return this.softReset();
    if (inter === 0x20 && ch === 'q') {
      const s = p.raw(0) < 0 ? 0 : p.raw(0);
      this.cursorStyle = s <= 2 ? 'block' : s <= 4 ? 'underline' : 'bar';
      this.modes.cursorBlink = s === 0 || s % 2 === 1;
      return;
    }
    if (inter === 0x27 && (ch === '}' || ch === '~')) return this.columnInsertDelete(n, ch === '}');
    if (inter !== 0) return;
    switch (ch) {
      case '@': if (b.x <= b.right && b.x >= b.left) b.line(b.y).insertCells(b.x, n, this.rightEdge(), this.pen.bg); b.pendingWrap = false; break;
      case 'P': if (b.x <= b.right && b.x >= b.left) b.line(b.y).deleteCells(b.x, n, this.rightEdge(), this.pen.bg); b.pendingWrap = false; break;
      case 'A': b.y = Math.max(b.y - n, b.y >= b.top ? b.top : 0); b.pendingWrap = false; break;
      case 'B': case 'e': b.y = Math.min(b.y + n, b.y <= b.bottom ? b.bottom : this.rows - 1); b.pendingWrap = false; this.clampX(); break;
      case 'C': b.x = Math.min(b.x + n, this.rightEdge()); b.pendingWrap = false; break;
      case 'a': b.x = Math.min(b.x + n, this.rowCols() - 1); b.pendingWrap = false; break;
      case 'D': b.x = Math.max(b.x - n, this.leftEdge()); b.pendingWrap = false; break;
      case 'E': b.y = Math.min(b.y + n, b.y <= b.bottom ? b.bottom : this.rows - 1); b.x = this.leftEdge(); b.pendingWrap = false; break;
      case 'F': b.y = Math.max(b.y - n, b.y >= b.top ? b.top : 0); b.x = this.leftEdge(); b.pendingWrap = false; break;
      case 'G': case '`': this.setX(n); break;
      case 'd': this.setY(n); break;
      case 'H': case 'f': this.setY(p.get(0, 1)); this.setX(p.get(1, 1)); break;
      case 'I': this.tab(n); break;
      case 'Z': this.backTab(n); break;
      case 'J': this.eraseDisplay(Math.max(0, p.raw(0))); break;
      case 'K': this.eraseLine(Math.max(0, p.raw(0))); break;
      case 'L': case 'M':
        if (this.inMargins()) {
          const top = b.top;
          b.top = b.y;
          if (ch === 'L') b.scrollDown(n, this.pen.bg);
          else b.scrollUp(n, this.pen.bg, false);
          b.top = top;
          b.x = b.left;
        }
        b.pendingWrap = false;
        break;
      case 'S': b.scrollUp(n, this.pen.bg, false); break;
      case 'T': if (p.length <= 1) b.scrollDown(n, this.pen.bg); break;
      case 'X': b.line(b.y).erase(b.x, b.x + n, this.pen.bg); b.pendingWrap = false; break;
      case 'b':
        if (repeat) for (let k = Math.min(n, this.cols * this.rows); k > 0; k--) this.printChar(repeat);
        this.lastChar = 0; // a second REP has a control function, not a character, before it
        break;
      case 'c': if (p.raw(0) <= 0) this.reply(`${ESC}[?62;22c`); break; // DA1: VT220 with ANSI colour
      case 'g': {
        const m = Math.max(0, p.raw(0));
        if (m === 0) this.tabs.clear(b.x);
        else if (m === 3) this.tabs.clearAll();
        break;
      }
      case 'h': case 'l': this.setAnsiModes(p, ch === 'h'); break;
      case 'm': applySgr(p, this.pen); break;
      case 'n':
        if (p.raw(0) === 5) this.reply(`${ESC}[0n`);
        else if (p.raw(0) === 6) this.reply(`${ESC}[${this.reportY()};${this.reportX()}R`);
        break;
      case 'r': {
        const top = p.get(0, 1) - 1;
        const bottom = Math.min(p.get(1, this.rows), this.rows) - 1;
        if (top < bottom) {
          b.top = top;
          b.bottom = bottom;
          this.home();
        }
        break;
      }
      case 's':
        if (this.modes.leftRightMargins) {
          const left = p.get(0, 1) - 1;
          const right = Math.min(p.get(1, this.cols), this.cols) - 1;
          if (left < right) {
            b.left = left;
            b.right = right;
            this.home();
          }
        } else this.saveCursor();
        break;
      case 'u': if (p.length === 0) this.restoreCursor(); break;
      default: break;
    }
  }

  private csiPrivate(p: Params, inter: number, ch: string): void {
    if (inter === 0x24 && ch === 'p') return this.reportMode(p.raw(0), true);
    if (inter !== 0) return;
    switch (ch) {
      case 'h': case 'l': this.setDecModes(p, ch === 'h'); break;
      case 'J': this.eraseDisplay(Math.max(0, p.raw(0))); break; // DECSED, no protected cells
      case 'K': this.eraseLine(Math.max(0, p.raw(0))); break; // DECSEL
      case 'n': if (p.raw(0) === 6) this.reply(`${ESC}[?${this.reportY()};${this.reportX()};1R`); break; // DECXCPR
      case 'u': this.reply(`${ESC}[?${this.buf.kittyFlags}u`); break; // kitty keyboard flags query
      default: break;
    }
  }

  /** DECIC / DECDC: insert or delete columns inside the scroll region. */
  private columnInsertDelete(n: number, insert: boolean): void {
    if (this.inMargins()) this.buf.insertDeleteColumns(n, insert, this.pen.bg);
  }

  private setKittyFlags(flags: number): void {
    this.buf.setKittyFlags(flags);
    this.modes.kittyFlags = this.buf.kittyFlags;
  }

  private reportY(): number {
    return this.buf.y + 1 - (this.modes.origin ? this.buf.top : 0);
  }

  private reportX(): number {
    return this.buf.x + 1 - (this.modes.origin ? this.buf.left : 0);
  }

  private home(): void {
    const b = this.buf;
    b.x = this.modes.origin ? b.left : 0;
    b.y = this.modes.origin ? b.top : 0;
    b.pendingWrap = false;
  }

  /** CHA / HPA / column part of CUP; relative to the left margin in origin mode. */
  private setX(col: number): void {
    const b = this.buf;
    if (this.modes.origin) b.x = Math.min(b.left + col - 1, b.right);
    else b.x = Math.min(col - 1, this.cols - 1);
    b.pendingWrap = false;
    this.clampX();
  }

  private setY(row: number): void {
    const b = this.buf;
    if (this.modes.origin) b.y = Math.min(b.top + row - 1, b.bottom);
    else b.y = Math.min(row - 1, this.rows - 1);
    b.pendingWrap = false;
    this.clampX();
  }

  private eraseDisplay(mode: number): void {
    this.buf.pendingWrap = false;
    this.buf.eraseDisplay(mode, this.pen.bg);
  }

  private eraseLine(mode: number): void {
    this.buf.pendingWrap = false;
    this.buf.eraseLine(mode, this.pen.bg);
  }

  // ---- modes --------------------------------------------------------------

  private setAnsiModes(p: Params, on: boolean): void {
    for (let i = 0; i < p.length; i++) {
      const m = p.raw(i);
      if (m === 4) this.modes.insert = on;
      else if (m === 20) this.modes.newline = on;
    }
  }

  private setDecModes(p: Params, on: boolean): void {
    const m = this.modes;
    for (let i = 0; i < p.length; i++) {
      switch (p.raw(i)) {
        case 1: m.appCursor = on; break;
        case 5: m.reverseVideo = on; this.touchAll(); break;
        case 6: m.origin = on; this.home(); break;
        case 7: m.autowrap = on; break;
        case 9: m.mouse = on ? 9 : 0; break;
        case 12: m.cursorBlink = on; break;
        case 66: m.appKeypad = on; break; // DECNKM
        case 25: m.cursorVisible = on; break;
        case 47: this.switchScreen(on, false); break;
        case 69:
          m.leftRightMargins = on;
          if (!on) {
            this.buf.left = 0;
            this.buf.right = this.cols - 1;
          }
          break;
        case 1000: case 1002: case 1003: m.mouse = on ? (p.raw(i) as MouseProtocol) : 0; break;
        case 1004: m.focusEvents = on; break;
        case 1006: m.sgrMouse = on; break;
        case 1047:
          if (on) this.switchScreen(true, false);
          else {
            if (this.isAltScreen) this.eraseAll(this.alt);
            this.switchScreen(false, false);
          }
          break;
        case 1048: if (on) this.saveCursor(); else this.restoreCursor(); break;
        case 1049:
          if (on && !this.isAltScreen) {
            this.saveCursor();
            this.switchScreen(true, true);
          } else if (!on && this.isAltScreen) {
            this.switchScreen(false, false);
            this.restoreCursor();
          }
          break;
        case 2004: m.bracketedPaste = on; break;
        default: break;
      }
    }
  }

  private eraseAll(buf: Buffer): void {
    for (let y = 0; y < buf.rows; y++) buf.line(y).reset(this.pen.bg);
  }

  private switchScreen(alt: boolean, clear: boolean): void {
    const target = alt ? this.alt : this.normal;
    if (target === this.buf) return;
    if (alt) {
      this.alt.x = this.buf.x;
      this.alt.y = this.buf.y;
      if (clear) this.eraseAll(this.alt);
    } else {
      this.normal.x = this.alt.x;
      this.normal.y = this.alt.y;
    }
    target.pendingWrap = false;
    this.buf = target;
    this.modes.kittyFlags = target.kittyFlags;
    this.touchAll();
  }

  private touchAll(): void {
    for (let y = 0; y < this.rows; y++) this.buf.line(y).version++;
  }

  /** DECRQM reply: 1 set, 2 reset, 0 not recognised. */
  private reportMode(mode: number, dec: boolean): void {
    this.reply(`${ESC}[${dec ? '?' : ''}${mode};${modeState(this.modes, this.isAltScreen, mode, dec)}$y`);
  }

  // ---- resize -------------------------------------------------------------

  /** Resizes both screens. The primary screen reflows soft-wrapped text; the alternate screen is clipped. */
  resize(cols: number, rows: number): void {
    cols = Math.max(2, Math.floor(cols));
    rows = Math.max(1, Math.floor(rows));
    if (cols === this.cols && rows === this.rows) return;
    this.normal.resize(cols, rows, true);
    this.alt.resize(cols, rows, false);
    this.tabs.resize(cols);
    this.cols = cols;
    this.rows = rows;
    this.lastLine = null;
  }
}
