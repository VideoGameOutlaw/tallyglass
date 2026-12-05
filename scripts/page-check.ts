// Serves web/dist and checks the demo in headless Chromium at several widths:
// no sideways overflow, the canvas draws, the inspector lists actions, the
// recordings switch, and the column slider reflows the screen.
//   node scripts/page-check.ts [--shots DIR]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../web/dist/', import.meta.url));
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent((req.url ?? '/').split(/[?#]/)[0]!)).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(root, path.endsWith('/') ? `${path}index.html` : path));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const addr = server.address();
const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt >= 0 ? process.argv[shotsAt + 1] : undefined;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = false;
try {
  for (const width of [375, 800, 1024, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`console error: ${m.text()}`);
    });
    await page.goto(url);
    // Fallback-font check: every font on the page, the monospace ones included, becomes Verdana.
    await page.addStyleTag({ content: '*, #actions { font-family: Verdana, sans-serif !important; }' });
    await page.waitForTimeout(1500);
    const overflow = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if ((await overflow()) > 0) problems.push(`page overflows sideways by ${await overflow()}px`);
    // The canvas must show more than one colour (text drawn on the background).
    const colours = await page.evaluate(() => {
      const c = document.getElementById('term') as HTMLCanvasElement;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const seen = new Set<number>();
      for (let i = 0; i < d.length; i += 4 * 97) seen.add((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
      return seen.size;
    });
    if (colours < 5) problems.push(`canvas shows only ${colours} colours`);
    const items = await page.locator('#actions li').count();
    if (items < 5) problems.push(`inspector lists ${items} actions`);
    await page.getByRole('button', { name: 'Dashboard' }).click();
    const altOk = await page.waitForFunction(() => document.getElementById('status')!.textContent!.includes('alternate screen'), null, { timeout: 8000 }).then(() => true, () => false);
    if (!altOk) problems.push(`dashboard status: ${await page.locator('#status').textContent()}`);
    await page.getByRole('button', { name: 'Build log' }).click();
    await page.getByRole('slider', { name: 'Position' }).fill('1000');
    await page.getByRole('slider', { name: 'Columns' }).fill('40');
    const resized = await page.waitForFunction(() => document.getElementById('status')!.textContent!.startsWith('40x24, primary'), null, { timeout: 8000 }).then(() => true, () => false);
    if (!resized) problems.push(`resize status: ${await page.locator('#status').textContent()}`);
    const mirror = (await page.locator('#mirror').textContent()) ?? '';
    if (!mirror.includes('Finished')) problems.push('accessibility mirror lacks the screen text');
    // Only one live region, and it never holds more than a few rows at once.
    const live = await page.locator('#mirror [aria-live]').all();
    if (live.length !== 1) problems.push(`mirror has ${live.length} live regions`);
    else {
      const said = ((await live[0]!.textContent()) ?? '').split('\n').filter(Boolean).length;
      if (said > 6) problems.push(`live region announces ${said} rows at once`);
    }
    if (await page.locator('#mirror[aria-live]').count()) problems.push('the whole mirror is live');
    if ((await overflow()) > 0) problems.push(`page overflows sideways after resize by ${await overflow()}px`);
    if (shots) await page.screenshot({ path: join(shots, `page-${width}.png`), fullPage: true });
    console.log(`${width}px: ${problems.length ? problems.join('; ') : 'ok'}`);
    if (problems.length) failed = true;
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
if (failed) process.exit(1);
