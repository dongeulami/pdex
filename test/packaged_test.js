const { _electron: electron } = require('playwright-core');
const path = require('path');
(async () => {
  const exe = path.join(__dirname, '..', 'dist', 'linux-unpacked', 'pdex');
  const app = await electron.launch({ executablePath: exe, args: ['--no-sandbox', path.join(__dirname, 'fixtures', 'annotated.pdf')] });
  const page = await app.firstWindow();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.waitForSelector('.page.rendered', { timeout: 20000 });
  await page.waitForTimeout(1000);
  console.log('packaged OK; url', page.url(), 'isPackaged', await app.evaluate(({ app }) => app.isPackaged), 'text spans', await page.$$eval('.textLayer span', (s) => s.length));
  await page.screenshot({ path: path.join(__dirname, 'out', 'packaged.png') });
  console.log('errors', errs);
  await app.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
