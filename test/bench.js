const { _electron: electron } = require('playwright-core');
const fs = require('fs'), path = require('path');
const HZ = 100;
function tree(pid) {
  const all = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  const info = {};
  for (const d of all) { try { const s = fs.readFileSync(`/proc/${d}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' '); info[d] = { ppid: +f[1], cpu: +f[11] + +f[12] }; } catch {} }
  const out = new Set([String(pid)]); let grew = true;
  while (grew) { grew = false; for (const [k, v] of Object.entries(info)) if (!out.has(k) && out.has(String(v.ppid))) { out.add(k); grew = true; } }
  return [...out].reduce((n, k) => n + (info[k]?.cpu || 0), 0) / HZ;
}
(async () => {
  const label = process.argv[2] || 'run';
  const app = await electron.launch({ args: ['--no-sandbox', path.join(__dirname, '..'), path.join(__dirname, 'fixtures', 'big.pdf')] });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.waitForSelector('.page.rendered', { timeout: 30000 });
  const v = process.argv[3] || '';
  if (v.includes('norefract')) await page.evaluate(() => document.body.classList.remove('refract'));
  if (v.includes('nospin')) await page.addStyleTag({ content: '.page .spinner{display:none!important}' });
  if (v.includes('noblur')) await page.addStyleTag({ content: '.glass{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}' });
  await page.waitForTimeout(3000);
  const pid = app.process().pid;
  const measure = async (name, fn) => { const a = tree(pid); const t = Date.now(); await fn(); const b = tree(pid); console.log(`${label} ${name}: cpu ${(b - a).toFixed(2)}s over ${((Date.now() - t) / 1000).toFixed(1)}s`); };
  await measure('idle 5s', () => page.waitForTimeout(5000));
  await measure('scroll 6s', () => page.evaluate(() => new Promise((res) => { const v = document.querySelector('#viewer'); const t0 = performance.now(); const step = () => { v.scrollTop += 22; if (performance.now() - t0 < 6000) requestAnimationFrame(step); else res(); }; step(); })));
  await page.waitForTimeout(1500);
  await measure('pinch 40 steps', async () => { await page.mouse.move(700, 400); for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, i < 20 ? -12 : 12, { modifiers: ['Control'] }).catch(() => {}); await page.evaluate(() => new Promise((r) => requestAnimationFrame(r))); } await page.waitForTimeout(1500); });
  const fr = await page.evaluate(() => new Promise((res) => { const v = document.querySelector('#viewer'); let n = 0, worst = 0, last = performance.now(); const t0 = last; const step = (t) => { worst = Math.max(worst, t - last); last = t; n++; v.scrollTop += 22; if (t - t0 < 3000) requestAnimationFrame(step); else res({ fps: n / 3, worst }); }; requestAnimationFrame(step); }));
  console.log(`${label} scroll fps ${fr.fps.toFixed(1)}, worst frame ${fr.worst.toFixed(0)}ms`);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => { w.__forceClose = true; }));
  await app.close();
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
