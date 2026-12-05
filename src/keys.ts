// Keyboard encoder: what the terminal sends to the host for a key press.
// Follows xterm's ctlseqs for the legacy encodings (normal and application
// cursor keys, DECKPAM keypad, PC-style modifier parameters), xterm's
// modifyOtherKeys levels 1 and 2 (CSI 27 ; mod ; code ~), and flag 1
// ("disambiguate escape codes") of the kitty keyboard protocol (CSI code ; mod u).
import type { Modes } from './modes.ts';

export interface KeyEvent {
  /** A DOM KeyboardEvent.key value: a printable character, or a name such as "ArrowUp", "Enter", "F5". */
  key: string;
  /** A DOM KeyboardEvent.code value; only used to recognise the numeric keypad ("Numpad1", "NumpadEnter"). */
  code?: string;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
  meta?: boolean;
}

const ESC = '\x1b';
const CSI = '\x1b[';
const SS3 = '\x1bO';

/** Cursor and editing keys whose legacy form is CSI 1 ; mod <final> (or SS3 <final> in application mode). */
const LETTER_KEYS: Record<string, string> = {
  ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F', F1: 'P', F2: 'Q', F3: 'R', F4: 'S',
};
/** Keys whose legacy form is CSI n ; mod ~. */
const TILDE_KEYS: Record<string, number> = {
  Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24,
};
/** Numeric keypad: DECKPAM final byte and kitty key number, by KeyboardEvent.code. */
const KEYPAD: Record<string, [string, number]> = {
  Numpad0: ['p', 57399], Numpad1: ['q', 57400], Numpad2: ['r', 57401], Numpad3: ['s', 57402], Numpad4: ['t', 57403],
  Numpad5: ['u', 57404], Numpad6: ['v', 57405], Numpad7: ['w', 57406], Numpad8: ['x', 57407], Numpad9: ['y', 57408],
  NumpadDecimal: ['n', 57409], NumpadDivide: ['o', 57410], NumpadMultiply: ['j', 57411], NumpadSubtract: ['m', 57412],
  NumpadAdd: ['k', 57413], NumpadEnter: ['M', 57414], NumpadEqual: ['X', 57415],
};
/** Keys that are text-like but named in KeyboardEvent.key, with their code point. */
const NAMED: Record<string, number> = { Enter: 13, Tab: 9, Backspace: 127, Escape: 27 };

/** The xterm / kitty modifier parameter: 1 + shift + 2 alt + 4 ctrl + 8 meta (super). */
function modifierParam(e: KeyEvent): number {
  return 1 + (e.shift ? 1 : 0) + (e.alt ? 2 : 0) + (e.ctrl ? 4 : 0) + (e.meta ? 8 : 0);
}

/** Legacy control character for ctrl + a printable key, or -1 when there is none. */
function ctrlCode(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (ch.length !== 1) return -1;
  if (c >= 0x40 && c <= 0x5f) return c - 0x40; // @ A-Z [ \ ] ^ _
  if (c >= 0x61 && c <= 0x7a) return c - 0x60; // a-z
  if (ch === ' ' || ch === '2') return 0;
  if (ch >= '3' && ch <= '7') return c - 0x33 + 0x1b; // ctrl+3..7 = ESC, FS, GS, RS, US (VT220 layout)
  if (ch === '8' || ch === '?') return 0x7f;
  if (ch === '/') return 0x1f;
  return -1;
}

/**
 * Returns the bytes to send for a key press under the current modes, or ""
 * when the key sends nothing (a lone modifier, an unknown name).
 */
export function encodeKey(modes: Modes, e: KeyEvent): string {
  const mod = modifierParam(e);
  const kitty = (modes.kittyFlags & 1) !== 0;
  const pad = e.code ? KEYPAD[e.code] : undefined;

  // Numeric keypad.
  if (pad) {
    if (kitty) return `${CSI}${pad[1]}${mod > 1 ? `;${mod}` : ''}u`;
    if (modes.appKeypad) return `${SS3}${pad[0]}`; // DECKPAM; modifiers are not reported
    if (e.code === 'NumpadEnter') return modes.newline ? '\r\n' : '\r';
    // Normal keypad mode: the key's text.
  }

  // Cursor, editing and function keys.
  const letter = LETTER_KEYS[e.key];
  if (letter) {
    if (mod > 1) return `${CSI}1;${mod}${letter}`;
    const app = e.key.startsWith('F') || (modes.appCursor && e.key.startsWith('Arrow')) || (modes.appCursor && (e.key === 'Home' || e.key === 'End'));
    return `${app ? SS3 : CSI}${letter}`;
  }
  const tilde = TILDE_KEYS[e.key];
  if (tilde !== undefined) return `${CSI}${tilde}${mod > 1 ? `;${mod}` : ''}~`;

  // Text and text-like keys.
  let cp: number;
  if (e.key in NAMED) cp = NAMED[e.key]!;
  else if ([...e.key].length === 1) cp = e.key.codePointAt(0)!;
  else return ''; // Shift, Control, CapsLock, unknown names

  const named = e.key in NAMED;
  // Kitty flag 1: Escape and every key with alt, ctrl or super become CSI code ; mod u.
  // Shift alone still sends the shifted text; Enter, Tab and Backspace stay legacy unless modified.
  if (kitty && (e.key === 'Escape' || e.alt || e.ctrl || e.meta || (named && mod > 1))) {
    // The kitty key number is the unshifted key: lower case for letters.
    const code = named ? cp : String.fromCodePoint(cp).toLowerCase().codePointAt(0)!;
    return `${CSI}${code}${mod > 1 ? `;${mod}` : ''}u`;
  }

  // modifyOtherKeys: level 2 reports every key with ctrl, alt or meta (shift is
  // part of the text); level 1 only those that have no legacy encoding.
  const modsBeyondShift = e.alt || e.ctrl || e.meta;
  if (modes.modifyOtherKeys > 0 && modsBeyondShift && !(named && cp === 27)) {
    const legacy = !e.ctrl || named || ctrlCode(e.key) >= 0;
    if (modes.modifyOtherKeys === 2 || !legacy || (e.ctrl && e.shift && /^[a-z]$/i.test(e.key))) {
      return `${CSI}27;${mod};${cp}~`;
    }
  }

  // Legacy encoding.
  let out: string;
  if (e.key === 'Enter') out = modes.newline ? '\r\n' : '\r';
  else if (e.key === 'Tab') out = e.shift ? `${CSI}Z` : '\t';
  else if (e.key === 'Backspace') out = e.ctrl ? '\x08' : '\x7f';
  else if (e.key === 'Escape') out = ESC;
  else if (e.ctrl) {
    const c = ctrlCode(e.key);
    out = c >= 0 ? String.fromCharCode(c) : e.key;
  } else out = e.key;
  // Alt (meta-sends-escape): prefix ESC.
  return e.alt ? ESC + out : out;
}
