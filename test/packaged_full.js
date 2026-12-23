const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs');
(async () => {
  const exe = path.join(__dirname, '..', 'dist', 'linux-unpacked', 'pdex');
  const app = await electron.launch({ executablePath: exe, args: ['--no-sandbox', path.join(__dirname, 'fixtures', 'scanned.pdf')] });
  const page = await app.firstWindow();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.waitForSelector('.page.rendered', { timeout: 20000 });
  await page.evaluate(() => window.__studio.runOcr('all'));
  // add a Korean text box + highlight, then save (exercises pdf-lib, fontkit, font stripping)
  await page.evaluate(() => { const S = window.__studio.S; S.pages[0].annots.push({ id: 'k1', type: 'freetext', text: '한글 상자', fontSize: 14, color: [0,0,0], opacity: 1, rot: 0, rect: [100, 600, 200, 630] }, { id: 'h1', type: 'highlight', quads: [[100, 700, 300, 700, 100, 680, 300, 680]], color: [0.9, 0.93, 0.5], opacity: 1 }); });
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/pkg_out.pdf' }); });
  await page.evaluate(() => window.__studio.runCommand('save-as'));
  await page.waitForFunction(() => !window.__studio.S.dirty, null, { timeout: 20000 });
  console.log('saved', fs.statSync('/tmp/pkg_out.pdf').size, 'bytes; errors', errs);
  await app.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
