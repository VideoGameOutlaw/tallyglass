// Demo page: replays generated recordings through the terminal core and the
// Canvas renderer, lists the parser actions around the playhead, and lets the
// column count change live to show reflow.
import { Terminal } from '../../src/terminal.ts';
import { Parser, STATE_NAMES, type Params, type ParserHandler } from '../../src/parser.ts';
import { CanvasRenderer } from '../../src/render/canvas.ts';
import { recordings, type Recording } from '../../sessions/index.ts';

interface Action {
  start: number;
  end: number;
  kind: string;
  text: string;
}

const C0 = ['NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'HT', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI',
  'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US'];
const CSI_NAMES: Record<string, string> = {
  A: 'CUU', B: 'CUD', C: 'CUF', D: 'CUB', E: 'CNL', F: 'CPL', G: 'CHA', H: 'CUP', J: 'ED', K: 'EL', L: 'IL', M: 'DL',
  P: 'DCH', S: 'SU', T: 'SD', X: 'ECH', '@': 'ICH', b: 'REP', d: 'VPA', f: 'HVP', h: 'SM', l: 'RM', m: 'SGR', r: 'DECSTBM',
  s: 'DECSLRM/SCOSC', n: 'DSR', c: 'DA',
};

/** Parses a whole recording once and records every action with its code-point range. */
function trace(cps: Uint32Array): Action[] {
  const out: Action[] = [];
  const show = (s: number, e: number): string => {
    let r = '';
    for (let i = s; i < e && r.length < 60; i++) {
      const c = cps[i]!;
      r += c === 0x1b ? 'ESC ' : c < 0x20 ? `${C0[c]} ` : String.fromCodePoint(c);
    }
    return r;
  };
  const push = (kind: string, text?: string): void => {
    out.push({ start: parser.actionStart, end: parser.actionEnd, kind, text: text ?? show(parser.actionStart, parser.actionEnd) });
  };
  const handler: ParserHandler = {
    print: (_d, s, e) => out.push({ start: parser.actionStart, end: parser.actionEnd, kind: 'print', text: show(s, e) }),
    execute: (c) => push('execute', c < 0x20 ? C0[c]! : `C1 ${c.toString(16)}`),
    csiDispatch: (p: Params, prefix, _i, final) => {
      const f = String.fromCharCode(final);
      const name = prefix === 0x3f && (f === 'h' || f === 'l') ? (f === 'h' ? 'DECSET' : 'DECRST') : (CSI_NAMES[f] ?? 'CSI');
      push(name, `${prefix ? String.fromCharCode(prefix) : ''}${JSON.stringify(p.toArray()).slice(1, -1)} ${f}`);
    },
    escDispatch: (inter, final) => push('ESC', `${inter ? String.fromCharCode(inter & 0xff) : ''}${String.fromCharCode(final)}`),
    oscDispatch: (d) => push('OSC', d.slice(0, 60)),
    dcsHook: () => push('DCS hook'),
    dcsPut: () => {},
    dcsUnhook: () => push('DCS unhook'),
  };
  const parser = new Parser(handler);
  parser.parse(cps);
  return out;
}

interface Loaded {
  rec: Recording;
  cps: Uint32Array;
  frameEnds: number[];
  actions: Action[];
}

function load(rec: Recording): Loaded {
  const all: number[] = [];
  const frameEnds: number[] = [];
  for (const f of rec.frames) {
    for (const ch of f.data) all.push(ch.codePointAt(0)!);
    frameEnds.push(all.length);
  }
  const cps = Uint32Array.from(all);
  return { rec, cps, frameEnds, actions: trace(cps) };
}

const recs = new Map(recordings().map((r) => [r.id, r]));
const canvas = document.getElementById('term') as HTMLCanvasElement;
const mirror = document.getElementById('mirror')!;
const status = document.getElementById('status')!;
const actionsEl = document.getElementById('actions')!;
const pos = document.getElementById('pos') as HTMLInputElement;
const colsIn = document.getElementById('cols') as HTMLInputElement;
const colsOut = document.getElementById('colsOut')!;
const playBtn = document.getElementById('play') as HTMLButtonElement;

let cur = load(recs.get('build')!);
let term = new Terminal({ cols: cur.rec.cols, rows: cur.rec.rows, scrollback: 500 });
const renderer = new CanvasRenderer(canvas, term, { mirror, fontSize: 13 });
renderer.attachSelection((text) => {
  if (text) status.textContent = `selected ${text.length} characters`;
});
let frame = 0; // frames fed so far
let fed = 0; // code points fed so far
let clock = 0;
let playing = true;
let last = performance.now();

function feedTo(target: number): void {
  while (frame < target && frame < cur.frameEnds.length) {
    const end = cur.frameEnds[frame]!;
    term.writeCodePoints(cur.cps.subarray(fed, end));
    fed = end;
    frame++;
  }
}

/** Restart the recording and feed it up to frame `target` (used by scrubbing and resizing). */
function seek(target: number): void {
  term = new Terminal({ cols: Number(colsIn.value), rows: cur.rec.rows, scrollback: 500 });
  renderer.setTerminal(term);
  frame = 0;
  fed = 0;
  feedTo(target);
  clock = target > 0 ? cur.rec.frames[target - 1]!.t : 0;
}

function showActions(): void {
  // Find the action at the playhead (the last one that started before `fed`).
  const list = cur.actions;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (list[mid]!.start < fed) lo = mid;
    else hi = mid - 1;
  }
  const from = Math.max(0, lo - 7);
  const items: HTMLElement[] = [];
  for (let i = from; i < Math.min(list.length, from + 12); i++) {
    const a = list[i]!;
    const li = document.createElement('li');
    if (i === lo) li.className = 'now';
    const k = document.createElement('span');
    k.className = 'k';
    k.textContent = a.kind;
    li.append(`${a.start} `, k, ` ${a.text}`);
    items.push(li);
  }
  actionsEl.replaceChildren(...items);
}

function tick(now: number): void {
  const dt = Math.min(100, now - last);
  last = now;
  if (playing) {
    clock += dt;
    let target = frame;
    while (target < cur.rec.frames.length && cur.rec.frames[target]!.t <= clock) target++;
    if (target > frame) feedTo(target);
    if (frame >= cur.rec.frames.length) {
      // Hold the last screen for a moment, then loop.
      if (clock > cur.rec.frames[cur.rec.frames.length - 1]!.t + 2500) seek(0);
    }
  }
  const repainted = renderer.render();
  pos.value = String(Math.round((1000 * frame) / cur.rec.frames.length));
  const atlas = renderer.atlasStats();
  status.textContent = `${term.cols}x${term.rows}, ${term.isAltScreen ? 'alternate screen' : `primary screen, ${term.buf.historyLength} lines of history`}, ` +
    `parser ${STATE_NAMES[term.parser.state]}, ${repainted} rows repainted, glyph atlas ${atlas.misses} glyphs` + (term.title ? `, title "${term.title}"` : '');
  if (playing || repainted) showActions();
  requestAnimationFrame(tick);
}

pos.max = '1000';
pos.addEventListener('input', () => {
  seek(Math.round((Number(pos.value) / 1000) * cur.rec.frames.length));
  showActions();
});
colsIn.addEventListener('input', () => {
  colsOut.textContent = colsIn.value;
  // Resize the live terminal: the primary screen reflows, the alternate screen is clipped.
  term.resize(Number(colsIn.value), cur.rec.rows);
});
playBtn.addEventListener('click', () => {
  playing = !playing;
  playBtn.textContent = playing ? 'Pause' : 'Play';
});
for (const b of document.querySelectorAll<HTMLButtonElement>('button[data-rec]')) {
  b.addEventListener('click', () => {
    for (const o of document.querySelectorAll('button[data-rec]')) o.setAttribute('aria-pressed', String(o === b));
    cur = load(recs.get(b.dataset.rec!)!);
    seek(0);
  });
}
requestAnimationFrame(tick);
