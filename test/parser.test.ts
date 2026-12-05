import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Parser, type Params, type ParserHandler } from '../src/parser.ts';
import { Utf8Decoder } from '../src/utf8.ts';

function record(input: string): string[] {
  const log: string[] = [];
  const h: ParserHandler = {
    print: (d, s, e) => log.push(`print ${String.fromCodePoint(...d.subarray(s, e))}`),
    execute: (c) => log.push(`exec ${c.toString(16)}`),
    csiDispatch: (p: Params, prefix, inter, final) =>
      log.push(`csi ${prefix ? String.fromCharCode(prefix) : ''}${JSON.stringify(p.toArray())}${inter ? ' i=' + inter.toString(16) : ''} ${String.fromCharCode(final)}`),
    escDispatch: (inter, final) => log.push(`esc ${inter ? inter.toString(16) + ' ' : ''}${String.fromCharCode(final)}`),
    oscDispatch: (d) => log.push(`osc ${d}`),
    dcsHook: (p, prefix, inter, final) => log.push(`hook ${prefix ? String.fromCharCode(prefix) : ''}${JSON.stringify(p.toArray())} ${inter ? inter.toString(16) + ' ' : ''}${String.fromCharCode(final)}`),
    dcsPut: (d, s, e) => log.push(`put ${String.fromCodePoint(...d.subarray(s, e))}`),
    dcsUnhook: () => log.push('unhook'),
    stringIgnored: (k) => log.push(`ignored ${k}`),
  };
  const p = new Parser(h);
  const cps = Uint32Array.from([...input].map((c) => c.codePointAt(0)!));
  p.parse(cps);
  return log;
}

test('CSI parameters, defaults, private marker and intermediates', () => {
  assert.deepEqual(record('\x1b[1;22H'), ['csi [1,22] H']);
  assert.deepEqual(record('\x1b[;5H'), ['csi [-1,5] H']);
  assert.deepEqual(record('\x1b[m'), ['csi [] m']);
  assert.deepEqual(record('\x1b[?1049h'), ['csi ?[1049] h']);
  assert.deepEqual(record('\x1b[2 q'), ['csi [2] i=20 q']);
  assert.deepEqual(record('\x1b[?2004$p'), ['csi ?[2004] i=24 p']);
});

test('colon sub-parameters stay attached to their parameter', () => {
  assert.deepEqual(record('\x1b[38:2::10:20:30;1m'), ['csi [[38,2,-1,10,20,30],1] m']);
  assert.deepEqual(record('\x1b[4:3m'), ['csi [[4,3]] m']);
});

test('a private marker after a parameter sends the sequence to CSI IGNORE', () => {
  assert.deepEqual(record('\x1b[1?hA'), ['print A']);
});

test('C0 controls inside a CSI sequence execute without breaking it', () => {
  assert.deepEqual(record('\x1b[2\r;3H'), ['exec d', 'csi [2,3] H']);
});

test('CAN aborts a sequence; ESC restarts one', () => {
  assert.deepEqual(record('\x1b[12\x18A'), ['exec 18', 'print A']);
  assert.deepEqual(record('\x1b[12\x1b[3m'), ['csi [3] m']);
});

test('8-bit C1 code points act as their 7-bit forms', () => {
  assert.deepEqual(record('\u009b5A\u009d0;t\u009c\u0084'), ['csi [5] A', 'osc 0;t', 'exec 84']);
});

test('OSC ends at BEL or at ST, and keeps Unicode text', () => {
  assert.deepEqual(record('\x1b]2;héllo ✓\x07x'), ['osc 2;héllo ✓', 'print x']);
  assert.deepEqual(record('\x1b]0;a\x1b\\'), ['osc 0;a', 'esc \\']);
});

test('DCS hook, passthrough and unhook', () => {
  assert.deepEqual(record('\x1bP1$qm\x1b\\'), ['hook [1] 24 q', 'put m', 'unhook', 'esc \\']);
});

test('SOS, PM and APC strings are swallowed', () => {
  assert.deepEqual(record('\x1b_secret\x1b\\\x1b^pm\x1b\\\x1bXsos\x1b\\ok'), ['ignored apc', 'esc \\', 'ignored pm', 'esc \\', 'ignored sos', 'esc \\', 'print ok']);
});

test('escape sequences with intermediates', () => {
  assert.deepEqual(record('\x1b(0\x1b#8\x1b7'), ['esc 28 0', 'esc 23 8', 'esc 7']);
});

test('DEL is ignored everywhere and huge parameters are capped', () => {
  assert.deepEqual(record('a\x7fb'), ['print a', 'print b']);
  assert.deepEqual(record('\x1b[99999999999A'), ['csi [99999] A']);
});

test('parser state survives chunk boundaries', () => {
  const log: string[] = [];
  const p = new Parser({
    print: () => {}, execute: () => {}, escDispatch: () => {}, oscDispatch: (d) => log.push(d),
    csiDispatch: (ps, _p, _i, f) => log.push(`${JSON.stringify(ps.toArray())}${String.fromCharCode(f)}`),
    dcsHook: () => {}, dcsPut: () => {}, dcsUnhook: () => {},
  });
  for (const ch of '\x1b[12;3H\x1b]2;ti\x07') p.parse(Uint32Array.of(ch.codePointAt(0)!));
  assert.deepEqual(log, ['[12,3]H', '2;ti']);
});

function decode(bytes: number[], chunks = 1): number[] {
  const d = new Utf8Decoder();
  const out = new Uint32Array(64);
  const res: number[] = [];
  const size = Math.ceil(bytes.length / chunks);
  for (let i = 0; i < bytes.length; i += size) {
    const n = d.decode(Uint8Array.from(bytes.slice(i, i + size)), out);
    res.push(...out.subarray(0, n));
  }
  res.push(...out.subarray(0, d.flush(out)));
  return res;
}

test('UTF-8 decodes multi-byte sequences, also when split across writes', () => {
  const bytes = [...new TextEncoder().encode('aé中😀')];
  const want = [0x61, 0xe9, 0x4e2d, 0x1f600];
  assert.deepEqual(decode(bytes), want);
  assert.deepEqual(decode(bytes, bytes.length), want);
});

test('invalid UTF-8 becomes U+FFFD per maximal subpart', () => {
  const R = 0xfffd;
  assert.deepEqual(decode([0xe2, 0x82, 0x41]), [R, 0x41]); // truncated 3-byte sequence
  assert.deepEqual(decode([0xc0, 0xaf]), [R, R]); // overlong
  assert.deepEqual(decode([0xed, 0xa0, 0x80]), [R, R, R]); // surrogate
  assert.deepEqual(decode([0xf0, 0x80, 0x80]), [R, R, R]); // overlong 4-byte
  assert.deepEqual(decode([0xf5, 0x41]), [R, 0x41]);
  assert.deepEqual(decode([0x80, 0xbf]), [R, R]); // lone continuation bytes
  assert.deepEqual(decode([0xf0, 0x9f, 0x98]), [R]); // truncated at end of stream
});
