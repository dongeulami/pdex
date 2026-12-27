module.exports = async (app, page, { shot, sleep, OUT }) => {
  const fs = require('fs'), path = require('path');
  const st = () => page.evaluate(() => ({ pages: window.__studio.S.pages.map(p => `${p.src}:${p.index}@${p.rotation}[${p.annots.map(a=>a.type).join(',')}]`) }));
  // signature: inject a saved signature then place it
  await page.evaluate(() => localStorage.setItem('pdfstudio.signatures', JSON.stringify([{ w: 200, h: 60, strokes: [[0,50,20,10,40,55,60,15,80,50,100,20,120,45,140,30,160,40,200,35]] }])));
  await page.click('[data-tool="signature"]'); await sleep(250);
  await shot(page, 'ui8_sigmenu');
  await page.click('.sig-item .pick'); await sleep(400);
  await shot(page, 'ui9_sigplaced');
  // new signature pad
  await page.click('[data-tool="signature"]'); await sleep(200);
  await page.click('.menu button:has-text("새 서명 만들기")'); await sleep(300);
  const pad = await (await page.$('.sig-pad')).boundingBox();
  await page.mouse.move(pad.x + 60, pad.y + 140); await page.mouse.down();
  for (let i = 0; i < 40; i++) await page.mouse.move(pad.x + 60 + i * 9, pad.y + 120 + Math.sin(i / 2.5) * 40 - i);
  await page.mouse.up();
  await shot(page, 'ui10_sigpad');
  await page.click('.sheet [data-x="ok"]'); await sleep(300);
  // image stamp via stubbed dialog
  await app.evaluate(({ dialog }, png) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [png] }); }, path.join(__dirname, 'out', 'sub_cmp.png'));
  await page.click('[data-tool="image"]'); await sleep(600);
  // insert another PDF after page 1
  await app.evaluate(({ dialog }, pdf) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pdf] }); }, path.join(__dirname, 'fixtures', 'english.pdf'));
  await page.click('.thumb:nth-child(1)');
  await page.evaluate(() => window.__studio.runCommand('insert-pdf')); await sleep(1200);
  console.log('after insert', await st());
  // drag thumbnail 5 (english p3) to top
  await page.locator('.thumb:nth-child(5)').dragTo(page.locator('.thumb:nth-child(1)'), { targetPosition: { x: 40, y: 5 } }); await sleep(800);
  console.log('after drag', await st());
  // delete page 3
  await page.click('.thumb:nth-child(3)'); await sleep(200);
  await page.evaluate(() => window.__studio.runCommand('delete-pages')); await sleep(600);
  // rotate current page 90 and draw/write on it
  await page.click('.thumb:nth-child(1)'); await sleep(500);
  await page.evaluate(() => window.__studio.runCommand('rotate-right')); await sleep(1200);
  await page.click('[data-tool="freetext"]');
  const pg = await (await page.$('.page')).boundingBox();
  await page.mouse.click(pg.x + pg.width * 0.3, pg.y + 120);
  await page.keyboard.insertText('회전 페이지 메모 ✓'); await page.keyboard.press('Escape'); await sleep(200);
  await page.click('[data-tool="ink"]');
  await page.mouse.move(pg.x + pg.width * 0.3, pg.y + 200); await page.mouse.down();
  await page.mouse.move(pg.x + pg.width * 0.6, pg.y + 260, { steps: 10 }); await page.mouse.up();
  await page.click('[data-tool="select"]'); await sleep(400);
  await page.evaluate(() => document.querySelector('#viewer').scrollTo(0, 0)); await sleep(500);
  await shot(page, 'ui11_rotated');
  console.log('final', await st());
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/ui_out2.pdf' }); });
  await page.evaluate(() => window.__studio.runCommand('save-as'));
  await page.waitForFunction(() => !window.__studio.S.dirty, null, { timeout: 15000 }); await sleep(1500);
  await shot(page, 'ui12_after_save');
  console.log('reloaded', await st());
};
