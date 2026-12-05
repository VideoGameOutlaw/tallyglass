# Tallyglass

Tallyglass is a terminal emulator core in strict TypeScript, with no runtime dependencies, plus a Canvas 2D renderer and a demo that replays recorded terminal sessions.

**[Open the live demo](https://videogameoutlaw.github.io/tallyglass/)**

![The demo page showing the Unicode test card and the sequence inspector](docs/screenshot.png)

> Built by Claude Opus 5.5, published as an experiment.

## Features

- **Parser**: Paul Williams' DEC ANSI parser state machine (ground, escape, CSI entry/param/intermediate/ignore, DCS entry/param/intermediate/passthrough/ignore, OSC string, SOS/PM/APC string), run on code points. C0 and 8-bit C1 controls, colon sub-parameters, streaming UTF-8 with U+FFFD replacement per maximal subpart.
- **Screen**: primary and alternate screens (47, 1047, 1048, 1049), a scrollback ring buffer, DECSC/DECRC, DECSTBM, DECSLRM with DECLRMM, origin mode, autowrap with the pending-wrap flag, IRM, LNM, tab stops (HT, HTS, TBC, CHT, CBT), DECDWL/DECDHL/DECSWL, DECALN, RIS, DECSTR.
- **Editing**: CUU/CUD/CUF/CUB/CNL/CPL/CHA/HPA/HPR/VPA/VPR/CUP/HVP, ED (0-3), EL, ICH, DCH, IL, DL, ECH, REP, SU, SD, DECIC, DECDC. Erases fill with the current background (BCE).
- **Rendition**: SGR bold, faint, italic, underline styles (single, double, curly, dotted, dashed via `4:n`), blink, inverse, invisible, strike; 16, 256 and truecolor foreground and background in both `38;5;n` / `38;2;r;g;b` and `38:2::r:g:b` forms.
- **Unicode**: East Asian Width and Emoji_Presentation widths, combining marks, emoji ZWJ sequences (a ZWJ joins two pictographs, UAX #29 GB11), emoji modifiers and regional-indicator flags kept as one grapheme cluster per cell. Wide characters never split at the right margin.
- **Character sets**: G0-G3 designation, SO/SI, LS2/LS3, SS2/SS3, DEC Special Graphics and UK.
- **OSC**: 0/1/2 titles, OSC 8 hyperlinks (a link id per cell), OSC 52 parsed and counted but only applied when `allowClipboardWrite` is set; clipboard queries are never answered.
- **Host replies**: DSR 5/6, DECXCPR, DA1, DA2, DECRQM for ANSI and DEC modes, DECRQSS (DCS $ q) for SGR, DECSTBM, DECSLRM, DECSCUSR, DECSCA and DECSCL, and the kitty keyboard flags query (`CSI ? u`).
- **Input encoders**: keys (normal and application cursor keys, DECKPAM/DECNKM keypad, PC-style modifier parameters, xterm modifyOtherKeys levels 1 and 2, and flag 1 of the kitty keyboard protocol with its per-screen push/pop/set stack), mouse reports (X10, 1000, 1002, 1003, legacy and SGR 1006), focus events (1004) and bracketed paste (2004, with embedded end markers removed).
- **Reflow**: resizing the primary screen re-wraps soft-wrapped lines, including history, and keeps the cursor on the same text cell.
- **Renderer**: Canvas 2D with a glyph atlas, dirty-row tracking, block/underline/bar cursors, mouse selection (drag, double-click word, triple-click line, alt+drag rectangle) anchored to absolute line numbers, a hidden text mirror for screen readers and a rate-limited live region.

## How it works

**Parsing.** Bytes go through a streaming UTF-8 decoder into a reusable `Uint32Array` of code points. The parser walks them with the Williams state machine. In GROUND it scans a whole run of printable code points and hands it to `print` in one call, which is where most time goes for plain output. Parameters live in a fixed `Int32Array` with a parallel array that marks values introduced by `:`, so `38:2::10:20:30` stays one parameter with sub-parameters while `38;2;10;20;30` stays five. The parser records the code-point range of every action it dispatches; the demo's inspector uses this to show which bytes produced which action.

**Cells.** A row stores four parallel `Uint32Array`s: the first code point, foreground, background and a flag word (style bits, underline style, the WIDE and SPACER halves of a two-column character, a PAD marker for the blank left when a wide character wrapped, and the OSC 8 link id in the top 16 bits). Cells holding more than one code point keep the full cluster string in a small per-row map. Every mutation bumps the row's version number.

**Screen and history.** A buffer is a ring of rows whose last `rows` entries are the screen. A full-screen scroll is a push onto the ring, so the row leaving the top becomes history at no cost, and when the ring is full the oldest row object is reset and reused. Scrolls inside a region, or inside left/right margins, move row objects or copy cell rectangles, then repair any wide character cut in half by the copy. The buffer also counts every row the ring has evicted (`lineBase`); ring index i is absolute line `lineBase + i`, and selections store absolute lines, so a selection stays on its text while history scrolls away and disappears together with it. A resize re-makes the rows and starts a new numbering, so it clears the selection.

**Printing.** The pending-wrap flag follows the DEC model: after writing in the last column the cursor stays there with the flag set, and only the next printable character wraps. Cursor movements, CR, BS and erases clear it; HT at the right edge leaves it set, as in xterm. Narrow ASCII-range runs take a fast path that writes straight into the row arrays; anything that could be wide, combining, charset-mapped, inserted or part of a cluster goes through the per-character path, which decides whether the code point joins the previous cell's grapheme cluster. As in xterm, the flag is set even while DECAWM is off; DECAWM only decides, when the next character arrives, whether to wrap or to overwrite the last column. So re-enabling autowrap in between makes the next character wrap.

**Reflow.** On a column change the primary screen collects logical lines (rows joined by the soft-wrap flag), drops PAD cells and trailing blanks, and wraps them again at the new width, moving a wide character to the next row rather than splitting it. The cursor and the old top-of-screen row are mapped through the rewrap as points, so the screen keeps its top line and the cursor lands on the same text cell; a cursor past the end of the text keeps its distance from it. Blank rows below the cursor are trimmed or added at the bottom. The alternate screen is clipped instead, as xterm does.

**Keys.** `encodeKey(term.modes, event)` takes a DOM-style key event. Without any protocol enabled it produces xterm's legacy bytes: C0 controls for ctrl+key, an ESC prefix for alt, `CSI`/`SS3` cursor keys by DECCKM, `SS3` keypad codes after DECKPAM, `CSI 1 ; m X` and `CSI n ; m ~` for modified function keys. With modifyOtherKeys (`CSI > 4 ; n m`) level 2 every key with ctrl, alt or super becomes `CSI 27 ; m ; code ~`; level 1 does so only where the legacy form is lost (ctrl+comma, ctrl+shift+letter). With kitty flag 1 (`CSI > 1 u`), Escape and keys with ctrl, alt or super become `CSI code ; m u` with the unshifted key as the code, keypad keys use the protocol's private-use numbers, and plain text, shifted text, Enter, Tab and Backspace stay as they were.

**Rendering.** The renderer keeps, per screen row, the row object, its version and a key for cursor and selection state from the last frame, and repaints only rows where any of these changed. Glyphs are drawn once per (text, bold, italic, colour, width) into a 1024x1024 atlas canvas and copied with `drawImage`; the atlas is cleared when full. Each slot keeps a 2-pixel transparent margin, so the bilinear filter of a 2x-scaled copy on a double-width or double-height row never picks up a neighbouring glyph. Double-width and double-height rows are drawn with a 2x transform and clipped to their half. The hidden mirror holds one plain `div` per row, updated when a row is repainted; it is not a live region, so a full-screen redraw is not read out. A separate polite live region speaks the text of changed rows at most every 500 ms and at most the latest 6 rows.

## Correctness

- **Unit tests** (`test/*.test.ts`, 105 tests) cover each control function with the expected screen written from the VT510 manual and xterm's ctlseqs, plus the parser, UTF-8 edge cases, SGR, widths and clusters, host replies, mouse/focus/paste encoding, reflow and selection.
- **Scenes** (`test/scenes.test.ts`): vttest-style scripted screens (a cursor-movement border, autowrap at the last column, a scroll region with left/right margins, origin mode, wide characters at the right margin, double-width lines, editing) and the final screens of the three demo recordings, compared with golden dumps in `test/golden/`. Each golden was checked by hand before it was committed.
- **Fuzz** (`test/fuzz.test.ts`): 1,500 seeded programs of random bytes biased towards control sequences, split at random points and mixed with random resizes, plus pure random bytes. Nothing may throw; afterwards the cursor and margins must be in bounds, every row must have the right width and every WIDE cell must have its SPACER. The fuzzer found a real bug during development: DCH read a stale spacer left behind by its own cell move and erased a wide character it had just shifted. A second fuzz test writes 300 random programs once whole and once in random chunks (mostly 1 to 4 bytes, so UTF-8 sequences, escape sequences and OSC strings are split everywhere) and requires the identical state: every cell, flag, cursor, margin, mode and host reply.
- **Planted bugs** (`npm run plant-bugs`): 17 realistic bugs are planted one at a time in a scratch copy and the suite must fail for each: pending wrap not cleared by CUB, IND ignoring the scroll region, a wide character split at the right margin, `38;5` parsed as `38;2`, EL not using the current background, reflow treating wide characters as one column, the UTF-8 decoder accepting overlong forms, the DCH stale-spacer bug, and one for each bug fixed in review (listed below) plus a dropped multi-byte character at a chunk boundary and kitty flag 1 ignoring ctrl.
- **Review fixes** (`test/regressions.test.ts`), each pinned by a test that failed before the fix: a UTF-8 sequence left incomplete by one `write()` could push the last code point of a chunk over 4,096 bytes out of the decode buffer; ZWJ joined any following character into the cell (`a`, ZWJ, `b` became one cell); an OSC string over the limit was dispatched truncated (a cut-off OSC 52 or title) instead of dropped, and was buffered as one JS string per code point; digits after the 32nd parameter were appended to the last value; the last-column flag was not set while DECAWM was off; selections drifted once the scrollback ring was full.

### Differential test against xterm.js

`npm run diff-xterm` runs 2,000 seeded random programs (8-37 columns, 3-12 rows) through Tallyglass and `@xterm/headless` 5.5.0 (a dev dependency only) and compares screen text, cursor position and per-cell bold, italic, underline, inverse, foreground and background. Result on 2,000 programs:

| group | programs | identical |
|---|---|---|
| cursor movement | 195 | 100.0% |
| editing (ICH, DCH, IL, DL, REP, IRM) | 204 | 100.0% |
| scroll regions, IND, RI, NEL, SU, SD | 206 | 100.0% |
| SGR | 197 | 100.0% |
| wide characters | 191 | 100.0% |
| erase | 202 | 97.0% |
| modes (DECAWM, DECOM, DECSC, tabs) | 205 | 97.1% |
| all groups mixed | 600 | 87.3% |
| **overall** | **2,000** | **95.6%** |

Every remaining difference was reduced to a minimal input (`test/xterm-differences.test.ts` holds one per kind) and checked against the VT510 manual and xterm's ctlseqs. In each case Tallyglass follows the documents and xterm.js does not, or the documents leave the behaviour open:

- **SD (`CSI T`) fills with the default background in xterm.js** while it uses the current background for SU, IL and RI. Tallyglass uses it for all four (background colour erase, as xterm does). This is 55 of the 56 attribute differences.
- **DECSC saves an absolute history row in xterm.js** (`ybase + y`), so after the screen scrolls, DECRC lands one row higher per scrolled line. The VT510 DECSC saves the cursor position on the screen. Example: `LF LF DECSC LF(scroll) DECRC U` puts `U` on row 3 in Tallyglass, row 2 in xterm.js.
- **Relative moves in origin mode add the top margin twice in xterm.js.** With DECOM set, CUU, CPL, CNL and CHA move the cursor and then add the top margin again, so with a region starting on row 4 the cursor lands 3 rows too low (clamped to the bottom margin). The VT510 says CUU stops at the top margin and CHA keeps the line; one attribute difference has the same cause.
- **DECRC with nothing saved keeps origin mode in xterm.js.** The VT510 DECRC entry says that without a prior DECSC it homes the cursor and resets origin mode, which Tallyglass does.
- **DECRC restores the last-column flag in Tallyglass**; xterm.js clears it. The VT510 DECSC entry lists the "wrap flag" among the saved state; Tallyglass reads that as the pending-wrap flag.
- **Erasing with a pending wrap.** xterm.js keeps a pending wrap as cursor column = width, past the last cell. So ED 0 and EL 0 erase nothing on the last column, and after ED 1/2 or EL 1/2 the next character still wraps. ECMA-48 and the VT510 say ED 0/EL 0 erase from the cursor position inclusive, and neither says an erase keeps the last-column flag; Tallyglass erases the last column and clears the flag for every ED and EL variant.
- **A narrow character after a wide one in the last two columns with DECAWM off** is dropped by xterm.js; Tallyglass writes it in the last column and erases the cut-off wide character.
- **xterm.js threw** on 3 erase programs (`Cannot set properties of undefined (setting 'isWrapped')`); they count as differences.

## Performance

`npm run bench` feeds generated streams in 64 KiB chunks to a fresh 120x40 terminal with 1,000 lines of history and reports the best of 5 runs. xterm.js is driven through its internal `writeSync` so both sides do the same synchronous work. Measured with Node 22.23 on an Intel Mac while other jobs were running, so treat the numbers as rough:

| stream | size | Tallyglass | @xterm/headless 5.5 |
|---|---|---|---|
| plain text | 16 MB | 52.8 MB/s | 44.6 MB/s |
| SGR-heavy (256/truecolor every word) | 16 MB | 22.5 MB/s | 31.4 MB/s |
| cursor-heavy (a `top`-like screen redrawn 900 times) | 1.8 MB | 24.9 MB/s | 29.6 MB/s |

Tallyglass is faster on plain text and slower on escape-heavy streams, where xterm.js's table-driven parser and attribute handling win.

## Usage

```ts
import { Terminal, screenText } from 'tallyglass';

const term = new Terminal({ cols: 80, rows: 24, onData: (reply) => sendToHost(reply) });
term.write('\x1b[1;32mhello\x1b[0m world\r\n');
console.log(screenText(term));
term.resize(40, 24); // reflows the primary screen

// Keys: DOM-style events in, bytes for the host out (follows DECCKM, DECKPAM, modifyOtherKeys, kitty flag 1).
import { encodeKey } from 'tallyglass';
window.addEventListener('keydown', (e) => {
  const bytes = encodeKey(term.modes, { key: e.key, code: e.code, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey });
  if (bytes) sendToHost(bytes);
});
```

The renderer lives in `tallyglass/canvas`:

```ts
import { CanvasRenderer } from 'tallyglass/canvas';
const renderer = new CanvasRenderer(canvasElement, term, { mirror: hiddenDiv });
renderer.attachSelection();
requestAnimationFrame(function frame() { renderer.render(); requestAnimationFrame(frame); });
```

## Run and test

Requires Node 22.18 or newer (TypeScript runs directly with type stripping).

```sh
npm install
npm test                 # unit, scene and fuzz tests
npm run typecheck
npm run plant-bugs       # each planted bug must be caught
npm run diff-xterm       # differential test against @xterm/headless (2000 programs)
npm run bench            # throughput
npm run dev              # demo at http://127.0.0.1:5317
npm run build && npm run test:page   # build the demo and check it in headless Chromium
UPDATE_GOLDEN=1 node --test test/scenes.test.ts   # regenerate golden dumps after an intended change
```

## Limitations

- No real host: there is no pty, and the demo only replays generated recordings, so the key encoder is tested against the documented byte sequences, not against real programs.
- Kitty keyboard protocol: only flag 1 (disambiguate) changes the encoding. Flags 2, 4, 8 and 16 (event types, alternate keys, all keys as escape codes, associated text) are stored and reported but not acted on. Keypad keys with modifiers in DECKPAM mode send the unmodified SS3 code.
- Width tables come from the Unicode data of the Node version that ran `scripts/gen-unicode.ts` plus a hand-kept East Asian Width list. Text-presentation emoji followed by VS16 (such as `❤️`) stay one column wide, which differs from some terminals.
- Not implemented: DECCOLM (132 columns), selective erase and protected cells, DCS functions other than DECRQSS (other DCS strings are parsed and dropped), sixel and other image protocols, the 8-bit GR character sets, the underline colour of SGR 58 (parsed, not stored), blink rendering, and window manipulation (`CSI t`).
- DECSTR keeps autowrap on, as xterm does, where the VT510 manual turns it off.
- Reflow keeps the cursor and the top line; when narrowing pushes text below the cursor past the bottom, the lowest rows are dropped.
- A resize clears the selection, because reflow re-makes the rows.
- The renderer is only checked in headless Chromium; it has no ligatures and draws box-drawing characters from the font rather than geometrically.

## License

MIT
