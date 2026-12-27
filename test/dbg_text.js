module.exports = async (app, page, { shot, sleep }) => {
  await page.evaluate(() => window.__studio.runCommand('rotate-right')); await sleep(1200);
  await page.click('[data-tool="freetext"]');
  const pg = await (await page.$('.page')).boundingBox();
  console.log('page box', pg);
  await page.mouse.click(pg.x + pg.width * 0.3, pg.y + 120);
  await sleep(300);
  console.log('editor?', await page.evaluate(() => ({ ed: !!document.querySelector('.ft-editor'), active: document.activeElement?.className, editing: window.__studio.S.editing, n: window.__studio.S.pages[0].annots.length, ft: window.__studio.S.pages[0].annots.filter(a=>a.type==='freetext').map(a=>[a.rect.map(Math.round), a.rot]) })));
  await page.keyboard.insertText('회전 페이지 메모');
  await sleep(100);
  await shot(page, 'dbg_text');
  await page.keyboard.press('Escape'); await sleep(200);
  console.log('after', await page.evaluate(() => window.__studio.S.pages[0].annots.filter(a=>a.type==='freetext').map(a=>[a.text, a.rect.map(Math.round), a.rot])));
};
