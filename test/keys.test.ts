// Key encoding: expected bytes from xterm's ctlseqs (legacy, DECCKM, DECKPAM,
// modifyOtherKeys) and the kitty keyboard protocol specification (flag 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeKey, type KeyEvent } from '../src/keys.ts';
import { defaultModes } from '../src/modes.ts';
import { term } from './helpers.ts';

const enc = (t: { modes: ReturnType<typeof defaultModes> }, e: KeyEvent): string => encodeKey(t.modes, e);

test('legacy keys: text, control characters, alt prefix, editing keys', () => {
  const m = { modes: defaultModes() };
  assert.equal(enc(m, { key: 'a' }), 'a');
  assert.equal(enc(m, { key: 'A', shift: true }), 'A');
  assert.equal(enc(m, { key: 'c', ctrl: true }), '\x03');
  assert.equal(enc(m, { key: '[', ctrl: true }), '\x1b');
  assert.equal(enc(m, { key: ' ', ctrl: true }), '\x00');
  assert.equal(enc(m, { key: 'x', alt: true }), '\x1bx');
  assert.equal(enc(m, { key: 'Enter' }), '\r');
  assert.equal(enc(m, { key: 'Backspace' }), '\x7f');
  assert.equal(enc(m, { key: 'Backspace', ctrl: true }), '\x08');
  assert.equal(enc(m, { key: 'Tab', shift: true }), '\x1b[Z');
  assert.equal(enc(m, { key: 'Escape' }), '\x1b');
  assert.equal(enc(m, { key: 'Delete' }), '\x1b[3~');
  assert.equal(enc(m, { key: 'PageUp', ctrl: true }), '\x1b[5;5~');
  assert.equal(enc(m, { key: 'F1' }), '\x1bOP');
  assert.equal(enc(m, { key: 'F5' }), '\x1b[15~');
  assert.equal(enc(m, { key: 'F12', shift: true }), '\x1b[24;2~');
  assert.equal(enc(m, { key: 'Shift', shift: true }), '');
});

test('cursor keys follow DECCKM; modifiers use CSI 1 ; mod', () => {
  const t = term(10, 2);
  assert.equal(enc(t, { key: 'ArrowUp' }), '\x1b[A');
  assert.equal(enc(t, { key: 'Home' }), '\x1b[H');
  t.write('\x1b[?1h');
  assert.equal(enc(t, { key: 'ArrowUp' }), '\x1bOA');
  assert.equal(enc(t, { key: 'End' }), '\x1bOF');
  assert.equal(enc(t, { key: 'ArrowLeft', ctrl: true, shift: true }), '\x1b[1;6D');
  t.write('\x1b[?1l');
  assert.equal(enc(t, { key: 'ArrowDown' }), '\x1b[B');
});

test('keypad: digits in normal mode, SS3 codes after DECKPAM, LNM for Enter', () => {
  const t = term(10, 2);
  assert.equal(enc(t, { key: '5', code: 'Numpad5' }), '5');
  t.write('\x1b=');
  assert.equal(enc(t, { key: '5', code: 'Numpad5' }), '\x1bOu');
  assert.equal(enc(t, { key: 'Enter', code: 'NumpadEnter' }), '\x1bOM');
  assert.equal(enc(t, { key: '+', code: 'NumpadAdd' }), '\x1bOk');
  t.write('\x1b>\x1b[20h');
  assert.equal(enc(t, { key: 'Enter', code: 'NumpadEnter' }), '\r\n');
  assert.equal(enc(t, { key: 'Enter' }), '\r\n');
  t.write('\x1b[?66h');
  assert.equal(t.modes.appKeypad, true, 'DECNKM sets application keypad mode');
});

test('modifyOtherKeys: level 1 only for keys without a legacy form, level 2 for all', () => {
  const t = term(10, 2);
  t.write('\x1b[>4;1m');
  assert.equal(t.modes.modifyOtherKeys, 1);
  assert.equal(enc(t, { key: 'c', ctrl: true }), '\x03');
  assert.equal(enc(t, { key: ',', ctrl: true }), '\x1b[27;5;44~');
  assert.equal(enc(t, { key: 'A', ctrl: true, shift: true }), '\x1b[27;6;65~');
  assert.equal(enc(t, { key: 'x', alt: true }), '\x1bx');
  t.write('\x1b[>4;2m');
  assert.equal(enc(t, { key: 'c', ctrl: true }), '\x1b[27;5;99~');
  assert.equal(enc(t, { key: 'x', alt: true }), '\x1b[27;3;120~');
  assert.equal(enc(t, { key: 'Enter', ctrl: true }), '\x1b[27;5;13~');
  assert.equal(enc(t, { key: 'a' }), 'a');
  t.write('\x1b[>4n');
  assert.equal(t.modes.modifyOtherKeys, 0);
});

test('kitty keyboard protocol flag 1: push, query, pop, set; per screen', () => {
  const t = term(10, 2);
  t.write('\x1b[?u');
  assert.deepEqual(t.sent, ['\x1b[?0u']);
  t.write('\x1b[>1u');
  assert.equal(t.modes.kittyFlags, 1);
  assert.equal(enc(t, { key: 'Escape' }), '\x1b[27u');
  assert.equal(enc(t, { key: 'a', ctrl: true }), '\x1b[97;5u');
  assert.equal(enc(t, { key: 'A', ctrl: true, shift: true }), '\x1b[97;6u');
  assert.equal(enc(t, { key: 'x', alt: true }), '\x1b[120;3u');
  assert.equal(enc(t, { key: 'A', shift: true }), 'A', 'shift alone still sends text');
  assert.equal(enc(t, { key: 'Enter' }), '\r', 'unmodified Enter stays legacy');
  assert.equal(enc(t, { key: 'Enter', shift: true }), '\x1b[13;2u');
  assert.equal(enc(t, { key: '1', code: 'Numpad1' }), '\x1b[57400u');
  assert.equal(enc(t, { key: 'ArrowUp' }), '\x1b[A');
  // The alternate screen has its own stack.
  t.write('\x1b[?1049h');
  assert.equal(t.modes.kittyFlags, 0);
  t.write('\x1b[?1049l');
  assert.equal(t.modes.kittyFlags, 1);
  t.write('\x1b[=4;2u\x1b[?u');
  assert.equal(t.sent.at(-1), '\x1b[?5u');
  t.write('\x1b[=1;3u');
  assert.equal(t.modes.kittyFlags, 4);
  t.write('\x1b[<u');
  assert.equal(t.modes.kittyFlags, 0, 'pop restores the flags from before the push');
  t.write('\x1b[<5u');
  assert.equal(t.modes.kittyFlags, 0, 'popping an empty stack leaves 0');
  assert.equal(enc(t, { key: 'Escape' }), '\x1b');
});
