module.exports = async (app, page, { shot, sleep }) => {
  const S = (f) => page.evaluate(f);
  const cur = () => S(() => window.__studio.S.current + 1);
  // mac look: reload with Tahoe window radius
  const url = page.url().replace('platform=linux', 'platform=darwin').replace(/winr=\d+/, 'winr=19');
  await page.goto(url); await sleep(800);
  console.log('sidebar radius', await S(() => getComputedStyle(document.querySelector('#sidebar')).borderTopLeftRadius));
  const bytes = [...require('fs').readFileSync(process.env.FIXTURE)];
  await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].webContents.send('open-file', { path: '/tmp/comic-work.pdf', name: 'comic.pdf', data: Uint8Array.from(b) }), bytes);
  await page.waitForSelector('.page.rendered'); await sleep(800);
  // tool indicator
  const ind = () => S(() => { const i = document.querySelector('#tool-indicator'); return [i.style.left, i.style.width]; });
  console.log('indicator select', await ind());
  await page.click('[data-tool="highlight"]'); await sleep(120);
  await shot(page, 'n1_indicator_moving');
  await sleep(500); console.log('indicator highlight (split)', await ind());
  await shot(page, 'n2_indicator_split');
  await page.click('[data-tool="ink"]'); await sleep(600); console.log('indicator ink', await ind());
  // undo buttons
  console.log('undo disabled before', await S(() => document.querySelector('#btn-undo').disabled));
  const pg = await (await page.$('.page')).boundingBox();
  await page.mouse.move(pg.x + 100, pg.y + 200); await page.mouse.down(); await page.mouse.move(pg.x + 220, pg.y + 260, { steps: 6 }); await page.mouse.up();
  console.log('undo disabled after stroke', await S(() => document.querySelector('#btn-undo').disabled));
  await page.click('#btn-undo'); await sleep(200);
  console.log('annots after undo', await S(() => window.__studio.S.pages[0].annots.length), 'redo enabled', await S(() => !document.querySelector('#btn-redo').disabled));
  await page.click('[data-tool="select"]'); await sleep(500);
  await shot(page, 'n3_toolbar');
  // menu toggle
  await page.click('#btn-more'); await sleep(250);
  console.log('more open', await S(() => !!document.querySelector('#popover-root .menu')));
  await page.hover('.menu button:has-text("호환 모드로 저장")'); await sleep(250);
  await shot(page, 'n4_more_hint');
  await page.click('#btn-more'); await sleep(250);
  console.log('more after 2nd click', await S(() => !!document.querySelector('#popover-root .menu')));
  await page.click('#zoom-label'); await sleep(200); await page.click('#zoom-label'); await sleep(250);
  console.log('zoom menu after 2nd click', await S(() => !!document.querySelector('#popover-root .menu')));
  // continuous single: arrows / space
  console.log('paged?', await S(() => window.__studio.isPaged()), 'cur', await cur());
  await page.keyboard.press('ArrowDown'); await sleep(700); console.log('↓ ->', await cur());
  await page.keyboard.press(' '); await sleep(700); console.log('space ->', await cur());
  await page.keyboard.press('Enter'); await sleep(700); console.log('enter ->', await cur());
  await page.keyboard.press('ArrowUp'); await sleep(700); console.log('↑ ->', await cur());
  // hold space
  await page.keyboard.down(' '); for (let i = 0; i < 6; i++) { await page.keyboard.down(' '); await sleep(90); } await page.keyboard.up(' '); await sleep(600);
  console.log('held space ->', await cur());
  // go to page via number
  await page.click('#doc-sub .pg-cur'); await page.keyboard.press('Control+a'); await page.keyboard.type('2'); await page.keyboard.press('Enter'); await sleep(800);
  console.log('typed 2 ->', await cur());
  // single paged
  await S(() => window.__studio.runCommand('scroll-paged')); await sleep(1200);
  console.log('single paged', await S(() => window.__studio.isPaged()), 'cur', await cur(), 'visible rows', await S(() => [...document.querySelectorAll('#pages > .spread')].filter(r => getComputedStyle(r).display !== 'none' && getComputedStyle(r).visibility !== 'hidden').length));
  await page.keyboard.press('ArrowDown'); await sleep(500); console.log('paged ↓ ->', await cur());
  await shot(page, 'n5_single_paged');
  // two-page (defaults to paged)
  await page.click('#btn-view'); await sleep(250);
  await shot(page, 'n6_view_menu');
  await page.click('.menu button:has-text("두 쪽 보기 (표지 따로)")'); await sleep(1500);
  console.log('double paged', await S(() => window.__studio.isPaged()), 'cur', await cur());
  await page.keyboard.press('ArrowRight'); await sleep(900);
  await page.keyboard.press('ArrowRight'); await sleep(330);
  await shot(page, 'n7_flip_mid');
  await sleep(700); console.log('→→ ->', await cur());
  await shot(page, 'n8_flip_done');
  await page.keyboard.press('ArrowDown'); await sleep(300); console.log('↓ in paged double (no-op) ->', await cur());
  await S(() => window.__studio.runCommand('view-rtl')); await sleep(1200);
  const c0 = await cur();
  await page.keyboard.press('ArrowLeft'); await sleep(320);
  await shot(page, 'n9_flip_rtl_mid');
  await sleep(700); console.log('rtl ← from', c0, '->', await cur());
  await page.keyboard.press('ArrowRight'); await sleep(900); console.log('rtl → ->', await cur());
  // wheel paging
  await page.mouse.move(700, 450); await page.mouse.wheel(0, 300); await sleep(900); console.log('wheel down ->', await cur());
  // restore defaults for other tests
  await S(() => { window.__studio.runCommand('view-rtl'); window.__studio.runCommand('view-single'); window.__studio.runCommand('scroll-continuous'); });
  await sleep(800);
};
