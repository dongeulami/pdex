// erase a name from a scanned page that was OCR'd: neither picture text nor hidden text may keep it
module.exports = async (app, page, { shot, sleep }) => {
  const S = (f, a) => page.evaluate(f, a);
  await page.waitForSelector('.page.rendered'); await sleep(600);
  await S(() => window.__studio.runOcr('current')); await sleep(400);
  await S(() => { document.querySelectorAll('.textLayer span.ocr').forEach((e) => { e.style.color = 'rgba(230,0,0,.6)'; }); }); await sleep(200);
  await shot(page, 'or1');
  await S(() => window.__studio.setTool('redact')); await S(() => window.__studio.runSearch('이채원')); await sleep(400);
  await page.click('#inspector [data-act="redact-hits"]'); await sleep(200);
  const pr = S(() => window.__studio.save()); await page.waitForSelector('.scrim .btn.danger'); await page.click('.scrim .btn.danger'); console.log('saved', await pr); await sleep(1200);
  const b = await S(() => Array.from(window.__studio.S.sources[0].bytes)); require('fs').writeFileSync(__dirname + '/out/ocr_redacted.pdf', Buffer.from(b));
  await shot(page, 'or2');
};
