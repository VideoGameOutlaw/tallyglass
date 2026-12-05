import { test } from 'node:test';
import assert from 'node:assert/strict';
import { term } from './helpers.ts';
import { screenLines } from '../src/dump.ts';
import { encodeFocus, encodeMouse, encodePaste } from '../src/input.ts';

const E = '\x1b';

test('DSR 5 and 6 (CPR) and DECXCPR', () => {
  const t = term(10, 5);
  t.write(`${E}[5n${E}[3;7H${E}[6n${E}[?6n`);
  assert.deepEqual(t.sent, [`${E}[0n`, `${E}[3;7R`, `${E}[?3;7;1R`]);
});

test('DA1 and DA2', () => {
  const t = term(10, 5);
  t.write(`${E}[c${E}[0c${E}[>c`);
  assert.deepEqual(t.sent, [`${E}[?62;22c`, `${E}[?62;22c`, `${E}[>0;10;1c`]);
});

test('DECRQM reports set, reset and unknown modes', () => {
  const t = term(10, 5);
  t.write(`${E}[?2004h${E}[?2004$p${E}[?1049$p${E}[?7$p${E}[?4242$p${E}[4$p`);
  assert.deepEqual(t.sent, [`${E}[?2004;1$y`, `${E}[?1049;2$y`, `${E}[?7;1$y`, `${E}[?4242;0$y`, `${E}[4;2$y`]);
});

test('1049 saves the cursor, clears the alternate screen and restores on exit', () => {
  const t = term(10, 3);
  t.write(`main${E}[2;3H${E}[?1049h`);
  assert.equal(t.isAltScreen, true);
  assert.deepEqual(screenLines(t), ['', '', '']);
  t.write(`${E}[Halt${E}[?1049l`);
  assert.equal(t.isAltScreen, false);
  assert.deepEqual(screenLines(t), ['main', '', '']);
  assert.deepEqual([t.buf.y, t.buf.x], [1, 2]);
  t.write(`${E}[?1049h`);
  assert.deepEqual(screenLines(t), ['', '', '']); // cleared again on entry
});

test('the alternate screen never feeds history', () => {
  const t = term(5, 2);
  t.write(`${E}[?1049h1\r\n2\r\n3\r\n4`);
  assert.equal(t.alt.historyLength, 0);
  assert.equal(t.normal.historyLength, 0);
});

test('OSC 0/2 set the title; OSC 8 tags cells with a link id', () => {
  const titles: string[] = [];
  const t = term(20, 1, { onTitle: (s) => titles.push(s) });
  t.write(`${E}]0;one\x07${E}]2;two${E}\\${E}]8;;https://example.org${E}\\ab${E}]8;;${E}\\c`);
  assert.deepEqual(titles, ['one', 'two']);
  const l = t.buf.line(0);
  assert.equal(t.links[(l.fl[0]! >>> 16) - 1], 'https://example.org');
  assert.equal(l.fl[1]! >>> 16, 1);
  assert.equal(l.fl[2]! >>> 16, 0);
});

test('OSC 52 is parsed but not applied by default, and queries are never answered', () => {
  const got: string[] = [];
  const t = term(10, 1, { onClipboard: (_s, x) => got.push(x) });
  t.write(`${E}]52;c;aGVsbG8=\x07${E}]52;c;?\x07`);
  assert.equal(t.clipboardRequests, 1);
  assert.equal(got.length, 0);
  assert.equal(t.sent.length, 0);
  const u = term(10, 1, { allowClipboardWrite: true, onClipboard: (_s, x) => got.push(x) });
  u.write(`${E}]52;c;aMOpbGxv\x07`);
  assert.deepEqual(got, ['héllo']);
});

test('mouse: X10, normal, button-event, any-event, SGR', () => {
  const t = term(80, 24);
  const m = t.modes;
  const down = { action: 'down' as const, button: 0, col: 4, row: 2 };
  assert.equal(encodeMouse(m, down), '');
  t.write(`${E}[?9h`);
  assert.equal(encodeMouse(m, down), `${E}[M %#`);
  assert.equal(encodeMouse(m, { ...down, action: 'up' }), '');
  t.write(`${E}[?1000h`);
  assert.equal(encodeMouse(m, { ...down, ctrl: true }), `${E}[M0%#`);
  assert.equal(encodeMouse(m, { ...down, action: 'up' }), `${E}[M#%#`);
  assert.equal(encodeMouse(m, { ...down, action: 'move' }), '');
  t.write(`${E}[?1002h`);
  assert.equal(encodeMouse(m, { ...down, action: 'move' }), `${E}[M@%#`);
  assert.equal(encodeMouse(m, { ...down, action: 'move', button: -1 }), '');
  t.write(`${E}[?1003h${E}[?1006h`);
  assert.equal(encodeMouse(m, { ...down, action: 'move', button: -1 }), `${E}[<35;5;3M`);
  assert.equal(encodeMouse(m, { ...down, action: 'up', button: 2 }), `${E}[<2;5;3m`);
  assert.equal(encodeMouse(m, { ...down, action: 'wheel', button: 1 }), `${E}[<65;5;3M`);
  assert.equal(encodeMouse(m, { ...down, col: 300 }), `${E}[<0;301;3M`);
  t.write(`${E}[?1006l`);
  assert.equal(encodeMouse(m, { ...down, col: 300 }), ''); // legacy cannot encode it
});

test('focus events and bracketed paste', () => {
  const t = term(10, 1);
  assert.equal(encodeFocus(t.modes, true), '');
  t.write(`${E}[?1004h${E}[?2004h`);
  assert.equal(encodeFocus(t.modes, true), `${E}[I`);
  assert.equal(encodeFocus(t.modes, false), `${E}[O`);
  assert.equal(encodePaste(t.modes, 'a\nb'), `${E}[200~a\rb${E}[201~`);
  assert.equal(encodePaste(t.modes, `x${E}[201~rm -rf`), `${E}[200~xrm -rf${E}[201~`);
  t.write(`${E}[?2004l`);
  assert.equal(encodePaste(t.modes, 'a\r\nb'), 'a\rb');
});
