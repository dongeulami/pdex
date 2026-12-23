module.exports = async (app, page, { shot, sleep }) => {
  const st = () => page.evaluate(() => window.__studio.S.pages.map(p => `${p.src}:${p.index}@${p.rotation}[${p.annots.map(a=>a.type).join(',')}]`).join(' '));
  const path = require('path');
  await app.evaluate(({ dialog }, png) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [png] }); }, path.join(__dirname, 'out', 'ui9_sigplaced.png'));
  await page.click('[data-tool="image"]'); await sleep(700);
  await page.evaluate(() => localStorage.setItem('pdfstudio.signatures', JSON.stringify([{ w: 200, h: 60, strokes: [[0,50,20,10,40,55,60,15,80,50,100,20,120,45,140,30,160,40,200,35]] }])));
  await page.click('[data-tool="signature"]'); await sleep(250);
  await page.click('.sig-item .pick'); await sleep(400);
  // resize the signature from its SE handle
  const h = await page.$('.handle[data-handle="se"]'); const hb = await h.boundingBox();
  await page.mouse.move(hb.x + 5, hb.y + 5); await page.mouse.down(); await page.mouse.move(hb.x + 80, hb.y + 40, { steps: 6 }); await page.mouse.up();
  await sleep(300);
  await shot(page, 'ui13_stamp_sig');
  console.log('start', await st());
  // reorder: drag thumb 3 above thumb 1 with real mouse events
  const t3 = await (await page.$('.thumb:nth-child(3) .tframe')).boundingBox();
  const t1 = await (await page.$('.thumb:nth-child(1) .tframe')).boundingBox();
  await page.mouse.move(t3.x + 30, t3.y + 30); await page.mouse.down();
  await page.mouse.move(t3.x + 32, t3.y + 10, { steps: 3 });
  await page.mouse.move(t1.x + 30, t1.y + 8, { steps: 10 }); await sleep(200);
  await shot(page, 'ui14_dragging');
  await page.mouse.up(); await sleep(800);
  console.log('after reorder', await st());
  // delete the (new) second page with keyboard on the sidebar
  await page.click('.thumb:nth-child(2)'); await page.focus('#thumbs'); await page.keyboard.press('Delete'); await sleep(700);
  console.log('after delete', await st());
  // export first page only
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async (w, o) => ({ canceled: false, filePath: o.defaultPath.includes('페이지') ? '/tmp/export1.pdf' : '/tmp/ui_out3.pdf' }); });
  await page.click('.thumb:nth-child(1)');
  await page.evaluate(() => window.__studio.runCommand('export-selected')); await sleep(1500);
  await page.evaluate(() => window.__studio.runCommand('save-as'));
  await page.waitForFunction(() => !window.__studio.S.dirty, null, { timeout: 15000 }); await sleep(1500);
  console.log('reloaded', await st());
  await shot(page, 'ui15_saved');
};
