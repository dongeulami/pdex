module.exports = async (app, page, { sleep }) => {
  await page.waitForSelector('.thumb canvas'); await sleep(800);
  const st = () => page.evaluate(() => { const t = document.querySelector('#thumbs'), f = document.querySelector('.thumb .tframe'); return [t.scrollTop, Math.round(f.getBoundingClientRect().top - t.getBoundingClientRect().top)]; });
  console.log('start', await st());
  await page.evaluate(() => window.__studio.goToPage(8, { instant: true })); await sleep(500);
  await page.evaluate(() => window.__studio.goToPage(0, { instant: true })); await sleep(500);
  console.log('back to 1', await st());
  await page.evaluate(() => window.__studio.goToPage(3, { instant: true })); await sleep(500);
  console.log('page 4 visible', await page.evaluate(() => { const t = document.querySelector('#thumbs'), f = document.querySelectorAll('.thumb .tframe')[3]; const a = f.getBoundingClientRect(), b = t.getBoundingClientRect(); return [Math.round(a.top - b.top), Math.round(b.bottom - a.bottom)]; }));
};
