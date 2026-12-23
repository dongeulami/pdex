module.exports = async (app, page, { sleep }) => {
  await page.evaluate(() => { window.print = () => { window.__printed = [...document.querySelectorAll('#print-root img')].map(i => [i.naturalWidth, i.naturalHeight]); }; });
  await page.evaluate(() => window.__studio.runCommand('print'));
  await page.waitForFunction(() => window.__printed, null, { timeout: 20000 });
  console.log('print images', await page.evaluate(() => window.__printed));
  const data = await page.evaluate(() => document.querySelector('#print-root img')?.src || null);
  console.log('root cleared after print:', data === null);
};
