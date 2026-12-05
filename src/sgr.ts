// SGR (Select Graphic Rendition, CSI ... m). Extended colours accept both the
// xterm semicolon form (38;5;n, 38;2;r;g;b) and the ISO 8613-6 colon form
// (38:5:n, 38:2::r:g:b, 38:2:r:g:b). Underline styles use 4:n.
import { Color, F, type Pen } from './line.ts';
import type { Params } from './parser.ts';

const UL = F.UNDERLINE_SHIFT;

function setUnderline(pen: Pen, style: number): void {
  pen.fl = (pen.fl & ~F.UNDERLINE_MASK) | ((style & 7) << UL);
}

/**
 * Reads an extended colour starting at params index i (which holds 38, 48 or 58).
 * Returns the colour (or -1 when malformed) and the index of the last value used.
 */
function readExtendedColor(p: Params, i: number): [number, number] {
  if (i + 1 < p.length && p.sub[i + 1]) {
    // Colon form: everything after 38 is sub-parameters of this one parameter.
    let end = i + 1;
    while (end + 1 < p.length && p.sub[end + 1]) end++;
    const kind = p.raw(i + 1);
    const n = end - (i + 1); // number of values after the kind
    if (kind === 5 && n >= 1) return [Color.palette(Math.max(0, p.raw(i + 2))), end];
    if (kind === 2 && n >= 3) {
      // 38:2:<colorspace>:r:g:b (n >= 4) or 38:2:r:g:b (n == 3).
      const o = n >= 4 ? i + 3 : i + 2;
      return [Color.rgb(Math.max(0, p.raw(o)), Math.max(0, p.raw(o + 1)), Math.max(0, p.raw(o + 2))), end];
    }
    return [-1, end];
  }
  const kind = p.raw(i + 1);
  if (kind === 5) {
    if (i + 2 >= p.length) return [-1, p.length - 1];
    return [Color.palette(Math.max(0, p.raw(i + 2))), i + 2];
  }
  if (kind === 2) {
    if (i + 4 >= p.length) return [-1, p.length - 1];
    return [Color.rgb(Math.max(0, p.raw(i + 2)), Math.max(0, p.raw(i + 3)), Math.max(0, p.raw(i + 4))), i + 4];
  }
  return [-1, i + 1];
}

/** Applies an SGR parameter list to `pen` in place. */
export function applySgr(p: Params, pen: Pen): void {
  if (p.length === 0) {
    pen.fg = 0;
    pen.bg = 0;
    pen.fl &= ~F.STYLE_MASK;
    return;
  }
  for (let i = 0; i < p.length; i++) {
    let v = p.raw(i);
    if (v < 0) v = 0;
    // Skip stray sub-parameters belonging to an attribute we do not model.
    if (p.sub[i]) continue;
    if (v >= 30 && v <= 37) pen.fg = Color.palette(v - 30);
    else if (v >= 40 && v <= 47) pen.bg = Color.palette(v - 40);
    else if (v >= 90 && v <= 97) pen.fg = Color.palette(v - 90 + 8);
    else if (v >= 100 && v <= 107) pen.bg = Color.palette(v - 100 + 8);
    else
      switch (v) {
        case 0: pen.fg = 0; pen.bg = 0; pen.fl &= ~F.STYLE_MASK; break;
        case 1: pen.fl |= F.BOLD; break;
        case 2: pen.fl |= F.FAINT; break;
        case 3: pen.fl |= F.ITALIC; break;
        case 4:
          if (i + 1 < p.length && p.sub[i + 1]) {
            setUnderline(pen, Math.max(0, Math.min(5, p.raw(i + 1))));
            i++;
          } else setUnderline(pen, 1);
          break;
        case 5: case 6: pen.fl |= F.BLINK; break;
        case 7: pen.fl |= F.INVERSE; break;
        case 8: pen.fl |= F.INVISIBLE; break;
        case 9: pen.fl |= F.STRIKE; break;
        case 21: setUnderline(pen, 2); break;
        case 22: pen.fl &= ~(F.BOLD | F.FAINT); break;
        case 23: pen.fl &= ~F.ITALIC; break;
        case 24: setUnderline(pen, 0); break;
        case 25: pen.fl &= ~F.BLINK; break;
        case 27: pen.fl &= ~F.INVERSE; break;
        case 28: pen.fl &= ~F.INVISIBLE; break;
        case 29: pen.fl &= ~F.STRIKE; break;
        case 39: pen.fg = 0; break;
        case 49: pen.bg = 0; break;
        case 38: case 48: case 58: {
          const [color, last] = readExtendedColor(p, i);
          if (color >= 0 && v === 38) pen.fg = color;
          else if (color >= 0 && v === 48) pen.bg = color;
          // 58 (underline colour) is parsed so its arguments are consumed, but not stored.
          i = last;
          break;
        }
        default: break;
      }
  }
}

/** The SGR parameters that recreate `pen` from a reset (for DECRQSS), e.g. "0;1;38;5;208". */
export function sgrString(pen: Pen): string {
  const out = ['0'];
  const fl = pen.fl;
  if (fl & F.BOLD) out.push('1');
  if (fl & F.FAINT) out.push('2');
  if (fl & F.ITALIC) out.push('3');
  const ul = (fl & F.UNDERLINE_MASK) >> UL;
  if (ul === 1) out.push('4');
  else if (ul === 2) out.push('21');
  else if (ul > 2) out.push(`4:${ul}`);
  if (fl & F.BLINK) out.push('5');
  if (fl & F.INVERSE) out.push('7');
  if (fl & F.INVISIBLE) out.push('8');
  if (fl & F.STRIKE) out.push('9');
  const color = (c: number, base: number): void => {
    if (c === Color.DEFAULT) return;
    if (c & Color.RGB) out.push(`${base + 8};2;${(c >> 16) & 255};${(c >> 8) & 255};${c & 255}`);
    else {
      const i = c & 255;
      if (i < 8) out.push(String(base + i));
      else if (i < 16) out.push(String(base + 60 + i - 8));
      else out.push(`${base + 8};5;${i}`);
    }
  };
  color(pen.fg, 30);
  color(pen.bg, 40);
  return out.join(';');
}
