// Renders a fixture in pdex and prints a crop of the page as base64 PNG (for CI on Windows).
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs');
(async () => {
  const [label, fixture = 'table_ko.pdf', zoom = '1.1'] = process.argv.slice(2);
  const work = path.join(__dirname, 'out'); fs.mkdirSync(work, { recursive: true });
  const app = await electron.launch({ args: [path.join(__dirname, '..'), path.join(__dirname, 'fixtures', fixture)] });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1300, 900); w.center(); });
  await page.waitForSelector('.page.rendered', { timeout: 60000 });
  await page.evaluate(async (z) => { const s = window.__studio; s.S.scale = z; s.layoutAll(); }, parseFloat(zoom));
  await page.waitForTimeout(2500);
  const info = await page.evaluate(() => { const el = document.querySelector('.page.rendered'); const r = el.getBoundingClientRect(); return { dpr: devicePixelRatio, r: [r.x, r.y, r.width, r.height] }; });
  console.log('INFO', label, JSON.stringify(info));
  const [x, y, w] = info.r;
  const buf = await page.screenshot({ clip: { x: x + 20, y: y + 30, width: Math.min(560, w - 40), height: 260 } });
  fs.writeFileSync(path.join(work, `win_${label}.png`), buf);
  console.log(`BEGIN-PNG ${label}`);
  buf.toString('base64').match(/.{1,4000}/g).forEach((l) => console.log('B64 ' + l));
  console.log(`END-PNG ${label}`);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()));
  await app.close().catch(() => {});
})().catch((e) => { console.error(e); process.exit(1); });
