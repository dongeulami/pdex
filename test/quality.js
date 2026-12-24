// Measures how faithfully the on-screen page matches an ideal render at the same device resolution.
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs');
(async () => {
  const dsf = process.argv[2] || '1.25', zoom = parseFloat(process.argv[3] || '0.6'), label = process.argv[4] || 'run';
  const app = await electron.launch({ args: ['--no-sandbox', ...(process.env.QARGS ? process.env.QARGS.split(' ') : []), `--force-device-scale-factor=${dsf}`, path.join(__dirname, '..'), path.join(__dirname, 'fixtures', process.env.QPDF || 'english.pdf')] });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 760));
  await page.waitForSelector('.page.rendered', { timeout: 20000 });
  await page.evaluate((z) => window.__studio.runCommand && (window.__studio.S.fit = null, window.__studio.S.scale = z, window.__studio.layoutAll()), zoom);
  await page.waitForTimeout(1800);
  const info = await page.evaluate(async () => {
    const el = document.querySelector('.page'); const r = el.getBoundingClientRect();
    const cv = el.querySelector('canvas.pcanvas');
    return { dpr: devicePixelRatio, rect: [r.left, r.top, r.width, r.height], canvas: [cv.width, cv.height], css: [cv.getBoundingClientRect().width, cv.getBoundingClientRect().height] };
  });
  const buf = await page.screenshot({ scale: 'device' });
  fs.writeFileSync(`out/q_${label}.png`, buf);
  // ideal: render the same page at exactly the on-screen device-pixel size
  const ideal = await page.evaluate(async () => {
    const S = window.__studio.S; const p = S.pages[0];
    const pg = await S.sources[0].pdf.getPage(1);
    const el = document.querySelector('.page'); const r = el.getBoundingClientRect();
    const W = Math.round(r.width * devicePixelRatio), H = Math.round(r.height * devicePixelRatio);
    const vp = pg.getViewport({ scale: W / pg.getViewport({ scale: 1 }).width });
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    await pg.render({ canvas: c, canvasContext: c.getContext('2d', { alpha: false, willReadFrequently: true }), viewport: vp }).promise;
    return c.toDataURL('image/png');
  });
  fs.writeFileSync(`out/q_${label}_ideal.png`, Buffer.from(ideal.split(',')[1], 'base64'));
  fs.writeFileSync(`out/q_${label}.json`, JSON.stringify(info));
  console.log(label, JSON.stringify(info));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { w.__forceClose = true; }));
  await app.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
