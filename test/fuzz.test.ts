// Random byte streams, biased towards control sequences, must never throw and
// must leave the screen in a valid state. Seeded, so failures reproduce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Terminal } from '../src/terminal.ts';
import { F } from '../src/line.ts';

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

const PIECES = [
  '\x1b[', '\x1b[?', '\x1b]', '\x1bP', '\x1b(0', '\x1b(B', '\x1b#6', '\x1b#3', '\x1b#5', '\x1b#8', '\x1b7', '\x1b8', '\x1bM', '\x1bD', '\x1bE', '\x1bc',
  '\x07', '\x08', '\t', '\n', '\r', '\x0e', '\x0f', '\x1b\\', '\u009b', '\u0090', '\u009c',
  '中', '文', '😀', 'é', '🇺🇸', '👩‍👧', '‍', 'abc', 'xyz ', '─',
  '?69h', '?6h', '?6l', '?7l', '?7h', '4h', '4l', '?1049h', '?1049l', '?47h', '?1047l', '?2004h',
];
const FINALS = 'ABCDEFGHIJKLMPSTXZ@`abcdefghlmnrsu';

function generate(r: () => number, len: number): Uint8Array {
  const parts: (string | Uint8Array)[] = [];
  let n = 0;
  while (n < len) {
    const k = r();
    let piece: string | Uint8Array;
    if (k < 0.35) piece = PIECES[Math.floor(r() * PIECES.length)]!;
    else if (k < 0.65) {
      const count = Math.floor(r() * 4);
      const params: number[] = [];
      for (let i = 0; i < count; i++) params.push(Math.floor(r() * (r() < 0.8 ? 12 : 300)));
      const sep = r() < 0.1 ? ':' : ';';
      piece = `\x1b[${r() < 0.2 ? '?' : ''}${params.join(sep)}${FINALS[Math.floor(r() * FINALS.length)]}`;
    } else if (k < 0.8) {
      const bytes = new Uint8Array(1 + Math.floor(r() * 6));
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(r() * 256);
      piece = bytes;
    } else piece = String.fromCharCode(0x20 + Math.floor(r() * 95));
    parts.push(piece);
    n += piece.length;
  }
  const enc = new TextEncoder();
  const chunks = parts.map((p) => (typeof p === 'string' ? enc.encode(p) : p));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function checkInvariants(t: Terminal, where: string): void {
  for (const b of [t.normal, t.alt]) {
    assert.ok(b.x >= 0 && b.x < t.cols, `${where}: x ${b.x} out of 0..${t.cols - 1}`);
    assert.ok(b.y >= 0 && b.y < t.rows, `${where}: y ${b.y} out of 0..${t.rows - 1}`);
    assert.ok(b.top >= 0 && (b.top < b.bottom || t.rows === 1) && b.bottom < t.rows, `${where}: bad top/bottom ${b.top}/${b.bottom}`);
    assert.ok(b.left >= 0 && b.left < b.right && b.right < t.cols, `${where}: bad left/right ${b.left}/${b.right}`);
    assert.ok(b.lines.length >= t.rows, `${where}: fewer lines than rows`);
    for (let i = 0; i < b.lines.length; i++) {
      const l = b.lines.get(i);
      assert.equal(l.cols, t.cols, `${where}: line ${i} has ${l.cols} cells`);
      for (let x = 0; x < l.cols; x++) {
        const f = l.fl[x]!;
        if (f & F.WIDE) assert.ok(x + 1 < l.cols && l.fl[x + 1]! & F.SPACER, `${where}: line ${i} wide cell ${x} lacks its spacer`);
        if (f & F.SPACER) assert.ok(x > 0 && l.fl[x - 1]! & F.WIDE, `${where}: line ${i} spacer ${x} lacks its wide cell`);
      }
    }
  }
}

test('random streams never throw and keep the grid valid', () => {
  for (let seed = 1; seed <= 1500; seed++) {
    const r = rng(seed * 7919);
    const t = new Terminal({ cols: 2 + Math.floor(r() * 30), rows: 1 + Math.floor(r() * 12), scrollback: 20 });
    for (let step = 0; step < 6; step++) {
      const data = generate(r, 200);
      // Split at a random point to exercise state that crosses writes.
      const cut = Math.floor(r() * data.length);
      t.write(data.subarray(0, cut));
      t.write(data.subarray(cut));
      checkInvariants(t, `seed ${seed} step ${step}`);
      if (r() < 0.3) {
        t.resize(2 + Math.floor(r() * 30), 1 + Math.floor(r() * 12));
        checkInvariants(t, `seed ${seed} step ${step} after resize`);
      }
    }
  }
});

test('pure random bytes', () => {
  const r = rng(12345);
  const t = new Terminal({ cols: 13, rows: 7 });
  for (let i = 0; i < 200; i++) {
    const bytes = new Uint8Array(512);
    for (let k = 0; k < bytes.length; k++) bytes[k] = Math.floor(r() * 256);
    t.write(bytes);
    checkInvariants(t, `chunk ${i}`);
  }
});

/** Everything a write can change: every line's cells and flags, cursor, margins, modes, pen, title. */
function snapshot(t: Terminal): string {
  const parts: string[] = [];
  for (const b of [t.normal, t.alt]) {
    parts.push(`${b.x},${b.y},${b.pendingWrap},${b.top},${b.bottom},${b.left},${b.right},${b.lineBase}`);
    for (let i = 0; i < b.lines.length; i++) {
      const l = b.lines.get(i);
      const cells: string[] = [];
      for (let x = 0; x < l.cols; x++) cells.push(`${l.char(x)}/${l.fg[x]}/${l.bg[x]}/${l.fl[x]}`);
      parts.push(`${l.wrapped ? 'w' : '-'}${l.attr} ${cells.join(' ')}`);
    }
  }
  parts.push(JSON.stringify(t.modes), JSON.stringify(t.pen), t.title, String(t.isAltScreen), String(t.parser.state));
  return parts.join('\n');
}

test('writing the same bytes in random chunk sizes gives the identical terminal state', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed * 104729);
    const cols = 2 + Math.floor(r() * 30);
    const rows = 1 + Math.floor(r() * 10);
    const data = generate(r, 1200);
    const sent: string[][] = [[], []];
    const whole = new Terminal({ cols, rows, scrollback: 20, onData: (d) => sent[0]!.push(d) });
    whole.write(data);
    const chunked = new Terminal({ cols, rows, scrollback: 20, onData: (d) => sent[1]!.push(d) });
    // Mostly tiny chunks (1-4 bytes, which split UTF-8 sequences and escape
    // sequences), sometimes long ones.
    for (let i = 0; i < data.length;) {
      const n = r() < 0.8 ? 1 + Math.floor(r() * 4) : 1 + Math.floor(r() * 200);
      chunked.write(data.subarray(i, i + n));
      i += n;
    }
    assert.equal(snapshot(chunked), snapshot(whole), `seed ${seed}: chunked write differs`);
    assert.deepEqual(sent[1]!.join(''), sent[0]!.join(''), `seed ${seed}: host replies differ`);
  }
});
