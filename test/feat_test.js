module.exports = async (app, page, { shot, sleep }) => {
  const S = (f, a) => page.evaluate(f, a);
  await page.waitForSelector('.page.rendered'); await sleep(600);
  await S(() => { ['pdex.sidebar', 'pdex.palettes', 'pdfstudio.view'].forEach((k) => localStorage.removeItem(k)); });
  // 1. view menu sub options
  await page.click('#btn-view'); await sleep(300);
  console.log('sub open (single)?', await S(() => document.querySelector('.menu-sub').classList.contains('open')));
  await page.click('.menu button:has-text("두 쪽 보기 (표지 따로)")'); await sleep(450);
  console.log('menu still open', await S(() => !!document.querySelector('.menu .menu-sub')), 'sub open', await S(() => document.querySelector('.menu-sub').classList.contains('open')));
  await shot(page, 'f1_viewmenu');
  await page.click('.menu-sub button:has-text("페이지 붙여보기")'); await sleep(300);
  console.log('join', await S(() => [window.__studio.S.view.join, document.body.classList.contains('view-join')]));
  await page.click('.menu-sub button:has-text("페이지 전환 애니메이션")'); await sleep(200);
  console.log('flip', await S(() => window.__studio.S.view.flip));
  await shot(page, 'f2_toggles');
  await page.keyboard.press('Escape'); await page.mouse.click(700, 500); await sleep(400);
  await S(() => window.__studio.goToPage(1)); await sleep(300);
  console.log('flip stage present (should be false)', await S(() => !!document.querySelector('.flip-stage')));
  await shot(page, 'f3_joined');
  // gap between joined pages
  console.log('gap', await S(() => { const r = document.querySelector('.spread.row-current'); const ps = [...r.children].map((e) => e.getBoundingClientRect()); return ps.length === 2 ? Math.round(Math.abs(ps[1].left - ps[0].right) * 10) / 10 : 'single'; }));
  // 4. selection sync
  console.log('selected = current', await S(() => { const s = window.__studio.S; return [[...s.pageSel].join(), s.pages[s.current].id, document.querySelector('.thumb.selected .tnum')?.textContent]; }));
  // 3. rotate scope menu
  await page.click('[data-cmd="rotate-left"]'); await sleep(300);
  console.log('rotate menu', await S(() => [...document.querySelectorAll('.menu button')].map((b) => b.innerText).join(' | ')));
  await shot(page, 'f4_rotate');
  await page.click('.menu button:has-text("모든 페이지")'); await sleep(500);
  console.log('rotations', await S(() => window.__studio.S.pages.map((p) => p.rotation).join(',')));
  await S(() => window.__studio.runCommand('undo')); await sleep(300);
  // 2. palette editor
  await S(() => window.__studio.setTool('ink')); await sleep(300);
  await page.click('#inspector .pal-edit'); await sleep(300);
  await shot(page, 'f5_palette');
  await page.evaluate(() => { const i = document.querySelector('.pal-sw input'); i.value = '#123456'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.click('.pal-del[data-del="1"]', { force: true }); await sleep(200);
  console.log('pen palette', await S(() => window.__studio.S.palettes.pen.join(',')), 'inspector first', await S(() => document.querySelector('#inspector .swatch').dataset.color));
  await page.mouse.click(700, 600); await sleep(200);
  await S(() => window.__studio.setTool('select'));
  // 5. sidebar resize + thumb size
  const g = await (await page.$('#side-resize')).boundingBox();
  await page.mouse.move(g.x + 5, g.y + g.height / 2); await page.mouse.down(); await page.mouse.move(g.x + 205, g.y + g.height / 2, { steps: 8 }); await page.mouse.up(); await sleep(800);
  for (let i = 0; i < 4; i++) await S(() => { const b = document.querySelector('#thumb-larger'); if (!b.disabled) b.click(); });
  await sleep(300);
  await page.click('#thumb-smaller'); await sleep(200); await page.click('#thumb-smaller'); await sleep(900);
  console.log('sidebar w', await S(() => getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')), 'thumb', await S(() => getComputedStyle(document.documentElement).getPropertyValue('--thumb-w')));
  await shot(page, 'f6_sidebar');
  await page.click('#side-hide'); await sleep(600);
  console.log('hidden', await S(() => document.body.classList.contains('sidebar-hidden')));
  await S(() => { ['pdex.sidebar', 'pdex.palettes', 'pdfstudio.view'].forEach((k) => localStorage.removeItem(k)); });
};
