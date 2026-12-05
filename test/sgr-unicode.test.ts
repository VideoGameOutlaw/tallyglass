import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursor, run, term } from './helpers.ts';
import { screenLines } from '../src/dump.ts';
import { Color, F } from '../src/line.ts';
import { charWidth, stringWidth } from '../src/unicode.ts';

const E = '\x1b';
const ul = (fl: number): number => (fl & F.UNDERLINE_MASK) >> F.UNDERLINE_SHIFT;

test('SGR styles set and reset', () => {
  const t = term(20, 1);
  t.write(`${E}[1;2;3;4;5;7;8;9mA${E}[22;23;24;25;27;28;29mB${E}[21mC${E}[4:3mD${E}[0mE`);
  const l = t.buf.line(0);
  const all = F.BOLD | F.FAINT | F.ITALIC | F.BLINK | F.INVERSE | F.INVISIBLE | F.STRIKE;
  assert.equal(l.fl[0]! & all, all);
  assert.equal(ul(l.fl[0]!), 1);
  assert.equal(l.fl[1]! & F.STYLE_MASK, 0);
  assert.equal(ul(l.fl[2]!), 2);
  assert.equal(ul(l.fl[3]!), 3);
  assert.equal(l.fl[4]! & F.STYLE_MASK, 0);
});

test('SGR 16-colour, 256-colour and truecolour in both syntaxes', () => {
  const t = term(20, 1);
  t.write(`${E}[31;42mA${E}[91;102mB${E}[38;5;200;48;5;17mC${E}[38;2;1;2;3;48;2;250;251;252mD${E}[38:2::9:8:7mE${E}[38:5:33mF${E}[39;49mG`);
  const l = t.buf.line(0);
  assert.deepEqual([l.fg[0], l.bg[0]], [Color.palette(1), Color.palette(2)]);
  assert.deepEqual([l.fg[1], l.bg[1]], [Color.palette(9), Color.palette(10)]);
  assert.deepEqual([l.fg[2], l.bg[2]], [Color.palette(200), Color.palette(17)]);
  assert.deepEqual([l.fg[3], l.bg[3]], [Color.rgb(1, 2, 3), Color.rgb(250, 251, 252)]);
  assert.equal(l.fg[4], Color.rgb(9, 8, 7));
  assert.equal(l.fg[5], Color.palette(33));
  assert.deepEqual([l.fg[6], l.bg[6]], [0, 0]);
});

test('parameters after an extended colour still apply', () => {
  const t = term(5, 1);
  t.write(`${E}[38;5;1;1;4mA`);
  const l = t.buf.line(0);
  assert.equal(l.fg[0], Color.palette(1));
  assert.ok(l.fl[0]! & F.BOLD);
  assert.equal(ul(l.fl[0]!), 1);
});

test('character widths: ASCII, CJK, emoji, combining marks', () => {
  assert.equal(charWidth(0x41), 1);
  assert.equal(charWidth(0x4e2d), 2);
  assert.equal(charWidth(0xac00), 2);
  assert.equal(charWidth(0x1f600), 2);
  assert.equal(charWidth(0x0301), 0);
  assert.equal(charWidth(0x200d), 0);
  assert.equal(charWidth(0x2764), 1); // text-presentation by default
  assert.equal(stringWidth('a中😀é'), 6);
});

test('wide characters take two cells and the cursor moves two', () => {
  const t = term(6, 1);
  t.write('a中b');
  const l = t.buf.line(0);
  assert.ok(l.fl[1]! & F.WIDE);
  assert.ok(l.fl[2]! & F.SPACER);
  assert.equal(l.text(), 'a中b');
  assert.deepEqual(cursor(t), [1, 5]);
});

test('a wide character at the last column wraps whole, leaving a blank', () => {
  const t = term(5, 2);
  t.write('abcd中');
  assert.deepEqual(screenLines(t), ['abcd', '中']);
  assert.ok(t.buf.line(0).fl[4]! & F.PAD);
  assert.equal(t.buf.line(0).wrapped, true);
});

test('a wide character at the right margin wraps inside the margins', () => {
  const t = term(8, 2);
  t.write(`${E}[?69h${E}[2;5s${E}[1;4Hx中`);
  assert.deepEqual(screenLines(t), ['   x', ' 中']);
});

test('overwriting half of a wide character erases the other half', () => {
  assert.deepEqual(run(6, 1, `中文${E}[2GX`), [' X文']);
  assert.deepEqual(run(6, 1, `中文${E}[3GX`), ['中X']);
  assert.deepEqual(run(6, 1, `中文${E}[2G${E}[P`), [' 文']);
});

test('combining marks, ZWJ sequences, flags and skin tones share one cell', () => {
  const t = term(10, 1);
  t.write('éx🇺🇸👍🏽👩‍👩‍👧!');
  const l = t.buf.line(0);
  assert.equal(l.char(0), 'é');
  assert.equal(l.char(1), 'x');
  assert.equal(l.char(2), '🇺🇸');
  assert.equal(l.char(4), '👍🏽');
  assert.equal(l.char(6), '👩‍👩‍👧');
  assert.equal(l.char(8), '!');
  assert.deepEqual(cursor(t), [1, 10]);
});

test('two flags in a row are two clusters', () => {
  const t = term(10, 1);
  t.write('🇫🇷🇩🇪');
  assert.equal(t.buf.line(0).char(0), '🇫🇷');
  assert.equal(t.buf.line(0).char(2), '🇩🇪');
});

test('a combining mark after cursor movement joins the cell left of the cursor', () => {
  const t = term(10, 1);
  t.write(`ab${E}[1C${E}[1D̈`);
  assert.equal(t.buf.line(0).char(1), 'b̈');
});
