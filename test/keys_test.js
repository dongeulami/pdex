module.exports = async (app, page, { shot, sleep }) => {
  const st = () => page.evaluate(() => ({ tool: window.__studio.S.tool, n: window.__studio.S.pages[0].annots.length, scale: +window.__studio.S.scale.toFixed(2), search: !document.querySelector('#searchbar').classList.contains('hidden'), rot: window.__studio.S.pages[0].rotation, hist: window.__studio.S.history.length }));
  await page.click('#viewer');
  await page.keyboard.press('Control+Shift+P'); await sleep(150); console.log('ctrl+shift+p', (await st()).tool);
  const pg = await (await page.$('.page')).boundingBox();
  await page.mouse.move(pg.x + 200, pg.y + 300); await page.mouse.down(); await page.mouse.move(pg.x + 300, pg.y + 340, { steps: 5 }); await page.mouse.up();
  console.log('drew', await st());
  await page.keyboard.press('Control+z'); await sleep(200); console.log('ctrl+z', await st());
  await page.keyboard.press('Control+y'); await sleep(200); console.log('ctrl+y', await st());
  await page.keyboard.press('Control+1'); await page.keyboard.press('Control+='); await sleep(600); console.log('ctrl+1 ctrl+=', await st());
  await page.keyboard.press('Control+r'); await sleep(600); console.log('ctrl+r', await st());
  await page.keyboard.press('Control+f'); await sleep(200); console.log('ctrl+f', await st());
  await page.keyboard.press('Escape');
  await page.click('#btn-more'); await sleep(300);
  await shot(page, 'ui21_more');
  await page.keyboard.press('Escape');
};
