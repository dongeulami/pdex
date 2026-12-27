module.exports = async (app, page, { shot, sleep }) => {
  await sleep(1500);
  await shot(page, 'o1_suggest');
  console.log('toast', await page.textContent('#toast'));
  const t0 = Date.now();
  await page.click('#toast button');
  await sleep(2500);
  await shot(page, 'o2_progress');
  console.log('hud', await page.textContent('#ocr-label'));
  await page.waitForSelector('#ocr-hud.hidden', { state: 'attached', timeout: 170000 });
  console.log('ocr secs', (Date.now() - t0) / 1000);
  console.log('result toast', await page.textContent('#toast'));
  const words = await page.evaluate(() => window.__studio.S.pages.map(p => p.ocr ? p.ocr.lines.map(l => l.words.map(w => w.t).join(' ')) : null));
  console.log(JSON.stringify(words, null, 0));
  // search an OCR'd word
  await page.evaluate(() => window.__studio.runCommand('find'));
  await page.keyboard.insertText('메가시티'); await sleep(1500);
  console.log('search', await page.textContent('#search-count'));
  await page.keyboard.press('Escape');
  // highlight OCR text by drag selection
  await page.evaluate(() => document.querySelector('#viewer').scrollTo(0, 0)); await sleep(600);
  await page.click('[data-tool="highlight"]');
  const span = await page.evaluateHandle(() => [...document.querySelectorAll('.textLayer span.ocr')].find(s => s.textContent.includes('하천')) || document.querySelector('.textLayer span.ocr:nth-of-type(5)'));
  const b = await span.boundingBox();
  await page.mouse.move(b.x + 1, b.y + b.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 3, b.y + b.height / 2, { steps: 8 }); await page.mouse.up(); await sleep(400);
  await page.click('[data-tool="select"]');
  await shot(page, 'o3_highlight');
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/ocr_out.pdf' }); });
  await page.evaluate(() => window.__studio.runCommand('save-as'));
  await page.waitForFunction(() => !window.__studio.S.dirty, null, { timeout: 20000 }); await sleep(1200);
  console.log('after reload text spans', await page.$$eval('.textLayer span:not(.ocr)', (s) => s.filter(x => x.textContent.trim()).length));
};
