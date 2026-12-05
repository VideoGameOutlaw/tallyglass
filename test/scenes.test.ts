// vttest-style scenes: scripted sequences whose final screens are compared
// with golden text dumps in test/golden. Each golden was checked by hand
// against the VT510 manual / xterm ctlseqs before it was committed.
// Regenerate after an intended change with: UPDATE_GOLDEN=1 node --test test/scenes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Terminal } from '../src/terminal.ts';
import { goldenDump } from '../src/dump.ts';
import { recordings } from '../sessions/index.ts';

const E = '\x1b';
const CSI = `${E}[`;

interface Scene {
  name: string;
  cols: number;
  rows: number;
  input: string;
}

const scenes: Scene[] = [
  {
    // vttest 1: a border of '*' and '+' drawn with CUP, CUF, CUB, CUU, CUD, IND and RI.
    name: 'cursor-border',
    cols: 20,
    rows: 8,
    input: `${E}#8${CSI}2;2H${CSI}J${CSI}1;1H${CSI}1J` + // DECALN, then clear all but row 1 and the left part
      `${CSI}2J${CSI}1;1H${'*'.repeat(20)}` +
      Array.from({ length: 6 }, (_, i) => `${CSI}${i + 2};1H*${CSI}${i + 2};20H*`).join('') +
      `${CSI}8;1H${'*'.repeat(20)}` +
      `${CSI}3;3H${'+'.repeat(16)}${CSI}4;3H+${CSI}12C+${CSI}5;3H+${CSI}5;18H+${CSI}6;3H${'+'.repeat(16)}` +
      `${CSI}4;6HE${CSI}DD${CSI}2CF${CSI}AA${CSI}BG${E}M${E}D`,
  },
  {
    // Autowrap at the last column, DECAWM off, and the deferred wrap flag.
    name: 'autowrap-edges',
    cols: 10,
    rows: 6,
    input: `0123456789ABC\r\n` + // wraps after 9
      `${CSI}?7lnowrap-overwrite-tail${CSI}?7h\r\n` + // last column overwritten repeatedly
      `abcdefghij${CSI}KZ\r\n` + // EL at pending wrap erases the last column, Z overwrites it
      `klmnopqrst\r\nend`, // CR clears the pending wrap: no blank row
  },
  {
    // A scroll region with left/right margins: only the rectangle moves.
    name: 'scroll-region-margins',
    cols: 12,
    rows: 7,
    input: Array.from({ length: 7 }, (_, i) => `${CSI}${i + 1};1H${String.fromCharCode(65 + i).repeat(12)}`).join('') +
      `${CSI}?69h${CSI}2;6r${CSI}4;9s${CSI}6;4H\n\n${CSI}2;4H${E}M${CSI}4;4H${CSI}L${CSI}5;6H${CSI}P${CSI}3;4Hxyzwrap!`,
  },
  {
    // Origin mode: CUP is relative to the region, CPR reports relative coordinates, the cursor cannot leave.
    name: 'origin-mode',
    cols: 12,
    rows: 6,
    input: `${CSI}2;5r${CSI}?6h${CSI}1;1H1${CSI}4;1H4${CSI}9;9H*${CSI}?6l${CSI}6;1Houtside${CSI}r`,
  },
  {
    // Wide characters at the right margin and against narrow overwrites.
    name: 'wide-right-margin',
    cols: 9,
    rows: 6,
    input: `abcdefgh中\r\n` + // 中 does not fit at column 9: wraps whole
      `${CSI}?69h${CSI}3;7s${CSI}3;6Hx文z${CSI}?69l` + // inside margins 3..7: 文 wraps to column 3
      `${CSI}5;1H中文字${CSI}5;2H!${CSI}5;5H${CSI}2@` + // overwrite a right half, insert into a wide char
      `${CSI}6;1H😀👍🏽é`,
  },
  {
    // Double-width and double-height lines, with the cursor limited to half the columns.
    name: 'double-width-lines',
    cols: 16,
    rows: 6,
    input: `${E}#3Top half${CSI}2;1H${E}#4Bottom half${CSI}3;1H${E}#6Wide line that is too long${CSI}4;1H${E}#5single 0123456789AB${CSI}3;99H<`,
  },
  {
    // Insert/replace mode, ICH/DCH/ECH/REP and tab stops.
    name: 'editing',
    cols: 20,
    rows: 5,
    input: `The quick brown fox\r${CSI}4C${CSI}4hvery ${CSI}4l\r\n` +
      `abcdefghijklmnop${CSI}5G${CSI}3P${CSI}10G${CSI}2X\r\n` +
      `=${CSI}9b|\r\n` +
      `${CSI}3g${CSI}5G${E}H${CSI}12G${E}H\rA\tB\tC\tD`,
  },
];

const dir = new URL('./golden/', import.meta.url);

function check(name: string, actual: string): void {
  const file = new URL(`${name}.txt`, dir);
  if (process.env.UPDATE_GOLDEN || !existsSync(file)) writeFileSync(file, actual);
  assert.equal(actual, readFileSync(file, 'utf8'), `scene ${name} differs from golden`);
}

for (const s of scenes) {
  test(`scene: ${s.name}`, () => {
    const t = new Terminal({ cols: s.cols, rows: s.rows });
    t.write(s.input);
    check(s.name, goldenDump(t));
  });
}

for (const rec of recordings()) {
  test(`recording final screen: ${rec.id}`, () => {
    const t = new Terminal({ cols: rec.cols, rows: rec.rows });
    for (const f of rec.frames) t.write(f.data);
    check(`recording-${rec.id}`, goldenDump(t));
  });
}
