import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursor, term } from './helpers.ts';
import { allLines, screenLines } from '../src/dump.ts';
import { Selection } from '../src/selection.ts';

test('narrowing re-wraps a soft-wrapped line; the cursor stays where the next character goes', () => {
  const t = term(10, 4);
  t.write('0123456789abcde');
  t.resize(5, 4);
  assert.deepEqual(screenLines(t), ['01234', '56789', 'abcde', '']);
  assert.deepEqual(cursor(t), [4, 1]);
  t.write('f');
  assert.deepEqual(screenLines(t), ['01234', '56789', 'abcde', 'f']);
});

test('widening joins soft-wrapped rows back together; hard newlines stay', () => {
  const t = term(5, 4);
  t.write('0123456789\r\nxy');
  assert.deepEqual(screenLines(t), ['01234', '56789', 'xy', '']);
  t.resize(12, 4);
  assert.deepEqual(screenLines(t), ['0123456789', 'xy', '', '']);
  assert.deepEqual(cursor(t), [2, 3]);
});

test('reflow round-trips: narrow then widen restores the text', () => {
  const t = term(20, 6);
  const text = 'The quick brown fox jumps over the lazy dog';
  t.write(text + '\r\nok');
  t.resize(7, 6);
  t.resize(20, 6);
  assert.deepEqual(screenLines(t).slice(0, 4), ['The quick brown fox ', 'jumps over the lazy ', 'dog', 'ok'].map((s) => s.trimEnd()));
});

test('reflow never splits a wide character', () => {
  const t = term(6, 4);
  t.write('ab中文字x');
  t.resize(5, 4);
  assert.deepEqual(screenLines(t), ['ab中', '文字x', '', '']);
  t.resize(4, 4);
  assert.deepEqual(screenLines(t), ['ab中', '文字', 'x', '']);
  t.resize(10, 4);
  assert.deepEqual(screenLines(t), ['ab中文字x', '', '', '']);
});

test('lines pushed to history by narrowing come back when widening', () => {
  const t = term(8, 2);
  t.write('aaaaaaaa');
  t.write('\r\nbb');
  t.resize(4, 2);
  assert.deepEqual(allLines(t), ['aaaa', 'aaaa', 'bb']);
  t.resize(8, 2);
  assert.deepEqual(screenLines(t), ['aaaaaaaa', 'bb']);
});

test('shrinking rows trims blank rows below the cursor before scrolling into history', () => {
  const t = term(5, 5);
  t.write('a\r\nb');
  t.resize(5, 3);
  assert.deepEqual(screenLines(t), ['a', 'b', '']);
  assert.equal(t.buf.historyLength, 0);
  t.write('\r\nc\r\nd');
  t.resize(5, 2);
  assert.deepEqual(screenLines(t), ['c', 'd']);
  assert.deepEqual(allLines(t), ['a', 'b', 'c', 'd']);
});

test('the alternate screen is clipped, not reflowed', () => {
  const t = term(6, 2);
  t.write('\x1b[?1049habcdefgh');
  t.resize(4, 2);
  assert.deepEqual(screenLines(t), ['abcd', 'gh']);
});

test('selection: words, lines across soft wraps, and rectangles', () => {
  const t = term(10, 3);
  t.write('foo bar/baz\r\nqux');
  const b = t.buf;
  const s = new Selection();
  s.start({ x: 5, y: 0 }, 'word');
  assert.equal(s.text(b), 'bar/baz'.slice(0, 6)); // word ends at the wrap boundary column
  s.start({ x: 1, y: 0 }, 'line');
  assert.equal(s.text(b), 'foo bar/baz');
  s.start({ x: 1, y: 0 }, 'normal');
  s.extend({ x: 1, y: 2 });
  assert.equal(s.text(b), 'oo bar/baz\nqu');
  s.start({ x: 0, y: 0 }, 'block');
  s.extend({ x: 1, y: 2 });
  assert.equal(s.text(b), 'fo\nz\nqu');
  assert.equal(s.contains(b, 1, 1), true);
  assert.equal(s.contains(b, 2, 1), false);
});
