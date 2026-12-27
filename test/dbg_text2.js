module.exports = async (app, page, { shot, sleep }) => {
  await page.evaluate(() => window.__studio.runCommand('rotate-right')); await sleep(1200);
  await page.click('[data-tool="freetext"]');
  const pg = await (await page.$('.page')).boundingBox();
  await page.mouse.click(pg.x + pg.width * 0.3, pg.y + 120);
  await sleep(300);
  const t = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('TIMEOUT'), 4000))]);
  console.log('ta style', await page.evaluate(() => { const ta = document.querySelector('.ft-editor'); return ta.getAttribute('style'); }));
  console.log('set value', await t(page.evaluate(() => { const ta = document.querySelector('.ft-editor'); ta.value = '회전'; return 'ok'; })));
  console.log('dispatch input', await t(page.evaluate(() => { const ta = document.querySelector('.ft-editor'); ta.dispatchEvent(new Event('input')); return ta.getAttribute('style'); })));
  console.log('commit', await t(page.evaluate(() => { document.activeElement.blur(); return 'blurred'; })));
  await sleep(300);
  console.log('after', await t(page.evaluate(() => window.__studio.S.pages[0].annots.filter(a=>a.type==='freetext').map(a=>[a.text, a.rect.map(Math.round), a.rot]))));
  await shot(page, 'dbg_text');
};
