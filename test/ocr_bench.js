// OCR accuracy/speed bench: node ocr_bench.js <image dir> <out.json> [names...]   (images are fed to src/ocr.js in the app)
const { _electron: electron } = require('playwright-core');
const path = require('path'), fs = require('fs');
(async () => {
  const [dir, out, ...only] = process.argv.slice(2);
  const app = await electron.launch({ args: ['--no-sandbox', path.join(__dirname, '..')] });
  const page = await app.firstWindow(); page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text()); });
  await page.waitForTimeout(800);
  if (process.env.WASM) await page.evaluate(() => { window.__ocrForceWasm = true; });
  const res = {};
  console.log('isolated', await page.evaluate(() => crossOriginIsolated), 'cores', await page.evaluate(() => navigator.hardwareConcurrency));
  for (const f of fs.readdirSync(dir).filter((f) => /\.(jpg|png)$/.test(f) && (!only.length || only.some((o) => f.includes(o)))).sort()) {
    const b64 = fs.readFileSync(path.join(dir, f)).toString('base64');
    const r = await page.evaluate(async ([b64, side, tune]) => {
      const { recognizeCanvas } = await import('app://pdfstudio/src/ocr.js');
      const im = new Image(); im.src = 'data:image/jpeg;base64,' + b64; await im.decode();
      const k = side / Math.max(im.width, im.height), c = document.createElement('canvas');
      c.width = Math.round(im.width * k); c.height = Math.round(im.height * k);
      const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, c.width, c.height);
      const t = performance.now(); const r = await recognizeCanvas(c, null, tune); r.ms = Math.round(performance.now() - t); return r;
    }, [b64, +(process.env.SIDE || 2600), JSON.parse(process.env.TUNE || '{}')]);
    console.log(f, r.ms + 'ms', 'skew', r.skew, 'tables', r.tables, r.engine, JSON.stringify(r.tm));
    res[f.replace(/\.\w+$/, '')] = r;
  }
  fs.writeFileSync(out, JSON.stringify(res));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()));
  await app.close().catch(() => {});
})().catch((e) => { console.error(e); process.exit(1); });
