module.exports = async (app, page, { shot, sleep }) => {
  await page.waitForSelector('.thumb canvas'); await sleep(1200);
  console.log(await page.evaluate(() => { const f = document.querySelector('.thumb .tframe');
    return [...f.children].map((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return `${e.tagName}.${e.className.baseVal ?? e.className} ${r.left},${r.top} ${r.width}x${r.height} bg=${cs.backgroundColor} fill=${cs.fill} transform=${cs.transform}`; }).join('\n') + '\nframe ' + JSON.stringify(f.getBoundingClientRect()) + ' ' + f.style.cssText; }));
  await page.screenshot({ path: __dirname + '/out/thumbz.png', clip: { x: 40, y: 58, width: 150, height: 110 } });
};
