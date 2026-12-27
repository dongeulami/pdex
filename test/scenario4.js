module.exports = async (app, page, { shot, sleep }) => {
  console.log('refract', await page.evaluate(() => document.body.classList.contains('refract')));
  await page.emulateMedia({ colorScheme: 'dark' }); await sleep(500);
  await page.click('[data-tool="highlight"]'); await sleep(300);
  await shot(page, 'ui16_dark');
  await page.click('[data-tool="signature"]'); await sleep(200);
  await page.click('.menu button:has-text("새 서명 만들기")'); await sleep(400);
  await shot(page, 'ui17_dark_sheet');
  await page.click('.sheet [data-x="cancel"]');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 900, height: 640 }); await sleep(900);
  await shot(page, 'ui18_narrow');
  // empty state
  await page.evaluate(() => { window.__studio.S.dirty = false; });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
  await sleep(1500);
  await page.setViewportSize({ width: 1100, height: 700 }); await sleep(300);
  await shot(page, 'ui19_empty');
  await page.emulateMedia({ colorScheme: 'dark' }); await sleep(300);
  await shot(page, 'ui20_empty_dark');
};
