module.exports = async (app, page, { shot, sleep }) => {
  await page.waitForSelector('.page.rendered'); await sleep(500);
  const b = await (await page.$('#doc-sub .pg-hit')).boundingBox();
  await page.mouse.move(b.x + b.width - 6, b.y + b.height / 2); await sleep(150);
  await page.screenshot({ path: __dirname + '/out/pg_hover.png', clip: { x: b.x - 40, y: b.y - 30, width: 200, height: 60 } });
  await page.mouse.click(b.x + b.width - 6, b.y + b.height / 2); await sleep(200);
  console.log('input?', await page.evaluate(() => !!document.querySelector('#doc-sub .pg-input')));
  await page.keyboard.press('Control+a'); await page.keyboard.type('3'); await page.keyboard.press('Enter'); await sleep(800);
  console.log('current', await page.evaluate(() => window.__studio.S.current + 1), await page.evaluate(() => document.querySelector('#doc-sub').innerText));
};
