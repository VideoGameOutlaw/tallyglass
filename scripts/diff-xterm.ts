// Differential test against @xterm/headless (a dev-only oracle). Generates
// random control-sequence programs from a fixed seed, runs each through both
// terminals and compares screen text, cursor position and cell attributes.
//   node scripts/diff-xterm.ts [cases] [--show N] [--only GROUP]
import { createRequire } from 'node:module';
import { Terminal } from '../src/terminal.ts';
import { cellAttrs } from '../src/dump.ts';

const require = createRequire(import.meta.url);
const { Terminal: XTerm } = require('@xterm/headless') as typeof import('@xterm/headless');

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}

const CSI = '\x1b[';
type Gen = (r: () => number, cols: number, rows: number) => string;
const int = (r: () => number, n: number): number => Math.floor(r() * n);
const word = (r: () => number): string => 'lorem ipsum dolor sit amet consectetur adipiscing'.split(' ')[int(r, 7)]!;

// Each group is a family of control functions; a program mixes text with one or more groups.
const GROUPS: Record<string, Gen[]> = {
  text: [(r) => word(r) + ' ', (r) => word(r).toUpperCase(), () => '\r\n', () => '\t', () => '\b', () => '\r'],
  cursor: [
    (r, c, w) => `${CSI}${1 + int(r, w + 2)};${1 + int(r, c + 2)}H`,
    (r) => `${CSI}${int(r, 5)}${'ABCD'[int(r, 4)]}`,
    (r, c) => `${CSI}${1 + int(r, c)}G`,
    (r, _c, w) => `${CSI}${1 + int(r, w)}d`,
    (r) => `${CSI}${int(r, 3)}${'EF'[int(r, 2)]}`,
  ],
  erase: [
    (r) => `${CSI}${int(r, 3)}J`, (r) => `${CSI}${int(r, 3)}K`, (r) => `${CSI}${1 + int(r, 6)}X`,
  ],
  edit: [
    (r) => `${CSI}${1 + int(r, 4)}@`, (r) => `${CSI}${1 + int(r, 4)}P`, (r) => `${CSI}${1 + int(r, 3)}L`,
    (r) => `${CSI}${1 + int(r, 3)}M`, (r) => `${CSI}${1 + int(r, 5)}b`, (r) => `${CSI}${r() < 0.5 ? 4 : 4}${r() < 0.5 ? 'h' : 'l'}`,
  ],
  scroll: [
    (r, _c, w) => {
      const top = 1 + int(r, w - 1);
      return `${CSI}${top};${top + 1 + int(r, w - top)}r`;
    },
    () => '\x1bD', () => '\x1bM', () => '\x1bE', (r) => `${CSI}${1 + int(r, 3)}S`, (r) => `${CSI}${1 + int(r, 3)}T`, () => `${CSI}r`,
  ],
  sgr: [
    (r) => `${CSI}${[0, 1, 3, 4, 7, 22, 23, 24, 27][int(r, 9)]}m`,
    (r) => `${CSI}${30 + int(r, 8)};${40 + int(r, 8)}m`,
    (r) => `${CSI}${90 + int(r, 8)}m`,
    (r) => `${CSI}38;5;${int(r, 256)}m`,
    (r) => `${CSI}48;2;${int(r, 256)};${int(r, 256)};${int(r, 256)}m`,
    () => `${CSI}39;49m`,
  ],
  modes: [
    (r) => `${CSI}?7${r() < 0.5 ? 'h' : 'l'}`, (r) => `${CSI}?6${r() < 0.5 ? 'h' : 'l'}`, () => '\x1b7', () => '\x1b8',
    (r) => `${CSI}${int(r, 2) ? 3 : 0}g`, () => '\x1bH',
  ],
  wide: [() => '中文', () => '字', () => 'x中'],
};

function program(r: () => number, cols: number, rows: number, groups: string[]): string {
  let s = '';
  const n = 20 + int(r, 40);
  for (let i = 0; i < n; i++) {
    const g = r() < 0.4 ? 'text' : groups[int(r, groups.length)]!;
    const gens = GROUPS[g]!;
    s += gens[int(r, gens.length)]!(r, cols, rows);
  }
  return s;
}

/** Writes synchronously through xterm.js's internal writeSync so its own exceptions can be caught. */
function writeX(x: InstanceType<typeof XTerm>, s: string): void {
  (x as unknown as { _core: { writeSync(d: string): void } })._core.writeSync(s);
}

interface Diff {
  kind: 'text' | 'cursor' | 'attrs' | 'oracle';
  detail: string;
}

function compare(input: string, cols: number, rows: number): Diff[] {
  const ours = new Terminal({ cols, rows, scrollback: 100 });
  ours.write(input);
  const x = new XTerm({ cols, rows, scrollback: 100, allowProposedApi: true });
  const diffs: Diff[] = [];
  try {
    writeX(x, input);
  } catch (e) {
    x.dispose();
    return [{ kind: 'oracle', detail: `xterm.js threw: ${(e as Error).message}` }];
  }
  const buf = x.buffer.active;
  for (let y = 0; y < rows; y++) {
    const theirs = buf.getLine(buf.baseY + y)!.translateToString(true).replace(/ +$/, "");
    const mine = ours.buf.line(y).text();
    if (theirs !== mine) diffs.push({ kind: 'text', detail: `row ${y + 1}: xterm.js ${JSON.stringify(theirs)} vs ${JSON.stringify(mine)}` });
  }
  if (!diffs.length) {
    // xterm.js shows a pending wrap as x === cols; we keep the cursor on the last column with a flag.
    const xx = Math.min(buf.cursorX, cols - 1);
    if (xx !== ours.buf.x || buf.cursorY !== ours.buf.y) diffs.push({ kind: 'cursor', detail: `xterm.js ${buf.cursorY + 1},${buf.cursorX + 1} vs ${ours.buf.y + 1},${ours.buf.x + 1}` });
    const cell = buf.getNullCell();
    outer: for (let y = 0; y < rows; y++) {
      const line = buf.getLine(buf.baseY + y)!;
      for (let cx = 0; cx < cols; cx++) {
        line.getCell(cx, cell);
        if (cell.getChars() === '' && cell.getWidth() === 0) continue; // wide spacer
        const a = cellAttrs(ours, cx, y);
        const fg = cell.isFgDefault() ? -1 : cell.isFgRGB() ? 0x1000000 + cell.getFgColor() : cell.getFgColor();
        const bg = cell.isBgDefault() ? -1 : cell.isBgRGB() ? 0x1000000 + cell.getBgColor() : cell.getBgColor();
        const t = { bold: !!cell.isBold(), italic: !!cell.isItalic(), underline: !!cell.isUnderline(), inverse: !!cell.isInverse(), fg, bg };
        const blank = cell.getChars() === '' || cell.getChars() === ' ';
        // Blank cells only carry a background; ignore foreground styles there.
        const keys = blank ? (['bg'] as const) : (['bold', 'italic', 'underline', 'inverse', 'fg', 'bg'] as const);
        for (const k of keys) {
          if (a[k] !== t[k]) {
            diffs.push({ kind: 'attrs', detail: `cell ${y + 1},${cx + 1} ${k}: xterm.js ${t[k]} vs ${a[k]}` });
            break outer;
          }
        }
      }
    }
  }
  x.dispose();
  return diffs;
}

const args = process.argv.slice(2);
const cases = Number(args.find((a) => /^\d+$/.test(a)) ?? 2000);
const showAt = args.indexOf('--show');
const show = showAt >= 0 ? Number(args[showAt + 1]) : 0;
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args[onlyAt + 1]! : '';

const groupNames = Object.keys(GROUPS).filter((g) => g !== 'text');
const tally = new Map<string, { runs: number; agree: number; text: number; cursor: number; attrs: number; oracle: number }>();
let shown = 0;
for (let i = 0; i < cases; i++) {
  const r = rng(1000 + i);
  const cols = 8 + int(r, 30);
  const rows = 3 + int(r, 10);
  const group = only || groupNames[i % groupNames.length]!;
  const groups = r() < 0.3 ? groupNames : [group];
  const label = groups.length > 1 ? 'mixed' : group;
  const input = program(r, cols, rows, groups);
  const diffs = compare(input, cols, rows);
  const row = tally.get(label) ?? { runs: 0, agree: 0, text: 0, cursor: 0, attrs: 0, oracle: 0 };
  row.runs++;
  if (!diffs.length) row.agree++;
  else row[diffs[0]!.kind]++;
  tally.set(label, row);
  if (diffs.length && shown < show) {
    shown++;
    console.log(`case ${i} (${label}, ${cols}x${rows}): ${JSON.stringify(input)}\n  ${diffs.map((d) => d.detail).join('\n  ')}`);
  }
}
let total = 0;
let agree = 0;
console.log('group     runs  agree   text cursor attrs oracle-crash');
for (const [g, t] of [...tally].sort()) {
  total += t.runs;
  agree += t.agree;
  console.log(`${g.padEnd(8)} ${String(t.runs).padStart(5)} ${(100 * t.agree / t.runs).toFixed(1).padStart(5)}% ${String(t.text).padStart(6)} ${String(t.cursor).padStart(6)} ${String(t.attrs).padStart(5)} ${String(t.oracle).padStart(6)}`);
}
console.log(`overall: ${agree}/${total} programs identical (${(100 * agree / total).toFixed(1)}%)`);
