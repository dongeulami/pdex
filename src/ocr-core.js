// OCR engine core: PaddleOCR models (Apache-2.0) on ONNX Runtime, fully offline.
//   text lines: PP-OCRv6 tiny detector   ·   reading: Korean PP-OCRv5 mobile (Hangul, Latin, digits, symbols)
// Tables are found from their ruling lines first; text is then cut at the cell borders and read cell by cell.
// Runs in two hosts: ocr-native.mjs (fast, native ONNX Runtime) and ocr-worker.js (WebAssembly fallback).
import { binarize, estimateSkew, rotate, unrotate, findTables, wipeLines, toRows, readingOrder } from './ocr-layout.js';

let ort = null, ready = null;
export const FILES = { det: 'vendor/ocr/PP-OCRv6_tiny_det.onnx', rec: 'vendor/ocr/korean_PP-OCRv5_mobile_rec.onnx', dict: 'vendor/ocr/korean_dict.txt' };
/** load(path) returns the bytes of a file under src/ */
export function init(runtime, load, sessionOptions) {
  ort = runtime;
  ready ||= (async () => {
    const [d, r, t] = await Promise.all([load(FILES.det), load(FILES.rec), load(FILES.dict)]);
    const opt = { graphOptimizationLevel: 'all', ...sessionOptions };
    const det = await ort.InferenceSession.create(d, opt), rec = await ort.InferenceSession.create(r, opt);
    return { det, rec, chars: ['', ...new TextDecoder().decode(t).replace(/\n$/, '').split('\n'), ' '] };
  })();
  return ready;
}

// area-average / bilinear resize of a crop, written into a float tensor plane
function crop(img, x0, y0, x1, y1, W, H, out, off, stride, map, k0 = 0, cx = 0) {
  const { d, w, h } = img, sx = (x1 - x0) / W, sy = (y1 - y0) / H;
  const nx = Math.max(1, Math.round(sx)), ny = Math.max(1, Math.round(sy)), k = 1 / (nx * ny);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) {
      let fx = x0 + (x + (a + 0.5) / nx) * sx - 0.5, fy = y0 + (y + (b + 0.5) / ny) * sy - 0.5 + k0 * (x0 + (x + 0.5) * sx - cx);
      fx = fx < 0 ? 0 : fx > w - 1.001 ? w - 1.001 : fx; fy = fy < 0 ? 0 : fy > h - 1.001 ? h - 1.001 : fy;
      const ix = fx | 0, iy = fy | 0, px = fx - ix, py = fy - iy, i = iy * w + ix;
      s += (d[i] * (1 - px) + d[i + 1] * px) * (1 - py) + (d[i + w] * (1 - px) + d[i + w + 1] * px) * py;
    }
    out[off + y * stride + x] = map(s * k);
  }
}

async function detect(M, img, side) {
  const k = Math.min(1, side / Math.max(img.w, img.h));
  const W = Math.max(32, Math.round((img.w * k) / 32) * 32), H = Math.max(32, Math.round((img.h * k) / 32) * 32);
  const n = W * H, t = new Float32Array(3 * n);
  crop(img, 0, 0, img.w, img.h, W, H, t, 0, W, (v) => v / 255);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let c = 2; c >= 0; c--) for (let i = 0; i < n; i++) t[c * n + i] = (t[i] - mean[c]) / std[c];
  const res = await M.det.run({ [M.det.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, H, W]) });
  const p = res[M.det.outputNames[0]].data;
  const seen = new Uint8Array(n), st = new Int32Array(n), boxes = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || p[s] < 0.3) continue;
    let sp = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, a = 0, sum = 0, mx = 0, my = 0, xx = 0, xy = 0; st[sp++] = s; seen[s] = 1;
    while (sp) {
      const q = st[--sp], x = q % W, y = (q / W) | 0; a++; sum += p[q]; mx += x; my += y; xx += x * x; xy += x * y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const r of [x > 0 ? q - 1 : -1, x + 1 < W ? q + 1 : -1, q - W, q + W]) if (r >= 0 && r < n && !seen[r] && p[r] >= 0.3) { seen[r] = 1; st[sp++] = r; }
    }
    const bw = x1 - x0 + 1; let bh = y1 - y0 + 1;
    // lines that stay tilted after levelling the page (an open book tilts differently left and right)
    let k = bw > 8 * bh || bw > 90 ? (xy - (mx * my) / a) / (xx - (mx * mx) / a) : 0;
    if (Math.abs(k) > 0.05 || Math.abs(k) * bw < 0.2 * (bh - Math.abs(k) * bw)) k = 0;
    const cy = my / a + 0.5; if (k) { bh -= Math.abs(k) * bw; y0 = cy - bh / 2; y1 = cy + bh / 2 - 1; }
    if (a < 6 || bw < 3 || bh < 2 || sum / a < 0.5) continue;
    const e = (bw * bh * 1.5) / (2 * (bw + bh));   // the model marks a shrunken core of each line
    const box = [((x0 - e) * img.w) / W, ((y0 - e) * img.h) / H, ((x1 + 1 + e) * img.w) / W, ((y1 + 1 + e) * img.h) / H];
    if (k) { box.k = (k * W * img.h) / (H * img.w); box.cx = (mx / a + 0.5) * (img.w / W); }
    boxes.push(box);
  }
  return boxes;
}

const inkBox = (ink, w, h, b) => {
  const X0 = Math.max(0, Math.floor(b[0])), Y0 = Math.max(0, Math.floor(b[1])), X1 = Math.min(w, Math.ceil(b[2])), Y1 = Math.min(h, Math.ceil(b[3]));
  let x0 = X1, y0 = Y1, x1 = X0 - 1, y1 = Y0 - 1, n = 0;
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) if (ink[y * w + x]) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return n ? { box: [x0, y0, x1 + 1, y1 + 1], n } : null;
};
// split a region into text rows by its ink profile
function inkRows(ink, w, h, b, minH) {
  const X0 = Math.max(0, Math.floor(b[0])), Y0 = Math.max(0, Math.floor(b[1])), X1 = Math.min(w, Math.ceil(b[2])), Y1 = Math.min(h, Math.ceil(b[3]));
  const rows = []; let s = -1, blank = 0;
  for (let y = Y0; y <= Y1; y++) {
    let c = 0; if (y < Y1) for (let x = X0; x < X1; x++) c += ink[y * w + x];
    if (c > 0) { if (s < 0) s = y; blank = 0; } else if (s >= 0 && (++blank > Math.max(1, minH * 0.12) || y === Y1)) { rows.push([X0, s, X1, y - blank + 1]); s = -1; blank = 0; }
  }
  return rows.filter((r) => r[3] - r[1] >= minH * 0.45);
}

const REC_H = 48;
const P = { squeeze: 0.85, det: 0.615 };
async function readLines(M, img, ink, lines, onProgress, tm) {
  let tc = 0, tr = 0, td = 0, t0 = performance.now(), px = 0, bn = 0; const lap = () => { const n = performance.now(), d = n - t0; t0 = n; return d; };
  // similar widths together: less padding, faster batches
  const q = lines.map((l) => {
    const [x0, y0, x1, y1] = l.box, hh = y1 - y0, py = hh * 0.1, px = hh * 0.12;
    const c = [x0 - px, y0 - py, x1 + px, y1 + py];
    return { l, c, W: Math.max(16, Math.round((P.squeeze * REC_H * (c[2] - c[0])) / (c[3] - c[1]))) };
  }).sort((a, b) => a.W - b.W);
  let done = 0; const total = q.reduce((s, x) => s + x.W, 0) || 1;
  for (let i = 0; i < q.length;) {
    const b = [q[i++]];
    while (i < q.length && b.length < 8 && (q[i].W <= b[0].W * 1.25 + 24) && (b.length + 1) * q[i].W < 6400) b.push(q[i++]);
    const W = Math.ceil(b[b.length - 1].W / 8) * 8, n = REC_H * W, t = new Float32Array(b.length * 3 * n);
    b.forEach((x, k) => {
      const o = k * 3 * n;
      // stretch the contrast of faint scans
      let lo = 255, hi = 0; const [cx0, cy0, cx1, cy1] = x.c.map(Math.round);
      for (let y = Math.max(0, cy0); y < Math.min(img.h, cy1); y += 1) for (let u = Math.max(0, cx0); u < Math.min(img.w, cx1); u += 2) { const v = img.d[y * img.w + u]; if (v < lo) lo = v; if (v > hi) hi = v; }
      const g = 2 / Math.max(60, hi - lo);
      crop(img, ...x.c, x.W, REC_H, t, o, W, (v) => Math.max(-1, 1 - (hi - v) * g), x.l.k, x.l.cx);
      t.copyWithin(o + n, o, o + n); t.copyWithin(o + 2 * n, o, o + n);
    });
    tc += lap(); px += b.length * W; bn++;
    const res = await M.rec.run({ [M.rec.inputNames[0]]: new ort.Tensor('float32', t, [b.length, 3, REC_H, W]) });
    tr += lap();
    const out = res[M.rec.outputNames[0]], [, T, C] = out.dims, prob = out.data;
    b.forEach((x, k) => {
      const chars = [], sp = []; let prev = 0; const SP = C - 1;
      for (let s = 0; s < T; s++) {
        const o = (k * T + s) * C; let m = 0, mv = prob[o];
        for (let c = 1; c < C; c++) if (prob[o + c] > mv) { mv = prob[o + c]; m = c; }
        if (m && m !== prev) chars.push({ t: M.chars[m], p: mv, s0: s, s1: s }); else if (m) { const z = chars[chars.length - 1]; z.s1 = s; if (mv > z.p) z.p = mv; }
        prev = m; sp.push(prob[o + SP]);
      }
      const sx = ((x.c[2] - x.c[0]) / x.W) * (W / T);
      for (const c of chars) c.x = x.c[0] + ((c.s0 + c.s1 + 1) / 2) * sx;
      // likelihood of a space between neighbouring characters, whether or not the model wrote one
      const cs = chars.filter((c) => c.t !== ' ' && c.t !== '\u3000');
      cs.forEach((c, i) => { c.sp = 0; if (i) for (let s = cs[i - 1].s1; s <= c.s0; s++) c.sp = Math.max(c.sp, sp[s]); });
      x.l.words = toWords(cs, x.l.box, ink, img.w, img.h, x.l);
      const real = chars.filter((c) => c.t !== ' ');
      x.l.conf = real.length ? real.reduce((s, c) => s + c.p, 0) / real.length : 0;
      done += x.W;
    });
    onProgress?.(done / total); td += lap();
  }
  Object.assign(tm, { crop: Math.round(tc), run: Math.round(tr), decode: Math.round(td), cols: px, batches: bn, lines: lines.length });
}

const HANGUL = /[\u3131-\u318e\uac00-\ud7a3]/;
// The model often drops spaces in Korean, so word breaks come from the white gaps in the picture.
function toWords(cs, box, ink, w, h, line) {
  if (!cs.length) return [];
  const y0 = Math.max(0, Math.floor(box[1])), y1 = Math.min(h, Math.ceil(box[3])), X0 = Math.max(0, Math.floor(box[0])), X1 = Math.min(w, Math.ceil(box[2]));
  const col = new Uint8Array(X1 - X0 + 1);
  if (line.k) {
    for (let x = X0; x < X1; x++) { const o = Math.round(line.k * (x - line.cx)); for (let y = Math.max(0, y0 + 2 + o); y < Math.min(h, y1 - 2 + o); y++) if (ink[y * w + x]) { col[x - X0] = 1; break; } }
  } else for (let y = y0; y < y1; y++) for (let x = X0; x < X1; x++) if (ink[y * w + x]) col[x - X0] = 1;
  const pitches = [];
  for (let i = 1; i < cs.length; i++) if (HANGUL.test(cs[i].t) && HANGUL.test(cs[i - 1].t)) pitches.push(cs[i].x - cs[i - 1].x);
  pitches.sort((a, b) => a - b);
  const lineH = y1 - y0;
  const em = pitches.length >= 3 ? Math.min(lineH * 1.15, Math.max(lineH * 0.6, pitches[pitches.length >> 2])) : lineH * 0.88;
  const gapAt = (a, b) => {   // widest white gap between two character centres
    let best = 0, mid = (a + b) / 2, s = -1;
    const i0 = Math.max(0, Math.round(a) - X0), i1 = Math.min(col.length - 1, Math.round(b) - X0);
    for (let i = i0; i <= i1 + 1; i++) { if (i <= i1 && !col[i]) { if (s < 0) s = i; } else if (s >= 0) { if (i - s > best) { best = i - s; mid = X0 + (s + i) / 2; } s = -1; } }
    return [best, mid];
  };
  // skip each syllable's own half, or the white inside ㅣ-type vowels (니, 지, 기) looks like a space
  const own = (c) => (HANGUL.test(c.t) ? 0.24 * em : 0);
  const gaps = []; for (let i = 1; i < cs.length; i++) { const a = cs[i - 1].x + own(cs[i - 1]), b = cs[i].x - own(cs[i]); gaps.push(b > a ? gapAt(a, b) : [0, (a + b) / 2]); }
  const words = []; let cur = { t: cs[0].t, a: X0 };
  for (let i = 1; i < cs.length; i++) {
    const [g, mid] = gaps[i - 1], a = cs[i - 1], b = cs[i];
    if (P.debug) (line.f ||= []).push([a.t, b.t, +(g / em).toFixed(3), +((b.x - a.x) / em).toFixed(3), +b.sp.toFixed(3), +(em / lineH).toFixed(2)]);
    // thresholds fitted on ~3000 character pairs of synthetic Korean scans with known text
    let thr = 0.34;
    if (/[.,:;)\]]/.test(a.t)) thr = 0.3;
    else if (/[([]/.test(b.t)) thr = 0.33;
    else if (/[.,:;)\]]/.test(b.t) || (/\d/.test(a.t) && /\d/.test(b.t))) thr = 0.45;
    else if (!HANGUL.test(a.t) || !HANGUL.test(b.t)) thr = 0.37;
    if (g / em + 0.3 * b.sp >= thr) { words.push({ t: cur.t, box: [cur.a, box[1], mid, box[3]] }); cur = { t: b.t, a: mid }; } else cur.t += b.t;
  }
  words.push({ t: cur.t, box: [cur.a, box[1], X1, box[3]] });
  for (const wd of words) {   // tighten to the ink horizontally
    let a = Math.max(0, Math.round(wd.box[0]) - X0), b = Math.min(col.length, Math.round(wd.box[2]) - X0);
    while (a < b && !col[a]) a++; while (b > a && !col[b - 1]) b--;
    if (b > a) { wd.box[0] = X0 + a; wd.box[2] = X0 + b; }
    if (line.k) { const o = line.k * ((wd.box[0] + wd.box[2]) / 2 - line.cx); wd.box[1] += o; wd.box[3] += o; }
  }
  return words;
}

/** gray: Uint8Array of w*h pixels */
export async function recognize({ gray, w, h, tune }, onProgress) {
  Object.assign(P, tune);
  const T0 = performance.now(), M = await ready, tm = { init: performance.now() - T0 };
  let t = performance.now(); const lap = (k) => { const n = performance.now(); tm[k] = Math.round(n - t); t = n; };
  const src = { d: gray, w, h };
  const skew = estimateSkew(src), img = skew ? rotate(src, skew) : src;
  lap('skew');
  const T = findTables(img), clean = wipeLines(img, T), ink = binarize(clean, 0, 0.84);
  lap('tables'); onProgress(0.05);
  let boxes = await detect(M, clean, Math.min(2240, Math.max(w, h) * P.det));
  lap('detect'); onProgress(0.25);

  const hs = boxes.map((b) => b[3] - b[1]).sort((a, b) => a - b), H = hs[hs.length >> 1] || h / 60;
  const cells = T.tables.flatMap((tb, ti) => tb.cells.map((c) => ({ ...c, t: ti, lines: [] })));
  const free = [];
  for (const b of boxes) {
    const bh = b[3] - b[1], hit = [];
    for (const c of cells) {
      const ox = Math.min(b[2], c.box[2]) - Math.max(b[0], c.box[0]), oy = Math.min(b[3], c.box[3]) - Math.max(b[1], c.box[1]);
      if (ox > Math.min(0.3 * bh, 0.5 * (b[2] - b[0])) && oy > 0.4 * Math.min(bh, c.box[3] - c.box[1])) hit.push(c);
    }
    const tilt = b.k ? { k: b.k, cx: b.cx } : {};
    if (!hit.length) { free.push({ box: b, ...tilt }); continue; }
    for (const c of hit) c.lines.push({ box: [Math.max(b[0], c.box[0]), Math.max(b[1], c.box[1]), Math.min(b[2], c.box[2]), Math.min(b[3], c.box[3])], ...tilt });
  }
  const fit = (l) => {
    if (l.k) return l;   // snap to the ink; null when there is nothing to read
    const k = inkBox(ink, w, h, l.box); if (!k || k.n < 8) return null;
    const bh = k.box[3] - k.box[1], bw = k.box[2] - k.box[0];
    if (bh < 5 || (bh < H * 0.25 && bw < H * 0.6)) return null;
    // keep the detector's height for flat marks such as "-" so they are not blown up
    const pad = Math.max(0, (Math.min(H, l.box[3] - l.box[1]) * 0.72 - bh) / 2);
    return { box: [k.box[0], k.box[1] - pad, k.box[2], k.box[3] + pad] };
  };
  const shape = (l) => {
    if (l.k) return [l];   // text set vertically in a narrow cell: read it piece by piece
    const bw = l.box[2] - l.box[0], bh = l.box[3] - l.box[1];
    if (bh > 1.7 * bw && bh > 1.5 * H) { const r = inkRows(ink, w, h, l.box, Math.min(bw, H)); if (r.length > 1) return r.map((box) => ({ box })); }
    return [l];
  };
  const prep = (ls) => ls.flatMap(shape).map(fit).filter(Boolean);
  for (const c of cells) {
    c.lines = prep(c.lines);
    if (!c.lines.length) {   // single digits and short marks the detector missed
      const i = 3, b = [c.box[0] + i, c.box[1] + i, c.box[2] - i, c.box[3] - i], k = inkBox(ink, w, h, b);
      if (k && k.n > 14 && k.box[3] - k.box[1] > H * 0.35 && k.box[3] - k.box[1] < H * 6) c.lines = prep(inkRows(ink, w, h, b, H).slice(0, 8).map((box) => ({ box })));
    }
  }
  const rest = prep(free.map((f) => f));
  const all = [...rest, ...cells.flatMap((c) => c.lines)];
  await readLines(M, clean, ink, all, (f) => onProgress(0.25 + 0.75 * f), tm);
  lap('read');
  const ok = (l) => l.words?.length && l.conf > 0.5;

  // tables ruled only between the rows: take the columns from the white gutters shared by all rows
  T.tables.forEach((tb, ti) => {
    if (tb.cols !== 1 || tb.rows < 2) return;
    const mine = cells.filter((c) => c.t === ti), iv = mine.flatMap((c) => c.lines).filter(ok).map((l) => [l.box[0], l.box[2]]).sort((a, b) => a[0] - b[0]);
    const col = []; for (const [a, b] of iv) { const z = col[col.length - 1]; if (z && a < z[1] + 0.7 * H) z[1] = Math.max(z[1], b); else col.push([a, b]); }
    if (col.length < 2) return;
    tb.cols = col.length;
    for (const c of mine) {
      cells.splice(cells.indexOf(c), 1);
      col.forEach(([a, b], k) => { const ls = c.lines.filter((l) => l.box[0] >= a && l.box[2] <= b); if (ls.length) cells.push({ ...c, c: k, cs: 1, lines: ls }); });
    }
    cells.sort((a, b) => a.t - b.t || a.r - b.r || a.c - b.c);
  });

  // assemble in reading order; `sep` is what follows the line when it is copied as text
  const out = [], emit = (l, sep, cell) => { l.words.length && out.push({ words: l.words, sep, ...(P.debug ? { f: l.f } : {}), ...(cell ? { cell } : {}) }); };
  const free2 = rest.filter(ok);
  // two pages scanned side by side: finish the left one first
  let gutter = 0;
  if (w > h * 1.2) {
    const all = [...free2, ...cells.flatMap((c) => c.lines.filter(ok))].map((l) => l.box).concat(T.tables.map((t) => t.box));
    for (let d = 0; d <= w * 0.05 && !gutter; d += w * 0.005) for (const x of [w / 2 + d, w / 2 - d]) {
      if (all.some((b) => b[0] < x + H * 0.5 && b[2] > x - H * 0.5)) continue;
      if (all.filter((b) => b[2] < x).length >= 5 && all.filter((b) => b[0] > x).length >= 5) { gutter = x; break; }
    }
  }
  for (const inPart of gutter ? [(b) => b[2] < gutter, (b) => b[0] > gutter] : [() => true]) {
  const inOrder = readingOrder(free2.filter((l) => inPart(l.box)));
  // tables slot in before the first row that starts below them
  const seq = inOrder.map((row) => ({ row, y: Math.min(...row.map((r) => r.box[1])) }));
  T.tables.forEach((tb, i) => {
    if (!inPart(tb.box)) return;
    const y = tb.box[1]; let at = seq.findIndex((s) => s.y > y && (s.table != null || s.row.some((r) => r.box[2] > tb.box[0] && r.box[0] < tb.box[2])));
    if (at < 0) at = seq.length; seq.splice(at, 0, { table: i, y });
  });
  for (const s of seq) {
    if (s.table == null) { s.row.forEach((l, i) => emit(l, i < s.row.length - 1 ? '\t' : '\n')); continue; }
    const cs = cells.filter((c) => c.t === s.table).map((c) => ({ ...c, rows: toRows(c.lines.filter(ok)) })).filter((c) => c.rows.length);
    cs.forEach((c, i) => {
      // tabs keep the columns aligned when pasted into a sheet, also past empty or merged cells
      const nx = cs[i + 1], flat = c.rows.flat();
      const end = !nx ? '\n' : nx.r !== c.r ? '\n' + '\t'.repeat(nx.c) : '\t'.repeat(Math.max(1, nx.c - c.c));
      flat.forEach((l, k) => emit(l, k < flat.length - 1 ? ' ' : end, [s.table, c.r, c.c, c.rs, c.cs]));
    });
  }
  }
  if (skew) for (const l of out) for (const wd of l.words) {
    const [x0, y0, x1, y1] = wd.box, [cx, cy] = unrotate((x0 + x1) / 2, (y0 + y1) / 2, skew, w, h);
    wd.box = [cx - (x1 - x0) / 2, cy - (y1 - y0) / 2, cx + (x1 - x0) / 2, cy + (y1 - y0) / 2];
  }
  return { lines: out, tables: T.tables.length, skew, tm };
}
