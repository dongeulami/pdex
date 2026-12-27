module.exports = async (app, page, { shot, sleep }) => {
  await page.waitForSelector('.thumb canvas'); await sleep(1200);
  const r = await page.evaluate(() => { const f = document.querySelector('.thumb .tframe'), c = f.querySelector('canvas'), t = document.querySelector('#thumbs');
    const a = f.getBoundingClientRect(), b = c.getBoundingClientRect(), s = t.getBoundingClientRect();
    return { frame: [a.top, a.height], canvas: [b.top, b.height, c.width, c.height], list: [s.top, t.scrollTop, getComputedStyle(t).paddingTop], dpr: devicePixelRatio }; });
  console.log(JSON.stringify(r));
  await page.screenshot({ path: __dirname + '/out/thumbs.png', clip: { x: 0, y: 0, width: 240, height: 400 } });
};
