const { _electron: electron } = require('playwright-core');
const path = require('path');
(async () => {
  const app = await electron.launch({ args: ['--no-sandbox', path.join(__dirname, '..')] });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'out/ui19_empty.png' });
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(300);
  await page.screenshot({ path: 'out/ui20_empty_dark.png' });
  await app.close();
})();
