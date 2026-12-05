// Bugs found in review, each pinned by the smallest input that showed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Terminal } from '../src/terminal.ts';
import { Selection } from '../src/selection.ts';
import { screenLines, allLines } from '../src/dump.ts';
import { F } from '../src/line.ts';
import { term, run, cursor } from './helpers.ts';

test('a UTF-8 sequence broken across write() calls cannot push the last code point of a long chunk out', () => {
  const t = new Terminal({ cols: 100, rows: 60, scrollback: 0 });
  t.write(new Uint8Array([0xe2, 0x82])); // incomplete 3-byte sequence
  t.write(new Uint8Array(5000).fill(0x41)); // longer than the 4096-entry starting buffer
  const text = allLines(t).join('');
  assert.equal([...text].filter((c) => c === 'A').length, 5000);
  assert.equal([...text].filter((c) => c === '�').length, 1);
});

test('ZWJ joins two pictographs into one cell but not a letter after another letter (UAX #29 GB11)', () => {
  const t = term(10, 2);
  t.write('a‍b');
  assert.equal(t.buf.line(0).char(0), 'a‍');
  assert.equal(t.buf.line(0).char(1), 'b');
  assert.deepEqual(cursor(t), [1, 3]);
  const u = term(10, 2);
  u.write('\u{1f469}‍\u{1f467}x');
  assert.equal(u.buf.line(0).char(0), '\u{1f469}‍\u{1f467}');
  assert.equal(u.buf.line(0).char(2), 'x');
});

test('an OSC string longer than the limit is dropped whole, and the parser recovers', () => {
  const titles: string[] = [];
  const t = new Terminal({ cols: 10, rows: 2, onTitle: (s) => titles.push(s) });
  t.write(`\x1b]2;${'x'.repeat((1 << 20) + 10)}\x07ok`);
  assert.deepEqual(titles, []);
  t.write('\x1b]2;short\x1b\\');
  assert.deepEqual(titles, ['short']);
  assert.deepEqual(screenLines(t), ['ok', '']);
});

test('digits after a separator that found the parameter list full are dropped, not appended', () => {
  // 32 parameters fill the list; the 33rd ("1", bold) must not turn the 32nd "0" into "01".
  const t = term(10, 2);
  t.write(`\x1b[${Array(32).fill('0').join(';')};1mX`);
  assert.equal(t.buf.line(0).fl[0]! & F.BOLD, 0);
});

test('DECAWM: the last-column flag is set even with autowrap off, so re-enabling it wraps the next character (xterm)', () => {
  assert.deepEqual(run(9, 3, '\x1b[?7lDIPISCING\x1b[?7hd'), ['DIPISCING', 'd', '']);
  // With autowrap still off the next character overwrites the last column.
  assert.deepEqual(run(9, 3, '\x1b[?7lDIPISCINGd'), ['DIPISCINd', '', '']);
  assert.deepEqual(run(10, 3, '\x1b[?7l\tOR\x1b[?7hC'), ['        OR', 'C', '']);
});

test('selection stays on its text while a full scrollback ring evicts lines, and vanishes with them', () => {
  const t = new Terminal({ cols: 10, rows: 3, scrollback: 5 });
  for (let i = 0; i < 8; i++) t.write(`line${i}\r\n`); // the ring (8 lines) is now full
  const s = new Selection();
  const abs = (row: number): number => t.buf.lineBase + row; // ring index -> absolute line
  s.start({ x: 0, y: abs(2) });
  s.extend({ x: 4, y: abs(2) });
  assert.equal(s.text(t.buf), 'line3');
  t.write('more\r\nmore2\r\n'); // evicts line1 and line2
  assert.equal(s.text(t.buf), 'line3');
  for (let i = 0; i < 6; i++) t.write('x\r\n'); // evicts line3 itself
  assert.equal(s.range(t.buf), null);
  assert.equal(s.text(t.buf), '');
});

test('DECRQSS reports SGR, margins and cursor style; unknown requests are invalid', () => {
  const t = term(20, 10);
  t.write('\x1b[1;4:3;38;5;208;44m\x1bP$qm\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP1$r0;1;4:3;38;5;208;44m\x1b\\');
  t.write('\x1b[0;93m\x1bP$qm\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP1$r0;93m\x1b\\');
  t.write('\x1b[3;7r\x1bP$qr\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP1$r3;7r\x1b\\');
  t.write('\x1b[?69h\x1b[2;15s\x1bP$qs\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP1$r2;15s\x1b\\');
  t.write('\x1b[6 q\x1bP$q q\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP1$r6 q\x1b\\');
  t.write('\x1bP$qx\x1b\\');
  assert.equal(t.sent.at(-1), '\x1bP0$r\x1b\\');
  const n = t.sent.length;
  t.write('\x1bP1;2|other DCS\x1b\\'); // not DECRQSS: no reply
  assert.equal(t.sent.length, n);
});
