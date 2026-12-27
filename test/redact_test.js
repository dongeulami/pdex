module.exports = async (app, page, { shot, sleep }) => {
  const S = (f, a) => page.evaluate(f, a);
  await page.waitForSelector('.page.rendered'); await sleep(700);
  await S(() => window.__studio.setTool('redact')); await sleep(200);
  await shot(page, 'r0_tool');
  // search-based marking
  await S(async () => { await window.__studio.runSearch('홍길동'); });
  await sleep(500);
  await page.click('#inspector [data-act="redact-hits"]'); await sleep(300);
  // Alt-drag rectangles over the phone number and the form field (PDF coordinates -> screen)
  const toScreen = (pts) => S((pts) => {
    const s = window.__studio; const p = s.S.pages[0]; const v = s.views.get(p.id); const r = v.el.getBoundingClientRect();
    return pts.map(([x, y]) => { const [vx, vy] = v.vp.convertToViewportPoint(x, y); return [r.left + vx, r.top + vy]; });
  }, pts);
  const drag = async ([[ax, ay], [bx, by]]) => {
    await page.keyboard.down('Alt'); await page.mouse.move(ax, ay); await page.mouse.down();
    await page.mouse.move(bx, by, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Alt'); await sleep(250);
  };
  await drag(await toScreen([[258, 735], [372, 714]]));     // 010-1234-5678
  await drag(await toScreen([[296, 553], [505, 516]]));     // form field
  console.log('marks', await S(() => window.__studio.S.pages.map((p) => p.annots.filter((a) => a.type === 'redact').length).join(',')));
  await S(() => window.__studio.setTool('select')); await sleep(300);
  await shot(page, 'r1_marked');
  // save through the real path (confirm dialog)
  const pr = S(async () => window.__studio.save());
  await page.waitForSelector('.scrim .btn.danger', { timeout: 5000 });
  await shot(page, 'r2_confirm');
  await page.click('.scrim .btn.danger');
  console.log('saved', await pr);
  await sleep(1500);
  await shot(page, 'r3_after');
  const bytes = await S(async () => Array.from(window.__studio.S.sources[0].bytes));
  require('fs').writeFileSync(__dirname + '/out/redacted.pdf', Buffer.from(bytes));
  console.log('after open: redact marks', await S(() => window.__studio.S.pages.map((p) => p.annots.length).join(',')));
};
