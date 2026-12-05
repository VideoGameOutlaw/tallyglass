// Terminal modes (set with SM/RM and DECSET/DECRST) and their DECRQM report.

export type MouseProtocol = 0 | 9 | 1000 | 1002 | 1003;

export interface Modes {
  insert: boolean; // IRM
  newline: boolean; // LNM
  appCursor: boolean; // DECCKM
  appKeypad: boolean; // DECKPAM / DECKPNM
  reverseVideo: boolean; // DECSCNM
  origin: boolean; // DECOM
  autowrap: boolean; // DECAWM
  cursorBlink: boolean;
  cursorVisible: boolean; // DECTCEM
  leftRightMargins: boolean; // DECLRMM
  bracketedPaste: boolean;
  focusEvents: boolean;
  mouse: MouseProtocol;
  sgrMouse: boolean;
  /** xterm modifyOtherKeys level (CSI > 4 ; n m): 0 off, 1 or 2. */
  modifyOtherKeys: number;
  /** Kitty keyboard protocol flags of the active screen (CSI = / > / < u); only flag 1 changes the encoding here. */
  kittyFlags: number;
}

export const defaultModes = (): Modes => ({
  insert: false, newline: false, appCursor: false, appKeypad: false, reverseVideo: false, origin: false,
  autowrap: true, cursorBlink: false, cursorVisible: true, leftRightMargins: false, bracketedPaste: false,
  focusEvents: false, mouse: 0, sgrMouse: false, modifyOtherKeys: 0, kittyFlags: 0,
});

/** DECRQM: 1 = set, 2 = reset, 0 = mode not recognised. */
export function modeState(m: Modes, altScreen: boolean, mode: number, dec: boolean): number {
  const flag = (v: boolean): number => (v ? 1 : 2);
  if (!dec) {
    if (mode === 4) return flag(m.insert);
    if (mode === 20) return flag(m.newline);
    return 0;
  }
  switch (mode) {
    case 1: return flag(m.appCursor);
    case 5: return flag(m.reverseVideo);
    case 6: return flag(m.origin);
    case 7: return flag(m.autowrap);
    case 9: case 1000: case 1002: case 1003: return flag(m.mouse === mode);
    case 12: return flag(m.cursorBlink);
    case 25: return flag(m.cursorVisible);
    case 47: case 1047: case 1049: return flag(altScreen);
    case 66: return flag(m.appKeypad);
    case 69: return flag(m.leftRightMargins);
    case 1004: return flag(m.focusEvents);
    case 1006: return flag(m.sgrMouse);
    case 2004: return flag(m.bracketedPaste);
    default: return 0;
  }
}
