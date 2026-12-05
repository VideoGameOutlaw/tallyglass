// Throughput in MB/s for three generated streams, for Tallyglass and (when
// installed) @xterm/headless. Each run feeds the stream in 64 KiB chunks to a
// fresh 120x40 terminal; the best of several runs is reported.
//   node scripts/bench.ts [--quick]
import { createRequire } from 'node:module';
import { Terminal } from '../src/terminal.ts';
import { topStream } from '../sessions/index.ts';

const quick = process.argv.includes('--quick');
const MB = 1024 * 1024;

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

function plainText(bytes: number): string {
  const r = rng(1);
  const words = 'the quick brown fox jumps over lazy dog terminal emulator parser screen buffer'.split(' ');
  const parts: string[] = [];
  let n = 0;
  while (n < bytes) {
    let line = '';
    const len = 20 + Math.floor(r() * 100);
    while (line.length < len) line += words[Math.floor(r() * words.length)] + ' ';
    parts.push(line, '\r\n');
    n += line.length + 2;
  }
  return parts.join('');
}

function sgrHeavy(bytes: number): string {
  const r = rng(2);
  const parts: string[] = [];
  let n = 0;
  while (n < bytes) {
    const k = r();
    const word = 'value' + Math.floor(r() * 1000);
    const seq = k < 0.3 ? `\x1b[38;5;${Math.floor(r() * 256)}m` : k < 0.6 ? `\x1b[38;2;${Math.floor(r() * 256)};${Math.floor(r() * 256)};${Math.floor(r() * 256)}m` : k < 0.8 ? `\x1b[1;4;${30 + Math.floor(r() * 8)}m` : '\x1b[0m';
    const piece = seq + word + (r() < 0.1 ? '\r\n' : ' ');
    parts.push(piece);
    n += piece.length;
  }
  return parts.join('');
}

const target = quick ? 2 * MB : 16 * MB;
const enc = new TextEncoder();
const streams: [string, Uint8Array][] = [
  ['plain text', enc.encode(plainText(target))],
  ['SGR-heavy', enc.encode(sgrHeavy(target))],
  ['cursor-heavy (top-like)', enc.encode(topStream(quick ? 120 : 900))],
];

function chunks(data: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < data.length; i += 65536) out.push(data.subarray(i, i + 65536));
  return out;
}

function bestOf(runs: number, fn: () => void): number {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

let XTerm: (new (o: object) => { _core: { writeSync(d: Uint8Array): void }; dispose(): void }) | null = null;
try {
  XTerm = createRequire(import.meta.url)('@xterm/headless').Terminal;
} catch {
  XTerm = null;
}

const runs = quick ? 2 : 5;
console.log(`Node ${process.version}, ${runs} runs each, best run reported, 120x40 terminal, 1000 lines scrollback`);
console.log('stream                     size     tallyglass    @xterm/headless');
for (const [name, data] of streams) {
  const parts = chunks(data);
  const ours = bestOf(runs, () => {
    const t = new Terminal({ cols: 120, rows: 40, scrollback: 1000 });
    for (const c of parts) t.write(c);
  });
  let theirs = '';
  if (XTerm) {
    const Ctor = XTerm;
    // writeSync bypasses xterm.js's time-sliced write queue so both sides do the same work.
    const ms = bestOf(runs, () => {
      const x = new Ctor({ cols: 120, rows: 40, scrollback: 1000, allowProposedApi: true });
      for (const c of parts) x._core.writeSync(c);
      x.dispose();
    });
    theirs = `${(data.length / MB / (ms / 1000)).toFixed(1).padStart(8)} MB/s`;
  }
  console.log(`${name.padEnd(26)} ${(data.length / MB).toFixed(1).padStart(5)} MB ${(data.length / MB / (ours / 1000)).toFixed(1).padStart(8)} MB/s ${theirs}`);
}
