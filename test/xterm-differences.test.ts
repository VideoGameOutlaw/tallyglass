// The smallest inputs behind the remaining differences from @xterm/headless 5.5
// (npm run diff-xterm), with the screen the VT510 manual / xterm's ctlseqs
// call for. Each is explained in the README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, term, cursor } from './helpers.ts';

test('DECSC saves the screen row, not a history position, so a scroll does not move the restore point', () => {
  assert.deepEqual(run(10, 3, '\n\n\x1b7\n\x1b8U'), ['', '', 'U']);
});

test('DECRC restores the last-column flag saved by DECSC', () => {
  assert.deepEqual(run(10, 3, 'dipiscing \x1b7\x1b8O'), ['dipiscing', 'O', '']);
});

test('DECOM: relative moves and CHA stay relative to the cursor, the top margin is not added again', () => {
  assert.deepEqual(run(10, 8, '\x1b[?6h\x1b[4;7r\x1b[Ai').slice(0, 7), ['', '', '', 'i', '', '', '']);
  assert.deepEqual(run(10, 5, '\x1b[?6h\x1b[2;4r\x1b[5G中'), ['', '    中', '', '', '']);
  const t = term(12, 8);
  t.write('\x1b[5;7r\x1b[?6h\x1b[1F');
  assert.deepEqual(cursor(t), [5, 1]);
});

test('DECRC with nothing saved homes the cursor and resets origin mode (VT510 DECRC)', () => {
  const t = term(11, 7);
  t.write('\x1b[?6h\x1b8\x1b[4;5rS');
  assert.equal(t.modes.origin, false);
  assert.equal(t.buf.line(0).text(), 'S');
});

test('ED and EL with a pending wrap erase from the last column and clear the flag', () => {
  assert.deepEqual(run(11, 3, 'LORE字IPSUM\x1b[0J'), ['LORE字IPSU', '', '']);
  assert.deepEqual(run(12, 3, 'consectetur \x1b[2KC'), ['           C', '', '']);
});
