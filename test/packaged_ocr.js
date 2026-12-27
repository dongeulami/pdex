// OCR in the packaged app: native engine from asar, then the WebAssembly fallback.
const { _electron: electron } = require('playwright-core'); const path = require('path');
(async () => {
  for (const wasm of [false, true]) {
    const app = await electron.launch({ executablePath: process.argv[2], args: ['--no-sandbox', path.join(__dirname, 'fixtures/scan_tables.pdf')] });
    const page = await app.firstWindow(); page.on('console', (m) => { if (/error|warn/.test(m.type())) console.log(m.type(), m.text().slice(0, 200)); });
    await page.waitForSelector('.page.rendered', { timeout: 60000 });
    const r = await page.evaluate(async (wasm) => {
      window.__ocrForceWasm = wasm; const m = await import('./ocr.js'); const mode = await m.warmUp();
      const t = performance.now(); await window.__studio.runOcr('current'); const p = window.__studio.S.pages[0];
      return { mode, ms: Math.round(performance.now() - t), n: p.ocr?.lines.length, row: p.ocr?.lines.filter((l) => l.cell).slice(-6).map((l) => l.words.map((w) => w.t).join(' ')).join(' | ') };
    }, wasm);
    console.log('PACKAGED', JSON.stringify(r));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())); await app.close().catch(() => {});
  }
})().catch((e) => { console.error(e); process.exit(1); });
