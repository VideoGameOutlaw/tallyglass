import { Terminal, type TerminalOptions } from '../src/terminal.ts';
import { screenLines } from '../src/dump.ts';

/** A terminal that records what it sends back to the host. */
export function term(cols: number, rows: number, opts: TerminalOptions = {}): Terminal & { sent: string[] } {
  const sent: string[] = [];
  const t = new Terminal({ cols, rows, onData: (d) => sent.push(d), ...opts }) as Terminal & { sent: string[] };
  t.sent = sent;
  return t;
}

/** Writes input to a fresh terminal and returns its rows (trailing spaces trimmed). */
export function run(cols: number, rows: number, input: string): string[] {
  const t = term(cols, rows);
  t.write(input);
  return screenLines(t);
}

export const cursor = (t: Terminal): [number, number] => [t.buf.y + 1, t.buf.x + 1];
