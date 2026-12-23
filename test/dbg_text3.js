module.exports = async (app, page, { sleep }) => {
  await page.evaluate(() => window.__studio.runCommand('rotate-right')); await sleep(1200);
  const t = (name, fn, arg) => Promise.race([page.evaluate(fn, arg).then((r) => console.log(name, 'ok', JSON.stringify(r)?.slice(0, 200))), new Promise((r) => setTimeout(() => { console.log(name, 'TIMEOUT'); r(); }, 3000))]);
  await t('add', () => { const S = window.__studio.S; const p = S.pages[0]; p.annots.push({ id: 'x1', type: 'freetext', text: '회전', fontSize: 14, color: [0,0,0], opacity: 1, rot: 90, rect: [300, 300, 340, 360] }); return p.rotation; });
  await t('frame', () => window.__studio.textFrame([300, 300, 340, 360], 90));
  await t('fit', () => { const a = window.__studio.S.pages[0].annots.at(-1); window.__studio.fitFreeText(a); return a.rect; });
  await t('markup', () => { const S = window.__studio.S; const v = window.__studio.views.get(S.pages[0].id); return window.__studio.annotMarkup(S.pages[0].annots.at(-1), v.vp, true); });
  await t('draw', () => { const S = window.__studio.S; window.__studio.drawOverlay(S.pages[0]); return 1; });
  await t('inspector', () => { const S = window.__studio.S; window.__studio.selectAnnot(S.pages[0].id, 'x1'); return 1; });
  await t('thumbs', () => { window.__studio.refreshThumbs(); return 1; });
  await sleep(1500);
  await t('alive', () => 1);
};
