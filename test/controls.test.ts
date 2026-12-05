// One test per control function, with the expected screen written from the
// VT510 manual and xterm's ctlseqs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursor, run, term } from './helpers.ts';
import { screenLines } from '../src/dump.ts';
import { Color, F, LineAttr } from '../src/line.ts';

const E = '\x1b';

test('CUP is 1-based, defaults to home and clamps to the screen', () => {
  const t = term(10, 5);
  t.write(`${E}[3;4HX${E}[HY${E}[99;99HZ`);
  assert.deepEqual(screenLines(t), ['Y', '', '   X', '', '         Z']);
  assert.deepEqual(cursor(t), [5, 10]);
});

test('CUU/CUD/CUF/CUB move by n, treat 0 as 1 and stop at the edges', () => {
  const t = term(10, 5);
  t.write(`${E}[3;3H${E}[0A`);
  assert.deepEqual(cursor(t), [2, 3]);
  t.write(`${E}[9B`);
  assert.deepEqual(cursor(t), [5, 3]);
  t.write(`${E}[4C`);
  assert.deepEqual(cursor(t), [5, 7]);
  t.write(`${E}[20D`);
  assert.deepEqual(cursor(t), [5, 1]);
  t.write(`${E}[2E`); // CNL at the bottom stays on the last row
  assert.deepEqual(cursor(t), [5, 1]);
  t.write(`${E}[1;5H${E}[2F`); // CPL
  assert.deepEqual(cursor(t), [1, 1]);
});

test('CHA, HPA, VPA, HPR and VPR', () => {
  const t = term(10, 5);
  t.write(`${E}[7G`);
  assert.deepEqual(cursor(t), [1, 7]);
  t.write(`${E}[3d${E}[2\``);
  assert.deepEqual(cursor(t), [3, 2]);
  t.write(`${E}[3a${E}[1e`);
  assert.deepEqual(cursor(t), [4, 5]);
});

test('CR, LF and BS', () => {
  assert.deepEqual(run(10, 3, 'abc\r\ndef\bX\rY'), ['abc', 'YeX', '']);
  const t = term(10, 3);
  t.write('\b\b');
  assert.deepEqual(cursor(t), [1, 1]);
});

test('LNM makes LF also return the carriage', () => {
  assert.deepEqual(run(10, 3, `${E}[20hab\ncd`), ['ab', 'cd', '']);
});

test('HT uses stops every 8 columns; HTS, TBC, CHT and CBT', () => {
  assert.deepEqual(run(20, 2, 'a\tb\tc'), ['a       b       c', '']);
  const t = term(20, 2);
  t.write(`${E}[3g${E}[4GH${E}H\r\tX`); // clear all, set a stop at column 5
  assert.deepEqual(screenLines(t)[0], '   HX');
  t.write(`${E}[1;20H${E}[Z`); // back to the only stop
  assert.deepEqual(cursor(t), [1, 5]);
  t.write(`${E}[g${E}[1G${E}[I`); // stop removed: tab runs to the last column
  assert.deepEqual(cursor(t), [1, 20]);
});

test('ED 0/1/2 erase below, above and all', () => {
  const fill = 'aaaa\r\nbbbb\r\ncccc';
  assert.deepEqual(run(4, 3, `${fill}${E}[2;2H${E}[J`), ['aaaa', 'b', '']);
  assert.deepEqual(run(4, 3, `${fill}${E}[2;2H${E}[1J`), ['', '  bb', 'cccc']);
  assert.deepEqual(run(4, 3, `${fill}${E}[2J`), ['', '', '']);
});

test('ED 3 clears history only', () => {
  const t = term(4, 2);
  t.write('1\r\n2\r\n3\r\n4');
  assert.equal(t.buf.historyLength, 2);
  t.write(`${E}[3J`);
  assert.equal(t.buf.historyLength, 0);
  assert.deepEqual(screenLines(t), ['3', '4']);
});

test('EL 0/1/2', () => {
  assert.deepEqual(run(6, 1, `abcdef${E}[3G${E}[K`), ['ab']);
  assert.deepEqual(run(6, 1, `abcdef${E}[3G${E}[1K`), ['   def']);
  assert.deepEqual(run(6, 1, `abcdef${E}[3G${E}[2K`), ['']);
});

test('erase uses the current background colour (BCE) and no other attribute', () => {
  const t = term(6, 2);
  t.write(`abcdef${E}[1;4m${E}[44m${E}[1;3H${E}[K${E}[2;1H${E}[2X`);
  const l = t.buf.line(0);
  assert.equal(l.bg[2], Color.palette(4));
  assert.equal(l.bg[5], Color.palette(4));
  assert.equal(l.fl[2]! & (F.BOLD | F.UNDERLINE_MASK), 0);
  assert.equal(l.bg[1], 0);
  assert.equal(t.buf.line(1).bg[1], Color.palette(4));
  assert.equal(t.buf.line(1).bg[2], 0);
});

test('ICH and DCH shift within the line and fill with blanks', () => {
  assert.deepEqual(run(8, 1, `abcdef${E}[3G${E}[2@`), ['ab  cdef']);
  assert.deepEqual(run(6, 1, `abcdef${E}[3G${E}[2@`), ['ab  cd']);
  assert.deepEqual(run(8, 1, `abcdef${E}[2G${E}[2P`), ['adef']);
});

test('ECH erases n cells without moving anything', () => {
  const t = term(8, 1);
  t.write(`abcdef${E}[2G${E}[3X`);
  assert.deepEqual(screenLines(t), ['a   ef']);
  assert.deepEqual(cursor(t), [1, 2]);
});

test('IL and DL work inside the scroll region and home the column', () => {
  const fill = '1\r\n2\r\n3\r\n4\r\n5';
  assert.deepEqual(run(4, 5, `${fill}${E}[2;4r${E}[3;3H${E}[L`), ['1', '2', '', '3', '5']);
  assert.deepEqual(run(4, 5, `${fill}${E}[2;4r${E}[2;1H${E}[2M`), ['1', '4', '', '', '5']);
  const t = term(4, 5);
  t.write(`${fill}${E}[2;4r${E}[5;2H${E}[L`); // outside the region: no effect
  assert.deepEqual(screenLines(t), ['1', '2', '3', '4', '5']);
  t.write(`${E}[3;3H${E}[L`);
  assert.deepEqual(cursor(t), [3, 1]);
});

test('SU and SD scroll the region', () => {
  const fill = '1\r\n2\r\n3\r\n4';
  assert.deepEqual(run(4, 4, `${fill}${E}[2S`), ['3', '4', '', '']);
  assert.deepEqual(run(4, 4, `${fill}${E}[2;3r${E}[T`), ['1', '', '2', '4']);
});

test('REP repeats the preceding graphic character', () => {
  assert.deepEqual(run(10, 1, `x-${E}[4b`), ['x-----']);
});

test('DECALN fills the screen with E and resets margins', () => {
  const t = term(3, 2);
  t.write(`${E}[2;2r${E}#8`);
  assert.deepEqual(screenLines(t), ['EEE', 'EEE']);
  assert.deepEqual(cursor(t), [1, 1]);
  assert.equal(t.buf.bottom, 1);
});

test('IND at the bottom margin scrolls only the region; RI at the top scrolls down', () => {
  const fill = '1\r\n2\r\n3\r\n4';
  assert.deepEqual(run(4, 4, `${fill}${E}[2;3r${E}[3;1H\nX`), ['1', '3', 'X', '4']);
  assert.deepEqual(run(4, 4, `${fill}${E}[2;3r${E}[2;1H${E}MX`), ['1', 'X', '2', '4']);
  // Below the region LF stops at the last row instead of scrolling.
  assert.deepEqual(run(4, 4, `${fill}${E}[1;2r${E}[4;1H\n\nZ`), ['1', '2', '3', 'Z']);
});

test('full-screen scrolling saves lines to history, up to the limit', () => {
  const t = term(4, 2, { scrollback: 3 });
  t.write('a\r\nb\r\nc\r\nd\r\ne\r\nf');
  assert.equal(t.buf.historyLength, 3);
  assert.equal(t.buf.lines.get(0).text(), 'b');
  // A partial region never feeds history.
  const u = term(4, 3);
  u.write(`${E}[1;2r1\r\n2\r\n3`);
  assert.equal(u.buf.historyLength, 0);
});

test('DECSLRM with DECLRMM confines scrolling and wrapping to the margins', () => {
  const t = term(6, 3);
  t.write(`abcdef\r\nghijkl\r\nmnopqr${E}[?69h${E}[2;4s${E}[3;4H\nX`);
  assert.deepEqual(screenLines(t), ['ahijef', 'gnopkl', 'm  Xqr']);
  t.write(`${E}[1;2HWXYZ`); // wraps at the right margin back to the left margin
  assert.deepEqual(screenLines(t), ['aWXYef', 'gZopkl', 'm  Xqr']);
  t.write(`${E}[?69l${E}[1;1H${E}[2@`); // margins gone with DECLRMM reset
  assert.equal(t.buf.right, 5);
});

test('CSI s saves the cursor when DECLRMM is off; CSI u restores it', () => {
  const t = term(6, 3);
  t.write(`${E}[2;3H${E}[s${E}[H${E}[u`);
  assert.deepEqual(cursor(t), [2, 3]);
});

test('origin mode makes CUP relative to the margins and confines the cursor', () => {
  const t = term(10, 6);
  t.write(`${E}[2;5r${E}[?69h${E}[3;8s${E}[?6h${E}[1;1HA${E}[99;99HB`);
  const lines = screenLines(t);
  assert.equal(lines[1], '  A');
  assert.equal(lines[4], '       B');
  t.write(`${E}[2;2H${E}[6n`);
  assert.deepEqual(t.sent.at(-1), `${E}[2;2R`);
});

test('pending wrap: the cursor stays on the last column until the next character', () => {
  const t = term(5, 2);
  t.write('abcde');
  assert.deepEqual(cursor(t), [1, 5]);
  assert.equal(t.buf.pendingWrap, true);
  t.write('f');
  assert.deepEqual(screenLines(t), ['abcde', 'f']);
  assert.equal(t.buf.line(0).wrapped, true);
});

test('cursor movement clears the pending wrap', () => {
  assert.deepEqual(run(5, 2, `abcde${E}[DX`), ['abcXe', '']);
  assert.deepEqual(run(5, 2, `abcde${E}[1GX`), ['Xbcde', '']);
  assert.deepEqual(run(5, 2, `abcde\rX`), ['Xbcde', '']);
  assert.deepEqual(run(5, 2, `abcde${E}[CX`), ['abcdX', '']);
  assert.deepEqual(run(5, 2, 'abcde\bX'), ['abcXe', '']);
});

test('with DECAWM off the last column is overwritten', () => {
  assert.deepEqual(run(5, 2, `${E}[?7labcdefg`), ['abcdg', '']);
});

test('IRM inserts characters and pushes the rest right', () => {
  assert.deepEqual(run(8, 1, `abcdef${E}[1G${E}[4hXY${E}[4lZ`), ['XYZbcdef'.slice(0, 8)]);
});

test('DECSC/DECRC restore position, attributes, charsets and the wrap flag', () => {
  const t = term(5, 3);
  t.write(`${E}[1;31m${E}(0${E}[2;3H${E}7${E}[0m${E}(B${E}[Hxx${E}8q`);
  const l = t.buf.line(1);
  assert.equal(l.char(2), '─');
  assert.equal(l.fg[2], Color.palette(1));
  assert.ok(l.fl[2]! & F.BOLD);
  const u = term(5, 3);
  u.write(`abcde${E}7${E}[H${E}8X`);
  assert.deepEqual(screenLines(u), ['abcde', 'X', '']);
});

test('DEC special graphics in G0, and G1 through SO/SI', () => {
  assert.deepEqual(run(10, 2, `${E}(0lqqk\r\nx  x${E}(B`), ['┌──┐', '│  │']);
  assert.deepEqual(run(10, 1, `${E})0a\x0eq\x0fq`), ['a─q']);
  assert.deepEqual(run(10, 1, `${E}(A#`), ['£']);
});

test('SS2 maps exactly one character through G2', () => {
  assert.deepEqual(run(10, 1, `${E}*0${E}Nqq`), ['─q']);
});

test('DECDWL halves the usable width and drops the right half', () => {
  const t = term(10, 2);
  t.write(`0123456789${E}[1;1H${E}#6${E}[1;99H`);
  assert.equal(t.buf.line(0).attr, LineAttr.DoubleWidth);
  assert.deepEqual(screenLines(t)[0], '01234');
  assert.deepEqual(cursor(t), [1, 5]);
  t.write('ab'); // wraps at column 5 on a double-width line
  assert.deepEqual(screenLines(t), ['0123a', 'b']);
  t.write(`${E}[1;1H${E}#5`);
  assert.equal(t.buf.line(0).attr, LineAttr.Single);
});

test('DECDHL marks top and bottom halves', () => {
  const t = term(10, 2);
  t.write(`${E}#3Hi\r\n${E}#4Hi`);
  assert.equal(t.buf.line(0).attr, LineAttr.DoubleHeightTop);
  assert.equal(t.buf.line(1).attr, LineAttr.DoubleHeightBottom);
});

test('RIS resets screen, modes and title', () => {
  const t = term(5, 2);
  t.write(`${E}]2;x\x07${E}[?7l${E}[31mab${E}c`);
  assert.deepEqual(screenLines(t), ['', '']);
  assert.equal(t.modes.autowrap, true);
  assert.equal(t.title, '');
  assert.equal(t.pen.fg, 0);
});

test('DECSTR soft reset keeps the screen but resets modes and margins', () => {
  const t = term(5, 3);
  t.write(`ab${E}[2;3r${E}[4h${E}[?6h${E}[31m${E}[!p`);
  assert.deepEqual(screenLines(t)[0], 'ab');
  assert.equal(t.modes.insert, false);
  assert.equal(t.modes.origin, false);
  assert.equal(t.buf.bottom, 2);
  assert.equal(t.pen.fg, 0);
});

test('DECSCUSR sets the cursor style', () => {
  const t = term(5, 1);
  t.write(`${E}[6 q`);
  assert.equal(t.cursorStyle, 'bar');
  assert.equal(t.modes.cursorBlink, false);
  t.write(`${E}[3 q`);
  assert.equal(t.cursorStyle, 'underline');
  assert.equal(t.modes.cursorBlink, true);
});
