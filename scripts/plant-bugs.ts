// Plants realistic bugs one at a time in a scratch copy of the sources and
// checks that the test suite catches every one of them.
//   node scripts/plant-bugs.ts
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

interface Bug {
  name: string;
  file: string;
  find: string;
  replace: string;
}

const bugs: Bug[] = [
  {
    name: 'pending-wrap flag not cleared by cursor movement (CUB)',
    file: 'src/terminal.ts',
    find: "case 'D': b.x = Math.max(b.x - n, this.leftEdge()); b.pendingWrap = false; break;",
    replace: "case 'D': b.x = Math.max(b.x - n, this.leftEdge()); break;",
  },
  {
    name: 'scroll region ignored by index at the bottom margin',
    file: 'src/terminal.ts',
    find: '    if (b.y === b.bottom) {\n      if (b.x >= b.left && b.x <= b.right) b.scrollUp(',
    replace: '    if (b.y === this.rows - 1) {\n      if (b.x >= b.left && b.x <= b.right) b.scrollUp(',
  },
  {
    name: 'wide character split at the right margin',
    file: 'src/terminal.ts',
    find: 'if (w === 2 && b.x >= right) {',
    replace: 'if (w === 2 && b.x > right) {',
  },
  {
    name: 'SGR 38;5 parsed as 38;2',
    file: 'src/sgr.ts',
    find: '  const kind = p.raw(i + 1);\n  if (kind === 5) {',
    replace: '  const kind = p.raw(i + 1) === 5 ? 2 : p.raw(i + 1);\n  if (kind === 5) {',
  },
  {
    name: 'erase in line not using the current background',
    file: 'src/buffer.ts',
    find: '      line.erase(this.x, this.cols, bg);\n      line.wrapped = false;',
    replace: '      line.erase(this.x, this.cols, 0);\n      line.wrapped = false;',
  },
  {
    name: 'reflow treats wide characters as one column',
    file: 'src/buffer.ts',
    find: 'const need = wide && cols > 1 ? 2 : 1;',
    replace: 'const need = 1;',
  },
  {
    name: 'UTF-8 decoder accepts overlong 4-byte sequences',
    file: 'src/utf8.ts',
    find: '          if (b === 0xf0) this.lower = 0x90; // no overlong 4-byte forms\n',
    replace: '',
  },
  {
    name: 'DCH leaves a stale spacer that erases the moved wide character',
    file: 'src/line.ts',
    find: '    this.erase(right + 1 - n, right + 1, bg, false);',
    replace: '    this.erase(right + 1 - n, right + 1, bg);',
  },
  {
    name: 'UTF-8 output buffer one slot short after a sequence broken across writes',
    file: 'src/terminal.ts',
    find: 'if (this.cpBuf.length < bytes.length + 1) this.cpBuf = new Uint32Array(bytes.length + 1);',
    replace: 'if (this.cpBuf.length < bytes.length) this.cpBuf = new Uint32Array(bytes.length);',
  },
  {
    name: 'ZWJ joins any character after it',
    file: 'src/unicode.ts',
    find: 'if (last === ZWJ) return isPictographic(cp) && isPictographic(prev.codePointAt(0)!);',
    replace: 'if (last === ZWJ) return true;',
  },
  {
    name: 'overlong OSC string dispatched truncated',
    file: 'src/parser.ts',
    find: '    if (!this.oscOverflow) {',
    replace: '    {',
  },
  {
    name: 'digits after a full parameter list appended to the last value',
    file: 'src/parser.ts',
    find: '    if (this.paramOverflow) return;\n',
    replace: '',
  },
  {
    name: 'last-column flag only set while DECAWM is on',
    file: 'src/terminal.ts',
    find: '        b.x = right;\n        b.pendingWrap = true;',
    replace: '        b.x = right;\n        if (m.autowrap) b.pendingWrap = true;',
  },
  {
    name: 'ring eviction not counted, so selections drift',
    file: 'src/buffer.ts',
    find: 'if (this.lines.push(recycled ?? new Line(this.cols, bg))) this.lineBase++;',
    replace: 'this.lines.push(recycled ?? new Line(this.cols, bg));',
  },
  {
    name: 'DECRQSS never recognised',
    file: 'src/terminal.ts',
    find: "this.dcs = prefix === 0 && p.length === 0 && inter === 0x24 && final === 0x71 ? '' : null;",
    replace: 'this.dcs = null;',
  },
  {
    name: 'kitty flag 1 ignored for ctrl keys',
    file: 'src/keys.ts',
    find: "if (kitty && (e.key === 'Escape' || e.alt || e.ctrl || e.meta || (named && mod > 1))) {",
    replace: "if (kitty && (e.key === 'Escape' || e.alt || e.meta || (named && mod > 1))) {",
  },
  {
    name: 'one chunk of a split write dropped at a code-point boundary',
    file: 'src/utf8.ts',
    find: '      if (--this.need === 0) out[n++] = this.cp;',
    replace: '      if (--this.need === 0 && i > 0) out[n++] = this.cp;',
  },
];

// Scratch goes to the system temp folder (set TMPDIR to move it).
const scratch = mkdtempSync(join(tmpdir(), 'tallyglass-plant-'));
let failures = 0;
try {
  for (const bug of bugs) {
    const dir = join(scratch, 'tree');
    rmSync(dir, { recursive: true, force: true });
    for (const d of ['src', 'test', 'sessions']) cpSync(join(root, d), join(dir, d), { recursive: true });
    cpSync(join(root, 'package.json'), join(dir, 'package.json'));
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
    const path = join(dir, bug.file);
    const src = readFileSync(path, 'utf8');
    if (!src.includes(bug.find)) {
      console.log(`SKIPPED  ${bug.name}: pattern not found (the source changed; update the script)`);
      failures++;
      continue;
    }
    writeFileSync(path, src.replace(bug.find, bug.replace));
    const res = spawnSync(process.execPath, ['--test', '--test-reporter=dot', ...['parser', 'controls', 'sgr-unicode', 'modes', 'reflow', 'scenes', 'fuzz', 'keys', 'regressions'].map((t) => `test/${t}.test.ts`)], { cwd: dir, encoding: 'utf8' });
    const caught = res.status !== 0;
    console.log(`${caught ? 'CAUGHT ' : 'MISSED '}  ${bug.name}${caught ? '' : ' -- no test failed'}`);
    if (!caught) failures++;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failures ? `${failures} planted bug(s) not caught` : `all ${bugs.length} planted bugs caught`);
process.exit(failures ? 1 : 0);
