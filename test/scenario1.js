module.exports = async (app, page, { shot, sleep, OUT, logs }) => {
  const S = () => page.evaluate(() => ({ n: window.__studio.S.pages.map(p => p.annots.length), dirty: window.__studio.S.dirty, scale: window.__studio.S.scale }));
  console.log('start', await S());
  // 1) highlight: drag-select a line of text
  await page.click('[data-tool="highlight"]');
  const span = await page.evaluateHandle(() => [...document.querySelectorAll('.page .textLayer span')].find(s => s.textContent.includes('인구 분포는')));
  const b = await span.boundingBox();
  await page.mouse.move(b.x + 2, b.y + b.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.55, b.y + b.height / 2, { steps: 8 }); await page.mouse.up();
  await sleep(300);
  console.log('after highlight', await S());
  // 2) underline on another line via markup menu
  await page.click('[data-menu="markup"]'); await sleep(200);
  await page.click('.menu button:has-text("밑줄")');
  const span2 = await page.evaluateHandle(() => [...document.querySelectorAll('.page .textLayer span')].find(s => s.textContent.includes('The Ganges')));
  const b2 = await span2.boundingBox();
  await page.mouse.move(b2.x + 1, b2.y + b2.height / 2); await page.mouse.down();
  await page.mouse.move(b2.x + b2.width - 2, b2.y + b2.height / 2, { steps: 8 }); await page.mouse.up();
  await sleep(300);
  // 3) ink
  await page.click('[data-tool="ink"]');
  const pg = await (await page.$('.page')).boundingBox();
  const ox = pg.x + pg.width * 0.62, oy = pg.y + pg.height * 0.33;
  await page.mouse.move(ox, oy); await page.mouse.down();
  for (let i = 0; i <= 30; i++) await page.mouse.move(ox + i * 6, oy + Math.sin(i / 3) * 18);
  await page.mouse.up(); await sleep(200);
  // 4) shape (square) with drag
  await page.click('[data-tool="square"]');
  await page.mouse.move(pg.x + pg.width * 0.15, pg.y + pg.height * 0.42); await page.mouse.down();
  await page.mouse.move(pg.x + pg.width * 0.45, pg.y + pg.height * 0.52, { steps: 6 }); await page.mouse.up();
  await sleep(200);
  await shot(page, 'ui2_tools');
  // 5) text box with Korean input
  await page.click('[data-tool="freetext"]');
  await page.mouse.click(pg.x + pg.width * 0.55, pg.y + pg.height * 0.45);
  await sleep(200);
  await page.keyboard.insertText('수행평가 안내');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('제출: 12월 24일');
  await sleep(150);
  await shot(page, 'ui3_typing');
  await page.keyboard.press('Escape');
  await sleep(200);
  // 6) note
  await page.click('[data-tool="note"]');
  await page.mouse.click(pg.x + pg.width * 0.88, pg.y + pg.height * 0.40);
  await sleep(300);
  await page.keyboard.insertText('이 부분 다시 확인');
  await shot(page, 'ui4_note');
  await page.click('.note-pop [data-x="ok"]');
  await sleep(200);
  console.log('after tools', await S());
  // 7) select the square and move it
  await page.click('[data-tool="select"]');
  const sq = await page.evaluate(() => { const g = [...document.querySelectorAll('.overlay .annot')].find(g => g.querySelector('rect[stroke="#ff3b30"]')); const r = g.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(sq.x + 1, sq.y + sq.h / 2); await page.mouse.down();
  await page.mouse.move(sq.x + 41, sq.y + sq.h / 2 + 30, { steps: 5 }); await page.mouse.up();
  await sleep(300);
  await shot(page, 'ui5_selected');
  // 8) undo / redo
  const before = await S();
  await page.evaluate(() => window.__studio.runCommand('undo')); await sleep(200);
  const afterUndo = await page.evaluate(() => { const a = window.__studio.S.pages[0].annots.find(a => a.type === 'square'); return a.rect.map(n => Math.round(n)); });
  await page.evaluate(() => window.__studio.runCommand('redo')); await sleep(200);
  const afterRedo = await page.evaluate(() => { const a = window.__studio.S.pages[0].annots.find(a => a.type === 'square'); return a.rect.map(n => Math.round(n)); });
  console.log('undo rect', afterUndo, 'redo rect', afterRedo);
  // 9) rotate page 2 via thumbnail context menu
  const t2 = await page.$('.thumb:nth-child(2)');
  await t2.click({ button: 'right' }); await sleep(200);
  await page.click('.menu button:has-text("오른쪽으로 회전")'); await sleep(800);
  // 10) search
  await page.evaluate(() => window.__studio.runCommand('find'));
  await page.keyboard.insertText('인구');
  await sleep(1200);
  await shot(page, 'ui6_search');
  console.log('search count', await page.textContent('#search-count'));
  await page.keyboard.press('Escape');
  // 11) save through stubbed dialog
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/ui_out.pdf' }); });
  await page.evaluate(() => window.__studio.runCommand('save'));
  await page.waitForFunction(() => !window.__studio.S.dirty, null, { timeout: 15000 });
  await sleep(1500);
  console.log('after save', await S(), await page.textContent('#doc-name'));
  await shot(page, 'ui7_saved');
};
