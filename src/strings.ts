// Control strings: OSC (window titles, OSC 8 hyperlinks, OSC 52 clipboard
// writes) and the DECRQSS request carried in a DCS string.
import { F } from './line.ts';
import { sgrString } from './sgr.ts';
import type { Terminal } from './terminal.ts';

export function handleOsc(t: Terminal, data: string): void {
  const semi = data.indexOf(';');
  const code = semi < 0 ? data : data.slice(0, semi);
  const arg = semi < 0 ? '' : data.slice(semi + 1);
  switch (code) {
    case '0': t.title = arg; t.iconName = arg; t.options.onTitle?.(arg); break;
    case '1': t.iconName = arg; break;
    case '2': t.title = arg; t.options.onTitle?.(arg); break;
    case '8': hyperlink(t, arg); break;
    case '52': clipboard(t, arg); break;
    default: break;
  }
}

/** OSC 8 ; params ; uri: cells written afterwards carry the link id; an empty uri ends the link. */
function hyperlink(t: Terminal, arg: string): void {
  const semi = arg.indexOf(';');
  const uri = semi < 0 ? '' : arg.slice(semi + 1);
  let id = 0;
  if (uri) {
    id = t.linkIds.get(uri) ?? 0;
    if (!id && t.links.length < 0xffff) {
      t.links.push(uri);
      id = t.links.length;
      t.linkIds.set(uri, id);
    }
  }
  t.pen.fl = (t.pen.fl & 0xffff) | (id << F.LINK_SHIFT);
}

/** OSC 52: "Pc;Pd". Queries ("?") are never answered: that would leak the clipboard to the host. */
function clipboard(t: Terminal, arg: string): void {
  const semi = arg.indexOf(';');
  if (semi < 0) return;
  const sel = arg.slice(0, semi) || 's0';
  const payload = arg.slice(semi + 1);
  if (payload === '?') return;
  t.clipboardRequests++;
  if (!t.options.allowClipboardWrite) return;
  try {
    const bin = atob(payload);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    t.options.onClipboard?.(sel, new TextDecoder().decode(bytes));
  } catch {
    // Not base64: ignore, as xterm does.
  }
}

/** DECRQSS: the control function that would restore a setting, or null when it is not supported. */
export function settingReport(t: Terminal, req: string): string | null {
  const b = t.buf;
  switch (req) {
    case 'm': return `${sgrString(t.pen)}m`;
    case 'r': return `${b.top + 1};${b.bottom + 1}r`;
    case 's': return `${b.left + 1};${b.right + 1}s`;
    case ' q': {
      const base = t.cursorStyle === 'block' ? 1 : t.cursorStyle === 'underline' ? 3 : 5;
      return `${base + (t.modes.cursorBlink ? 0 : 1)} q`;
    }
    case '"q': return '0"q'; // DECSCA: no protected cells
    case '"p': return '62;1"p'; // DECSCL: VT200 level, 7-bit controls (matches DA1)
    default: return null;
  }
}
