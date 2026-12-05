// Horizontal tab stops: every 8 columns at power-on and after RIS; HTS sets
// one, TBC clears one or all. A resize keeps the stops inside the old width
// and puts default stops in the new columns.

export class TabStops {
  private stops: Uint8Array;

  constructor(cols: number) {
    this.stops = TabStops.defaults(cols);
  }

  private static defaults(cols: number): Uint8Array {
    const t = new Uint8Array(cols);
    for (let x = 8; x < cols; x += 8) t[x] = 1;
    return t;
  }

  reset(cols: number): void {
    this.stops = TabStops.defaults(cols);
  }

  resize(cols: number): void {
    const t = TabStops.defaults(cols);
    t.set(this.stops.subarray(0, Math.min(cols, this.stops.length)));
    this.stops = t;
  }

  set(x: number): void {
    this.stops[x] = 1;
  }

  clear(x: number): void {
    this.stops[x] = 0;
  }

  clearAll(): void {
    this.stops.fill(0);
  }

  /** The column n stops right of x, stopping at `right`. */
  next(x: number, n: number, right: number): number {
    while (n-- > 0 && x < right) {
      x++;
      while (x < right && !this.stops[x]) x++;
    }
    return x;
  }

  /** The column n stops left of x, stopping at `left`. */
  prev(x: number, n: number, left: number): number {
    while (n-- > 0 && x > left) {
      x--;
      while (x > left && !this.stops[x]) x--;
    }
    return x;
  }
}
