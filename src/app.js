// pdex — renderer
import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.min.mjs';
import { analyzeSource, buildPdf, makeBlankPdf, newId, textFrame, arrowHead, TEXT_PAD, LINE_GAP } from './pdfio.js';
import { recognizeCanvas, terminateWorker, warmUp } from './ocr.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
const PDFJS_OPTS = {
  cMapUrl: new URL('../node_modules/pdfjs-dist/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href,
  wasmUrl: new URL('../node_modules/pdfjs-dist/wasm/', import.meta.url).href,
  iccUrl: new URL('../node_modules/pdfjs-dist/iccs/', import.meta.url).href,
  isEvalSupported: false,
  enableXfa: false,
  // Draw embedded fonts as vector outlines instead of handing them to the OS font rasterizer.
  // On Windows, canvas text goes through DirectWrite with hinting and LCD (ClearType) antialiasing:
  // glyphs snap to the pixel grid (uneven, "wavy" spacing) and get colour fringes with few
  // coverage levels (jagged). Outlines are rasterized identically on every OS.
  disableFontFace: true,
};
// Page canvases: software rasterization (like pdf.js' own viewer, enableHWA = false). GPU canvases
// antialias paths with MSAA, which leaves stair-stepped glyph edges. Not opaque, so the browser
// never switches canvas text (fonts that aren't embedded) to LCD antialiasing.
const PAGE_CTX = { alpha: true, willReadFrequently: true };

const api = window.studio || {};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const FONT = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif';
const SVGNS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------------------------------------------ palettes & styles
const HL_COLORS = ['#ffe14d', '#7be36e', '#6cc8ff', '#ff8ad0', '#ffb347', '#c59bff'];
const PEN_COLORS = ['#1c1c1e', '#ff3b30', '#0a84ff', '#30b94d', '#ff9500', '#af52de', '#ffcc00'];
// user-editable default colour lists, one per tool group
const PALETTE_DEFAULTS = {
  pen: PEN_COLORS, shape: PEN_COLORS, text: PEN_COLORS, markup: HL_COLORS,
  note: ['#ffcc00', '#ff9500', '#ff3b30', '#30b94d', '#0a84ff', '#af52de', '#1c1c1e'],
};
const PALETTE_NAMES = { pen: '펜', shape: '도형', text: '텍스트', note: '메모', markup: '형광펜·밑줄' };
const PALETTE_MAX = 12;
function loadPalettes() {
  const d = structuredClone(PALETTE_DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem('pdex.palettes') || '{}');
    for (const k of Object.keys(d)) if (Array.isArray(saved[k]) && saved[k].length) d[k] = saved[k].filter((c) => /^#[0-9a-f]{6}$/i.test(c)).map((c) => c.toLowerCase());
  } catch { /* defaults */ }
  return d;
}
function savePalettes() { try { localStorage.setItem('pdex.palettes', JSON.stringify(S.palettes)); } catch {} }
function paletteGroup(kind) {
  if (kind === 'ink') return 'pen';
  if (['square', 'circle', 'line', 'arrow'].includes(kind)) return 'shape';
  if (kind === 'freetext') return 'text';
  if (kind === 'note') return 'note';
  return 'markup';
}
const hex2rgb = (h) => { h = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const rgb2hex = (c) => '#' + c.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('');
const css = (c) => rgb2hex(c);

const DEFAULT_STYLE = {
  highlight: { color: '#ffe14d', opacity: 1 },
  underline: { color: '#ff3b30', opacity: 1 },
  strikeout: { color: '#ff3b30', opacity: 1 },
  ink: { color: '#1c1c1e', width: 2, opacity: 1 },
  square: { color: '#ff3b30', width: 2, fill: null, opacity: 1 },
  circle: { color: '#ff3b30', width: 2, fill: null, opacity: 1 },
  line: { color: '#ff3b30', width: 2, opacity: 1 },
  arrow: { color: '#ff3b30', width: 2, opacity: 1 },
  freetext: { color: '#1c1c1e', fontSize: 14, opacity: 1 },
  note: { color: '#ffcc00', opacity: 1 },
  redact: { color: '#000000', fill: '#000000', opacity: 1 },
};
function loadStyle() {
  try { return { ...structuredClone(DEFAULT_STYLE), ...JSON.parse(localStorage.getItem('pdfstudio.style') || '{}') }; } catch { return structuredClone(DEFAULT_STYLE); }
}
function saveStyle() { try { localStorage.setItem('pdfstudio.style', JSON.stringify(S.style)); } catch {} }

// ------------------------------------------------------------------ state
const S = {
  sources: [],        // {bytes, displayBytes, editable, imports, pdf, name}
  pages: [],          // {id, src, index, rotation, annots[]}
  images: new Map(),  // imageKey -> {data, type, url}
  filePath: null, fileName: null, readOnly: false,
  scale: 1, fit: 'width',
  tool: 'select', markupKind: 'highlight', shapeKind: 'square',
  style: loadStyle(),
  palettes: null,     // set right after (needs PALETTE_DEFAULTS)
  sel: null,          // {pageId, annId}
  pageSel: new Set(), current: 0, anchorSel: null,
  history: [], future: [], dirty: false,
  docInfo: null,      // metadata read from the file (pdf.js getMetadata)
  meta: null,         // edited {title, author, subject, keywords} or null when untouched
  author: '',
  font: undefined,
  search: { q: '', hits: [], idx: -1, token: 0 },
};
function loadView() {
  const d = { mode: 'single', cover: true, rtl: false, scrollSingle: 'continuous', scrollDouble: 'paged', flip: true, join: false };
  try { return { ...d, ...JSON.parse(localStorage.getItem('pdfstudio.view') || '{}') }; } catch { return d; }
}
S.view = loadView();
S.palettes = loadPalettes();
function saveView() { try { localStorage.setItem('pdfstudio.view', JSON.stringify(S.view)); } catch {} }
// one row (page or spread) at a time instead of a continuous scroll
function isPaged() { return (S.view.mode === 'double' ? S.view.scrollDouble : S.view.scrollSingle) === 'paged'; }
// Groups pages into rows: one page per row, or two-page spreads (optionally with a separate cover)
function spreads() {
  if (S.view.mode !== 'double') return S.pages.map((p) => [p]);
  const out = []; let i = 0;
  if (S.view.cover && S.pages.length) { out.push([S.pages[0]]); i = 1; }
  for (; i < S.pages.length; i += 2) out.push(S.pages.slice(i, i + 2));
  return out;
}
const views = new Map();       // pageId -> view
const pdfPageCache = new Map(); // `${src}:${index}` -> PDFPageProxy
const textCache = new Map();    // `${src}:${index}` -> {norm, map}
let pageSeq = 0;
const newPageId = () => `p${++pageSeq}`;

// ------------------------------------------------------------------ platform
const params = new URLSearchParams(location.search);
const platform = params.get('platform') || api.platform || 'linux';
document.body.classList.add(`platform-${platform}`, 'no-doc', 'tool-select');
if (params.get('vibrant') === '1') document.body.classList.add('vibrant');
if (params.get('winr')) document.documentElement.style.setProperty('--win-r', `${parseFloat(params.get('winr')) || 0}px`);
const isMac = platform === 'darwin';
const K = (mac, other) => (isMac ? mac : other);
if (!isMac) $$('[title]').forEach((el) => { el.title = el.title.replace(/⌥⌘/g, 'Ctrl+Alt+').replace(/⌘/g, 'Ctrl+').replace(/⌥/g, 'Alt+'); });
$('#empty').classList.remove('hidden');
api.userName?.().then((n) => { S.author = n || ''; });

// Liquid-glass refraction map: pushes the backdrop outward near the rim of the glass
(function buildRefractionMap() {
  const W = 256, H = 256;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  const bandX = 0.10, bandY = 0.42;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, v = (y + 0.5) / H;
      const dx = u < bandX ? -(1 - u / bandX) : u > 1 - bandX ? (1 - (1 - u) / bandX) : 0;
      const dy = v < bandY ? -(1 - v / bandY) : v > 1 - bandY ? (1 - (1 - v) / bandY) : 0;
      const ex = Math.sign(dx) * Math.pow(Math.abs(dx), 2.2);
      const ey = Math.sign(dy) * Math.pow(Math.abs(dy), 2.2);
      const i = (y * W + x) * 4;
      img.data[i] = 128 - ex * 127; img.data[i + 1] = 128 - ey * 127; img.data[i + 2] = 128; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  $('#lg-map').setAttribute('href', c.toDataURL());
  if (CSS.supports('backdrop-filter', 'url(#lg-refract)') && !matchMedia('(prefers-reduced-transparency: reduce)').matches) {
    document.body.classList.add('refract');
  }
})();

// ------------------------------------------------------------------ utilities
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('actionable'); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function setDirty(d) {
  S.dirty = d; api.setDirty?.(d);
  updateUndoButtons();
  $('#btn-save').classList.toggle('attention', d);
  updateTitle();
}
function updateTitle() {
  $('#doc-name').textContent = S.fileName || 'pdex';
  const n = S.pages.length;
  const sub = $('#doc-sub');
  if (!sub.querySelector('.pg-input')) {
    sub.innerHTML = n ? `<span class="pg-hit" role="button" title="눌러서 이동할 페이지 입력"><span class="pg-cur">${S.current + 1}</span> / ${n} 페이지</span>${S.readOnly ? ' · 보기 전용' : ''}${S.dirty ? ' · <span class="edited">편집됨</span>' : ''}` : '';
  }
  document.title = (S.fileName || 'pdex') + (S.dirty ? ' — 편집됨' : '');
  $('#page-count-badge').textContent = n ? `${n}` : '';
}
const pageKey = (p) => `${p.src}:${p.index}`;

// ---- crisp rendering: keep canvases 1:1 with physical screen pixels ----
// A canvas whose backing size doesn't match its on-screen size in device pixels is resampled by the
// compositor, which makes text look soft and "wavy" (very visible at 125%/150% scaling on Windows).
const DPR = () => window.devicePixelRatio || 1;
function snapSize(cssW, cssH) {
  const d = DPR();
  const W = Math.max(1, Math.round(cssW * d)), H = Math.max(1, Math.round(cssH * d));
  return { W, H, cssW: W / d, cssH: H / d };
}
// moving the window to a screen with another scale factor -> re-render at the new resolution
(function watchDpr() {
  const mq = matchMedia(`(resolution: ${DPR()}dppx)`);
  mq.addEventListener('change', () => {
    for (const v of views.values()) v.renderedKey = null;
    $$('.thumb').forEach((t) => { t.dataset.key = ''; });
    if (S.pages.length) { layoutAll({ keepAnchor: true }); refreshThumbs(); }
    watchDpr();
  }, { once: true });
})();
async function pdfPage(p) {
  const k = pageKey(p);
  if (!pdfPageCache.has(k)) pdfPageCache.set(k, S.sources[p.src].pdf.getPage(p.index + 1));
  return pdfPageCache.get(k);
}
const pageById = (id) => S.pages.find((p) => p.id === id);
const annById = (p, id) => p?.annots.find((a) => a.id === id);

// history ---------------------------------------------------------
function snapshot() { return structuredClone(S.pages); }
function pushHistory(snap = snapshot()) {
  S.history.push(snap); if (S.history.length > 120) S.history.shift();
  S.future = [];
  updateUndoButtons();
}
function updateUndoButtons() {
  $('#btn-undo').disabled = !S.history.length || !S.pages.length;
  $('#btn-redo').disabled = !S.future.length || !S.pages.length;
}
function commit(mutator, { layout = false } = {}) {
  if (S.readOnly) { toast('이 문서는 보기 전용이라 편집할 수 없습니다.'); return; }
  pushHistory();
  mutator();
  setDirty(true);
  if (layout) layoutAll(); else refreshAllOverlays();
  refreshThumbs();
}
function restore(state) {
  const oldIds = S.pages.map((p) => p.id).join();
  S.pages = state;
  S.sel = null;
  const changedLayout = oldIds !== S.pages.map((p) => p.id).join() || true;
  if (changedLayout) layoutAll(); else refreshAllOverlays();
  rebuildThumbs();
  setDirty(true);
  updateInspector();
}
function undo() {
  if (!S.history.length) return;
  S.future.push(snapshot());
  restore(S.history.pop());
  updateUndoButtons();
}
function redo() {
  if (!S.future.length) return;
  S.history.push(snapshot());
  restore(S.future.pop());
  updateUndoButtons();
}

// ------------------------------------------------------------------ opening documents
async function loadPdfJs(bytes) {
  let attempt = 0;
  const task = pdfjsLib.getDocument({ data: bytes.slice(), ...PDFJS_OPTS });
  task.onPassword = (update, reason) => {
    attempt++;
    askPassword(reason === pdfjsLib.PasswordResponses?.INCORRECT_PASSWORD || attempt > 1).then((pw) => {
      if (pw == null) { task.destroy(); } else update(pw);
    });
  };
  return task.promise;
}

async function addSource(bytes, name) {
  const info = await analyzeSource(bytes);
  const pdf = await loadPdfJs(info.displayBytes);
  const src = { bytes, displayBytes: info.displayBytes, editable: info.editable, imports: info.pages, pdf, name };
  S.sources.push(src);
  return { srcIndex: S.sources.length - 1, src };
}

async function pagesFromSource(srcIndex) {
  const src = S.sources[srcIndex];
  const out = [];
  for (let i = 0; i < src.pdf.numPages; i++) {
    const pg = await src.pdf.getPage(i + 1);
    pdfPageCache.set(`${srcIndex}:${i}`, Promise.resolve(pg));
    const annots = src.imports?.[i]?.annots ? structuredClone(src.imports[i].annots) : [];
    annots.forEach((a) => { a.dirty = false; });
    out.push({ id: newPageId(), src: srcIndex, index: i, rotation: pg.rotate || 0, annots });
  }
  return out;
}

async function openDocument(bytes, name, filePath, { keepView = false } = {}) {
  const anchor = keepView ? viewAnchor() : null;
  const keepScale = S.scale, keepFit = S.fit;
  closeDocument();
  try {
    const { srcIndex, src } = await addSource(bytes, name);
    S.readOnly = !src.editable;
    S.pages = await pagesFromSource(srcIndex);
  } catch (err) {
    console.error(err);
    closeDocument();
    if (!/PasswordException|cancel/i.test(String(err?.name || err))) toast(`PDF를 열 수 없습니다: ${err?.message || err}`, 4000);
    return;
  }
  S.fileName = name; S.filePath = filePath || null;
  loadDocInfo();
  document.body.classList.remove('no-doc');
  $('#empty').classList.add('hidden');
  S.pageSel = new Set([S.pages[keepView ? Math.min(S.current, S.pages.length - 1) : 0]?.id]);
  if (keepView) { S.scale = keepScale; S.fit = keepFit; } else S.fit = S.view.mode === 'double' || isPaged() ? 'page' : 'width';
  layoutAll();
  rebuildThumbs();
  setDirty(false);
  if (anchor) restoreAnchor(anchor); else $('#viewer').scrollTop = 0;
  updateTitle();
  if (S.readOnly) toast('암호가 걸린 PDF는 보기 전용으로 열립니다.', 3500);
  else if (!keepView) setTimeout(suggestOcr, 900);
}

function closeDocument() {
  for (const v of views.values()) v.task?.cancel?.();
  views.clear();
  $('#pages').innerHTML = '';
  $('#thumbs').innerHTML = '';
  for (const s of S.sources) s.pdf?.destroy?.();
  S.sources = []; S.pages = []; S.sel = null; S.history = []; S.future = [];
  S.docInfo = null; S.meta = null;
  pdfPageCache.clear(); textCache.clear();
  S.search = { q: '', hits: [], idx: -1, token: 0 };
  document.body.classList.remove('paged');
  document.body.classList.add('no-doc');
  $('#empty').classList.remove('hidden');
  updateTitle();
}

async function askPassword(wrong) {
  return new Promise((resolve) => {
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="sheet glass prompt" style="width:380px">
      <h2>암호로 보호된 PDF</h2>
      <p>${wrong ? '암호가 올바르지 않습니다. 다시 입력하세요.' : '이 문서를 열려면 암호를 입력하세요.'}</p>
      <input type="password" autofocus>
      <div class="row" style="justify-content:flex-end"><button class="btn" data-x="cancel">취소</button><button class="btn primary" data-x="ok">열기</button></div>
    </div>`;
    $('#popover-root').appendChild(scrim);
    const input = $('input', scrim); setTimeout(() => input.focus(), 30);
    const done = (v) => { scrim.remove(); resolve(v); };
    scrim.addEventListener('click', (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'ok') done(input.value); else if (x === 'cancel') done(null);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value); if (e.key === 'Escape') done(null); });
  });
}

// ------------------------------------------------------------------ viewport helpers
function makeVp(pg, p, scale) { return pg.getViewport({ scale, rotation: p.rotation }); }
function viewSize(p) { const v = views.get(p.id); return v?.vp ? { w: v.vp.width, h: v.vp.height } : null; }

function viewAnchor() {
  const viewer = $('#viewer');
  const cy = viewer.scrollTop + viewer.clientHeight / 2;
  const cx = viewer.scrollLeft + viewer.clientWidth / 2;
  for (const p of S.pages) {
    const v = views.get(p.id); if (!v) continue;
    const el = v.el;
    if (el.offsetTop + el.offsetHeight >= cy - 9) {
      return { index: S.pages.indexOf(p), fy: (cy - el.offsetTop) / el.offsetHeight, fx: (cx - el.offsetLeft) / el.offsetWidth };
    }
  }
  return null;
}
function restoreAnchor(a) {
  const p = S.pages[clamp(a.index, 0, S.pages.length - 1)]; if (!p) return;
  const v = views.get(p.id); if (!v) return;
  const viewer = $('#viewer');
  viewer.scrollTop = v.el.offsetTop + a.fy * v.el.offsetHeight - viewer.clientHeight / 2;
  viewer.scrollLeft = v.el.offsetLeft + a.fx * v.el.offsetWidth - viewer.clientWidth / 2;
}

// ------------------------------------------------------------------ layout & rendering
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = views.get(e.target.dataset.pageId);
    if (!v || v.el !== e.target) continue;
    v.visible = e.isIntersecting;
    if (e.isIntersecting) {
      if (v.overlayDirty) { const p = pageById(v.id); if (p) drawOverlay(p); }
      scheduleRender(v);
    } else releaseView(v);
  }
}, { root: $('#viewer'), rootMargin: '80% 0px' });
// the spinner is only shown for pages that are actually on screen and still loading
const spinIO = new IntersectionObserver((entries) => {
  for (const e of entries) e.target.classList.toggle('onscreen', e.isIntersecting);
}, { root: $('#viewer'), rootMargin: '0px' });

function ensureView(p) {
  let v = views.get(p.id);
  if (v) return v;
  const el = document.createElement('div');
  el.className = 'page';
  el.dataset.pageId = p.id;
  el.innerHTML = '<div class="spinner"></div>';
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.classList.add('overlay');
  el.appendChild(svg);
  v = { id: p.id, el, svg, canvas: null, textDiv: null, linkDiv: null, renderedKey: null, textKey: null, vp: null, visible: false };
  views.set(p.id, v);
  io.observe(el); spinIO.observe(el);
  return v;
}

let fitPending = false;
async function computeFit() {
  const viewer = $('#viewer');
  const sidebarW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w')) || 212;
  const pad = document.body.classList.contains('sidebar-hidden') || document.body.classList.contains('no-doc') ? 0 : sidebarW + 20;
  const avail = viewer.clientWidth - pad - 56 - 24;
  const availH = viewer.clientHeight - 80 - 24;
  let maxW = 0, maxH = 0;
  for (const row of spreads().slice(0, 40)) {
    let w = 0, h = 0;
    for (const p of row) { const vp = makeVp(await pdfPage(p), p, 1); w += vp.width; h = Math.max(h, vp.height); }
    w += (row.length - 1) * 4;
    maxW = Math.max(maxW, w); maxH = Math.max(maxH, h);
  }
  if (!maxW) return S.scale;
  if (S.fit === 'page') return clamp(Math.min(avail / maxW, availH / maxH), 0.1, 8);
  return clamp(avail / maxW, 0.1, 8);
}

let layoutToken = 0;
async function layoutAll({ keepAnchor = false } = {}) {
  const token = ++layoutToken;
  const anchor = keepAnchor ? viewAnchor() : null;
  if (S.fit) S.scale = await computeFit();
  if (token !== layoutToken) return;
  const container = $('#pages');
  const live = new Set(S.pages.map((p) => p.id));
  for (const [id, v] of views) if (!live.has(id)) { io.unobserve(v.el); spinIO.unobserve(v.el); v.el.remove(); views.delete(id); }
  const pgs = await Promise.all(S.pages.map((p) => pdfPage(p)));
  if (token !== layoutToken) return;
  S.pages.forEach((p, i) => {
    const v = ensureView(p);
    v.vp = makeVp(pgs[i], p, S.scale);
    const sz = snapSize(v.vp.width, v.vp.height);   // page box = whole device pixels
    v.el.style.width = `${sz.cssW}px`;
    v.el.style.height = `${sz.cssH}px`;
    v.el.style.setProperty('--scale-factor', S.scale);
    drawOverlay(p);
    if (v.visible) scheduleRender(v);
  });
  // arrange pages into rows (single page or two-page spreads)
  const rows = spreads();
  const existing = [...container.children];
  rows.forEach((row, ri) => {
    let div = existing[ri];
    if (!div || !div.classList.contains('spread')) { div = document.createElement('div'); div.className = 'spread'; container.insertBefore(div, existing[ri] || null); existing.splice(ri, 0, div); }
    div.classList.toggle('rtl', S.view.mode === 'double' && S.view.rtl);
    div.classList.toggle('double', S.view.mode === 'double');
    row.forEach((p, k) => { const el = views.get(p.id).el; if (div.children[k] !== el) div.insertBefore(el, div.children[k] || null); });
    while (div.children.length > row.length) div.lastChild.remove();
  });
  while (container.children.length > rows.length) container.lastChild.remove();
  document.body.classList.toggle('view-double', S.view.mode === 'double');
  applyJoin();
  applyPaged();
  $('#zoom-label').textContent = `${Math.round(S.scale * 100)}%`;
  if (anchor) restoreAnchor(anchor);
  updateCurrentPage();
}
function setView(patch) {
  const anchorPage = S.current;
  Object.assign(S.view, patch); saveView();
  const paged = isPaged();
  if (paged || patch.mode === 'double') S.fit = 'page';
  else if (S.view.mode === 'single' && S.fit === 'page') S.fit = 'width';
  layoutAll().then(() => goToPage(anchorPage, { animate: false, instant: true }));
}
function applyJoin() { document.body.classList.toggle('view-join', S.view.mode === 'double' && !!S.view.join); }
function computeFitIfNeeded() { if (S.fit) layoutAll({ keepAnchor: true }); }
function setScrollMode(mode) {
  setView(S.view.mode === 'double' ? { scrollDouble: mode } : { scrollSingle: mode });
}
function rowIndexOf(i, rows = spreads()) {
  const p = S.pages[i];
  return Math.max(0, rows.findIndex((r) => r.includes(p)));
}
// paged view: only the current row is shown; its neighbours are laid out invisibly so they are pre-rendered
function applyPaged() {
  const paged = isPaged() && S.pages.length > 0;
  document.body.classList.toggle('paged', paged);
  const rowsEl = [...$('#pages').children];
  if (!paged) { rowsEl.forEach((d) => d.classList.remove('row-current', 'row-near')); return; }
  const cur = rowIndexOf(S.current);
  rowsEl.forEach((d, i) => { d.classList.toggle('row-current', i === cur); d.classList.toggle('row-near', Math.abs(i - cur) === 1); });
}
let lastNav = { idx: 0, t: 0 };
function goToPage(i, { animate = true, instant = false } = {}) {
  if (!S.pages.length) return;
  i = clamp(i, 0, S.pages.length - 1);
  lastNav = { idx: i, t: Date.now() };
  if (!isPaged()) { scrollToPageRaw(i, !instant); return; }
  const rows = spreads();
  const from = rowIndexOf(S.current, rows), to = rowIndexOf(i, rows);
  const rowsEl = [...$('#pages').children];
  const swap = () => {
    setCurrent(i);
    applyPaged();
    const v = $('#viewer'); v.scrollTop = 0; v.scrollLeft = Math.max(0, (v.scrollWidth - v.clientWidth) / 2);
  };
  if (animate && Math.abs(to - from) === 1 && rowsEl[from] && rowsEl[to]) {
    const forward = to > from;
    if (S.view.mode === 'double') { if (S.view.flip) flipRows(rowsEl[from], rowsEl[to], forward !== S.view.rtl, swap); else swap(); }
    else slideRows(rowsEl[to], forward ? 1 : -1, 'y', swap);
  } else swap();
  showHud();
}
// next / previous page (or spread)
function stepPage(dir, opts = {}) {
  if (!S.pages.length) return;
  const rows = spreads();
  const base = Date.now() - lastNav.t < 700 ? lastNav.idx : S.current;
  const ri = rowIndexOf(base, rows);
  const target = rows[clamp(ri + dir, 0, rows.length - 1)];
  if (!target || rows.indexOf(target) === ri) return;
  goToPage(S.pages.indexOf(target[0]), opts);
}

// ---- page-turn animation (two-page, paged view) ----
let flipping = null;
function snapPage(el) {
  const r = el.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(r.width * dpr)); c.height = Math.max(1, Math.round(r.height * dpr));
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  const src = el.querySelector('canvas.pcanvas');
  if (src && src.width) g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
function flipRows(fromEl, toEl, turnLeft, swap) {
  flipping?.finish();
  const byLeft = (row) => [...row.children].map((el) => ({ el, r: el.getBoundingClientRect() })).sort((a, b) => a.r.left - b.r.left);
  const oldP = byLeft(fromEl), newP = byLeft(toEl);
  if (oldP.length !== 2 || newP.length !== 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    slideRows(toEl, turnLeft ? 1 : -1, 'x', swap); return;
  }
  const host = $('#stage'); const hr = host.getBoundingClientRect();
  const place = (n, r) => Object.assign(n.style, { left: `${r.left - hr.left}px`, top: `${r.top - hr.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  const stay = turnLeft ? oldP[0] : oldP[1];    // half that stays put until the leaf lands on it
  const turn = turnLeft ? oldP[1] : oldP[0];    // the leaf
  const under = turnLeft ? newP[0] : newP[1];   // printed on the back of the leaf
  const stage = document.createElement('div'); stage.className = 'flip-stage';
  const still = document.createElement('div'); still.className = 'piece'; still.appendChild(snapPage(stay.el)); place(still, stay.r);
  const leaf = document.createElement('div'); leaf.className = 'leaf'; place(leaf, turn.r);
  leaf.style.transformOrigin = turnLeft ? 'left center' : 'right center';
  const front = document.createElement('div'); front.className = 'face front'; front.appendChild(snapPage(turn.el));
  const back = document.createElement('div'); back.className = 'face back'; back.appendChild(snapPage(under.el));
  const shadeF = document.createElement('div'); shadeF.className = 'shade';
  shadeF.style.background = `linear-gradient(${turnLeft ? 90 : 270}deg, rgba(0,0,0,.34), rgba(0,0,0,.06) 45%, rgba(255,255,255,.12))`;
  const shadeB = document.createElement('div'); shadeB.className = 'shade';
  shadeB.style.background = `linear-gradient(${turnLeft ? 90 : 270}deg, rgba(0,0,0,.05), rgba(0,0,0,.28))`;
  front.appendChild(shadeF); back.appendChild(shadeB);
  leaf.append(front, back); stage.append(still, leaf);
  host.appendChild(stage);
  swap(); // the new spread is live underneath; the leaf uncovers it
  const dur = 760, easing = 'cubic-bezier(.42,.05,.22,1)';
  const anim = leaf.animate([
    { transform: 'rotateY(0deg)' },
    { transform: `rotateY(${turnLeft ? -90 : 90}deg) translateZ(18px)`, offset: 0.5 },
    { transform: `rotateY(${turnLeft ? -180 : 180}deg)` },
  ], { duration: dur, easing });
  shadeF.animate([{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 1 }], { duration: dur, easing });
  shadeB.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: dur, easing });
  const done = () => { stage.remove(); if (flipping?.stage === stage) flipping = null; };
  anim.onfinish = done;
  flipping = { stage, finish: () => { anim.cancel(); done(); } };
}
function slideRows(toEl, dir, axis, swap) {
  swap();
  const d = axis === 'y' ? `translateY(${dir * 28}px)` : `translateX(${dir * 48}px)`;
  toEl.animate([{ transform: d, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2,.8,.3,1)' });
}

const renderQueue = new Set();
let renderTimer = null;
function scheduleRender(v) {
  renderQueue.add(v);
  clearTimeout(renderTimer);
  renderTimer = setTimeout(flushRender, 60);
}
async function flushRender() {
  const list = [...renderQueue]; renderQueue.clear();
  // render pages closest to the viewport centre first
  const viewer = $('#viewer'); const cy = viewer.scrollTop + viewer.clientHeight / 2;
  list.sort((a, b) => Math.abs(a.el.offsetTop - cy) - Math.abs(b.el.offsetTop - cy));
  for (const v of list) if (v.visible && views.get(v.id) === v) await renderView(v);
}
function releaseView(v) {
  if (!v.canvas) return;
  v.task?.cancel?.();
  v.canvas.width = v.canvas.height = 0;
  v.canvas.remove(); v.canvas = null; v.renderedKey = null;
  v.el.classList.remove('rendered');
}

async function renderView(v) {
  const p = pageById(v.id); if (!p) return;
  const key = `${S.scale.toFixed(4)}|${p.rotation}|${p.src}:${p.index}|${DPR()}`;
  if (v.renderedKey === key) return;
  const pg = await pdfPage(p);
  const vp = makeVp(pg, p, S.scale);
  // backing store exactly matches the page box in device pixels (no resampling by the compositor)
  let { W, H } = snapSize(vp.width, vp.height);
  const maxPixels = 16_000_000;
  if (W * H > maxPixels) { const k = Math.sqrt(maxPixels / (W * H)); W = Math.floor(W * k); H = Math.floor(H * k); }
  const canvas = document.createElement('canvas');
  canvas.className = 'pcanvas';
  canvas.width = W;
  canvas.height = H;
  v.task?.cancel?.();
  const task = pg.render({
    canvas,
    canvasContext: canvas.getContext('2d', PAGE_CTX),
    viewport: vp,
    transform: [W / vp.width, 0, 0, H / vp.height, 0, 0],
    annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
  });
  v.task = task;
  try { await task.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); return; }
  if (views.get(v.id) !== v) return;
  if (v.canvas) v.canvas.replaceWith(canvas); else v.el.insertBefore(canvas, v.el.firstChild);
  v.canvas = canvas;
  v.renderedKey = key;
  v.el.classList.add('rendered');
  renderTextLayer(v, p, pg, vp);
  renderLinks(v, p, pg, vp);
}

async function renderTextLayer(v, p, pg, vp) {
  const key = `${S.scale.toFixed(4)}|${p.rotation}|${p.ocr ? p.ocr.lines.length : 0}`;
  if (v.textKey === key && v.textDiv) return;
  const div = document.createElement('div');
  div.className = 'textLayer';
  try {
    const tl = new pdfjsLib.TextLayer({ textContentSource: pg.streamTextContent({ includeMarkedContent: true, disableNormalization: true }), container: div, viewport: vp });
    await tl.render();
    if (p.ocr) appendOcrSpans(div, p, vp);
    const eoc = document.createElement('div'); eoc.className = 'endOfContent'; div.appendChild(eoc);
  } catch (e) { console.warn('text layer', e); }
  if (v.textDiv) v.textDiv.replaceWith(div); else v.el.insertBefore(div, v.svg);
  v.textDiv = div; v.textKey = key;
  div.addEventListener('mousedown', () => {
    div.classList.add('selecting');
    const up = () => { div.classList.remove('selecting'); document.removeEventListener('mouseup', up); };
    document.addEventListener('mouseup', up);
  });
}

async function renderLinks(v, p, pg, vp) {
  let annots;
  try { annots = await pg.getAnnotations({ intent: 'display' }); } catch { return; }
  const links = annots.filter((a) => a.subtype === 'Link' && (a.url || a.dest));
  if (!links.length) { v.linkDiv?.remove(); v.linkDiv = null; return; }
  const div = document.createElement('div'); div.className = 'linkLayer';
  for (const l of links) {
    const [x, y, x2, y2] = viewBBox(vp, l.rect);
    const a = document.createElement('a');
    Object.assign(a.style, { left: `${x}px`, top: `${y}px`, width: `${x2 - x}px`, height: `${y2 - y}px` });
    if (l.url) { a.href = l.url; a.title = l.url; a.target = '_blank'; a.rel = 'noopener'; }
    else {
      a.href = '#';
      a.addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          const pdf = S.sources[p.src].pdf;
          const dest = typeof l.dest === 'string' ? await pdf.getDestination(l.dest) : l.dest;
          if (!dest) return;
          const idx = typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0];
          const target = S.pages.findIndex((q) => q.src === p.src && q.index === idx);
          if (target >= 0) scrollToPage(target);
        } catch {}
      });
    }
    div.appendChild(a);
  }
  if (v.linkDiv) v.linkDiv.replaceWith(div); else v.el.insertBefore(div, v.svg);
  v.linkDiv = div;
}

function scrollToPage(i, smooth = true) { goToPage(i, { animate: false, instant: !smooth }); }
function scrollToPageRaw(i, smooth = true) {
  const p = S.pages[i]; const v = p && views.get(p.id); if (!v) return;
  $('#viewer').scrollTo({ top: v.el.offsetTop - 76, behavior: smooth ? 'smooth' : 'auto' });
}

let hudTimer;
function setCurrent(i) {
  if (i !== S.current) {
    S.current = i;
    $$('.thumb.current').forEach((t) => t.classList.remove('current'));
    const t = $(`.thumb[data-page-id="${S.pages[i]?.id}"]`);
    // the lime selection follows the page being read, unless several pages were picked on purpose
    if (S.pageSel.size <= 1 && S.pages[i]) {
      S.pageSel = new Set([S.pages[i].id]); S.anchorSel = i;
      $$('.thumb.selected').forEach((x) => x.classList.remove('selected'));
      t?.classList.add('selected');
    }
    if (t) {
      t.classList.add('current');
      const list = $('#thumbs');
      if (i === 0) list.scrollTop = 0;
      else if (!isScrolledIntoView(t, list)) t.scrollIntoView({ block: 'nearest' });
    }
  }
  updateTitle();
}
function showHud() {
  const hud = $('#page-hud');
  if (!S.pages.length) return;
  hud.textContent = `${S.current + 1} / ${S.pages.length}`;
  hud.classList.remove('hidden', 'fade');
  clearTimeout(hudTimer); hudTimer = setTimeout(() => hud.classList.add('fade'), 900);
}
function updateCurrentPage() {
  if (isPaged()) { updateTitle(); return; }
  const viewer = $('#viewer');
  const probe = viewer.scrollTop + viewer.clientHeight * 0.35;
  // pages are laid out top to bottom, so binary-search the last page starting above the probe line
  let lo = 0, hi = S.pages.length - 1, cur = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = views.get(S.pages[mid].id);
    if (v && v.el.offsetTop <= probe) { cur = mid; lo = mid + 1; } else hi = mid - 1;
  }
  setCurrent(cur);
}
function isScrolledIntoView(el, container) {
  const r = el.getBoundingClientRect(), c = container.getBoundingClientRect();
  return r.top >= c.top + 10 && r.bottom <= c.bottom - 10;   // room for the selection ring
}
let scrollRaf = null, movingTimer = null;
function markMoving() {
  document.body.classList.add('moving');
  clearTimeout(movingTimer);
  movingTimer = setTimeout(() => document.body.classList.remove('moving'), 220);
}
$('#viewer').addEventListener('scroll', () => {
  markMoving();
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => { scrollRaf = null; onScrollFrame(); });
}, { passive: true });
function onScrollFrame() {
  updateCurrentPage();
  if (!isPaged()) showHud();
}
// paged view: scrolling past the top/bottom (or swiping sideways in two-page view) turns the page
let wheelAcc = 0, wheelLock = 0;
$('#viewer').addEventListener('wheel', (e) => {
  if (e.ctrlKey || !isPaged() || !S.pages.length) return;
  const v = $('#viewer');
  const horiz = S.view.mode === 'double' && Math.abs(e.deltaX) > Math.abs(e.deltaY) && v.scrollWidth <= v.clientWidth + 1;
  let d;
  if (horiz) d = e.deltaX * (S.view.rtl ? -1 : 1);
  else {
    d = e.deltaY;
    const atTop = v.scrollTop <= 0, atBot = v.scrollTop + v.clientHeight >= v.scrollHeight - 1;
    if (!((d > 0 && atBot) || (d < 0 && atTop))) { wheelAcc = 0; return; }
  }
  e.preventDefault();
  const now = performance.now();
  if (now < wheelLock) { wheelAcc = 0; return; }
  wheelAcc += d;
  if (Math.abs(wheelAcc) > 70) { stepPage(Math.sign(wheelAcc)); wheelAcc = 0; wheelLock = now + 620; }
}, { passive: false });

// go to page: click "a / n 페이지", type, Enter
$('#doc-sub').addEventListener('click', (e) => {
  const hit = e.target.closest('.pg-hit'); if (!hit || !S.pages.length || hit.querySelector('.pg-input')) return;
  const btn = hit.querySelector('.pg-cur'); if (!btn) return;
  hit.classList.add('editing');
  const input = document.createElement('input');
  input.className = 'pg-input'; input.type = 'text'; input.inputMode = 'numeric';
  input.value = String(S.current + 1);
  btn.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = (go) => {
    if (done) return; done = true;
    const n = parseInt(input.value.replace(/[^0-9]/g, ''), 10);
    input.remove();
    updateTitle();
    if (go && n >= 1) goToPage(Math.min(n, S.pages.length) - 1, { animate: false });
  };
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(false));
});

// ------------------------------------------------------------------ zoom
function setScale(s, { fit = null } = {}) {
  const anchor = viewAnchor();
  S.fit = fit;
  if (!fit) S.scale = clamp(s, 0.1, 8);
  layoutAll().then(() => anchor && restoreAnchor(anchor));
}
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];
function zoomStep(dir) {
  const cur = S.scale;
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.001);
  if (next) setScale(next);
}
// Pinch zoom: preview with a cheap CSS transform while the fingers move, re-render once at the end
let pinchScale = null, pinchTimer = null;
$('#viewer').addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !S.pages.length) return;
  e.preventDefault();
  markMoving();
  const viewer = $('#viewer'), pages = $('#pages');
  if (pinchScale == null) {
    pinchScale = S.scale;
    const ox = viewer.scrollLeft + viewer.clientWidth / 2 - pages.offsetLeft;
    const oy = viewer.scrollTop + viewer.clientHeight / 2 - pages.offsetTop;
    pages.style.transformOrigin = `${ox}px ${oy}px`;
  }
  pinchScale = clamp(pinchScale * Math.exp(-e.deltaY * 0.01), 0.1, 8);
  pages.style.transform = `scale(${pinchScale / S.scale})`;
  $('#zoom-label').textContent = `${Math.round(pinchScale * 100)}%`;
  clearTimeout(pinchTimer);
  pinchTimer = setTimeout(() => {
    const s = pinchScale; pinchScale = null;
    const anchor = viewAnchor();
    pages.style.transform = ''; pages.style.transformOrigin = '';
    S.fit = null; S.scale = s;
    layoutAll().then(() => anchor && restoreAnchor(anchor));
  }, 160);
}, { passive: false });
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (S.fit && S.pages.length) layoutAll({ keepAnchor: true }); }, 120);
});

// ------------------------------------------------------------------ overlay drawing
function smoothSvgPath(pts) {
  const n = pts.length / 2;
  if (n === 0) return '';
  if (n === 1) return `M${pts[0]} ${pts[1]}l0.01 0`;
  if (n === 2) return `M${pts[0]} ${pts[1]}L${pts[2]} ${pts[3]}`;
  let d = `M${pts[0].toFixed(2)} ${pts[1].toFixed(2)}`;
  d += `L${((pts[0] + pts[2]) / 2).toFixed(2)} ${((pts[1] + pts[3]) / 2).toFixed(2)}`;
  for (let i = 1; i < n - 1; i++) {
    const cx = pts[i * 2], cy = pts[i * 2 + 1];
    const ex = (pts[i * 2] + pts[i * 2 + 2]) / 2, ey = (pts[i * 2 + 1] + pts[i * 2 + 3]) / 2;
    d += `Q${cx.toFixed(2)} ${cy.toFixed(2)} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
  }
  d += `L${pts[pts.length - 2].toFixed(2)} ${pts[pts.length - 1].toFixed(2)}`;
  return d;
}

function mapPts(vp, arr) {
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i += 2) {
    const [x, y] = vp.convertToViewportPoint(arr[i], arr[i + 1]);
    out[i] = x; out[i + 1] = y;
  }
  return out;
}
function viewBBox(vp, rect) {
  const pts = mapPts(vp, [rect[0], rect[1], rect[2], rect[1], rect[0], rect[3], rect[2], rect[3]]);
  const xs = [pts[0], pts[2], pts[4], pts[6]], ys = [pts[1], pts[3], pts[5], pts[7]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function frameInView(vp, rect, rot, scale) {
  const f = textFrame(rect, rot);
  const [x, y] = vp.convertToViewportPoint(f.tl[0], f.tl[1]);
  const [x2, y2] = vp.convertToViewportPoint(f.tl[0] + f.right[0], f.tl[1] + f.right[1]);
  const ang = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI;
  return { x, y, ang, w: f.w * scale, h: f.h * scale, f };
}
function annotBBoxView(a, vp) {
  switch (a.type) {
    case 'highlight': case 'underline': case 'strikeout': { const p = mapPts(vp, a.quads.flat()); return ptsBox(p, 0); }
    case 'ink': return ptsBox(mapPts(vp, a.paths.flat()), (a.width * vp.scale) / 2 + 2);
    case 'line': return ptsBox(mapPts(vp, a.points), (a.width * vp.scale) / 2 + 2);
    default: return viewBBox(vp, a.rect);
  }
}
function ptsBox(p, pad) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (let i = 0; i < p.length; i += 2) { x1 = Math.min(x1, p[i]); x2 = Math.max(x2, p[i]); y1 = Math.min(y1, p[i + 1]); y2 = Math.max(y2, p[i + 1]); }
  return [x1 - pad, y1 - pad, x2 + pad, y2 + pad];
}

const NOTE_PATH = 'M4 1h14c1.7 0 3 1.3 3 3v9c0 1.7-1.3 3-3 3H9l-4.5 4.5.5-4.5H4c-1.7 0-3-1.3-3-3V4c0-1.7 1.3-3 3-3z';

// Returns SVG markup for one annotation. interactive adds hit areas.
function annotMarkup(a, vp, interactive) {
  const s = vp.scale;
  const col = css(a.color || [0, 0, 0]);
  const op = a.opacity ?? 1;
  const cls = `annot ${['highlight', 'underline', 'strikeout'].includes(a.type) ? 'markup' : ''} ${S.sel?.annId === a.id ? 'selected' : ''}`;
  let body = '', hit = '';
  switch (a.type) {
    case 'highlight': {
      const polys = a.quads.map((q) => { const p = mapPts(vp, q); return `${p[0]},${p[1]} ${p[2]},${p[3]} ${p[6]},${p[7]} ${p[4]},${p[5]}`; });
      body = polys.map((pp) => `<polygon points="${pp}" fill="${col}" fill-opacity="${op}"/>`).join('');
      hit = polys.map((pp) => `<polygon class="hit" points="${pp}" fill="transparent"/>`).join('');
      break;
    }
    case 'underline': case 'strikeout': {
      const t = a.type === 'underline' ? 0.07 : 0.46;
      body = a.quads.map((q) => {
        const ux = q[0] - q[4], uy = q[1] - q[5];
        const h = Math.hypot(ux, uy) || 1;
        const lw = Math.max(0.6, h * 0.065) * s;
        const p = mapPts(vp, [q[4] + ux * t, q[5] + uy * t, q[6] + ux * t, q[7] + uy * t]);
        return `<line x1="${p[0]}" y1="${p[1]}" x2="${p[2]}" y2="${p[3]}" stroke="${col}" stroke-opacity="${op}" stroke-width="${lw}"/>`;
      }).join('');
      hit = a.quads.map((q) => { const p = mapPts(vp, q); return `<polygon class="hit" points="${p[0]},${p[1]} ${p[2]},${p[3]} ${p[6]},${p[7]} ${p[4]},${p[5]}" fill="transparent"/>`; }).join('');
      break;
    }
    case 'ink': {
      const d = a.paths.map((pth) => smoothSvgPath(mapPts(vp, pth))).join('');
      body = `<path d="${d}" stroke="${col}" stroke-opacity="${op}" stroke-width="${a.width * s}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      hit = `<path class="hit stroke" d="${d}" stroke="transparent" stroke-width="${Math.max(12, a.width * s + 10)}" fill="none" stroke-linecap="round"/>`;
      break;
    }
    case 'square': case 'circle': {
      const [x1, y1, x2, y2] = viewBBox(vp, a.rect);
      const fill = a.fill ? css(a.fill) : 'none';
      const shape = a.type === 'square'
        ? `<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}"`
        : `<ellipse cx="${(x1 + x2) / 2}" cy="${(y1 + y2) / 2}" rx="${(x2 - x1) / 2}" ry="${(y2 - y1) / 2}"`;
      body = `${shape} stroke="${col}" stroke-width="${a.width * s}" fill="${fill}" opacity="${op}"/>`;
      hit = `${shape} class="hit ${a.fill ? '' : 'stroke'}" stroke="transparent" stroke-width="${Math.max(12, a.width * s + 10)}" fill="${a.fill ? 'transparent' : 'none'}"/>`;
      break;
    }
    case 'line': {
      const p = mapPts(vp, a.points);
      let d = `M${p[0]} ${p[1]}L${p[2]} ${p[3]}`;
      if (a.arrow) { const h = mapPts(vp, arrowHead(...a.points, a.width)); d += `M${h[0]} ${h[1]}L${h[2]} ${h[3]}L${h[4]} ${h[5]}`; }
      if (a.arrowStart) { const [x1, y1, x2, y2] = a.points; const h = mapPts(vp, arrowHead(x2, y2, x1, y1, a.width)); d += `M${h[0]} ${h[1]}L${h[2]} ${h[3]}L${h[4]} ${h[5]}`; }
      body = `<path d="${d}" stroke="${col}" stroke-opacity="${op}" stroke-width="${a.width * s}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      hit = `<path class="hit stroke" d="${d}" stroke="transparent" stroke-width="${Math.max(12, a.width * s + 10)}" fill="none"/>`;
      break;
    }
    case 'freetext': {
      const fr = frameInView(vp, a.rect, a.rot || 0, s);
      const size = a.fontSize * s;
      const lines = (a.text || '').split('\n');
      const editing = S.editing === a.id;
      let inner = '';
      if (a.fill) inner += `<rect width="${fr.w}" height="${fr.h}" fill="${css(a.fill)}"/>`;
      if (a.border) inner += `<rect x="0.5" y="0.5" width="${Math.max(0, fr.w - 1)}" height="${Math.max(0, fr.h - 1)}" fill="none" stroke="${css(a.border)}"/>`;
      if (!editing) {
        inner += `<text font-size="${size}" fill="${col}" style="font-family:${esc(FONT)}">` + lines.map((ln, i) =>
          `<tspan x="${TEXT_PAD * s}" y="${(TEXT_PAD + a.fontSize * 0.88 + i * a.fontSize * LINE_GAP) * s}">${esc(ln) || ' '}</tspan>`).join('') + '</text>';
      }
      body = `<g transform="translate(${fr.x} ${fr.y}) rotate(${fr.ang})" opacity="${op}">${inner}</g>`;
      hit = `<g transform="translate(${fr.x} ${fr.y}) rotate(${fr.ang})"><rect class="hit" width="${fr.w}" height="${fr.h}" fill="transparent"/></g>`;
      break;
    }
    case 'note': {
      const [x1, y1, x2, y2] = viewBBox(vp, a.rect);
      const k = (x2 - x1) / 22;
      const dark = css((a.color || [1, .8, 0]).map((c) => c * 0.55));
      body = `<g class="note-icon" transform="translate(${x1} ${y1}) scale(${k})"><path d="${NOTE_PATH}" fill="${col}" stroke="${dark}" stroke-width="0.9" stroke-linejoin="round"/><path d="M5 5.5h12M5 8.5h12M5 11.5h8" stroke="${dark}" stroke-width="1.1" stroke-linecap="round"/></g>`;
      hit = `<rect class="hit" x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="transparent"/>`;
      break;
    }
    case 'stamp': {
      const fr = frameInView(vp, a.rect, a.rot || 0, s);
      const img = S.images.get(a.imageKey);
      body = `<g transform="translate(${fr.x} ${fr.y}) rotate(${fr.ang})" opacity="${op}"><image href="${img?.url || ''}" width="${fr.w}" height="${fr.h}" preserveAspectRatio="none"/></g>`;
      hit = `<g transform="translate(${fr.x} ${fr.y}) rotate(${fr.ang})"><rect class="hit" width="${fr.w}" height="${fr.h}" fill="transparent"/></g>`;
      break;
    }
    case 'redact': {
      const [x1, y1, x2, y2] = viewBBox(vp, a.rect);
      const fill = css(a.fill || [0, 0, 0]);
      if (interactive === true) {
        // while editing: translucent with a hatch so the marked text can still be checked
        body = `<rect class="redact-mark" x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="${fill}" fill-opacity=".42"/>`
          + `<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="url(#redact-hatch)"/>`
          + `<rect x="${x1 + 0.5}" y="${y1 + 0.5}" width="${Math.max(0, x2 - x1 - 1)}" height="${Math.max(0, y2 - y1 - 1)}" fill="none" stroke="#ff3b30" stroke-width="1" stroke-dasharray="4 2.5"/>`;
      } else body = `<rect x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="${fill}"/>`;
      hit = `<rect class="hit" x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" fill="transparent"/>`;
      break;
    }
    default: return '';
  }
  if (a.type === 'highlight' && interactive !== 'print') {
    // body is drawn in the multiply layer; the overlay keeps the hit area
    return { hl: `<g data-id="${a.id}">${body}</g>`, ov: interactive ? `<g class="${cls}" data-id="${a.id}">${hit}</g>` : '' };
  }
  return `<g class="${cls}" data-id="${a.id}">${body}${interactive ? hit : ''}</g>`;
}
// Splits annotation markup into the multiply (highlight) layer and the normal layer
function annotLayers(annots, vp, interactive) {
  let hl = '', ov = '';
  for (const a of annots) {
    const m = annotMarkup(a, vp, interactive);
    if (typeof m === 'string') ov += m; else { hl += m.hl; ov += m.ov; }
  }
  return { hl, ov };
}
function hlLayer(container, before) {
  let svg = container.querySelector(':scope > svg.hl-layer');
  if (!svg) { svg = document.createElementNS(SVGNS, 'svg'); svg.classList.add('hl-layer'); container.insertBefore(svg, before); }
  return svg;
}

function selectionMarkup(a, vp) {
  const b = annotBBoxView(a, vp);
  const pad = 3;
  const [x1, y1, x2, y2] = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
  let s = `<rect class="selbox" x="${x1}" y="${y1}" width="${x2 - x1}" height="${y2 - y1}" rx="3"/>`;
  const h = (x, y, cls, name) => `<circle class="handle ${cls}" data-handle="${name}" cx="${x}" cy="${y}" r="5"/>`;
  if (['square', 'circle', 'freetext', 'stamp', 'ink', 'redact'].includes(a.type)) {
    s += h(x1, y1, 'nwse', 'nw') + h(x2, y1, 'nesw', 'ne') + h(x1, y2, 'nesw', 'sw') + h(x2, y2, 'nwse', 'se');
  } else if (a.type === 'line') {
    const p = mapPts(vp, a.points);
    s = h(p[0], p[1], 'move', 'p1') + h(p[2], p[3], 'move', 'p2');
  }
  return s;
}

function searchMarkup(p, vp) {
  const hits = S.search.hits;
  if (!hits.length) return '';
  let out = '';
  hits.forEach((h, i) => {
    if (h.pageId !== p.id) return;
    for (const r of h.rects) {
      const [x1, y1, x2, y2] = viewBBox(vp, r);
      out += `<rect class="search-hit ${i === S.search.idx ? 'current' : ''}" x="${x1 - 1}" y="${y1 - 1}" width="${x2 - x1 + 2}" height="${y2 - y1 + 2}" rx="2"/>`;
    }
  });
  return out;
}

function drawOverlay(p, force = false) {
  const v = views.get(p.id);
  if (!v || !v.vp) return;
  if (!v.visible && !force && v.drawnOnce) { v.overlayDirty = true; return; }
  v.overlayDirty = false; v.drawnOnce = true;
  const vp = v.vp;
  const layers = annotLayers(p.annots, vp, true);
  let html = searchMarkup(p, vp) + layers.ov;
  const hl = hlLayer(v.el, v.textDiv || v.linkDiv || v.svg);
  hl.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
  hl.innerHTML = layers.hl;
  if (S.sel?.pageId === p.id) {
    const a = annById(p, S.sel.annId);
    if (a && S.editing !== a.id) html += selectionMarkup(a, vp);
  }
  if (v.temp) html += v.temp;
  v.svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
  v.svg.innerHTML = html;
}
function refreshAllOverlays() { for (const p of S.pages) drawOverlay(p); }

// ------------------------------------------------------------------ thumbnails
const thumbIO = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) renderThumb(e.target);
}, { root: $('#thumbs'), rootMargin: '200px 0px' });

// ---- sidebar: width (drag the right edge) and thumbnail size (footer buttons)
const THUMB_SIZES = [64, 88, 128, 176, 240];
const SIDE = (() => {
  const d = { w: 212, thumb: 128 };
  try { return { ...d, ...JSON.parse(localStorage.getItem('pdex.sidebar') || '{}') }; } catch { return d; }
})();
function saveSide() { try { localStorage.setItem('pdex.sidebar', JSON.stringify(SIDE)); } catch {} }
// leave room for the toolbar (≈880px) next to the sidebar
const sideMaxW = () => Math.max(170, Math.min(560, window.innerWidth - 880));
function thumbW() { return Math.max(48, Math.min(SIDE.thumb, SIDE.w - 40)); }
function applySidebarWidth(w) {
  SIDE.w = Math.round(clamp(w, 150, sideMaxW()));
  document.documentElement.style.setProperty('--sidebar-w', `${SIDE.w}px`);
  document.documentElement.style.setProperty('--thumb-w', `${thumbW()}px`);
  const i = THUMB_SIZES.indexOf(SIDE.thumb);
  $('#thumb-smaller').disabled = i <= 0;
  $('#thumb-larger').disabled = i >= THUMB_SIZES.length - 1 || SIDE.thumb >= SIDE.w - 40;
}
function setThumbSize(dir) {
  const i = clamp(THUMB_SIZES.indexOf(SIDE.thumb) + dir, 0, THUMB_SIZES.length - 1);
  SIDE.thumb = THUMB_SIZES[i]; saveSide();
  applySidebarWidth(SIDE.w);
  resizeAllThumbs();
  setTimeout(() => $('.thumb.current')?.scrollIntoView({ block: 'nearest' }), 60);
}
function resizeAllThumbs() { for (const t of $$('.thumb')) { const p = pageById(t.dataset.pageId); if (p) sizeThumb(t, p); } }
applySidebarWidth(SIDE.w);
{
  const grip = $('#side-resize');
  let start = null, lastTw = thumbW();
  grip.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    try { grip.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    start = { x: e.clientX, w: SIDE.w };
    document.body.classList.add('side-resizing');
  });
  grip.addEventListener('pointermove', (e) => {
    if (!start) return;
    applySidebarWidth(start.w + e.clientX - start.x);
    if (thumbW() !== lastTw) { lastTw = thumbW(); resizeAllThumbs(); }
  });
  const end = () => {
    if (!start) return;
    start = null; saveSide();
    document.body.classList.remove('side-resizing');
    if (S.pages.length && S.fit) layoutAll({ keepAnchor: true });
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
  grip.addEventListener('dblclick', () => { applySidebarWidth(212); saveSide(); resizeAllThumbs(); if (S.pages.length && S.fit) layoutAll({ keepAnchor: true }); });
  $('#thumb-smaller').addEventListener('click', () => setThumbSize(-1));
  $('#thumb-larger').addEventListener('click', () => setThumbSize(1));
  $('#side-hide').addEventListener('click', () => runCommand('toggle-sidebar'));
  window.addEventListener('resize', () => { if (SIDE.w > sideMaxW()) { applySidebarWidth(SIDE.w); resizeAllThumbs(); } });
}
function rebuildThumbs() {
  const box = $('#thumbs');
  const existing = new Map($$('.thumb', box).map((t) => [t.dataset.pageId, t]));
  box.innerHTML = '';
  const sized = [];
  S.pages.forEach((p, i) => {
    let t = existing.get(p.id);
    if (!t) {
      t = document.createElement('div');
      t.className = 'thumb';
      t.dataset.pageId = p.id;
      t.draggable = true;
      t.innerHTML = '<div class="tframe"></div><div class="tnum"></div>';
      thumbIO.observe(t);
    }
    $('.tnum', t).textContent = i + 1;
    t.classList.toggle('selected', S.pageSel.has(p.id));
    t.classList.toggle('current', i === S.current);
    box.appendChild(t);
    sized.push(sizeThumb(t, p));
  });
  updateTitle();
  // once every frame has its real height, put the list back at the top when page 1 is current
  Promise.all(sized).then(() => { if (S.current === 0 && box.scrollTop < 40) box.scrollTop = 0; });
}
async function sizeThumb(t, p) {
  const pg = await pdfPage(p);
  const vp = makeVp(pg, p, 1);
  const k = thumbW() / Math.max(vp.width, vp.height * 0.78);
  const sz = snapSize(Math.round(vp.width * k), Math.round(vp.height * k));
  const fr = $('.tframe', t);
  fr.style.width = `${sz.cssW}px`; fr.style.height = `${sz.cssH}px`;
  // stale render (rotated or resized): redraw now if visible, otherwise when it scrolls into view
  if (t.dataset.key && t.dataset.key !== `${p.rotation}|${pageKey(p)}|${thumbW()}`) { thumbIO.unobserve(t); thumbIO.observe(t); }
  else drawThumbAnnots(t, p, pg.getViewport({ scale: k, rotation: p.rotation }));
}
async function renderThumb(t) {
  const p = pageById(t.dataset.pageId); if (!p) return;
  const key = `${p.rotation}|${pageKey(p)}|${thumbW()}`;
  const pg = await pdfPage(p);
  const base = makeVp(pg, p, 1);
  const k = thumbW() / Math.max(base.width, base.height * 0.78);
  const vp = pg.getViewport({ scale: k, rotation: p.rotation });
  if (t.dataset.key !== key) {
    t.dataset.key = key;
    const fr = $('.tframe', t);
    const { W, H } = snapSize(parseFloat(fr.style.width) || vp.width, parseFloat(fr.style.height) || vp.height);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    try {
      await pg.render({ canvas: c, canvasContext: c.getContext('2d', PAGE_CTX), viewport: vp, transform: [W / vp.width, 0, 0, H / vp.height, 0, 0] }).promise;
    } catch { t.dataset.key = ''; return; }
    $('canvas', fr)?.remove();
    fr.insertBefore(c, fr.firstChild);
  }
  drawThumbAnnots(t, p, vp);
}
function drawThumbAnnots(t, p, vp) {
  const fr = $('.tframe', t);
  let svg = $('svg.tannots', fr);
  if (!svg) { svg = document.createElementNS(SVGNS, 'svg'); svg.classList.add('tannots'); fr.appendChild(svg); }
  svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
  const layers = annotLayers(p.annots, vp, false);
  svg.innerHTML = layers.ov;
  const hl = hlLayer(fr, svg);
  hl.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
  hl.innerHTML = layers.hl;
}
let thumbRefreshTimer;
function refreshThumbs() {
  clearTimeout(thumbRefreshTimer);
  thumbRefreshTimer = setTimeout(() => {
    for (const t of $$('.thumb')) { const p = pageById(t.dataset.pageId); if (p) sizeThumb(t, p); }
  }, 120);
}

// thumbnail interaction: selection, context menu, drag & drop
$('#thumbs').addEventListener('click', (e) => {
  const t = e.target.closest('.thumb'); if (!t) return;
  if (S.sel) { S.sel = null; refreshAllOverlays(); updateInspector(); }
  const id = t.dataset.pageId; const idx = S.pages.findIndex((p) => p.id === id);
  if (e.shiftKey && S.anchorSel != null) {
    const [a, b] = [Math.min(S.anchorSel, idx), Math.max(S.anchorSel, idx)];
    S.pageSel = new Set(S.pages.slice(a, b + 1).map((p) => p.id));
  } else if (e.metaKey || e.ctrlKey) {
    S.pageSel.has(id) ? S.pageSel.delete(id) : S.pageSel.add(id);
    S.anchorSel = idx;
  } else {
    S.pageSel = new Set([id]); S.anchorSel = idx;
    scrollToPage(idx);
  }
  $$('.thumb').forEach((x) => x.classList.toggle('selected', S.pageSel.has(x.dataset.pageId)));
});
$('#thumbs').addEventListener('contextmenu', (e) => {
  const t = e.target.closest('.thumb'); if (!t) return;
  e.preventDefault();
  if (!S.pageSel.has(t.dataset.pageId)) {
    S.pageSel = new Set([t.dataset.pageId]);
    $$('.thumb').forEach((x) => x.classList.toggle('selected', S.pageSel.has(x.dataset.pageId)));
  }
  const n = S.pageSel.size;
  showMenu({ x: e.clientX, y: e.clientY }, [
    { label: '왼쪽으로 회전', icon: 'i-rot-l', run: () => rotatePages(-90) },
    { label: '오른쪽으로 회전', icon: 'i-rot-r', run: () => rotatePages(90) },
    '-',
    { label: '빈 페이지 삽입', icon: 'i-blank', run: () => insertBlank() },
    { label: 'PDF 파일 삽입', icon: 'i-insert', run: () => insertPdf() },
    { label: n > 1 ? `선택한 ${n}개 페이지 내보내기` : '이 페이지 내보내기', icon: 'i-export', run: () => exportSelected() },
    '-',
    { label: n > 1 ? `${n}개 페이지 삭제` : '페이지 삭제', icon: 'i-trash', run: () => deletePages() },
  ]);
});

let dragIds = null, dropIndex = null;
const marker = document.createElement('div'); marker.className = 'drop-marker';
$('#thumbs').addEventListener('dragstart', (e) => {
  const t = e.target.closest('.thumb'); if (!t) return;
  if (!S.pageSel.has(t.dataset.pageId)) {
    S.pageSel = new Set([t.dataset.pageId]);
    $$('.thumb').forEach((x) => x.classList.toggle('selected', S.pageSel.has(x.dataset.pageId)));
  }
  dragIds = S.pages.filter((p) => S.pageSel.has(p.id)).map((p) => p.id);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('application/x-pdfstudio-pages', dragIds.join(','));
  requestAnimationFrame(() => dragIds.forEach((id) => $(`.thumb[data-page-id="${id}"]`)?.classList.add('dragging')));
});
$('#thumbs').addEventListener('dragend', () => { $$('.thumb.dragging').forEach((t) => t.classList.remove('dragging')); marker.remove(); dragIds = null; });
function thumbDropIndex(e) {
  const thumbs = $$('.thumb');
  for (let i = 0; i < thumbs.length; i++) {
    const r = thumbs[i].getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) return i;
  }
  return thumbs.length;
}
$('#thumbs').addEventListener('dragover', (e) => {
  const internal = e.dataTransfer.types.includes('application/x-pdfstudio-pages');
  const files = e.dataTransfer.types.includes('Files');
  if (!internal && !files) return;
  e.preventDefault(); e.stopPropagation();
  e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
  dropIndex = thumbDropIndex(e);
  const thumbs = $$('.thumb');
  if (dropIndex < thumbs.length) $('#thumbs').insertBefore(marker, thumbs[dropIndex]); else $('#thumbs').appendChild(marker);
});
$('#thumbs').addEventListener('dragleave', (e) => { if (!$('#thumbs').contains(e.relatedTarget)) marker.remove(); });
$('#thumbs').addEventListener('drop', async (e) => {
  e.preventDefault(); e.stopPropagation();
  marker.remove();
  document.body.classList.remove('drop-target');
  const idx = dropIndex ?? S.pages.length;
  if (e.dataTransfer.types.includes('application/x-pdfstudio-pages') && dragIds) {
    const ids = new Set(dragIds);
    const before = S.pages.slice(0, idx).filter((p) => !ids.has(p.id)).length;
    commit(() => {
      const moving = S.pages.filter((p) => ids.has(p.id));
      const rest = S.pages.filter((p) => !ids.has(p.id));
      rest.splice(before, 0, ...moving);
      S.pages = rest;
    }, { layout: true });
    rebuildThumbs();
    return;
  }
  const files = [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  let at = idx;
  for (const f of files) {
    const before = S.pages.length;
    await insertPdfBytes(new Uint8Array(await f.arrayBuffer()), f.name, at);
    at += S.pages.length - before;
  }
});

// ------------------------------------------------------------------ page operations
function selectedPageIds() {
  const ids = S.pages.filter((p) => S.pageSel.has(p.id)).map((p) => p.id);
  return ids.length ? ids : [S.pages[S.current]?.id].filter(Boolean);
}
// toolbar / shortcut: ask whether to turn the current page (or the selection) or every page
function askRotate(delta) {
  if (!S.pages.length) return;
  if (S.pages.length === 1) { rotatePages(delta); return; }
  const dir = delta < 0 ? '왼쪽' : '오른쪽';
  const multi = S.pageSel.size > 1;
  const anchor = $('[data-cmd="rotate-left"]') || { x: window.innerWidth / 2, y: 80 };
  const m = showMenu(anchor, [
    { html: `<div class="menu-title">${dir}으로 돌리기</div>` },
    multi
      ? { label: `선택한 ${S.pageSel.size}개 페이지`, icon: delta < 0 ? 'i-rot-l' : 'i-rot-r', run: () => rotatePages(delta) }
      : { label: `현재 페이지만 (${S.current + 1}쪽)`, icon: delta < 0 ? 'i-rot-l' : 'i-rot-r', run: () => rotatePages(delta, [S.pages[S.current].id]) },
    { label: `모든 페이지 (${S.pages.length}쪽)`, icon: 'i-rot-all', run: () => rotatePages(delta, S.pages.map((p) => p.id)) },
  ]);
}
function rotatePages(delta, only) {
  if (!S.pages.length) return;
  const ids = new Set(only || selectedPageIds());
  commit(() => { for (const p of S.pages) if (ids.has(p.id)) p.rotation = (((p.rotation + delta) % 360) + 360) % 360; }, { layout: true });
}
function deletePages() {
  const ids = new Set(selectedPageIds());
  if (ids.size >= S.pages.length) { toast('최소 한 페이지는 남겨 두어야 합니다.'); return; }
  const first = S.pages.findIndex((p) => ids.has(p.id));
  commit(() => { S.pages = S.pages.filter((p) => !ids.has(p.id)); }, { layout: true });
  const next = S.pages[Math.min(first, S.pages.length - 1)];
  S.pageSel = new Set(next ? [next.id] : []);
  if (S.sel && ids.has(S.sel.pageId)) S.sel = null;
  rebuildThumbs();
  toast(`${ids.size}개 페이지를 삭제했습니다.`);
}
function insertionIndex() {
  const ids = selectedPageIds();
  const last = Math.max(...ids.map((id) => S.pages.findIndex((p) => p.id === id)));
  return (Number.isFinite(last) ? last : S.pages.length - 1) + 1;
}
async function insertPdfBytes(bytes, name, at) {
  if (!S.pages.length) { await openDocument(bytes, name, null); return; }
  if (S.readOnly) { toast('보기 전용 문서에는 페이지를 넣을 수 없습니다.'); return; }
  try {
    const { srcIndex, src } = await addSource(bytes, name);
    if (!src.editable) { toast('암호가 걸린 PDF는 삽입할 수 없습니다.'); return; }
    const newPages = await pagesFromSource(srcIndex);
    commit(() => { S.pages.splice(at, 0, ...newPages); }, { layout: true });
    S.pageSel = new Set(newPages.map((p) => p.id));
    rebuildThumbs();
    scrollToPage(at);
    toast(`${name}에서 ${newPages.length}페이지를 삽입했습니다.`);
  } catch (e) { toast(`삽입하지 못했습니다: ${e.message || e}`, 3500); }
}
async function insertPdf() {
  const files = await api.pickPdf?.();
  if (!files?.length) return;
  let at = insertionIndex();
  for (const f of files) { const before = S.pages.length; await insertPdfBytes(new Uint8Array(f.data), f.name, at); at += S.pages.length - before; }
}
async function insertBlank() {
  if (!S.pages.length || S.readOnly) return;
  const ref = S.pages[Math.max(0, insertionIndex() - 1)];
  const pg = await pdfPage(ref);
  const [x1, y1, x2, y2] = pg.view;
  const bytes = await makeBlankPdf(x2 - x1, y2 - y1);
  const { srcIndex } = await addSource(bytes, '빈 페이지');
  const [np] = await pagesFromSource(srcIndex);
  const at = insertionIndex();
  commit(() => { S.pages.splice(at, 0, np); }, { layout: true });
  S.pageSel = new Set([np.id]);
  rebuildThumbs();
  scrollToPage(at);
}

// ------------------------------------------------------------------ saving / exporting / printing
async function getFont() {
  if (S.font === undefined) {
    try { const f = await api.koreanFont?.(); S.font = f ? { data: new Uint8Array(f.data), psName: f.psName } : null; } catch { S.font = null; }
  }
  return S.font;
}
async function rasterizeText(a) {
  const k = 4;
  const lines = (a.text || '').split('\n');
  const f = textFrame(a.rect, a.rot || 0);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(f.w * k)); c.height = Math.max(1, Math.ceil(f.h * k));
  const g = c.getContext('2d');
  g.scale(k, k);
  g.fillStyle = css(a.color);
  g.font = `${a.fontSize}px ${FONT}`;
  g.textBaseline = 'alphabetic';
  lines.forEach((ln, i) => g.fillText(ln, TEXT_PAD, TEXT_PAD + a.fontSize * 0.88 + i * a.fontSize * LINE_GAP));
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
async function buildBytes(pages, opts = {}) {
  const font = await getFont();
  const out = [];
  for (const p of pages) {
    const o = { src: p.src, index: p.index, rotation: p.rotation, annots: p.annots, ocr: p.ocr };
    if (p.annots.some((a) => a.type === 'redact')) {
      const r = await flattenRedactedPage(p);
      Object.assign(o, { annots: r.annots, flatten: r.flatten, ocr: { rot: 0, lines: [{ words: r.words }] } });
    }
    out.push(o);
  }
  return buildPdf(S.sources, out, {
    regenerateAll: !!opts.regenerateAll, author: S.author, meta: S.meta, font, fontkit: window.fontkit, rasterize: rasterizeText, images: S.images,
  });
}
let saving = false;
async function save({ saveAs = false, regenerateAll = false, thenClose = false } = {}) {
  if (!S.pages.length || saving) return false;
  if (S.readOnly) { toast('보기 전용 문서는 저장할 수 없습니다.'); return false; }
  commitEditor();
  if (hasRedactions()) {
    const pagesR = S.pages.filter((p) => p.annots.some((a) => a.type === 'redact'));
    const count = pagesR.reduce((n, p) => n + p.annots.filter((a) => a.type === 'redact').length, 0);
    if (!(await confirmRedaction(count, pagesR.length))) return false;
  }
  saving = true;
  try {
    if (hasRedactions()) toast('표시한 영역을 지우는 중…', 8000);
    const redacted = hasRedactions();
    const bytes = await buildBytes(S.pages, { regenerateAll });
    const res = await api.save({ data: bytes, filePath: S.filePath, saveAs: saveAs || !S.filePath, suggestedName: S.fileName || '문서.pdf' });
    if (!res) return false;
    if (thenClose) { setDirty(false); api.forceClose(); return true; }
    await openDocument(bytes, res.name, res.path, { keepView: true });
    toast(regenerateAll ? '모든 주석을 표준 형식으로 다시 써서 저장했습니다.' : (redacted ? `표시한 영역을 문서에서 지우고 저장했습니다.` : '저장했습니다.'));
    return true;
  } catch (e) {
    console.error(e);
    toast(`저장하지 못했습니다: ${e.message || e}`, 4000);
    return false;
  } finally { saving = false; }
}
async function exportSelected() {
  if (!S.pages.length || S.readOnly) return;
  const ids = new Set(selectedPageIds());
  const pages = S.pages.filter((p) => ids.has(p.id));
  if (hasRedactions(pages)) {
    const pr = pages.filter((p) => p.annots.some((a) => a.type === 'redact'));
    if (!(await confirmRedaction(pr.reduce((n, p) => n + p.annots.filter((a) => a.type === 'redact').length, 0), pr.length))) return;
  }
  const bytes = await buildBytes(pages);
  const base = (S.fileName || '문서').replace(/\.pdf$/i, '');
  const res = await api.exportPdf({ data: bytes, suggestedName: `${base} (${pages.length}페이지).pdf` });
  if (res) toast(`${pages.length}페이지를 내보냈습니다.`);
}
async function printDoc() {
  if (!S.pages.length) return;
  toast('인쇄를 준비하는 중…', 6000);
  const root = $('#print-root'); root.innerHTML = '';
  for (const p of S.pages) {
    const pg = await pdfPage(p);
    const vp = makeVp(pg, p, 2);
    const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const g = c.getContext('2d', PAGE_CTX);
    await pg.render({ canvas: c, canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;
    const layers = annotLayers(p.annots, vp, false);
    const mk = (inner) => `<svg xmlns="${SVGNS}" width="${vp.width}" height="${vp.height}" viewBox="0 0 ${vp.width} ${vp.height}">${inner}</svg>`;
    if (layers.hl) {
      const hlImg = new Image(); hlImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(mk(layers.hl));
      await hlImg.decode().catch(() => {});
      g.globalCompositeOperation = 'multiply'; g.drawImage(hlImg, 0, 0); g.globalCompositeOperation = 'source-over';
    }
    const svg = mk(layers.ov);
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode().catch(() => {});
    g.drawImage(img, 0, 0);
    const out = new Image(); out.src = c.toDataURL('image/jpeg', 0.92);
    root.appendChild(out);
  }
  $('#toast').classList.remove('show');
  await new Promise((r) => setTimeout(r, 50));
  window.print();
  root.innerHTML = '';
}

// ------------------------------------------------------------------ tools
const TOOL_CLASS = {
  select: 'tool-select', highlight: 'tool-markup', underline: 'tool-markup', strikeout: 'tool-markup',
  ink: 'tool-draw', square: 'tool-draw', circle: 'tool-draw', line: 'tool-draw', arrow: 'tool-draw',
  freetext: 'tool-text', note: 'tool-place', redact: 'tool-markup',
};
const TOOL_ICON = { highlight: 'i-highlight', underline: 'i-underline', strikeout: 'i-strike', square: 'i-square', circle: 'i-circle', line: 'i-line', arrow: 'i-arrow' };
function setTool(t) {
  if (t === 'signature') { openSignatureMenu(); return; }
  if (t === 'image') { placeImage(); return; }
  if (S.readOnly && t !== 'select') { toast('보기 전용 문서입니다.'); return; }
  commitEditor();
  if (['highlight', 'underline', 'strikeout'].includes(t)) S.markupKind = t;
  if (['square', 'circle', 'line', 'arrow'].includes(t)) S.shapeKind = t;
  S.tool = t;
  for (const c of Object.values(TOOL_CLASS)) document.body.classList.remove(c);
  document.body.classList.add(TOOL_CLASS[t] || 'tool-select');
  document.body.classList.toggle('tool-redact', t === 'redact');
  const mk = $('[data-tool="highlight"]'); mk.dataset.kind = S.markupKind; $('use', mk).setAttribute('href', `#${TOOL_ICON[S.markupKind]}`);
  const sh = $('[data-tool="square"]'); $('use', sh).setAttribute('href', `#${TOOL_ICON[S.shapeKind]}`);
  $$('.tbtn.tool').forEach((b) => {
    const bt = b.dataset.tool;
    const on = bt === t || (bt === 'highlight' && ['highlight', 'underline', 'strikeout'].includes(t)) || (bt === 'square' && ['square', 'circle', 'line', 'arrow'].includes(t));
    b.classList.toggle('active', on);
  });
  document.documentElement.style.setProperty('--hl-color', t === 'redact' ? '#3a3a3c' : S.style[S.markupKind].color);
  if (t !== 'select') { S.sel = null; refreshAllOverlays(); }
  updateInspector();
  moveToolIndicator();
}
// The lime highlight slides from tool to tool; split tools (with a ▾) get a capsule spanning both parts
let indicatorPlaced = false;
function moveToolIndicator() {
  const ind = $('#tool-indicator');
  const active = $('#g-tools .tbtn.tool.active');
  if (!ind || !active) return;
  const target = active.closest('.split') || active;
  const left = target.offsetLeft, width = target.offsetWidth;
  if (!width) { requestAnimationFrame(moveToolIndicator); return; }
  if (!indicatorPlaced) {
    ind.style.transition = 'none';
    ind.style.left = `${left}px`; ind.style.width = `${width}px`;
    void ind.offsetWidth; ind.style.transition = ''; indicatorPlaced = true;
    return;
  }
  if (ind.style.left === `${left}px` && ind.style.width === `${width}px`) return;
  ind.classList.remove('stretch'); void ind.offsetWidth; ind.classList.add('stretch');
  ind.style.left = `${left}px`; ind.style.width = `${width}px`;
}
window.addEventListener('resize', () => { indicatorPlaced = false; moveToolIndicator(); });
document.fonts?.ready?.then(() => { indicatorPlaced = false; moveToolIndicator(); });
$('#g-tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tool]');
  if (b) {
    let t = b.dataset.tool;
    if (t === 'highlight') t = S.markupKind;
    if (t === 'square') t = S.shapeKind;
    setTool(S.tool === t && t !== 'select' ? 'select' : t);
    return;
  }
  const m = e.target.closest('[data-menu]');
  if (m?.dataset.menu === 'markup') {
    showMenu(m, ['highlight', 'underline', 'strikeout'].map((k) => ({
      label: { highlight: '형광펜', underline: '밑줄', strikeout: '취소선' }[k], icon: TOOL_ICON[k], checked: S.markupKind === k, run: () => setTool(k),
    })));
  } else if (m?.dataset.menu === 'shapes') {
    showMenu(m, ['square', 'circle', 'line', 'arrow'].map((k) => ({
      label: { square: '사각형', circle: '원', line: '선', arrow: '화살표' }[k], icon: TOOL_ICON[k], checked: S.shapeKind === k, run: () => setTool(k),
    })));
  }
});

// ------------------------------------------------------------------ pointer interaction on pages
function pageFromEvent(e) {
  const el = e.target.closest?.('.page');
  if (!el) return null;
  const p = pageById(el.dataset.pageId); const v = views.get(el.dataset.pageId);
  if (!p || !v?.vp) return null;
  const r = el.getBoundingClientRect();
  return { p, v, el, vx: e.clientX - r.left, vy: e.clientY - r.top };
}
const toPdf = (v, x, y) => v.vp.convertToPdfPoint(x, y);

let drag = null;
$('#pages').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const hitInfo = pageFromEvent(e); if (!hitInfo) return;
  const { p, v, vx, vy } = hitInfo;
  if (S.editing && !e.target.closest('.ft-editor')) commitEditor();
  const t = S.tool;

  // select tool: annotations
  if (t === 'select') {
    const handle = e.target.closest('.handle');
    const g = e.target.closest('.annot');
    if (handle && S.sel) {
      const a = annById(pageById(S.sel.pageId), S.sel.annId);
      if (a) { startDrag(e, { mode: 'resize', handle: handle.dataset.handle, p, v, a, vx, vy }); return; }
    }
    if (g) {
      const a = annById(p, g.dataset.id);
      if (!a) return;
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      selectAnnot(p.id, a.id);
      if (a.type === 'note' && !S.readOnly) { startDrag(e, { mode: 'move', p, v, a, vx, vy, clickNote: true }); return; }
      if (!S.readOnly) startDrag(e, { mode: 'move', p, v, a, vx, vy });
      return;
    }
    if (S.sel) { S.sel = null; refreshAllOverlays(); updateInspector(); }
    return;
  }
  if (S.readOnly) return;

  if (TOOL_CLASS[t] === 'tool-markup') {
    const onText = e.target.closest('.textLayer span');
    const hasText = v.textDiv && v.textDiv.querySelector('span');
    if (!onText && (e.altKey || !hasText)) {
      e.preventDefault();
      startDrag(e, { mode: 'rubber-markup', p, v, x0: vx, y0: vy });
    }
    return;
  }
  e.preventDefault();
  if (t === 'ink') {
    const [x, y] = toPdf(v, vx, vy);
    startDrag(e, { mode: 'ink', p, v, pts: [x, y], view: [vx, vy] });
  } else if (['square', 'circle', 'line', 'arrow'].includes(t)) {
    startDrag(e, { mode: 'shape', p, v, x0: vx, y0: vy, x1: vx, y1: vy });
  } else if (t === 'freetext') {
    createFreeText(p, v, vx, vy);
  } else if (t === 'note') {
    createNote(p, v, vx, vy);
  }
});

function startDrag(e, d) {
  drag = { ...d, startX: e.clientX, startY: e.clientY, moved: false, before: null };
  if (d.a) { drag.orig = structuredClone(d.a); drag.before = snapshot(); }
  try { e.target.setPointerCapture?.(e.pointerId); } catch {}
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd, { once: true });
}

function onDragMove(e) {
  if (!drag) return;
  const { v, p } = drag;
  const r = v.el.getBoundingClientRect();
  const vx = e.clientX - r.left, vy = e.clientY - r.top;
  if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 2) drag.moved = true;
  switch (drag.mode) {
    case 'move': {
      if (!drag.moved) return;
      const [x0, y0] = toPdf(v, drag.vx, drag.vy);
      const [x1, y1] = toPdf(v, vx, vy);
      Object.assign(drag.a, translateAnnot(drag.orig, x1 - x0, y1 - y0));
      drawOverlay(p);
      break;
    }
    case 'resize': {
      resizeAnnot(drag, vx, vy, e.shiftKey);
      drawOverlay(p);
      break;
    }
    case 'ink': {
      const last = drag.view;
      if (Math.hypot(vx - last[0], vy - last[1]) < 0.8) return;
      drag.view = [vx, vy];
      const [x, y] = toPdf(v, vx, vy);
      drag.pts.push(x, y);
      const st = S.style.ink;
      v.temp = `<path d="${smoothSvgPath(mapPts(v.vp, drag.pts))}" stroke="${st.color}" stroke-opacity="${st.opacity}" stroke-width="${st.width * S.scale}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
      drawOverlay(p);
      break;
    }
    case 'shape': case 'rubber-markup': {
      drag.x1 = clamp(vx, 0, v.vp.width); drag.y1 = clamp(vy, 0, v.vp.height);
      if (e.shiftKey && drag.mode === 'shape') {
        const dx = drag.x1 - drag.x0, dy = drag.y1 - drag.y0;
        if (['line', 'arrow'].includes(S.tool)) {
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4); const len = Math.hypot(dx, dy);
          drag.x1 = drag.x0 + Math.cos(ang) * len; drag.y1 = drag.y0 + Math.sin(ang) * len;
        } else { const m = Math.max(Math.abs(dx), Math.abs(dy)); drag.x1 = drag.x0 + Math.sign(dx || 1) * m; drag.y1 = drag.y0 + Math.sign(dy || 1) * m; }
      }
      v.temp = shapePreview(drag);
      drawOverlay(p);
      break;
    }
  }
}

function shapePreview(d) {
  const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
  if (d.mode === 'rubber-markup') return `<rect class="rubber" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  const st = S.style[S.tool];
  const sw = st.width * S.scale;
  const fill = st.fill || 'none';
  if (S.tool === 'square') return `<rect x="${x}" y="${y}" width="${w}" height="${h}" stroke="${st.color}" stroke-width="${sw}" fill="${fill}"/>`;
  if (S.tool === 'circle') return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" stroke="${st.color}" stroke-width="${sw}" fill="${fill}"/>`;
  let path = `M${d.x0} ${d.y0}L${d.x1} ${d.y1}`;
  if (S.tool === 'arrow') {
    const len = Math.max(6, st.width * 4.5) * S.scale; const ang = Math.atan2(d.y1 - d.y0, d.x1 - d.x0);
    const a1 = ang + Math.PI * 0.84, a2 = ang - Math.PI * 0.84;
    path += `M${d.x1 + Math.cos(a1) * len} ${d.y1 + Math.sin(a1) * len}L${d.x1} ${d.y1}L${d.x1 + Math.cos(a2) * len} ${d.y1 + Math.sin(a2) * len}`;
  }
  return `<path d="${path}" stroke="${st.color}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}

let lastInk = null;
function onDragEnd(e) {
  window.removeEventListener('pointermove', onDragMove);
  const d = drag; drag = null;
  if (!d) return;
  const { p, v } = d;
  v.temp = '';
  switch (d.mode) {
    case 'move': case 'resize': {
      if (d.moved) {
        d.a.dirty = true;
        pushHistory(d.before);
        setDirty(true);
        refreshThumbs();
        updateInspector();
      } else if (d.clickNote) openNotePopover(p, d.a);
      else if (d.a.type === 'freetext' && e.detail >= 2) editFreeText(p, d.a);
      drawOverlay(p);
      break;
    }
    case 'ink': {
      if (d.pts.length < 4) d.pts.push(d.pts[0] + 0.01, d.pts[1]);
      const st = S.style.ink;
      const now = Date.now();
      const target = lastInk && lastInk.pageId === p.id && now - lastInk.t < 1600 ? annById(p, lastInk.id) : null;
      if (target && target.color && rgb2hex(target.color) === st.color && target.width === st.width) {
        commit(() => { target.paths.push(simplify(d.pts, 0.25)); target.dirty = true; });
      } else {
        const a = { id: newId(), type: 'ink', paths: [simplify(d.pts, 0.25)], width: st.width, color: hex2rgb(st.color), opacity: st.opacity, author: S.author };
        commit(() => p.annots.push(a));
        lastInk = { pageId: p.id, id: a.id };
      }
      lastInk.t = now;
      break;
    }
    case 'shape': {
      const t = S.tool; const st = S.style[t];
      let { x0, y0, x1, y1 } = d;
      if (Math.hypot(x1 - x0, y1 - y0) < 4) {
        // click: default size
        const s = S.scale;
        if (t === 'line' || t === 'arrow') { x1 = x0 + 100 * s; y1 = y0; }
        else { x1 = x0 + 90 * s; y1 = y0 + 60 * s; }
      }
      let a;
      if (t === 'line' || t === 'arrow') {
        const [ax, ay] = toPdf(v, x0, y0); const [bx, by] = toPdf(v, x1, y1);
        a = { id: newId(), type: 'line', points: [ax, ay, bx, by], arrow: t === 'arrow', arrowStart: false, width: st.width, color: hex2rgb(st.color), opacity: st.opacity };
      } else {
        const [ax, ay] = toPdf(v, x0, y0); const [bx, by] = toPdf(v, x1, y1);
        a = { id: newId(), type: t, rect: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], width: st.width, color: hex2rgb(st.color), fill: st.fill ? hex2rgb(st.fill) : null, opacity: st.opacity };
      }
      a.author = S.author;
      commit(() => p.annots.push(a));
      selectAnnot(p.id, a.id);
      break;
    }
    case 'rubber-markup': {
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
      if (w > 3 && h > 3) addMarkup(new Map([[p.id, [[x, y, x + w, y + h]]]]));
      else drawOverlay(p);
      break;
    }
  }
}

// Ramer–Douglas–Peucker simplification (keeps ink files small)
function simplify(pts, tol) {
  const n = pts.length / 2;
  if (n <= 2) return pts.map((x) => Math.round(x * 100) / 100);
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, idx = -1;
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const L = Math.hypot(bx - ax, by - ay) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i * 2 + 1]) - (ax - pts[i * 2]) * (by - ay)) / L;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(pts[i * 2] * 100) / 100, Math.round(pts[i * 2 + 1] * 100) / 100);
  return out;
}

function translateAnnot(a, dx, dy) {
  const sh = (arr) => arr.map((v, i) => v + (i % 2 ? dy : dx));
  const o = {};
  if (a.quads) o.quads = a.quads.map(sh);
  if (a.paths) o.paths = a.paths.map(sh);
  if (a.rect) o.rect = sh(a.rect);
  if (a.points) o.points = sh(a.points);
  return o;
}

function resizeAnnot(d, vx, vy, shift) {
  const { a, orig, v } = d;
  if (a.type === 'line') {
    const [x, y] = toPdf(v, vx, vy);
    const pts = orig.points.slice();
    if (d.handle === 'p1') { pts[0] = x; pts[1] = y; } else { pts[2] = x; pts[3] = y; }
    a.points = pts;
    d.moved = true;
    return;
  }
  const vp = v.vp;
  const b = annotBBoxView(orig, vp);
  let [x1, y1, x2, y2] = b;
  const h = d.handle;
  if (h.includes('w')) x1 = vx; if (h.includes('e')) x2 = vx;
  if (h.includes('n')) y1 = vy; if (h.includes('s')) y2 = vy;
  const keepAspect = (a.type === 'stamp' || a.type === 'ink') !== shift;
  if (keepAspect) {
    const ow = b[2] - b[0], oh = b[3] - b[1];
    const k = Math.max(Math.abs(x2 - x1) / ow, Math.abs(y2 - y1) / oh);
    const nw = ow * k, nh = oh * k;
    if (h.includes('w')) x1 = b[2] - nw; else x2 = b[0] + nw;
    if (h.includes('n')) y1 = b[3] - nh; else y2 = b[1] + nh;
  }
  if (Math.abs(x2 - x1) < 6 || Math.abs(y2 - y1) < 6) return;
  const sx = (x2 - x1) / (b[2] - b[0]), sy = (y2 - y1) / (b[3] - b[1]);
  const mapP = (arr) => {
    const out = [];
    for (let i = 0; i < arr.length; i += 2) {
      const [px, py] = vp.convertToViewportPoint(arr[i], arr[i + 1]);
      const nx = x1 + (px - b[0]) * sx, ny = y1 + (py - b[1]) * sy;
      out.push(...vp.convertToPdfPoint(nx, ny));
    }
    return out;
  };
  if (orig.paths) {
    a.paths = orig.paths.map(mapP);
    const k = Math.sqrt(Math.abs(sx * sy));
    if (orig.width) a.width = Math.max(0.5, Math.round(orig.width * Math.min(k, 3) * 100) / 100);
  }
  if (orig.rect) {
    const q = mapP([orig.rect[0], orig.rect[1], orig.rect[2], orig.rect[3]]);
    a.rect = [Math.min(q[0], q[2]), Math.min(q[1], q[3]), Math.max(q[0], q[2]), Math.max(q[1], q[3])];
  }
  d.moved = true;
}

// text markup from the current text selection ----------------------------
document.addEventListener('pointerup', (e) => {
  if (TOOL_CLASS[S.tool] !== 'tool-markup' || S.readOnly) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const byPage = new Map();
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const el = document.elementsFromPoint(cx, cy).find((x) => x.classList?.contains('page'));
        if (!el) continue;
        const pr = el.getBoundingClientRect();
        const list = byPage.get(el.dataset.pageId) || [];
        list.push([r.left - pr.left, r.top - pr.top, r.right - pr.left, r.bottom - pr.top]);
        byPage.set(el.dataset.pageId, list);
      }
    }
    if (!byPage.size) return;
    for (const [id, rects] of byPage) byPage.set(id, mergeLineRects(rects));
    sel.removeAllRanges();
    addMarkup(byPage, selectedText);
  }, 0);
});
let selectedText = '';
document.addEventListener('selectionchange', () => { const s = window.getSelection(); if (s && !s.isCollapsed) selectedText = s.toString(); });

function mergeLineRects(rects) {
  rects.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const lines = [];
  for (const r of rects) {
    const h = r[3] - r[1];
    const line = lines.find((L) => {
      const lh = L[3] - L[1];
      const overlap = Math.min(L[3], r[3]) - Math.max(L[1], r[1]);
      return overlap > Math.min(h, lh) * 0.55 && r[0] <= L[2] + Math.max(h, lh) * 0.8 && r[2] >= L[0] - Math.max(h, lh) * 0.8;
    });
    if (line) { line[0] = Math.min(line[0], r[0]); line[1] = Math.min(line[1], r[1]); line[2] = Math.max(line[2], r[2]); line[3] = Math.max(line[3], r[3]); }
    else lines.push(r.slice());
  }
  // drop rects fully contained in others (duplicate client rects)
  return lines.filter((L, i) => !lines.some((M, j) => j !== i && M[0] <= L[0] && M[1] <= L[1] && M[2] >= L[2] && M[3] >= L[3] && (M[2] - M[0]) * (M[3] - M[1]) > (L[2] - L[0]) * (L[3] - L[1])));
}

function addMarkup(byPage, text = '') {
  if (S.tool === 'redact') { addRedactions(byPage); return; }
  const kind = S.markupKind; const st = S.style[kind];
  const created = [];
  commit(() => {
    for (const [pageId, rects] of byPage) {
      const p = pageById(pageId); const v = views.get(pageId);
      if (!p || !v?.vp) continue;
      const quads = rects.map(([x1, y1, x2, y2]) => [...toPdf(v, x1, y1), ...toPdf(v, x2, y1), ...toPdf(v, x1, y2), ...toPdf(v, x2, y2)].map((n) => Math.round(n * 100) / 100));
      const a = { id: newId(), type: kind, quads, color: hex2rgb(st.color), opacity: st.opacity, author: S.author, contents: '' };
      if (text && byPage.size === 1) a.selectedText = text.slice(0, 500);
      p.annots.push(a);
      created.push(a);
    }
  });
  selectedText = '';
}

// ------------------------------------------------------------------ redaction ("문서 지우개")
// Areas are kept as 'redact' annotations while editing (movable, undoable). On save the pages that
// carry them are rebuilt: the page becomes an image with the areas painted over, and the text that
// lies outside the areas is written back as invisible text so it stays searchable. Nothing of the
// original page content (text, images, vector art, form fields, links, tags) is kept.
function addRedactions(byPage) {
  const fill = hex2rgb(S.style.redact.fill || '#000000');
  let n = 0;
  commit(() => {
    for (const [pageId, rects] of byPage) {
      const p = pageById(pageId); const v = views.get(pageId);
      if (!p || !v?.vp) continue;
      for (const [x1, y1, x2, y2] of rects) {
        const [ax, ay] = toPdf(v, x1, y1); const [bx, by] = toPdf(v, x2, y2);
        p.annots.push({ id: newId(), type: 'redact', rect: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], fill });
        n++;
      }
    }
  });
  selectedText = '';
  if (n) toast(`지울 영역 ${n}곳을 표시했습니다. 저장하면 문서에서 완전히 지워집니다.`, 3200);
}
function redactSearchHits() {
  const hits = S.search.hits; if (!hits.length) return;
  const fill = hex2rgb(S.style.redact.fill || '#000000');
  let n = 0;
  commit(() => {
    for (const h of hits) {
      const p = pageById(h.pageId); if (!p) continue;
      for (const r of h.rects) {
        // character positions inside a run are estimated, so widen the area along the line
        const em = (r[3] - r[1]) / 1.08;
        const px = Math.max(1, em * 0.3), py = Math.max(0.6, em * 0.08);
        p.annots.push({ id: newId(), type: 'redact', rect: [r[0] - px, r[1] - py, r[2] + px, r[3] + py], fill });
        n++;
      }
    }
  });
  toast(`검색 결과 ${n}곳을 지울 영역으로 표시했습니다.`, 3000);
}
const hasRedactions = (pages = S.pages) => pages.some((p) => p.annots.some((a) => a.type === 'redact'));
function annotBoxPdf(a) {
  const box = (arr) => { let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity; for (let i = 0; i < arr.length; i += 2) { x1 = Math.min(x1, arr[i]); x2 = Math.max(x2, arr[i]); y1 = Math.min(y1, arr[i + 1]); y2 = Math.max(y2, arr[i + 1]); } return [x1, y1, x2, y2]; };
  if (a.quads) return box(a.quads.flat());
  if (a.paths) return box(a.paths.flat());
  if (a.points) return box(a.points);
  return a.rect;
}
const boxesHit = (a, b, mx = 0, my = 0) => a[0] < b[2] + mx && a[2] > b[0] - mx && a[1] < b[3] + my && a[3] > b[1] - my;
async function flattenRedactedPage(p) {
  const reds = p.annots.filter((a) => a.type === 'redact').map((a) => ({ r: a.rect, fill: a.fill || [0, 0, 0] }));
  const pg = await pdfPage(p);
  const view = pg.view.slice();
  const vp1 = pg.getViewport({ scale: 1, rotation: 0 });
  const scale = Math.min(220 / 72, Math.sqrt(24e6 / (vp1.width * vp1.height)));
  const vp = pg.getViewport({ scale, rotation: 0 });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
  const g = c.getContext('2d', PAGE_CTX);
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  // form fields and other annotation appearances are baked into the image (they are removed as objects)
  await pg.render({ canvas: c, canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
  for (const { r, fill } of reds) {
    const [x1, y1, x2, y2] = viewBBox(vp, r);
    g.fillStyle = css(fill);
    g.fillRect(Math.floor(x1) - 1, Math.floor(y1) - 1, Math.ceil(x2 - x1) + 2, Math.ceil(y2 - y1) + 2);
  }
  const jpg = new Uint8Array(await (await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92))).arrayBuffer());
  // text outside the areas -> invisible text
  const words = [];
  const tc = await pg.getTextContent();
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    it._fam = tc.styles?.[it.fontName]?.fontFamily;
    const [a, b, cc, d, e, f] = it.transform;
    if (Math.abs(b) > 1e-3 || Math.abs(cc) > 1e-3 || a <= 0 || d <= 0) continue;   // only upright text is kept
    const h = d; const H = h / 0.82;
    const fr = charFracs(it);
    const width = it.width || it.str.length * h * 0.6;
    const y1 = f - 0.25 * h, y2 = f + 0.95 * h;
    let run = '', rx = null;
    const flush = (xEnd) => { if (run.trim()) words.push({ t: run, r: [rx, f - 0.2 * H, xEnd, f + 0.8 * H], rot: 0 }); run = ''; rx = null; };
    const str = it.str;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 0xdc00 && code <= 0xdfff) continue;
      const ch = String.fromCodePoint(str.codePointAt(i));
      let j = i + ch.length;
      const x0 = e + width * fr[i], x2 = e + width * fr[Math.min(j, fr.length - 1)];
      // generous margin: better to lose a neighbouring letter from the search text than to leak one
      const hit = reds.some(({ r }) => boxesHit([x0, y1, x2, y2], r, 0.2 * h, 0.05 * h));
      if (hit) flush(x0); else { if (rx == null) rx = x0; run += ch; }
      if (i === str.length - 1 || j >= str.length) flush(x2);
    }
    flush(e + width);
  }
  if (p.ocr) {
    for (const ln of p.ocr.lines) for (const w of ln.words) {
      if (!reds.some(({ r }) => boxesHit(w.r, r, 1, 1))) words.push({ t: w.t, r: w.r, rot: p.ocr.rot || 0 });
    }
  }
  const annots = p.annots.filter((a) => a.type !== 'redact' && !reds.some(({ r }) => boxesHit(annotBoxPdf(a), r)));
  return { flatten: { jpg, view }, words, annots, removedAnnots: p.annots.filter((a) => a.type !== 'redact').length - annots.length };
}
function confirmRedaction(count, pageCount) {
  return new Promise((resolve) => {
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="sheet glass prompt" style="width:420px">
      <h2>표시한 영역을 완전히 지울까요?</h2>
      <p>${pageCount}개 페이지의 ${count}곳이 문서에서 <b>복구할 수 없게</b> 지워집니다. 가려지는 것이 아니라 그 안의 글자·그림·양식 데이터가 파일에서 없어집니다.</p>
      <p class="sub">지운 페이지는 이미지로 다시 만들어지고, 남은 글자는 검색·복사가 되도록 보이지 않는 텍스트로 함께 저장됩니다. 그 페이지의 링크·입력란은 그림으로 고정되고, 지운 영역에 걸친 주석은 함께 삭제됩니다.</p>
      <div class="row" style="justify-content:flex-end"><button class="btn" data-x="cancel">취소</button><button class="btn danger" data-x="ok">지우고 저장</button></div>
    </div>`;
    $('#popover-root').appendChild(scrim);
    const done = (v) => { scrim.remove(); window.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    window.addEventListener('keydown', key, true);
    scrim.addEventListener('click', (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (x === 'ok') done(true); else if (x === 'cancel' || e.target === scrim) done(false);
    });
    setTimeout(() => $('[data-x="cancel"]', scrim).focus(), 30);
  });
}

// selection & inspector ---------------------------------------------------
function selectAnnot(pageId, annId) {
  S.sel = { pageId, annId };
  refreshAllOverlays();
  updateInspector();
}
function deleteSelected() {
  if (!S.sel) return;
  const p = pageById(S.sel.pageId);
  const id = S.sel.annId;
  S.sel = null;
  commit(() => { p.annots = p.annots.filter((a) => a.id !== id); });
  updateInspector();
}

function swatchesHtml(colors, current, group) {
  return colors.map((c) => `<button class="swatch ${current?.toLowerCase() === c ? 'on' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('')
    + `<label class="swatch custom ${colors.includes(current?.toLowerCase()) ? '' : 'on'}" title="다른 색상"><input type="color" value="${current || '#000000'}" data-color-input></label>`
    + `<button class="tbtn sm pal-edit" data-act="palette:${group}" title="기본 색상 편집"><svg><use href="#i-palette"/></svg></button>`;
}
// popover to edit a tool group's default colours
function showPaletteEditor(anchor, group) {
  const m = showMenu(anchor, [{ html: '<div class="pal-box"></div>' }]);
  if (!m) return;
  m.classList.add('palette-editor');
  const box = $('.pal-box', m);
  const changed = () => { savePalettes(); updateInspector(); };
  const render = () => {
    const list = S.palettes[group];
    box.innerHTML = `<div class="pal-title">${PALETTE_NAMES[group]} 기본 색상</div>
      <div class="pal-grid">${list.map((c, i) => `<div class="pal-item"><label class="pal-sw" style="background:${c}" title="눌러서 색 바꾸기"><input type="color" value="${c}" data-i="${i}"></label>${list.length > 1 ? `<button class="pal-del" data-del="${i}" title="삭제">×</button>` : ''}</div>`).join('')}
      ${list.length < PALETTE_MAX ? '<button class="pal-add" title="색 추가">+</button>' : ''}</div>
      <p class="pal-hint">색을 눌러 바꾸고, ×로 지웁니다.</p>
      <div class="pal-foot"><button class="pal-reset">기본값으로 되돌리기</button></div>`;
  };
  render();
  box.addEventListener('input', (e) => {
    const i = e.target.dataset.i; if (i == null) return;
    S.palettes[group][+i] = e.target.value.toLowerCase();
    e.target.parentElement.style.background = e.target.value;
    changed();
  });
  box.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { S.palettes[group].splice(+del.dataset.del, 1); changed(); render(); return; }
    if (e.target.closest('.pal-add')) {
      S.palettes[group].push('#888888'); changed(); render();
      const inputs = box.querySelectorAll('input[type=color]'); inputs[inputs.length - 1]?.click();
      return;
    }
    if (e.target.closest('.pal-reset')) { S.palettes[group] = [...PALETTE_DEFAULTS[group]]; changed(); render(); }
  });
}
function updateInspector() {
  const box = $('#inspector');
  let target = null, kind, st;
  if (S.sel) {
    const p = pageById(S.sel.pageId); target = annById(p, S.sel.annId);
    if (!target) { S.sel = null; }
  }
  if (target) {
    kind = target.type === 'line' ? (target.arrow ? 'arrow' : 'line') : target.type;
    st = { color: rgb2hex(target.color || [0, 0, 0]), width: target.width, fontSize: target.fontSize, fill: target.fill ? rgb2hex(target.fill) : null, opacity: target.opacity ?? 1 };
  } else if (S.tool !== 'select') {
    kind = S.tool; st = S.style[kind];
  } else { box.classList.add('hidden'); return; }
  if (kind === 'redact') {
    const fill = target ? rgb2hex(target.fill || [0, 0, 0]) : (S.style.redact.fill || '#000000');
    const n = S.search.hits.length;
    let html = `<span class="insp-label">칠할 색</span>`
      + [['#000000', '검정'], ['#ffffff', '흰색']].map(([c, l]) => `<button class="chip ${fill === c ? 'on' : ''}" data-act="redfill:${c}"><span class="dot" style="background:${c}"></span>${l}</button>`).join('');
    if (!target && n) html += `<span class="sep"></span><button class="chip" data-act="redact-hits" title="찾은 글자를 모두 지울 영역으로 표시"><svg><use href="#i-search"/></svg>검색 결과 ${n}곳 표시</button>`;
    html += `<span class="sep"></span><span class="insp-note">${target ? '저장하면 이 영역이 문서에서 완전히 지워집니다' : '글자를 드래그하거나 빈 곳에 사각형을 그려 표시 · 저장할 때 지워집니다'}</span>`;
    if (target) html += `<span class="sep"></span><button class="chip danger" data-act="delete" title="표시 취소 (Delete)"><svg><use href="#i-trash"/></svg></button>`;
    box.innerHTML = html;
    box.classList.remove('hidden');
    box.dataset.target = target ? 'annot' : 'tool';
    return;
  }
  const isMarkup = ['highlight', 'underline', 'strikeout'].includes(kind);
  const group = paletteGroup(kind);
  let html = swatchesHtml(S.palettes[group], st.color, group);
  if (['ink', 'square', 'circle', 'line', 'arrow'].includes(kind) || (target && target.type === 'ink')) {
    html += `<span class="sep"></span><span class="insp-label">두께</span><input class="insp-range" type="range" min="0.5" max="16" step="0.5" value="${st.width}" data-prop="width"><span class="insp-val">${st.width}pt</span>`;
  }
  if (['square', 'circle'].includes(kind)) {
    html += `<span class="sep"></span><button class="chip ${st.fill ? 'on' : ''}" data-act="fill"><svg><use href="#i-fill"/></svg>채우기</button>`;
  }
  if (kind === 'freetext') {
    html += `<span class="sep"></span><span class="insp-label">크기</span><input class="insp-range" type="range" min="6" max="72" step="1" value="${st.fontSize}" data-prop="fontSize"><span class="insp-val">${st.fontSize}pt</span>`;
  }
  if (!isMarkup && kind !== 'note') {
    html += `<span class="sep"></span><span class="insp-label">불투명도</span><input class="insp-range" style="width:70px" type="range" min="0.1" max="1" step="0.05" value="${st.opacity ?? 1}" data-prop="opacity">`;
  }
  if (target) {
    if (target.type === 'note' || isMarkup) html += `<span class="sep"></span><button class="chip" data-act="comment"><svg><use href="#i-note"/></svg>${isMarkup ? '메모' : '열기'}</button>`;
    if (target.type === 'freetext') html += `<span class="sep"></span><button class="chip" data-act="edit"><svg><use href="#i-text"/></svg>편집</button>`;
    if (isMarkup) {
      html += `<span class="sep"></span>` + ['highlight', 'underline', 'strikeout'].map((k) =>
        `<button class="tbtn sm ${k === target.type ? 'active' : ''}" data-act="markup:${k}" title="${{ highlight: '형광펜', underline: '밑줄', strikeout: '취소선' }[k]}"><svg><use href="#${TOOL_ICON[k]}"/></svg></button>`).join('');
    }
    html += `<span class="sep"></span><button class="chip danger" data-act="delete" title="삭제 (Delete)"><svg><use href="#i-trash"/></svg></button>`;
  }
  box.innerHTML = html;
  box.classList.remove('hidden');
  box.dataset.target = target ? 'annot' : 'tool';
}

let inspectorBefore = null;
$('#inspector').addEventListener('pointerdown', (e) => {
  if (e.target.matches('input[type=range]') && S.sel) inspectorBefore = snapshot();
});
function applyStyle(prop, value, { final = true } = {}) {
  if (S.sel) {
    const p = pageById(S.sel.pageId); const a = annById(p, S.sel.annId); if (!a) return;
    if (!inspectorBefore) inspectorBefore = snapshot();
    if (prop === 'color') a.color = hex2rgb(value);
    else if (prop === 'fill') a.fill = value ? hex2rgb(value) : null;
    else a[prop] = value;
    a.dirty = true;
    drawOverlay(p);
    if (final) { pushHistory(inspectorBefore); inspectorBefore = null; setDirty(true); refreshThumbs(); }
    // remember as the default for this kind of annotation
    const k = a.type === 'line' ? (a.arrow ? 'arrow' : 'line') : a.type;
    if (S.style[k] && prop !== 'fill') { S.style[k][prop] = value; saveStyle(); }
  } else {
    S.style[S.tool][prop] = value; saveStyle();
    if (prop === 'color' && TOOL_CLASS[S.tool] === 'tool-markup') document.documentElement.style.setProperty('--hl-color', value);
  }
}
$('#inspector').addEventListener('click', (e) => {
  const sw = e.target.closest('[data-color]');
  if (sw) { applyStyle('color', sw.dataset.color); updateInspector(); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const p = S.sel && pageById(S.sel.pageId); const a = p && annById(p, S.sel.annId);
  if (act.startsWith('palette:')) { showPaletteEditor(e.target.closest('[data-act]'), act.split(':')[1]); return; }
  if (act === 'delete') deleteSelected();
  else if (act.startsWith('redfill:')) {
    const c = act.split(':')[1];
    S.style.redact.fill = c; saveStyle();
    if (a && a.type === 'redact') { commit(() => { a.fill = hex2rgb(c); }); }
    updateInspector();
  } else if (act === 'redact-hits') redactSearchHits();
  else if (act === 'fill') {
    const cur = a ? a.fill : S.style[S.tool].fill;
    const col = a ? rgb2hex(a.color) : S.style[S.tool].color;
    applyStyle('fill', cur ? null : col); updateInspector();
  } else if (act === 'edit' && a) editFreeText(p, a);
  else if (act === 'comment' && a) openNotePopover(p, a);
  else if (act.startsWith('markup:') && a) {
    const k = act.split(':')[1];
    commit(() => { a.type = k; a.dirty = true; });
    updateInspector();
  }
});
$('#inspector').addEventListener('input', (e) => {
  if (e.target.matches('[data-color-input]')) { applyStyle('color', e.target.value, { final: false }); return; }
  const prop = e.target.dataset.prop; if (!prop) return;
  const val = parseFloat(e.target.value);
  const lab = e.target.nextElementSibling;
  if (lab?.classList.contains('insp-val')) lab.textContent = `${val}pt`;
  applyStyle(prop, val, { final: false });
});
$('#inspector').addEventListener('change', (e) => {
  if (e.target.matches('[data-color-input]')) { applyStyle('color', e.target.value); updateInspector(); return; }
  const prop = e.target.dataset.prop; if (!prop) return;
  applyStyle(prop, parseFloat(e.target.value));
});

// ------------------------------------------------------------------ text boxes
function measureLines(text, size) {
  const c = measureLines.c || (measureLines.c = document.createElement('canvas').getContext('2d'));
  c.font = `${size}px ${FONT}`;
  const lines = text.split('\n');
  return { w: Math.max(...lines.map((l) => c.measureText(l).width), size * 0.6), n: lines.length };
}
function rectFromFrame(tl, rot, w, h) {
  const r = (rot * Math.PI) / 180;
  const right = [Math.cos(r), Math.sin(r)], up = [-Math.sin(r), Math.cos(r)];
  const pts = [tl, [tl[0] + right[0] * w, tl[1] + right[1] * w], [tl[0] - up[0] * h, tl[1] - up[1] * h], [tl[0] + right[0] * w - up[0] * h, tl[1] + right[1] * w - up[1] * h]];
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function fitFreeText(a) {
  const m = measureLines(a.text || ' ', a.fontSize);
  const w = Math.ceil(m.w + TEXT_PAD * 2 + 2);
  const h = Math.ceil(m.n * a.fontSize * LINE_GAP + TEXT_PAD * 2 - a.fontSize * (LINE_GAP - 1) + a.fontSize * 0.12);
  const f = textFrame(a.rect, a.rot || 0);
  a.rect = rectFromFrame(f.tl, a.rot || 0, w, h);
}
function createFreeText(p, v, vx, vy) {
  const st = S.style.freetext;
  const [x, y] = toPdf(v, vx, vy - st.fontSize * S.scale * 0.6);
  const rot = p.rotation % 360;
  const a = { id: newId(), type: 'freetext', text: '', fontSize: st.fontSize, color: hex2rgb(st.color), opacity: st.opacity, rot, author: S.author, rect: [x, y, x, y] };
  a.rect = rectFromFrame([x, y], rot, 40, st.fontSize * 1.3 + TEXT_PAD * 2);
  pushHistory();
  p.annots.push(a);
  a._new = true;
  setTool('select');
  selectAnnot(p.id, a.id);
  editFreeText(p, a, true);
}
function editFreeText(p, a, isNew = false) {
  commitEditor();
  const v = views.get(p.id); if (!v) return;
  S.editing = a.id;
  const fr = frameInView(v.vp, a.rect, a.rot || 0, S.scale);
  const ta = document.createElement('textarea');
  ta.className = 'ft-editor';
  ta.value = a.text || '';
  ta.spellcheck = false;
  const size = a.fontSize * S.scale;
  Object.assign(ta.style, {
    left: `${fr.x}px`, top: `${fr.y}px`,
    fontSize: `${size}px`, color: css(a.color),
    padding: `${TEXT_PAD * S.scale}px`,
    transform: `rotate(${fr.ang}deg)`,
    lineHeight: String(LINE_GAP),
  });
  const autosize = () => {
    const m = measureLines(ta.value || ' ', size);
    ta.style.width = `${Math.max(m.w + TEXT_PAD * S.scale * 2 + size, 60)}px`;
    ta.style.height = `${m.n * size * LINE_GAP + TEXT_PAD * S.scale * 2 + 2}px`;
  };
  autosize();
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); commitEditor(); }
    e.stopPropagation();
  });
  ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) commitEditor(); }, 0));
  ta._commit = () => {
    const text = ta.value.replace(/\s+$/, '');
    ta.remove();
    S.editing = null;
    const pg = pageById(p.id);
    const ann = annById(pg, a.id);
    if (!ann) return;
    if (!text) {
      pg.annots = pg.annots.filter((x) => x.id !== a.id);
      if (!ann._new) { pushHistory(); }
      S.sel = null;
      if (ann._new && S.history.length) S.history.pop(); // nothing created
      drawOverlay(pg); updateInspector(); refreshThumbs();
      if (!ann._new) setDirty(true);
      return;
    }
    if (!ann._new && text !== ann.text) pushHistory();
    const changed = ann._new || text !== ann.text;
    ann.text = text; ann.contents = text;
    delete ann._new;
    fitFreeText(ann);
    if (changed) { ann.dirty = true; setDirty(true); }
    drawOverlay(pg); refreshThumbs(); updateInspector();
  };
  v.el.appendChild(ta);
  S.editorEl = ta;
  drawOverlay(p);
  requestAnimationFrame(() => { ta.focus(); if (!isNew) ta.select(); });
}
function commitEditor() {
  const ta = S.editorEl; S.editorEl = null;
  if (ta && ta.isConnected) ta._commit();
}

// ------------------------------------------------------------------ notes
function createNote(p, v, vx, vy) {
  const [x, y] = toPdf(v, vx - 4, vy - 4);
  const st = S.style.note;
  const a = { id: newId(), type: 'note', rect: [x, y - 22, x + 22, y], contents: '', color: hex2rgb(st.color), opacity: 1, author: S.author, _new: true };
  // keep the icon's view position under the cursor on rotated pages
  const [bx1, by1] = [vx - 4, vy - 4];
  const q1 = toPdf(v, bx1, by1), q2 = toPdf(v, bx1 + 22 * S.scale, by1 + 22 * S.scale);
  a.rect = [Math.min(q1[0], q2[0]), Math.min(q1[1], q2[1]), Math.max(q1[0], q2[0]), Math.max(q1[1], q2[1])];
  pushHistory();
  p.annots.push(a);
  setDirty(true);
  setTool('select');
  selectAnnot(p.id, a.id);
  openNotePopover(p, a);
}
function openNotePopover(p, a) {
  closePopovers();
  const v = views.get(p.id); if (!v) return;
  const b = annotBBoxView(a, v.vp);
  const r = v.el.getBoundingClientRect();
  const pop = document.createElement('div');
  pop.className = 'note-pop glass';
  const isMarkup = ['highlight', 'underline', 'strikeout'].includes(a.type);
  const date = new Date().toLocaleDateString('ko-KR');
  pop.innerHTML = `<div class="meta"><span>${esc(a.author || S.author || '')}</span><span>${isMarkup ? '주석 메모' : date}</span></div>
    <textarea placeholder="메모를 입력하세요">${esc(a.contents || '')}</textarea>
    <div class="row"><button class="chip danger" data-x="del"><svg><use href="#i-trash"/></svg>삭제</button><button class="btn primary" data-x="ok">완료</button></div>`;
  const left = clamp(r.left + b[2] + 10, 10, window.innerWidth - 270);
  const top = clamp(r.top + b[1], 70, window.innerHeight - 220);
  Object.assign(pop.style, { left: `${left}px`, top: `${top}px` });
  $('#popover-root').appendChild(pop);
  const ta = $('textarea', pop);
  setTimeout(() => ta.focus(), 30);
  const original = a.contents || '';
  const close = () => {
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    const pg = pageById(p.id); const ann = annById(pg, a.id);
    if (!ann) return;
    const val = ta.value;
    if (val !== original) {
      if (!ann._new) pushHistory();
      ann.contents = val; ann.dirty = true; setDirty(true);
    }
    delete ann._new;
  };
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  pop.addEventListener('click', (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x === 'ok') close();
    if (x === 'del') {
      pop.remove(); document.removeEventListener('pointerdown', outside, true);
      if (a.type === 'note') { const pg = pageById(p.id); const ann = annById(pg, a.id); if (ann?._new) { pg.annots = pg.annots.filter((q) => q.id !== a.id); S.sel = null; drawOverlay(pg); updateInspector(); return; } S.sel = { pageId: p.id, annId: a.id }; deleteSelected(); }
      else { const pg = pageById(p.id); const ann = annById(pg, a.id); if (ann && ann.contents) { commit(() => { ann.contents = ''; ann.dirty = true; }); } }
    }
  });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); e.stopPropagation(); });
}
function closePopovers() { $$('#popover-root > .note-pop').forEach((x) => x.remove()); $$('#popover-root > .menu').forEach((x) => (x._close ? x._close() : x.remove())); $$('#popover-root > .menu-hint').forEach((x) => x.remove()); }

// ------------------------------------------------------------------ signatures & images
function loadSignatures() { try { return JSON.parse(localStorage.getItem('pdfstudio.signatures') || '[]'); } catch { return []; } }
function saveSignatures(list) { try { localStorage.setItem('pdfstudio.signatures', JSON.stringify(list)); } catch {} }
function sigPreview(sig) {
  const d = sig.strokes.map((s) => smoothSvgPath(s)).join('');
  return `<svg class="sigprev" viewBox="${-4} ${-4} ${sig.w + 8} ${sig.h + 8}" preserveAspectRatio="xMidYMid meet"><path d="${d}" stroke="currentColor" fill="none"/></svg>`;
}
function openSignatureMenu() {
  if (!S.pages.length) return;
  if (S.readOnly) { toast('보기 전용 문서입니다.'); return; }
  const sigs = loadSignatures();
  const btn = $('[data-tool="signature"]');
  const items = [];
  if (sigs.length) {
    items.push({ html: `<div class="menu-title">서명을 선택하면 현재 페이지에 놓입니다</div>` });
    items.push({ html: `<div class="sig-list">${sigs.map((s, i) => `<div class="sig-item"><button class="pick" data-sig="${i}">${sigPreview(s)}</button><button class="del" data-sigdel="${i}" title="서명 삭제"><svg><use href="#i-trash"/></svg></button></div>`).join('')}</div>` });
    items.push('-');
  }
  items.push({ label: '새 서명 만들기', icon: 'i-plus', run: openSignaturePad });
  const menu = showMenu(btn, items);
  if (!menu) return;
  menu.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-sig]');
    const del = e.target.closest('[data-sigdel]');
    if (del) {
      e.stopPropagation();
      const list = loadSignatures(); list.splice(+del.dataset.sigdel, 1); saveSignatures(list);
      menu.remove(); openSignatureMenu();
    } else if (pick) { menu.remove(); placeSignature(loadSignatures()[+pick.dataset.sig]); }
  });
}
function openSignaturePad() {
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.innerHTML = `<div class="sheet glass">
    <h2>새 서명</h2>
    <div class="sig-wrap"><canvas class="sig-pad"></canvas><div class="sig-hint">트랙패드나 마우스로 서명하세요</div></div>
    <div class="row"><button class="btn" data-x="clear">지우기</button><span style="flex:1"></span><button class="btn" data-x="cancel">취소</button><button class="btn primary" data-x="ok">완료</button></div>
  </div>`;
  $('#popover-root').appendChild(scrim);
  const c = $('canvas', scrim);
  const ratio = window.devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  c.width = W * ratio; c.height = H * ratio;
  const g = c.getContext('2d'); g.scale(ratio, ratio);
  g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = 2.4; g.strokeStyle = '#111';
  const strokes = []; let cur = null;
  const redraw = () => {
    g.clearRect(0, 0, W, H);
    for (const s of strokes.concat(cur ? [cur] : [])) { g.beginPath(); g.stroke(new Path2D(smoothSvgPath(s))); }
    $('.sig-hint', scrim).style.display = strokes.length || cur ? 'none' : '';
  };
  c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); cur = [e.offsetX, e.offsetY]; redraw(); });
  c.addEventListener('pointermove', (e) => { if (!cur) return; const n = cur.length; if (Math.hypot(e.offsetX - cur[n - 2], e.offsetY - cur[n - 1]) < 1) return; cur.push(e.offsetX, e.offsetY); redraw(); });
  c.addEventListener('pointerup', () => { if (cur) { if (cur.length < 4) cur.push(cur[0] + 0.5, cur[1]); strokes.push(simplify(cur, 0.4)); cur = null; redraw(); } });
  scrim.addEventListener('click', (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x === 'clear') { strokes.length = 0; redraw(); }
    if (x === 'cancel') scrim.remove();
    if (x === 'ok') {
      if (!strokes.length) { scrim.remove(); return; }
      const all = strokes.flat();
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (let i = 0; i < all.length; i += 2) { x1 = Math.min(x1, all[i]); x2 = Math.max(x2, all[i]); y1 = Math.min(y1, all[i + 1]); y2 = Math.max(y2, all[i + 1]); }
      const sig = { w: x2 - x1, h: Math.max(1, y2 - y1), strokes: strokes.map((s) => s.map((v, i) => Math.round((i % 2 ? v - y1 : v - x1) * 10) / 10)) };
      const list = loadSignatures(); list.unshift(sig); saveSignatures(list.slice(0, 8));
      scrim.remove();
      placeSignature(sig);
    }
  });
}
function centerOfCurrentPage() {
  const p = S.pages[S.current]; const v = p && views.get(p.id);
  if (!v?.vp) return null;
  const viewer = $('#viewer');
  const r = v.el.getBoundingClientRect(), vr = viewer.getBoundingClientRect();
  const cy = clamp((vr.top + vr.bottom) / 2 - r.top, 40, v.vp.height - 40);
  return { p, v, vx: v.vp.width / 2, vy: cy };
}
function placeSignature(sig) {
  const at = centerOfCurrentPage(); if (!at) return;
  const { p, v } = at;
  const targetW = Math.min(170, v.vp.width / S.scale * 0.4) * S.scale;
  const k = targetW / Math.max(sig.w, 1);
  const ox = at.vx - (sig.w * k) / 2, oy = at.vy - (sig.h * k) / 2;
  const paths = sig.strokes.map((s) => {
    const out = [];
    for (let i = 0; i < s.length; i += 2) out.push(...toPdf(v, ox + s[i] * k, oy + s[i + 1] * k).map((n) => Math.round(n * 100) / 100));
    return out;
  });
  const a = { id: newId(), type: 'ink', paths, width: Math.max(1, Math.round(1.6 * (targetW / S.scale) / 120 * 10) / 10), color: [0.05, 0.05, 0.1], opacity: 1, author: S.author, signature: true };
  commit(() => p.annots.push(a));
  setTool('select');
  selectAnnot(p.id, a.id);
  toast('서명을 끌어서 원하는 위치로 옮기세요. 모서리를 끌면 크기가 바뀝니다.', 3200);
}
async function placeImage() {
  if (!S.pages.length) return;
  if (S.readOnly) { toast('보기 전용 문서입니다.'); return; }
  const f = await api.pickImage?.(); if (!f) return;
  const data = new Uint8Array(f.data);
  const url = URL.createObjectURL(new Blob([data], { type: f.type === 'png' ? 'image/png' : 'image/jpeg' }));
  const img = new Image(); img.src = url; await img.decode();
  const key = `img${Date.now().toString(36)}`;
  S.images.set(key, { data, type: f.type, url });
  const at = centerOfCurrentPage(); if (!at) return;
  const { p, v } = at;
  const maxW = Math.min(220, v.vp.width / S.scale * 0.6);
  let w = img.naturalWidth * 0.75, h = img.naturalHeight * 0.75;
  if (w > maxW) { h *= maxW / w; w = maxW; }
  const rot = p.rotation % 360;
  const [cx, cy] = toPdf(v, at.vx, at.vy);
  const r = (rot * Math.PI) / 180, right = [Math.cos(r), Math.sin(r)], up = [-Math.sin(r), Math.cos(r)];
  const tl = [cx - right[0] * w / 2 + up[0] * h / 2, cy - right[1] * w / 2 + up[1] * h / 2];
  const a = { id: newId(), type: 'stamp', imageKey: key, rot, rect: rectFromFrame(tl, rot, w, h), opacity: 1, author: S.author };
  commit(() => p.annots.push(a));
  setTool('select');
  selectAnnot(p.id, a.id);
}

// ------------------------------------------------------------------ OCR (문자 인식)
const OCR_FONT = 'sans-serif';
function measureWidth(text, px) {
  const c = measureWidth.c || (measureWidth.c = document.createElement('canvas').getContext('2d'));
  c.font = `${px}px ${OCR_FONT}`;
  return c.measureText(text).width || px * 0.5;
}
// invisible, selectable spans for OCR words (same mechanism as pdf.js text layers)
function appendOcrSpans(div, p, vp) {
  const rot = p.ocr.rot || 0;
  const frag = document.createDocumentFragment();
  for (const ln of p.ocr.lines) {
    ln.words.forEach((w, i) => {
      const fr = frameInView(vp, w.r, rot, vp.scale);
      const px = Math.max(1, fr.h * 0.92);
      const sp = document.createElement('span');
      sp.textContent = w.t;
      sp.className = 'ocr';
      sp.style.cssText = `left:${fr.x}px;top:${fr.y}px;font-size:${px}px;font-family:${OCR_FONT};transform:rotate(${fr.ang}deg) scaleX(${fr.w / measureWidth(w.t, px)})`;
      frag.appendChild(sp);
      const next = ln.words[i + 1];
      if (next) {
        const nf = frameInView(vp, next.r, rot, vp.scale);
        const gap = Math.max(1, Math.hypot(nf.x - fr.x, nf.y - fr.y) - fr.w);
        const r = (fr.ang * Math.PI) / 180;
        const s2 = document.createElement('span');
        s2.textContent = ' ';
        s2.className = 'ocr';
        s2.style.cssText = `left:${fr.x + Math.cos(r) * fr.w}px;top:${fr.y + Math.sin(r) * fr.w}px;font-size:${px}px;font-family:${OCR_FONT};transform:rotate(${fr.ang}deg) scaleX(${gap / measureWidth(' ', px)})`;
        frag.appendChild(s2);
      }
    });
    // what a copy puts between this line and the next: tab between table cells, space inside a cell
    const last = ln.words[ln.words.length - 1];
    if (ln.sep && ln.sep !== '\n' && last) {
      const fr = frameInView(vp, last.r, rot, vp.scale);
      const s3 = document.createElement('span');
      s3.textContent = ln.sep; s3.className = 'ocr ocr-gap';
      s3.style.cssText = `left:${fr.x + fr.w}px;top:${fr.y}px;font-size:${Math.max(1, fr.h * 0.92)}px`;
      frag.appendChild(s3);
    } else frag.appendChild(document.createElement('br'));
  }
  div.appendChild(frag);
}
// pseudo pdf.js text item for search
function ocrItem(w, rot) {
  const f = textFrame(w.r, rot);
  const fs = f.h / 1.08;
  const blx = f.tl[0] - f.up[0] * f.h, bly = f.tl[1] - f.up[1] * f.h;
  const ox = blx + f.up[0] * 0.22 * fs, oy = bly + f.up[1] * 0.22 * fs;
  return { str: w.t, width: f.w, transform: [f.right[0] * fs, f.right[1] * fs, f.up[0] * fs, f.up[1] * fs, ox, oy] };
}
async function pageHasText(p) {
  if (p.ocr) return true;
  try {
    const tc = await (await pdfPage(p)).getTextContent();
    return tc.items.reduce((n, it) => n + (it.str ? it.str.trim().length : 0), 0) > 12;
  } catch { return false; }
}
let ocrJob = null;
async function runOcr(scope = 'all') {
  if (!S.pages.length || ocrJob) return;
  if (S.readOnly) { toast('보기 전용 문서에는 문자 인식 결과를 넣을 수 없습니다.'); return; }
  const candidates = scope === 'current' ? [S.pages[S.current]] : scope === 'selected' ? S.pages.filter((p) => S.pageSel.has(p.id)) : S.pages;
  const todo = [];
  for (const p of candidates) if (!(await pageHasText(p))) todo.push(p);
  if (!todo.length) { toast(scope === 'current' ? '이 페이지에는 이미 선택 가능한 글자가 있습니다.' : '문자 인식이 필요한 페이지가 없습니다. 모든 페이지에 이미 글자가 있습니다.', 3200); return; }
  const job = ocrJob = { cancelled: false };
  const hud = $('#ocr-hud');
  const label = $('#ocr-label'), bar = $('#ocr-bar');
  hud.classList.remove('hidden');
  const before = snapshot();
  let done = 0, found = 0;
  const setProg = (pageFrac) => {
    label.textContent = `문자 인식 중 ${Math.min(done + 1, todo.length)} / ${todo.length} 페이지`;
    bar.style.width = `${((done + (pageFrac || 0)) / todo.length) * 100}%`;
  };
  label.textContent = '문자 인식 엔진을 준비하는 중…'; bar.style.width = '2%';
  // draws a page for recognition; the next one is drawn while the engine reads the current one
  const draw = async (p) => {
    const pg = await pdfPage(p);
    const base = makeVp(pg, p, 1);
    // ~220 dpi for A4; landscape sheets often hold two pages side by side, so they get more pixels
    const k = Math.sqrt((base.width > base.height * 1.2 ? 8e6 : 4.8e6) / (base.width * base.height));
    const vp = makeVp(pg, p, k);
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const g = c.getContext('2d', PAGE_CTX); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvas: c, canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;
    return { pg, vp, c };
  };
  try {
    warmUp();
    let next = draw(todo[0]), tables = 0;
    for (let i = 0; i < todo.length; i++) {
      const p = todo[i];
      if (job.cancelled) break;
      setProg(0);
      const { pg, vp, c } = await next;
      if (job.cancelled) break;
      const reading = recognizeCanvas(c, (f) => setProg(f));
      if (todo[i + 1]) { next = draw(todo[i + 1]); next.catch(() => {}); }
      const { lines, tables: nt } = await reading;
      c.width = c.height = 0;
      if (job.cancelled) break;
      job.tables = tables += nt;
      const toRect = (b) => {
        const a1 = vp.convertToPdfPoint(b[0], b[1]), a2 = vp.convertToPdfPoint(b[2], b[3]);
        return [Math.min(a1[0], a2[0]), Math.min(a1[1], a2[1]), Math.max(a1[0], a2[0]), Math.max(a1[1], a2[1])].map((n) => Math.round(n * 100) / 100);
      };
      const model = pageById(p.id);
      if (model && lines.length) {
        model.ocr = { rot: model.rotation % 360, lines: lines.map((ln) => ({ sep: ln.sep, ...(ln.cell ? { cell: ln.cell } : {}), words: ln.words.map((w) => ({ t: w.t, r: toRect(w.box) })) })) };
        found += lines.reduce((n, ln) => n + ln.words.length, 0);
        const v = views.get(p.id);
        if (v?.canvas) { v.textKey = null; renderTextLayer(v, model, pg, v.vp); }
      }
      done++;
    }
  } catch (e) {
    console.error(e);
    if (!job.cancelled) toast(`문자 인식에 실패했습니다: ${e.message || e}`, 4000);
  } finally {
    ocrJob = null;
    hud.classList.add('hidden');
  }
  if (done) {
    pushHistory(before); setDirty(true);
    S.search.token++; // results may change
    toast(job.cancelled ? `${done}개 페이지까지 인식하고 멈췄습니다.` : `${done}개 페이지에서 단어 ${found}개${job.tables ? `, 표 ${job.tables}개` : ''}를 인식했습니다. 이제 글자를 선택·검색·형광펜 할 수 있고, 저장하면 다른 뷰어에서도 검색됩니다.`, 4500);
  }
}
$('#ocr-cancel').addEventListener('click', () => { if (ocrJob) { ocrJob.cancelled = true; terminateWorker(); } });

// suggest OCR for scanned documents
async function suggestOcr() {
  const sample = S.pages.slice(0, 3);
  if (!sample.length || S.readOnly) return;
  for (const p of sample) if (await pageHasText(p)) return;
  toastAction('스캔한 문서로 보입니다. 글자를 인식하면 선택·검색·형광펜을 쓸 수 있습니다.', '문자 인식', () => runOcr('all'));
}
function toastAction(msg, label, fn) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span><button class="btn primary sm">${esc(label)}</button>`;
  t.classList.add('show', 'actionable');
  $('button', t).onclick = () => { t.classList.remove('show', 'actionable'); fn(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show', 'actionable'), 9000);
}

// ------------------------------------------------------------------ search
function normText(s) { return s.normalize('NFKC').toLowerCase(); }
async function pageText(p) {
  const k = `${pageKey(p)}|${p.ocr ? p.ocr.lines.length : 0}`;
  if (textCache.has(k)) return textCache.get(k);
  const pg = await pdfPage(p);
  const tc = await pg.getTextContent();
  let norm = ''; const map = [];
  for (const it of tc.items) if (it.fontName) it._fam = tc.styles?.[it.fontName]?.fontFamily;
  const items = tc.items.slice();
  if (p.ocr) for (const ln of p.ocr.lines) for (const w of ln.words) items.push(ocrItem(w, p.ocr.rot));
  for (const it of items) {
    if (!('str' in it)) continue;
    const str = it.str;
    for (let i = 0; i < str.length; i++) {
      const ch = normText(str[i]);
      if (/\s/.test(ch)) continue;
      for (const c of ch) { norm += c; map.push({ it, i }); }
    }
  }
  const out = { norm, map };
  textCache.set(k, out);
  return out;
}
// Where each character of a text run starts, as a fraction of the run's width. pdf.js only gives the
// width of the whole run, so the split follows the advance widths of a matching system font
// (Hangul and Han are full-width, digits and Latin narrower, spaces narrower still).
const measureCtx = document.createElement('canvas').getContext('2d');
const advCache = new Map();
function charFracs(it) {
  if (it._fr) return it._fr;
  const str = it.str || '';
  const fam = it._fam || 'sans-serif';
  measureCtx.font = `100px ${fam}`;
  const w = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff) { w.push(0); continue; }   // second half of a surrogate pair
    const ch = String.fromCodePoint(str.codePointAt(i));
    const key = `${fam}|${ch}`;
    let adv = advCache.get(key);
    if (adv == null) { adv = Math.max(1, measureCtx.measureText(ch).width); advCache.set(key, adv); }
    w.push(adv);
  }
  const tot = w.reduce((x, y) => x + y, 0) || 1;
  const fr = [0];
  let acc = 0;
  for (const x of w) { acc += x; fr.push(acc / tot); }
  it._fr = fr;
  return fr;
}
function itemRect(it, i0, i1) {
  const [a, b, c, d, e, f] = it.transform;
  const fs = Math.hypot(c, d) || it.height || 10;
  const dirL = Math.hypot(a, b) || 1;
  const dx = a / dirL, dy = b / dirL, ux = -dy, uy = dx;
  const fr = charFracs(it);
  const t0 = it.width * fr[i0], t1 = it.width * fr[Math.min(i1, fr.length - 1)];
  const pts = [];
  for (const t of [t0, t1]) for (const s of [-0.22, 0.86]) pts.push(e + dx * t + ux * s * fs, f + dy * t + uy * s * fs);
  const xs = pts.filter((_, i) => i % 2 === 0), ys = pts.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
async function runSearch(q) {
  const token = ++S.search.token;
  S.search.q = q;
  S.search.hits = []; S.search.idx = -1;
  const needle = normText(q).replace(/\s+/g, '');
  if (!needle) { $('#search-count').textContent = ''; refreshAllOverlays(); return; }
  $('#search-count').textContent = '찾는 중…';
  for (const p of S.pages) {
    const { norm, map } = await pageText(p);
    if (token !== S.search.token) return;
    let from = 0;
    for (;;) {
      const at = norm.indexOf(needle, from);
      if (at < 0) break;
      from = at + 1;
      const rects = [];
      let run = null;
      for (let k = at; k < at + needle.length; k++) {
        const m = map[k];
        if (run && run.it === m.it && m.i <= run.i1 + 1) run.i1 = m.i;
        else { if (run) rects.push(itemRect(run.it, run.i0, run.i1 + 1)); run = { it: m.it, i0: m.i, i1: m.i }; }
      }
      if (run) rects.push(itemRect(run.it, run.i0, run.i1 + 1));
      S.search.hits.push({ pageId: p.id, rects });
    }
  }
  if (token !== S.search.token) return;
  const curPage = S.current;
  const firstAfter = S.search.hits.findIndex((h) => S.pages.findIndex((p) => p.id === h.pageId) >= curPage);
  S.search.idx = S.search.hits.length ? (firstAfter >= 0 ? firstAfter : 0) : -1;
  showSearchResult();
}
function showSearchResult() {
  const { hits, idx } = S.search;
  $('#search-count').textContent = hits.length ? `${idx + 1} / ${hits.length}` : '결과 없음';
  refreshAllOverlays();
  if (S.tool === 'redact' && !S.sel) updateInspector();
  if (idx < 0) return;
  const h = hits[idx]; const p = pageById(h.pageId); const v = views.get(h.pageId);
  if (isPaged()) { const pi = S.pages.indexOf(p); if (rowIndexOf(pi) !== rowIndexOf(S.current)) goToPage(pi, { animate: false }); drawOverlay(p, true); return; }
  if (!v?.vp) return;
  const [, y1] = viewBBox(v.vp, h.rects[0]);
  const viewer = $('#viewer');
  const top = v.el.offsetTop + y1;
  if (top < viewer.scrollTop + 90 || top > viewer.scrollTop + viewer.clientHeight - 60) viewer.scrollTo({ top: top - viewer.clientHeight / 3, behavior: 'smooth' });
  drawOverlay(p);
}
function searchStep(d) {
  const n = S.search.hits.length; if (!n) return;
  S.search.idx = (S.search.idx + d + n) % n;
  showSearchResult();
}
let searchTimer;
$('#search-input').addEventListener('input', (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(e.target.value), 220); });
$('#search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); if (S.search.q !== e.target.value) runSearch(e.target.value); else searchStep(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  e.stopPropagation();
});
function openSearch() {
  if (!S.pages.length) return;
  $('#searchbar').classList.remove('hidden');
  const sel = window.getSelection()?.toString().trim();
  if (sel && sel.length < 80) { $('#search-input').value = sel; runSearch(sel); }
  $('#search-input').focus(); $('#search-input').select();
}
function closeSearch() {
  $('#searchbar').classList.add('hidden');
  S.search.token++; S.search.hits = []; S.search.idx = -1; S.search.q = '';
  if (S.tool === 'redact' && !S.sel) updateInspector();
  refreshAllOverlays();
  $('#viewer').focus();
}

// ------------------------------------------------------------------ document info
async function loadDocInfo() {
  const src = S.sources[0]; if (!src) return;
  try {
    const { info = {}, metadata } = await src.pdf.getMetadata();
    const xmp = (k) => { try { return metadata?.get(k) || ''; } catch { return ''; } };
    const str = (v) => (Array.isArray(v) ? v.join(', ') : (v ?? '')).toString();
    if (S.sources[0] !== src) return;
    S.docInfo = {
      title: str(info.Title || xmp('dc:title')), author: str(info.Author || xmp('dc:creator')),
      subject: str(info.Subject || xmp('dc:description')), keywords: str(info.Keywords || xmp('pdf:keywords')),
      creator: str(info.Creator || xmp('xmp:creatortool')), producer: str(info.Producer || xmp('pdf:producer')),
      created: pdfDate(info.CreationDate), modified: pdfDate(info.ModDate),
      version: info.PDFFormatVersion || '', encrypted: !!info.IsEncrypted || !src.editable,
      linearized: !!info.IsLinearized,
    };
  } catch (e) { console.warn(e); S.docInfo = {}; }
}
function pdfDate(v) {
  if (!v) return null;
  try { return pdfjsLib.PDFDateString.toDateObject(v); } catch { return null; }
}
const fmtDate = (d) => (d && !isNaN(d) ? d.toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
function fmtBytes(n) {
  if (!n) return '—';
  const u = ['바이트', 'KB', 'MB', 'GB']; let i = 0, v = n;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${u[i]}`;
}
function paperName(wmm, hmm) {
  const sizes = [['A3', 297, 420], ['A4', 210, 297], ['A5', 148, 210], ['B4', 257, 364], ['B5', 182, 257], ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6]];
  const [a, b] = [Math.min(wmm, hmm), Math.max(wmm, hmm)];
  for (const [n, x, y] of sizes) if (Math.abs(a - x) < 2.5 && Math.abs(b - y) < 2.5) return n;
  return '';
}
async function showDocInfo(anchor) {
  if (!S.pages.length) return;
  if (!S.docInfo) await loadDocInfo();
  const I = S.docInfo || {};
  const M = S.meta || { title: I.title || '', author: I.author || '', subject: I.subject || '', keywords: I.keywords || '' };
  const p = S.pages[S.current] || S.pages[0];
  let pageSize = '—';
  try {
    const vp = makeVp(await pdfPage(p), p, 1);
    const wmm = vp.width * 25.4 / 72, hmm = vp.height * 25.4 / 72, n = paperName(wmm, hmm);
    pageSize = `${n ? `${n} · ` : ''}${wmm.toFixed(0)} × ${hmm.toFixed(0)} mm`;
  } catch { /* keep dash */ }
  const ro = S.readOnly;
  const field = (k, label, ph) => `<label class="di-row"><span>${label}</span><input data-k="${k}" value="${esc(M[k])}" placeholder="${ph}" spellcheck="false" ${ro ? 'disabled' : ''}></label>`;
  const row = (label, v, cls = '') => `<div class="di-row ro ${cls}"><span>${label}</span><b title="${esc(v)}">${esc(v || '—')}</b></div>`;
  const dir = S.filePath ? S.filePath.replace(/[\\/][^\\/]*$/, '') : '';
  const html = `<div class="di-head"><svg><use href="#i-doc"/></svg><div><div class="di-name" title="${esc(S.fileName || '')}">${esc(S.fileName || '제목 없음')}</div>
      <div class="di-sub">PDF 문서${S.sources[0]?.bytes ? ` · ${fmtBytes(S.sources[0].bytes.length)}` : ''}</div></div></div>
    <div class="di-sec">설명</div>
    ${field('title', '제목', '제목 없음')}${field('author', '작성자', '작성자 없음')}${field('subject', '주제', '주제 없음')}${field('keywords', '키워드', '쉼표로 구분')}
    <div class="di-sec">문서</div>
    ${row('페이지', `${S.pages.length}쪽`)}${row('페이지 크기', pageSize)}${row('PDF 버전', I.version ? `PDF ${I.version}` : '')}
    ${row('보안', I.encrypted ? '암호화됨' : '없음')}${row('위치', dir ? `\u200E${dir}\u200E` : '', 'path')}
    <div class="di-sec">기록</div>
    ${row('생성일', fmtDate(I.created))}${row('수정일', fmtDate(I.modified))}${row('작성 프로그램', I.creator)}${row('PDF 생성기', I.producer)}
    ${ro ? '<p class="di-note">보기 전용 문서는 정보를 수정할 수 없습니다.</p>' : '<p class="di-note">수정한 정보는 저장할 때 문서에 기록됩니다.</p>'}`;
  const m = showMenu(anchor, [{ html }]);
  if (!m) return;
  m.classList.add('docinfo');
  const r = anchor.getBoundingClientRect();
  m.style.left = `${clamp(r.left + r.width / 2 - m.offsetWidth / 2, 8, window.innerWidth - m.offsetWidth - 8)}px`;
  m.querySelectorAll('input').forEach((inp) => {
    inp.addEventListener('input', () => {
      const cur = S.meta || { ...M };
      cur[inp.dataset.k] = inp.value;
      S.meta = cur;
      setDirty(true);
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const all = [...m.querySelectorAll('input')]; const nx = all[all.indexOf(inp) + 1]; if (nx) nx.focus(); else closePopovers(); }
      if (e.key === 'Escape') { e.preventDefault(); closePopovers(); $('#viewer').focus(); }
      e.stopPropagation();
    });
  });
}

// ------------------------------------------------------------------ menus
let menuToggleAnchor = null;
function showMenu(anchor, items) {
  // pressing the button of an open menu again just closes it
  if (anchor instanceof Element && menuToggleAnchor === anchor) { menuToggleAnchor = null; return null; }
  closePopovers();
  const m = document.createElement('div');
  m.className = 'menu glass';
  let hint = null;
  const hideHint = () => { hint?.remove(); hint = null; };
  const val = (v) => (typeof v === 'function' ? v() : v);
  const bound = [];   // [button, item] pairs whose state is re-read by refresh()
  const subs = [];    // [element, item] collapsible groups
  const refresh = () => {
    for (const [b, it] of bound) b.classList.toggle(it.toggle ? 'on' : 'checked', !!val(it.checked));
    for (const [el, it] of subs) el.classList.toggle('open', !!val(it.when));
  };
  const addButton = (it, parent) => {
    const b = document.createElement('button');
    b.innerHTML = `${it.icon ? `<svg><use href="#${it.icon}"/></svg>` : ''}<span>${esc(it.label)}</span>${it.kbd ? `<span class="kbd">${it.kbd}</span>` : ''}${it.toggle ? '<span class="switch"></span>' : ''}`;
    if (it.toggle) b.classList.add('toggle');
    bound.push([b, it]);
    b.addEventListener('click', () => {
      hideHint();
      if (it.keepOpen) { it.run(); refresh(); } else { close(); it.run(); }
    });
    parent.appendChild(b);
    return b;
  };
  for (const it of items) {
    if (it === '-') { m.appendChild(document.createElement('hr')); continue; }
    if (it.html) { const d = document.createElement('div'); d.innerHTML = it.html; m.append(...d.childNodes); continue; }
    if (it.sub) {
      const wrap = document.createElement('div'); wrap.className = 'menu-sub';
      const inner = document.createElement('div'); inner.className = 'menu-sub-in';
      it.sub.forEach((x) => addButton(x, inner));
      wrap.appendChild(inner); m.appendChild(wrap); subs.push([wrap, it]);
      continue;
    }
    const b = addButton(it, m);
    if (it.hint) {
      b.addEventListener('mouseenter', () => {
        hideHint();
        hint = document.createElement('div'); hint.className = 'menu-hint glass'; hint.textContent = it.hint;
        $('#popover-root').appendChild(hint);
        const r = b.getBoundingClientRect(), mr = m.getBoundingClientRect();
        let x = mr.right + 8; if (x + hint.offsetWidth > window.innerWidth - 8) x = mr.left - hint.offsetWidth - 8;
        hint.style.left = `${x}px`; hint.style.top = `${clamp(r.top + r.height / 2 - hint.offsetHeight / 2, 8, window.innerHeight - hint.offsetHeight - 8)}px`;
      });
      b.addEventListener('mouseleave', hideHint);
    }
  }
  // groups already open when the menu appears don't animate in
  for (const [el, it] of subs) if (val(it.when)) { el.classList.add('open', 'instant'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('instant'))); }
  refresh();
  function close() { hideHint(); m.remove(); document.removeEventListener('pointerdown', outside, true); }
  m._close = close;
  $('#popover-root').appendChild(m);
  let x, y;
  if (anchor instanceof Element) { const r = anchor.getBoundingClientRect(); x = r.left + r.width / 2 - m.offsetWidth / 2; y = r.bottom + 8; }
  else { x = anchor.x; y = anchor.y; }
  m.style.left = `${clamp(x, 8, window.innerWidth - m.offsetWidth - 8)}px`;
  m.style.top = `${clamp(y, 8, window.innerHeight - m.offsetHeight - 8)}px`;
  function outside(e) {
    if (m.contains(e.target)) return;
    if (anchor instanceof Element && anchor.contains(e.target)) {
      menuToggleAnchor = anchor;
      setTimeout(() => { if (menuToggleAnchor === anchor) menuToggleAnchor = null; }, 500);
    }
    close();
  }
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  return m;
}

$('#btn-more').addEventListener('click', (e) => {
  const has = S.pages.length > 0;
  const items = [
    { label: '열기', icon: 'i-doc', kbd: K('⌘O', 'Ctrl+O'), run: () => runCommand('open') },
    { label: '새 윈도우', icon: 'i-window', kbd: K('⌘N', 'Ctrl+N'), run: () => api.newWindow?.() },
  ];
  if (has) items.push(
    '-',
    { label: '저장', icon: 'i-save', kbd: K('⌘S', 'Ctrl+S'), run: () => runCommand('save') },
    { label: '다른 이름으로 저장', icon: 'i-save-as', kbd: K('⇧⌘S', 'Ctrl+Shift+S'), run: () => runCommand('save-as') },
    { label: '호환 모드로 저장', icon: 'i-compat', run: () => runCommand('save-compat'),
      hint: '모든 주석을 표준 형식으로 다시 작성해 저장합니다. 미리보기 등 다른 프로그램에서 만든 주석이 Windows에서 깨져 보일 때 쓰세요.' },
    { label: '선택한 페이지 내보내기', icon: 'i-export', kbd: K('⌘E', 'Ctrl+E'), run: () => runCommand('export-selected') },
    { label: '인쇄', icon: 'i-print', kbd: K('⌘P', 'Ctrl+P'), run: () => runCommand('print') },
    '-',
    { label: '문자 인식 (OCR) — 전체 문서', icon: 'i-ocr', kbd: K('⇧⌘O', 'Ctrl+Shift+O'), run: () => runCommand('ocr-all') },
    { label: '문자 인식 (OCR) — 현재 페이지', icon: 'i-ocr-page', run: () => runCommand('ocr-current') },
    '-',
    { label: 'PDF 파일 삽입', icon: 'i-insert', kbd: K('⇧⌘I', 'Ctrl+Shift+I'), run: () => runCommand('insert-pdf') },
    { label: '빈 페이지 삽입', icon: 'i-blank', kbd: K('⇧⌘B', 'Ctrl+Shift+B'), run: () => runCommand('insert-blank') },
    { label: '왼쪽으로 회전', icon: 'i-rot-l', kbd: K('⌘L', 'Ctrl+L'), run: () => runCommand('rotate-left') },
    { label: '오른쪽으로 회전', icon: 'i-rot-r', kbd: K('⌘R', 'Ctrl+R'), run: () => runCommand('rotate-right') },
    { label: '선택한 페이지 삭제', icon: 'i-trash', kbd: K('⌘⌫', 'Ctrl+Backspace'), run: () => runCommand('delete-pages') },
    '-',
    { label: '실행 취소', icon: 'i-undo', kbd: K('⌘Z', 'Ctrl+Z'), run: () => runCommand('undo') },
    { label: '실행 복귀', icon: 'i-redo', kbd: K('⇧⌘Z', 'Ctrl+Y'), run: () => runCommand('redo') },
  );
  showMenu(e.currentTarget, items);
});

$('#btn-view').addEventListener('click', (e) => {
  const v = S.view;
  const paged = isPaged();
  showMenu(e.currentTarget, [
    { label: '한 쪽 보기', icon: 'i-page1', checked: () => v.mode === 'single', keepOpen: true, run: () => runCommand('view-single') },
    { label: '두 쪽 보기', icon: 'i-book', checked: () => v.mode === 'double' && !v.cover, keepOpen: true, run: () => runCommand('view-double') },
    { label: '두 쪽 보기 (표지 따로)', icon: 'i-book-cover', checked: () => v.mode === 'double' && v.cover, keepOpen: true, run: () => runCommand('view-cover') },
    { sub: [
      { label: '페이지 전환 애니메이션', icon: 'i-flip', toggle: true, keepOpen: true, checked: () => v.flip, run: () => runCommand('view-flip') },
      { label: '페이지 붙여보기', icon: 'i-join', toggle: true, keepOpen: true, checked: () => v.join, run: () => runCommand('view-join') },
    ], when: () => v.mode === 'double' },
    '-',
    { label: '연속 스크롤', icon: 'i-scroll', checked: () => !isPaged(), run: () => runCommand('scroll-continuous') },
    { label: '페이지 분할', icon: 'i-paged', checked: () => isPaged(), run: () => runCommand('scroll-paged') },
    '-',
    { label: '오른쪽에서 왼쪽으로 넘기기 (만화)', icon: 'i-rtl', checked: v.rtl, run: () => runCommand('view-rtl') },
    '-',
    { label: '폭에 맞추기', icon: 'i-fit-w', checked: S.fit === 'width', kbd: K('⌘9', 'Ctrl+9'), run: () => runCommand('zoom-fit') },
    { label: '페이지에 맞추기', icon: 'i-fit-p', checked: S.fit === 'page', kbd: K('⌘8', 'Ctrl+8'), run: () => runCommand('zoom-page') },
  ]);
});

$('#zoom-label').addEventListener('click', (e) => {
  showMenu(e.currentTarget, [
    { label: '폭에 맞추기', icon: 'i-fit-w', run: () => setScale(0, { fit: 'width' }), checked: S.fit === 'width', kbd: K('⌘9', 'Ctrl+9') },
    { label: '페이지에 맞추기', icon: 'i-fit-p', run: () => setScale(0, { fit: 'page' }), checked: S.fit === 'page', kbd: K('⌘8', 'Ctrl+8') },
    { label: '실제 크기', icon: 'i-page1', run: () => setScale(1), kbd: K('⌘0', 'Ctrl+0') },
    '-',
    ...[0.5, 0.75, 1.25, 1.5, 2, 3].map((z) => ({ label: `${Math.round(z * 100)}%`, run: () => setScale(z), checked: !S.fit && Math.abs(S.scale - z) < 0.001 })),
  ]);
});

$('#viewer').addEventListener('contextmenu', (e) => {
  const info = pageFromEvent(e); if (!info) return;
  const g = e.target.closest('.annot');
  const items = [];
  const text = window.getSelection()?.toString();
  if (text) items.push({ label: '복사', run: () => navigator.clipboard.writeText(text) });
  if (text && !S.readOnly) {
    items.push({ label: '형광펜', icon: 'i-highlight', run: () => { const prev = S.tool; setTool('highlight'); document.dispatchEvent(new PointerEvent('pointerup')); setTimeout(() => setTool(prev), 10); } });
  }
  if (g && S.tool === 'select') {
    const a = annById(info.p, g.dataset.id);
    if (a) {
      selectAnnot(info.p.id, a.id);
      if (a.type === 'freetext') items.push({ label: '텍스트 편집', icon: 'i-text', run: () => editFreeText(info.p, a) });
      if (a.type === 'note' || ['highlight', 'underline', 'strikeout'].includes(a.type)) items.push({ label: '메모 열기', icon: 'i-note', run: () => openNotePopover(info.p, a) });
      items.push({ label: '주석 삭제', icon: 'i-trash', run: deleteSelected });
    }
  }
  if (!items.length) {
    items.push({ label: '왼쪽으로 회전', icon: 'i-rot-l', run: () => { S.pageSel = new Set([info.p.id]); rotatePages(-90); } });
    items.push({ label: '오른쪽으로 회전', icon: 'i-rot-r', run: () => { S.pageSel = new Set([info.p.id]); rotatePages(90); } });
  }
  e.preventDefault();
  showMenu({ x: e.clientX, y: e.clientY }, items);
});

// ------------------------------------------------------------------ commands
const COMMANDS = {
  'doc-info': () => showDocInfo($('#btn-info')),
  open: () => api.openDialog?.(),
  save: () => save(),
  'save-as': () => save({ saveAs: true }),
  'save-compat': () => save({ saveAs: true, regenerateAll: true }),
  'save-and-close': () => save({ thenClose: true }),
  'export-selected': exportSelected,
  print: printDoc,
  undo: () => { if (isTyping()) document.execCommand('undo'); else undo(); },
  redo: () => { if (isTyping()) document.execCommand('redo'); else redo(); },
  find: openSearch,
  'find-next': () => searchStep(1),
  'find-prev': () => searchStep(-1),
  'find-close': closeSearch,
  'toggle-sidebar': () => {
    document.body.classList.toggle('sidebar-hidden');
    setTimeout(() => { if (S.fit) layoutAll({ keepAnchor: true }); }, 400);
  },
  'zoom-in': () => zoomStep(1),
  'zoom-out': () => zoomStep(-1),
  'zoom-actual': () => setScale(1),
  'zoom-fit': () => setScale(0, { fit: 'width' }),
  'rotate-left': () => askRotate(-90),
  'rotate-right': () => askRotate(90),
  'insert-pdf': insertPdf,
  'insert-blank': insertBlank,
  'delete-pages': () => deletePages(),
  'ocr-all': () => runOcr('all'),
  'ocr-current': () => runOcr('current'),
  'view-single': () => setView({ mode: 'single' }),
  'view-double': () => setView({ mode: 'double', cover: false }),
  'view-cover': () => setView({ mode: 'double', cover: true }),
  'view-flip': () => { S.view.flip = !S.view.flip; saveView(); },
  'view-join': () => { S.view.join = !S.view.join; saveView(); applyJoin(); computeFitIfNeeded(); },
  'view-rtl': () => setView({ rtl: !S.view.rtl }),
  'scroll-continuous': () => setScrollMode('continuous'),
  'scroll-paged': () => setScrollMode('paged'),
  'zoom-page': () => setScale(0, { fit: 'page' }),
  'new-window': () => api.newWindow?.(),
  'close-window': () => api.closeWindow?.(),
};
function isTyping() { const a = document.activeElement; return a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type === 'text')); }
function runCommand(cmd) {
  if (cmd.startsWith('tool:')) { if (!S.pages.length) return; const t = cmd.slice(5); setTool(t === 'highlight' ? S.markupKind : t); return; }
  COMMANDS[cmd]?.();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]'); if (!b) return;
  runCommand(b.dataset.cmd);
});
api.onMenu?.((cmd) => runCommand(cmd));
api.onOpenFile?.(({ path, name, data }) => openDocument(new Uint8Array(data), name, path));

// Windows/Linux: no native menu bar, so the page owns the shortcuts (macOS uses the menu)
const SHORTCUTS = [
  ['o', 'open'], ['n', 'new-window'], ['s', 'save'], ['S', 'save-as'], ['alt+S', 'save-compat'],
  ['e', 'export-selected'], ['p', 'print'], ['f', 'find'], ['alt+s', 'toggle-sidebar'],
  ['=', 'zoom-in'], ['+', 'zoom-in'], ['-', 'zoom-out'], ['0', 'zoom-actual'], ['9', 'zoom-fit'], ['8', 'zoom-page'],
  ['1', 'tool:select'], ['H', 'tool:highlight'], ['P', 'tool:ink'], ['T', 'tool:freetext'], ['N', 'tool:note'], ['G', 'tool:signature'],
  ['l', 'rotate-left'], ['r', 'rotate-right'], ['I', 'insert-pdf'], ['B', 'insert-blank'], ['Backspace', 'delete-pages'],
  ['w', 'close-window'], ['O', 'ocr-all'], ['i', 'doc-info'],
];
document.addEventListener('keydown', (e) => {
  if (isMac || !e.ctrlKey || e.metaKey) return;
  const typing = isTyping();
  let key = e.key.length === 1 ? (e.shiftKey ? e.key.toUpperCase() : e.key.toLowerCase()) : e.key;
  if (e.code === 'Equal') key = '='; if (e.code === 'Minus') key = '-';
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (e.altKey) key = 'alt+' + key;
  if (!typing && (key === 'z' || key === 'Z' || key === 'y')) { e.preventDefault(); key === 'z' ? undo() : redo(); return; }
  const hit = SHORTCUTS.find(([k]) => k === key);
  if (!hit) return;
  if (typing && !['s', 'S', 'p', 'o', 'n', 'w', 'f'].includes(key)) return;
  e.preventDefault();
  runCommand(hit[1]);
}, true);

document.addEventListener('keydown', (e) => {
  if (isTyping()) return;
  const mod = e.metaKey || e.ctrlKey;
  if ((e.key === 'Delete' || e.key === 'Backspace') && !mod) {
    if (S.sel) { e.preventDefault(); deleteSelected(); }
    else if (document.activeElement === $('#thumbs') && S.pageSel.size) { e.preventDefault(); deletePages(); }
    return;
  }
  if (e.key === 'Escape') {
    if (!$('#searchbar').classList.contains('hidden')) { closeSearch(); return; }
    closePopovers();
    if (S.sel) { S.sel = null; refreshAllOverlays(); updateInspector(); return; }
    if (S.tool !== 'select') setTool('select');
    return;
  }
  // page navigation keys
  const ae = document.activeElement;
  const navOk = !S.sel && !mod && !e.altKey && S.pages.length && !S.editing
    && !(ae && /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(ae.tagName))
    && !$('#popover-root .menu, #popover-root .note-pop, #popover-root .scrim');
  if (navOk) {
    const paged = isPaged(), dbl = S.view.mode === 'double';
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (!paged || !dbl)) {
      e.preventDefault(); navKey(e, e.key === 'ArrowDown' ? 1 : -1); return;
    }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && paged && dbl) {
      e.preventDefault(); const fwd = e.key === 'ArrowRight' ? 1 : -1; navKey(e, S.view.rtl ? -fwd : fwd); return;
    }
    if ((e.key === ' ' || e.key === 'Enter') && S.tool === 'select') {
      e.preventDefault(); navKey(e, e.shiftKey ? -1 : 1); return;
    }
  }
  if (S.sel && e.key.startsWith('Arrow') && !mod) {
    e.preventDefault();
    const p = pageById(S.sel.pageId); const a = annById(p, S.sel.annId); const v = views.get(p.id);
    const step = e.shiftKey ? 10 : 1;
    const dvx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dvy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    const [x0, y0] = toPdf(v, 0, 0); const [x1, y1] = toPdf(v, dvx * S.scale, dvy * S.scale);
    commit(() => { Object.assign(a, translateAnnot(a, x1 - x0, y1 - y0)); a.dirty = true; });
    return;
  }

});
// one press = one page (animated); holding the key flips quickly without animation
let lastNavRepeat = 0;
function navKey(e, dir) {
  if (e.repeat) {
    const now = performance.now();
    if (now - lastNavRepeat < 75) return;
    lastNavRepeat = now;
    flipping?.finish();
    stepPage(dir, { animate: false, instant: true });
  } else stepPage(dir, { animate: true });
}
// toolbar buttons should not keep keyboard focus (so Space/Enter turn pages instead of re-pressing them)
document.addEventListener('mousedown', (e) => { if (e.target.closest('.tbtn, .chip, .swatch, .menu button')) e.preventDefault(); });

// ------------------------------------------------------------------ drag & drop files
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; document.body.classList.add('drop-target'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('drop-target'); } });
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0; document.body.classList.remove('drop-target');
  const files = [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) return;
  const [first, ...rest] = files;
  if (!S.pages.length) {
    const p = api.pathForFile?.(first);
    await openDocument(new Uint8Array(await first.arrayBuffer()), first.name, p || null);
    rest.forEach((f) => { const fp = api.pathForFile?.(f); if (fp) api.openInNewWindow?.(fp); });
  } else {
    files.forEach((f) => { const fp = api.pathForFile?.(f); if (fp) api.openInNewWindow?.(fp); });
  }
});

// ------------------------------------------------------------------ init
setTool('select');
updateTitle();
window.__studio = { goToPage, stepPage, isPaged, runOcr, setView, spreads, drawOverlay, fitFreeText, refreshThumbs, updateInspector, annotMarkup, textFrame, S, openDocument, save, buildBytes, setTool, addMarkup, views, runCommand, selectAnnot, layoutAll, runSearch };
