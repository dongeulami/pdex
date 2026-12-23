module.exports = async (app, page, { shot, sleep }) => {
  await page.waitForSelector('.thumb canvas'); await page.waitForSelector('.page.rendered'); await sleep(1200);
  const r = await page.evaluate(() => {
    const scan = (c) => { const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const red = (i) => x[i] > 180 && x[i + 1] < 90;
      const row = (y) => { let n = 0; for (let i = 0; i < c.width; i++) if (red((y * c.width + i) * 4)) n++; return n; };
      const col = (xx) => { let n = 0; for (let j = 0; j < c.height; j++) if (red((j * c.width + xx) * 4)) n++; return n; };
      return { size: [c.width, c.height], top: [row(0), row(1), row(2)], bottom: [row(c.height - 1), row(c.height - 2)], left: col(1), right: [col(c.width - 1), col(c.width - 2)] }; };
    return { thumb: scan(document.querySelector('.thumb canvas')), page: scan(document.querySelector('.page canvas.pcanvas')) };
  });
  console.log(JSON.stringify(r));
};
