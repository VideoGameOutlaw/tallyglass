// Encoders for what the terminal sends to the host on user input: mouse
// reports (X10, normal, button-event and any-event tracking, in the legacy or
// SGR 1006 encoding), focus in/out and bracketed paste.
import type { Modes } from './modes.ts';

export type MouseAction = 'down' | 'up' | 'move' | 'wheel';

export interface MouseEvent {
  action: MouseAction;
  /** 0 left, 1 middle, 2 right; for wheel 0 is up and 1 is down; -1 for motion with no button. */
  button: number;
  /** Zero-based cell coordinates. */
  col: number;
  row: number;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
}

/** Returns the report for a mouse event under the current modes, or "" when nothing is sent. */
export function encodeMouse(modes: Modes, e: MouseEvent): string {
  const mode = modes.mouse;
  if (mode === 0) return '';
  if (mode === 9 && e.action !== 'down') return ''; // X10: presses only
  if (e.action === 'move') {
    if (mode === 1000) return '';
    if (mode === 1002 && e.button < 0) return ''; // button-event tracking: drags only
  }
  let code: number;
  if (e.action === 'wheel') code = 64 + (e.button & 1);
  else if (e.action === 'move') code = 32 + (e.button < 0 ? 3 : e.button);
  else if (e.action === 'up' && !modes.sgrMouse) code = 3; // legacy release does not say which button
  else code = e.button & 3;
  if (mode !== 9) {
    if (e.shift) code |= 4;
    if (e.alt) code |= 8;
    if (e.ctrl) code |= 16;
  }
  const x = e.col + 1;
  const y = e.row + 1;
  if (modes.sgrMouse) return `\x1b[<${code};${x};${y}${e.action === 'up' ? 'm' : 'M'}`;
  // Legacy encoding carries each value as one byte offset by 32, so it stops at 223.
  if (x > 223 || y > 223) return '';
  return `\x1b[M${String.fromCharCode(32 + code, 32 + x, 32 + y)}`;
}

export function encodeFocus(modes: Modes, focused: boolean): string {
  return modes.focusEvents ? (focused ? '\x1b[I' : '\x1b[O') : '';
}

/**
 * Prepares pasted text: newlines become CR, and in bracketed-paste mode the
 * text is wrapped in ESC[200~ ... ESC[201~ with any embedded end marker
 * removed so pasted text cannot break out of the bracket.
 */
export function encodePaste(modes: Modes, text: string): string {
  const body = text.replace(/\r?\n/g, '\r');
  if (!modes.bracketedPaste) return body;
  return `\x1b[200~${body.replace(/\x1b\[20[01]~/g, '')}\x1b[201~`;
}
