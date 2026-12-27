// Page geometry for OCR: skew, ruling lines -> table cells, reading order. Pure functions on
// 8-bit grey images ({ d: Uint8Array, w, h }); no DOM, so they also run in Node for tests.

/** Dark-pixel mask: darker than the local mean (tolerates grey paper, shadows and shaded cells). */
export function binarize(img, radius = 0, k = 0.86) {
  const { d, w, h } = img;
  const r = radius || Math.max(12, Math.round(Math.max(w, h) / 110));
  const I = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let s = 0; const o = (y + 1) * (w + 1), up = y * (w + 1);
    for (let x = 0; x < w; x++) { s += d[y * w + x]; I[o + x + 1] = I[up + x + 1] + s; }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const a = y0 * (w + 1), b = y1 * (w + 1);
    for (let x = 0; x < w; x++) {
      const x0 = x > r ? x - r : 0, x1 = x + r + 1 < w ? x + r + 1 : w;
      const mean = (I[b + x1] - I[b + x0] - I[a + x1] + I[a + x0]) / ((x1 - x0) * (y1 - y0));
      const v = d[y * w + x];
      if (v < mean * k && mean - v > 14) out[y * w + x] = 1;
    }
  }
  return out;
}

/** Halve a grey image (2x2 mean). */
export function half(img) {
  const w = img.w >> 1, h = img.h >> 1, d = new Uint8Array(w * h), s = img.d, W = img.w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * W + 2 * x; d[y * w + x] = (s[i] + s[i + 1] + s[i + W] + s[i + W + 1] + 2) >> 2;
  }
  return { d, w, h };
}

/** Skew in degrees (positive = text runs downhill), from the sharpness of the row profile. */
export function estimateSkew(img, max = 4) {
  let im = img;
  while (Math.max(im.w, im.h) > 1500) im = half(im);
  const m = binarize(im), { w, h } = im;
  const xs = [], ys = [];
  for (let y = 0; y < h; y++) for (let x = (y & 1); x < w; x += 2) if (m[y * w + x]) { xs.push(x - w / 2); ys.push(y); }
  if (xs.length < 300) return 0;
  const step = Math.max(1, Math.floor(xs.length / 60000));
  const pad = Math.ceil(w * 0.08) + 4, hist = new Float64Array(h + 2 * pad);
  const score = (deg) => {
    const t = Math.tan((deg * Math.PI) / 180); hist.fill(0);
    for (let i = 0; i < xs.length; i += step) {
      const v = ys[i] - xs[i] * t + pad, f = Math.floor(v), q = v - f;
      if (f >= 0 && f + 1 < hist.length) { hist[f] += 1 - q; hist[f + 1] += q; }
    }
    let s = 0; for (let i = 1; i < hist.length; i++) { const e = hist[i] - hist[i - 1]; s += e * e; }
    return s;
  };
  let best = 0, bs = score(0) * 1.01;
  for (let a = -max; a <= max + 1e-9; a += 0.25) { const s = score(a); if (s > bs) { bs = s; best = a; } }
  const c = best;
  for (let a = c - 0.2; a <= c + 0.2001; a += 0.05) { const s = score(a); if (s > bs) { bs = s; best = a; } }
  return Math.abs(best) < 0.08 || Math.abs(best) > max - 0.1 ? 0 : best;
}

/** Rotate a grey image about its centre so that text with this skew becomes level. */
export function rotate(img, deg, bg = 255) {
  const { d, w, h } = img, out = new Uint8Array(w * h).fill(bg);
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    let sx = cx + (0 - cx) * c - (y - cy) * s, sy = cy + (0 - cx) * s + (y - cy) * c;
    for (let x = 0; x < w; x++, sx += c, sy += s) {
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) continue;
      const fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
      out[y * w + x] = (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy + 0.5;
    }
  }
  return { d: out, w, h };
}
/** Point in the levelled image -> point in the original one. */
export function unrotate(x, y, deg, w, h) {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), cx = w / 2, cy = h / 2;
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

// long straight runs of dark pixels, thin across: horizontal (dir 0) or vertical (dir 1)
function runs(mask, w, h, dir, minLen, gap, maxThick) {
  const out = new Uint8Array(w * h);
  const n = dir ? w : h, len = dir ? h : w, step = dir ? w : 1, across = dir ? 1 : w;
  // a pixel counts if it or its neighbour across the line is dark (tolerates slight residual skew)
  for (let k = 0; k < n; k++) {
    const o = dir ? k : k * w;
    let start = -1, last = -1, cnt = 0;
    // a row of text also has long broken runs, but with strokes right above and below; a rule is alone
    const alone = (n0, n1) => {
      let up = 0, dn = 0;
      for (let i = n0; i <= n1; i++) {
        if (k >= 4) up += mask[o + i * step - 4 * across]; if (k + 5 < n) dn += mask[o + i * step + 5 * across];
      }
      return Math.min(up, dn) < 0.12 * (n1 - n0 + 1);
    };
    const flush = () => {
      if (start >= 0 && last - start + 1 >= minLen && cnt >= (last - start + 1) * 0.9 && alone(start, last)) for (let i = start; i <= last; i++) out[o + i * step] = 1;
      start = -1; cnt = 0;
    };
    for (let i = 0; i < len; i++) {
      const p = o + i * step;
      if (mask[p] || (k + 1 < n && mask[p + across])) { if (start < 0) start = i; last = i; cnt++; } else if (start >= 0 && i - last > gap) flush();
    }
    flush();
  }
  // drop thick areas (pictures, solid bars)
  for (let i = 0; i < len; i++) {
    let s = -1;
    for (let k = 0; k <= n; k++) {
      const on = k < n && out[(dir ? k : k * w) + i * step];
      if (on) { if (s < 0) s = k; } else if (s >= 0) { if (k - s > maxThick) for (let q = s; q < k; q++) out[(dir ? q : q * w) + i * step] = 0; s = -1; }
    }
  }
  return out;
}

function label(mask, w, h, want) {
  const lab = new Int32Array(w * h), st = new Int32Array(w * h), comps = [];
  for (let s = 0; s < mask.length; s++) {
    if (lab[s] || (mask[s] ? 1 : 0) !== want) continue;
    const id = comps.length + 1; let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0;
    st[sp++] = s; lab[s] = id;
    while (sp) {
      const p = st[--sp], x = p % w, y = (p / w) | 0; area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && !lab[p - 1] && (mask[p - 1] ? 1 : 0) === want) { lab[p - 1] = id; st[sp++] = p - 1; }
      if (x + 1 < w && !lab[p + 1] && (mask[p + 1] ? 1 : 0) === want) { lab[p + 1] = id; st[sp++] = p + 1; }
      if (y > 0 && !lab[p - w] && (mask[p - w] ? 1 : 0) === want) { lab[p - w] = id; st[sp++] = p - w; }
      if (y + 1 < h && !lab[p + w] && (mask[p + w] ? 1 : 0) === want) { lab[p + w] = id; st[sp++] = p + w; }
    }
    comps.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, area });
  }
  return comps;
}

/**
 * Tables from ruling lines. A cell is a closed white region between the lines, so merged cells
 * come out right by themselves. Returns { tables:[{ box, rows, cols, cells:[{box,r,c,rs,cs}] }], lines }
 * in full-size pixels; `lines` is the half-size ruling mask, used to wipe the rules before reading text.
 */
export function findTables(img) {
  const hf = half(img), { w, h } = hf;
  const m = binarize(hf, Math.max(8, Math.round(Math.max(w, h) / 130)), 0.9);
  const H = runs(m, w, h, 0, Math.max(28, Math.round(w / 28)), 3, 7);
  const V = runs(m, w, h, 1, Math.max(14, Math.round(h / 90)), 3, 7);
  // keep only strokes that belong to something large (a table, a long rule), never parts of letters
  {
    const both = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; if (H[p] || V[p]) both[p] = both[p - 1] = both[p + 1] = both[p - w] = both[p + w] = 1; }
    const small = label(both, w, h, 1).filter((c) => c.x1 - c.x0 < w * 0.08 && c.y1 - c.y0 < h * 0.04);
    for (const c of small) for (let y = c.y0; y < c.y1; y++) for (let x = c.x0; x < c.x1; x++) H[y * w + x] = V[y * w + x] = 0;
  }
  const lines = new Uint8Array(w * h);
  // tables ruled only between rows, or without the outer left/right rule (very common in Korean
  // documents): close the sides with virtual verticals
  const rules = label(H, w, h, 1).filter((c) => c.x1 - c.x0 > w * 0.12).sort((a, b) => a.y0 - b.y0);
  const used = new Set(); const virt = [];
  rules.forEach((a, i) => {
    if (used.has(i)) return;
    const g = [a]; used.add(i); const tol = w * 0.012;
    for (let j = i + 1; j < rules.length; j++) {
      const b = rules[j], last = g[g.length - 1];
      if (used.has(j) || b.y0 - last.y1 > h * 0.3) continue;
      if (Math.abs(b.x0 - a.x0) < tol && Math.abs(b.x1 - a.x1) < tol) { g.push(b); used.add(j); }
    }
    if (g.length >= 3) virt.push([Math.min(...g.map((q) => q.x0)), Math.max(...g.map((q) => q.x1)) - 1, g[0].y0, g[g.length - 1].y1, g]);
  });
  for (let i = 0; i < lines.length; i++) if (H[i] || V[i]) lines[i] = 1;
  const wall = lines.slice();
  // share of the height between two rules that a vertical rule covers near column x
  const side = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) { let on = 0; for (let q = Math.max(0, x - 4); q <= Math.min(w - 1, x + 4); q++) on |= V[y * w + q]; n += on; } return n / Math.max(1, y1 - y0); };
  const inner = (x0, x1, y0, y1) => {   // any vertical rule bridging the two rules?
    for (let x = x0 + 5; x < x1 - 5; x++) { let n = 0; for (let y = y0; y < y1; y++) n += V[y * w + x] | V[y * w + x + 1]; if (n > 0.8 * (y1 - y0)) return true; }
    return false;
  };
  for (const [x0, x1, , , g] of virt) {
    const seg = []; for (let i = 1; i < g.length; i++) { const a = g[i - 1].y1, b = g[i].y0; if (b - a > 6) seg.push({ a, b, l: side(x0, a, b) > 0.7, r: side(x1, a, b) > 0.7, in: inner(x0, x1, a, b) }); }
    const ruled = seg.some((q) => q.in || q.l || q.r);
    for (const q of seg) {
      if (ruled && !q.in && !q.l && !q.r) continue;   // white space between two separate tables
      for (let y = q.a - 1; y <= q.b; y++) { if (!q.l) wall[y * w + x0] = 1; if (!q.r) wall[y * w + x1] = 1; }
    }
    for (const q of g) for (let x = x0; x <= x1; x++) if (x < q.x0 || x >= q.x1) wall[q.y0 * w + x] = 1;
  }
  // close pinholes at the joints
  const W2 = wall.slice();
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) if (wall[y * w + x]) {
    const p = y * w + x; W2[p - 1] = W2[p + 1] = W2[p - w] = W2[p + w] = 1;
    if (H[p] && (H[p + 1] !== 1 || H[p - 1] !== 1)) W2[p - 2] = W2[p + 2] = 1;
    if (V[p] && (V[p + w] !== 1 || V[p - w] !== 1)) W2[p - 2 * w] = W2[p + 2 * w] = 1;
  }
  let cells = label(W2, w, h, 0).filter((c) => {
    const cw = c.x1 - c.x0, ch = c.y1 - c.y0;
    return cw >= 9 && ch >= 9 && c.x0 > 0 && c.y0 > 0 && c.x1 < w && c.y1 < h && c.area > 0.8 * cw * ch && c.area < 0.8 * w * h;
  });
  cells = cells.filter((a) => !cells.some((b) => b !== a && b.x0 > a.x0 && b.x1 < a.x1 && b.y0 > a.y0 && b.y1 < a.y1));
  // neighbouring cells form a table
  const par = cells.map((_, i) => i), find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  const T = 9;
  for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
    const a = cells[i], b = cells[j];
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if ((ox > 4 && oy > -T && oy <= 4) || (oy > 4 && ox > -T && ox <= 4)) par[find(i)] = find(j);
  }
  const groups = new Map();
  cells.forEach((c, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); });
  const tables = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const edges = (k0, k1) => {   // cluster cell borders into grid lines
      const v = g.flatMap((c) => [c[k0], c[k1]]).sort((a, b) => a - b), out = [[v[0]]];
      for (const x of v.slice(1)) { const l = out[out.length - 1]; if (x - l[l.length - 1] <= T) l.push(x); else out.push([x]); }
      return out.map((l) => l.reduce((a, b) => a + b, 0) / l.length);
    };
    const ex = edges('x0', 'x1'), ey = edges('y0', 'y1');
    const at = (e, x) => { let b = 0; for (let i = 1; i < e.length; i++) if (Math.abs(e[i] - x) < Math.abs(e[b] - x)) b = i; return b; };
    const cs = g.map((c) => {
      const r = at(ey, c.y0), cc = at(ex, c.x0);
      return { box: [c.x0 * 2, c.y0 * 2, c.x1 * 2, c.y1 * 2], r, c: cc, rs: Math.max(1, at(ey, c.y1) - r), cs: Math.max(1, at(ex, c.x1) - cc) };
    }).sort((a, b) => a.r - b.r || a.c - b.c);
    tables.push({ box: [ex[0] * 2, ey[0] * 2, ex[ex.length - 1] * 2, ey[ey.length - 1] * 2], rows: ey.length - 1, cols: ex.length - 1, cells: cs });
  }
  return { tables: tables.sort((a, b) => a.box[1] - b.box[1]), lines, lw: w, lh: h };
}

/** Paint the ruling lines over with nearby paper colour. */
export function wipeLines(img, T) {
  const { d, w, h } = img, { lines, lw, lh } = T, out = d.slice();
  const on = (x, y) => x >= 0 && y >= 0 && x < lw && y < lh && lines[y * lw + x];
  for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
    if (!(on(x, y) || on(x, y - 1) || on(x - 1, y) || on(x, y + 1) || on(x + 1, y))) continue;
    let bg = 0;
    for (const [dx, dy] of [[-7, 0], [7, 0], [0, -7], [0, 7], [-5, -5], [5, 5]]) {
      const X = x * 2 + dx, Y = y * 2 + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && d[Y * w + X] > bg) bg = d[Y * w + X];
    }
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) out[(y * 2 + a) * w + x * 2 + b] = bg;
  }
  return { d: out, w, h };
}

const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

/** Boxes that sit on the same text row, left to right. */
export function toRows(items) {
  const rows = [];
  for (const it of items.slice().sort((a, b) => (a.box[1] + a.box[3]) - (b.box[1] + b.box[3]))) {
    const cy = (it.box[1] + it.box[3]) / 2, hh = it.box[3] - it.box[1];
    const row = rows.findLast((r) => Math.abs(r.cy - cy) < 0.5 * Math.min(r.h, hh) && !r.items.some((q) => Math.min(q.box[2], it.box[2]) - Math.max(q.box[0], it.box[0]) > 0.5 * hh));
    if (row) { row.items.push(it); row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length; } else rows.push({ cy, h: hh, items: [it] });
  }
  rows.sort((a, b) => a.cy - b.cy).forEach((r) => r.items.sort((a, b) => a.box[0] - b.box[0]));
  return rows.map((r) => r.items);
}

/** Reading order as rows of items; text set in columns is read column by column. */
export function readingOrder(items) {
  if (items.length < 10) return toRows(items);
  const x0 = Math.min(...items.map((i) => i.box[0])), x1 = Math.max(...items.map((i) => i.box[2])), W = x1 - x0;
  let best = null;
  for (let x = x0 + W * 0.25; x < x0 + W * 0.75; x += Math.max(2, W / 200)) {
    const L = items.filter((i) => i.box[2] <= x), R = items.filter((i) => i.box[0] >= x), cross = items.length - L.length - R.length;
    if (L.length < 5 || R.length < 5 || cross > items.length * 0.25 || (best && cross >= best.cross)) continue;
    const ext = (s) => [Math.min(...s.map((i) => i.box[0])), Math.min(...s.map((i) => i.box[1])), Math.max(...s.map((i) => i.box[2])), Math.max(...s.map((i) => i.box[3]))];
    const a = ext(L), b = ext(R), oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    if (oy < 0.5 * Math.min(a[3] - a[1], b[3] - b[1])) continue;
    // columns of running text are filled with long lines; columns of a table are not
    if (med(L.map((i) => i.box[2] - i.box[0])) < 0.62 * (a[2] - a[0]) || med(R.map((i) => i.box[2] - i.box[0])) < 0.62 * (b[2] - b[0])) continue;
    if (Math.min(a[2] - a[0], b[2] - b[0]) < 7 * med(items.map((i) => i.box[3] - i.box[1]))) continue;
    best = { cross, x };
  }
  if (!best) return toRows(items);
  const mid = (i) => (i.box[1] + i.box[3]) / 2;
  const crossing = items.filter((i) => i.box[0] < best.x && i.box[2] > best.x).sort((a, b) => mid(a) - mid(b));
  const rest = items.filter((i) => !crossing.includes(i)), out = [];
  let from = -Infinity;
  for (const c of [...crossing, null]) {
    const to = c ? mid(c) : Infinity, seg = rest.filter((i) => mid(i) > from && mid(i) <= to);
    for (const s of [seg.filter((i) => i.box[2] <= best.x), seg.filter((i) => i.box[0] >= best.x)]) if (s.length) out.push(...readingOrder(s));
    if (c) out.push([c]);
    from = to;
  }
  return out;
}
