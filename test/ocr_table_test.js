// OCR of scanned tables through the UI: cells stay separate on copy and in the saved PDF
module.exports = async (app, page, { shot, sleep }) => {
  const S = (f, a) => page.evaluate(f, a);
  await page.waitForSelector('.page.rendered'); await sleep(800);
  const t = Date.now();
  await S(() => { window.__studio.runCommand('ocr-all'); });
  await sleep(400);
  await page.waitForSelector('#ocr-hud.hidden', { state: 'attached', timeout: 170000 });
  console.log('secs', (Date.now() - t) / 1000, 'toast', await page.textContent('#toast'));
  const txt = await S(() => window.__studio.S.pages.map((p) => p.ocr.lines.map((l) => l.words.map((w) => w.t).join(' ') + l.sep).join('')));
  console.log('PAGE3\n' + txt[2] + '\nPAGE5\n' + txt[4]);
  await sleep(500);
  const sel = await S(() => { const d = document.querySelector('.page.rendered .textLayer'); const r = document.createRange(); r.selectNodeContents(d); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString(); });
  console.log('COPY\n' + sel.slice(-420));
  await S(() => getSelection().removeAllRanges());
  await S(() => { document.querySelectorAll('.textLayer span.ocr').forEach((e) => { e.style.color = 'rgba(220,0,0,.75)'; e.style.outline = '1px solid rgba(0,90,255,.35)'; }); });
  await S(() => { window.__studio.S.scale = 1.1; }); await shot(page, 'ot1');
  const bytes = await S(async () => Array.from(await window.__studio.buildBytes(window.__studio.S.pages)));
  require('fs').writeFileSync(__dirname + '/out/ocr_tables.pdf', Buffer.from(bytes));
};
