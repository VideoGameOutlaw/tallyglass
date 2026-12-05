// Paul Williams' DEC ANSI-compatible parser (vt100.net/emu/dec_ansi_parser),
// run on Unicode code points instead of bytes. The states and the actions
// (print, execute, collect, param, esc_dispatch, csi_dispatch, hook, put,
// unhook, osc_start/put/end) follow the published diagram. Departures:
//   - ':' is a sub-parameter separator (ISO 8613-6 / xterm SGR 38:2::r:g:b)
//     instead of sending the sequence to CSI IGNORE;
//   - BEL also ends an OSC string, as xterm accepts; an OSC string longer than
//     MAX_OSC code points is dropped whole (as xterm.js does) instead of truncated;
//   - code points U+0080..U+009F are the C1 controls; anything at U+00A0 and
//     above prints in GROUND and is string data inside OSC and DCS.

export const State = {
  Ground: 0,
  Escape: 1,
  EscapeIntermediate: 2,
  CsiEntry: 3,
  CsiParam: 4,
  CsiIntermediate: 5,
  CsiIgnore: 6,
  DcsEntry: 7,
  DcsParam: 8,
  DcsIntermediate: 9,
  DcsPassthrough: 10,
  DcsIgnore: 11,
  OscString: 12,
  SosPmApcString: 13,
} as const;
export type State = (typeof State)[keyof typeof State];

export const STATE_NAMES = [
  'ground', 'escape', 'escape intermediate', 'csi entry', 'csi param', 'csi intermediate', 'csi ignore',
  'dcs entry', 'dcs param', 'dcs intermediate', 'dcs passthrough', 'dcs ignore', 'osc string', 'sos/pm/apc string',
] as const;

const MAX_PARAMS = 32;
const MAX_VALUE = 99999;
/** Longest OSC string in code points (4 MiB of buffer); longer strings are discarded, not truncated. */
export const MAX_OSC = 1 << 20;

/** CSI/DCS parameters. A value of -1 means "omitted" (use the default). */
export class Params {
  readonly values = new Int32Array(MAX_PARAMS);
  /** sub[i] is 1 when value i was introduced by ':' (a sub-parameter of the previous value). */
  readonly sub = new Uint8Array(MAX_PARAMS);
  length = 0;

  reset(): void {
    this.length = 0;
  }

  /** Parameter i (top-level index counting sub-parameters too), or `def` when omitted or zero. */
  get(i: number, def: number): number {
    if (i >= this.length) return def;
    const v = this.values[i]!;
    return v <= 0 ? def : v;
  }

  /** Raw value: -1 when omitted. */
  raw(i: number): number {
    return i < this.length ? this.values[i]! : -1;
  }

  toArray(): (number | number[])[] {
    const out: (number | number[])[] = [];
    for (let i = 0; i < this.length; i++) {
      const v = this.values[i]!;
      if (this.sub[i] && out.length) {
        const last = out[out.length - 1]!;
        if (Array.isArray(last)) last.push(v);
        else out[out.length - 1] = [last, v];
      } else out.push(v);
    }
    return out;
  }
}

export interface ParserHandler {
  print(data: Uint32Array, start: number, end: number): void;
  execute(code: number): void;
  /** prefix is the private marker ('?', '>', '<', '=') or 0; intermediates packs up to two bytes, first in the high byte. */
  csiDispatch(params: Params, prefix: number, intermediates: number, final: number): void;
  escDispatch(intermediates: number, final: number): void;
  oscDispatch(data: string): void;
  dcsHook(params: Params, prefix: number, intermediates: number, final: number): void;
  dcsPut(data: Uint32Array, start: number, end: number): void;
  dcsUnhook(): void;
  /** SOS, PM and APC strings are recognised and swallowed; this reports which one ended. */
  stringIgnored?(kind: 'sos' | 'pm' | 'apc'): void;
}

export class Parser {
  state: State = State.Ground;
  readonly params = new Params();
  /** Absolute code-point offset of the first code point of the action being dispatched. */
  actionStart = 0;
  /** Absolute code-point offset just past the action being dispatched. */
  actionEnd = 0;

  private prefix = 0;
  private inter = 0;
  private interCount = 0;
  private paramStarted = false;
  /** Set when a separator found the parameter list full: later digits are dropped, not appended to the last value. */
  private paramOverflow = false;
  // OSC data as code points; a string longer than MAX_OSC is dropped whole.
  private osc = new Uint32Array(256);
  private oscLen = 0;
  private oscOverflow = false;
  private stringKind: 'sos' | 'pm' | 'apc' = 'sos';
  private base = 0; // absolute offset of data[0]
  private seqStart = 0;
  private readonly handler: ParserHandler;

  constructor(handler: ParserHandler) {
    this.handler = handler;
  }

  reset(): void {
    this.state = State.Ground;
    this.clear();
    this.oscStart();
  }

  /** Parses `len` code points of `data`. State carries across calls. */
  parse(data: Uint32Array, len: number = data.length): void {
    const h = this.handler;
    let i = 0;
    while (i < len) {
      const c = data[i]!;
      // Fast path: runs of printable characters in GROUND.
      if (this.state === State.Ground && c >= 0x20 && c !== 0x7f && (c < 0x80 || c > 0x9f)) {
        let j = i + 1;
        while (j < len) {
          const d = data[j]!;
          if (d < 0x20 || d === 0x7f || (d >= 0x80 && d <= 0x9f)) break;
          j++;
        }
        this.actionStart = this.base + i;
        this.actionEnd = this.base + j;
        h.print(data, i, j);
        i = j;
        continue;
      }
      if (this.state === State.DcsPassthrough && (c >= 0x20 && c !== 0x7f && (c < 0x80 || c > 0x9f))) {
        let j = i + 1;
        while (j < len) {
          const d = data[j]!;
          if (d < 0x20 || d === 0x7f || (d >= 0x80 && d <= 0x9f)) break;
          j++;
        }
        h.dcsPut(data, i, j);
        i = j;
        continue;
      }
      this.step(c, this.base + i, data, i);
      i++;
    }
    this.base += len;
  }

  private clear(): void {
    this.params.reset();
    this.prefix = 0;
    this.inter = 0;
    this.interCount = 0;
    this.paramStarted = false;
    this.paramOverflow = false;
  }

  private mark(at: number): void {
    this.actionStart = this.seqStart;
    this.actionEnd = at + 1;
  }

  private enter(s: State, at: number): void {
    // Exit actions.
    if (at >= 0 && (this.state === State.OscString || this.state === State.DcsPassthrough)) this.mark(at);
    if (this.state === State.OscString) this.oscEnd();
    else if (this.state === State.DcsPassthrough) this.handler.dcsUnhook();
    else if (this.state === State.SosPmApcString) this.handler.stringIgnored?.(this.stringKind);
    // Entry actions.
    if (s === State.Escape || s === State.CsiEntry || s === State.DcsEntry) {
      this.clear();
      if (this.state === State.Ground || s === State.Escape || at >= 0) this.seqStart = at;
    } else if (s === State.OscString) this.oscStart();
    this.state = s;
  }

  private oscStart(): void {
    if (this.osc.length > 4096) this.osc = new Uint32Array(256); // give back a large buffer
    this.oscLen = 0;
    this.oscOverflow = false;
  }

  private oscPut(c: number): void {
    if (this.oscOverflow) return;
    if (this.oscLen === MAX_OSC) {
      this.oscOverflow = true;
      return;
    }
    if (this.oscLen === this.osc.length) {
      const grown = new Uint32Array(Math.min(MAX_OSC, this.osc.length * 2));
      grown.set(this.osc);
      this.osc = grown;
    }
    this.osc[this.oscLen++] = c;
  }

  private oscEnd(): void {
    if (!this.oscOverflow) {
      let s = '';
      for (let i = 0; i < this.oscLen; i += 8192) s += String.fromCodePoint(...this.osc.subarray(i, Math.min(this.oscLen, i + 8192)));
      this.handler.oscDispatch(s);
    }
    this.oscStart();
  }

  private execute(c: number, at: number): void {
    this.actionStart = at;
    this.actionEnd = at + 1;
    this.handler.execute(c);
  }

  private collect(c: number): void {
    if (this.interCount < 2) this.inter = (this.inter << 8) | c;
    this.interCount++;
  }

  private param(c: number): void {
    const p = this.params;
    if (c === 0x3b || c === 0x3a) {
      if (!this.paramStarted) {
        // An empty first parameter: record it as omitted.
        if (p.length < MAX_PARAMS) {
          p.values[p.length] = -1;
          p.sub[p.length] = 0;
          p.length++;
        }
      }
      if (p.length < MAX_PARAMS) {
        p.values[p.length] = -1;
        p.sub[p.length] = c === 0x3a ? 1 : 0;
        p.length++;
      } else this.paramOverflow = true;
      this.paramStarted = true;
      return;
    }
    if (this.paramOverflow) return;
    if (!this.paramStarted) {
      p.values[0] = 0;
      p.sub[0] = 0;
      p.length = 1;
      this.paramStarted = true;
    } else if (p.length === 0) return;
    const k = p.length - 1;
    const cur = p.values[k]!;
    const next = (cur < 0 ? 0 : cur) * 10 + (c - 0x30);
    p.values[k] = next > MAX_VALUE ? MAX_VALUE : next;
  }

  private step(c: number, at: number, data: Uint32Array, idx: number): void {
    const h = this.handler;
    // "Anywhere" transitions.
    if (c === 0x18 || c === 0x1a) {
      this.enter(State.Ground, at);
      this.execute(c, at);
      return;
    }
    if (c === 0x1b) {
      this.enter(State.Escape, at);
      return;
    }
    if (c >= 0x80 && c <= 0x9f) {
      switch (c) {
        case 0x90: this.enter(State.DcsEntry, at); return;
        case 0x9b: this.enter(State.CsiEntry, at); return;
        case 0x9c: this.enter(State.Ground, at); return;
        case 0x9d: this.seqStart = at; this.enter(State.OscString, at); return;
        case 0x98: case 0x9e: case 0x9f:
          this.seqStart = at;
          this.enter(State.SosPmApcString, at);
          this.stringKind = c === 0x98 ? 'sos' : c === 0x9e ? 'pm' : 'apc';
          return;
        default:
          this.enter(State.Ground, at);
          this.execute(c, at);
          return;
      }
    }
    const isC0 = c < 0x20;
    switch (this.state) {
      case State.Ground:
        if (isC0) this.execute(c, at);
        // 0x7f is ignored; printables never reach here (fast path).
        else if (c !== 0x7f) {
          this.actionStart = at;
          this.actionEnd = at + 1;
          h.print(data, idx, idx + 1);
        }
        return;
      case State.Escape:
        if (isC0) return this.execute(c, at);
        if (c === 0x7f) return;
        if (c <= 0x2f) {
          this.collect(c);
          this.state = State.EscapeIntermediate;
        } else if (c === 0x5b) this.enter(State.CsiEntry, -1);
        else if (c === 0x5d) this.enter(State.OscString, at);
        else if (c === 0x50) this.enter(State.DcsEntry, -1);
        else if (c === 0x58 || c === 0x5e || c === 0x5f) {
          this.enter(State.SosPmApcString, at);
          this.stringKind = c === 0x58 ? 'sos' : c === 0x5e ? 'pm' : 'apc';
        } else if (c <= 0x7e) {
          this.mark(at);
          h.escDispatch(this.inter, c);
          this.state = State.Ground;
        }
        return;
      case State.EscapeIntermediate:
        if (isC0) return this.execute(c, at);
        if (c <= 0x2f) this.collect(c);
        else if (c <= 0x7e) {
          this.mark(at);
          if (this.interCount <= 2) h.escDispatch(this.inter, c);
          this.state = State.Ground;
        }
        return;
      case State.CsiEntry:
      case State.CsiParam:
      case State.DcsEntry:
      case State.DcsParam: {
        const dcs = this.state === State.DcsEntry || this.state === State.DcsParam;
        const entry = this.state === State.CsiEntry || this.state === State.DcsEntry;
        if (isC0) {
          if (!dcs) this.execute(c, at);
          return;
        }
        if (c === 0x7f) return;
        if (c >= 0x30 && c <= 0x3b) {
          this.param(c);
          this.state = dcs ? State.DcsParam : State.CsiParam;
        } else if (c >= 0x3c && c <= 0x3f) {
          if (entry) {
            this.prefix = c;
            this.state = dcs ? State.DcsParam : State.CsiParam;
          } else this.state = dcs ? State.DcsIgnore : State.CsiIgnore;
        } else if (c <= 0x2f) {
          this.collect(c);
          this.state = dcs ? State.DcsIntermediate : State.CsiIntermediate;
        } else if (c <= 0x7e) this.finish(c, at, dcs);
        else this.state = dcs ? State.DcsIgnore : State.CsiIgnore;
        return;
      }
      case State.CsiIntermediate:
      case State.DcsIntermediate: {
        const dcs = this.state === State.DcsIntermediate;
        if (isC0) {
          if (!dcs) this.execute(c, at);
          return;
        }
        if (c === 0x7f) return;
        if (c <= 0x2f) this.collect(c);
        else if (c <= 0x3f) this.state = dcs ? State.DcsIgnore : State.CsiIgnore;
        else if (c <= 0x7e) this.finish(c, at, dcs);
        return;
      }
      case State.CsiIgnore:
        if (isC0) return this.execute(c, at);
        if (c >= 0x40 && c <= 0x7e) this.state = State.Ground;
        return;
      case State.DcsIgnore:
        return;
      case State.DcsPassthrough:
        if (c !== 0x7f) h.dcsPut(data, idx, idx + 1);
        return;
      case State.OscString:
        if (c === 0x07) {
          this.mark(at);
          this.enter(State.Ground, at);
          return;
        }
        if (isC0 || c === 0x7f) return;
        this.oscPut(c);
        return;
      case State.SosPmApcString:
        return;
    }
  }

  private finish(c: number, at: number, dcs: boolean): void {
    this.mark(at);
    if (this.interCount > 2) {
      this.state = dcs ? State.DcsIgnore : State.Ground;
      return;
    }
    if (dcs) {
      this.handler.dcsHook(this.params, this.prefix, this.inter, c);
      this.state = State.DcsPassthrough;
    } else {
      this.handler.csiDispatch(this.params, this.prefix, this.inter, c);
      this.state = State.Ground;
    }
  }
}
