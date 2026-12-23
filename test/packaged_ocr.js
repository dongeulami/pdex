const { _electron: electron } = require('playwright-core');
const path = require('path');
(async () => {
  const exe = path.join(__dirname, '..', 'dist', 'linux-unpacked', 'pdex');
  const app = await electron.launch({ executablePath: exe, args: ['--no-sandbox', path.join(__dirname, 'fixtures', 'scanned.pdf')] });
  const page = await app.firstWindow();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.waitForSelector('.page.rendered', { timeout: 20000 });
  await page.evaluate(() => window.__studio.runOcr('all'));
  const n = await page.evaluate(() => window.__studio.S.pages.map(p => p.ocr ? p.ocr.lines.length : 0));
  console.log('packaged OCR lines per page', n, 'errors', errs);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { w.__forceClose = true; }));
  await app.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
