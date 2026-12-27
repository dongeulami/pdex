// PDF reading / writing with pdf-lib.
// Annotations are written as standard PDF annotation objects with explicit
// appearance streams (/AP /N) so Acrobat, Preview, Edge, Chrome, 한PDF etc.
// all draw them identically.
import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFNumber, PDFString,
  PDFHexString, PDFStream, PDFBool, StandardFonts, degrees,
  pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextRenderingMode,
  TextRenderingMode, setCharacterSqueeze, setTextMatrix, showText,
} from '../node_modules/pdf-lib/dist/pdf-lib.esm.js';
import { stripTrueType } from './ttf-strip.js';

export const refKey = (ref) => `${ref.objectNumber} ${ref.generationNumber}`;
const N = (x) => {
  const v = Math.round(x * 1000) / 1000;
  return Object.is(v, -0) ? '0' : String(v);
};
let uid = 0;
export const newId = () => `a${Date.now().toString(36)}${(uid++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ---------------------------------------------------------------- reading
function lookupNum(doc, v) {
  if (v instanceof PDFRef) v = doc.context.lookup(v);
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}
function getNum(doc, d, k) { return lookupNum(doc, d.get(PDFName.of(k))); }
function getArr(doc, d, k) {
  let v = d.get(PDFName.of(k));
  if (v instanceof PDFRef) v = doc.context.lookup(v);
  return v instanceof PDFArray ? v : null;
}
function numArr(doc, arr) { return arr ? arr.asArray().map((x) => lookupNum(doc, x) ?? 0) : null; }
function getStr(doc, d, k) {
  let v = d.get(PDFName.of(k));
  if (v instanceof PDFRef) v = doc.context.lookup(v);
  if (v instanceof PDFString || v instanceof PDFHexString) { try { return v.decodeText(); } catch { return ''; } }
  return '';
}
function getName(doc, d, k) {
  let v = d.get(PDFName.of(k));
  if (v instanceof PDFRef) v = doc.context.lookup(v);
  return v instanceof PDFName ? v.decodeText() : null;
}
function toRgb(c) {
  if (!c || c.length === 0) return null;
  if (c.length === 1) return [c[0], c[0], c[0]];
  if (c.length === 3) return c.slice();
  if (c.length === 4) { const [C, M, Y, K] = c; return [(1 - C) * (1 - K), (1 - M) * (1 - K), (1 - Y) * (1 - K)]; }
  return null;
}
function normRect(r) {
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}
function normQuad(q) {
  // Make order UL, UR, LL, LR for axis-aligned quads (producers disagree on order)
  const pts = [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const axisAligned = new Set(xs.map((x) => x.toFixed(1))).size <= 2 && new Set(ys.map((y) => y.toFixed(1))).size <= 2;
  if (!axisAligned) return q.slice();
  const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  return [x1, y2, x2, y2, x1, y1, x2, y1];
}

function parseAnnot(doc, dict) {
  const sub = getName(doc, dict, 'Subtype');
  const flags = getNum(doc, dict, 'F') || 0;
  if (flags & 2) return null; // hidden
  const rectA = numArr(doc, getArr(doc, dict, 'Rect'));
  if (!rectA || rectA.length !== 4) return null;
  const rect = normRect(rectA);
  const color = toRgb(numArr(doc, getArr(doc, dict, 'C')));
  const opacity = getNum(doc, dict, 'CA') ?? 1;
  const bs = dict.lookup(PDFName.of('BS'));
  let width = bs instanceof PDFDict ? lookupNum(doc, bs.get(PDFName.of('W'))) : undefined;
  if (width === undefined) { const b = numArr(doc, getArr(doc, dict, 'Border')); if (b && b.length >= 3) width = b[2]; }
  if (width === undefined) width = 1;
  const base = {
    id: newId(), contents: getStr(doc, dict, 'Contents'), author: getStr(doc, dict, 'T'),
    opacity, color: color || [0, 0, 0],
  };
  const rd = numArr(doc, getArr(doc, dict, 'RD'));
  const inner = (pad) => rd && rd.length === 4
    ? [rect[0] + rd[0], rect[1] + rd[3], rect[2] - rd[2], rect[3] - rd[1]]
    : [rect[0] + pad, rect[1] + pad, rect[2] - pad, rect[3] - pad];

  switch (sub) {
    case 'Highlight': case 'Underline': case 'StrikeOut': {
      const qp = numArr(doc, getArr(doc, dict, 'QuadPoints'));
      if (!qp || qp.length < 8) return null;
      const quads = [];
      for (let i = 0; i + 8 <= qp.length; i += 8) quads.push(normQuad(qp.slice(i, i + 8)));
      return { ...base, type: sub.toLowerCase(), quads, color: color || [1, 0.85, 0.1] };
    }
    case 'Ink': {
      const il = getArr(doc, dict, 'InkList');
      if (!il) return null;
      const paths = il.asArray().map((p) => numArr(doc, p instanceof PDFRef ? doc.context.lookup(p) : p)).filter((p) => p && p.length >= 2);
      if (!paths.length) return null;
      return { ...base, type: 'ink', paths, width };
    }
    case 'Square': case 'Circle': {
      const fill = toRgb(numArr(doc, getArr(doc, dict, 'IC')));
      return { ...base, type: sub.toLowerCase(), rect: inner(width / 2), width, fill };
    }
    case 'Line': {
      const L = numArr(doc, getArr(doc, dict, 'L'));
      if (!L || L.length !== 4) return null;
      const le = getArr(doc, dict, 'LE');
      const ends = le ? le.asArray().map((x) => (x instanceof PDFName ? x.decodeText() : 'None')) : [];
      return { ...base, type: 'line', points: L, width, arrow: /Arrow/.test(ends[1] || ''), arrowStart: /Arrow/.test(ends[0] || '') };
    }
    case 'FreeText': {
      if (getName(doc, dict, 'IT') === 'FreeTextCallout') return null;
      const da = getStr(doc, dict, 'DA');
      const sizeM = da.match(/([\d.]+)\s+Tf/);
      let fontSize = sizeM ? parseFloat(sizeM[1]) : 12;
      if (!fontSize) fontSize = 12;
      let tcol = [0, 0, 0];
      const rg = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/);
      const g = da.match(/(?:^|\s)([\d.]+)\s+g(?:\s|$)/);
      if (rg) tcol = [+rg[1], +rg[2], +rg[3]]; else if (g) tcol = [+g[1], +g[1], +g[1]];
      const rot = ((getNum(doc, dict, 'Rotate') || 0) % 360 + 360) % 360;
      const fill = toRgb(numArr(doc, getArr(doc, dict, 'IC'))) || null;
      return { ...base, type: 'freetext', rect: inner(0), text: base.contents, fontSize, color: tcol, rot, fill, border: color && width > 0 ? color : null };
    }
    case 'Text': {
      if (dict.get(PDFName.of('IRT'))) return null; // replies are kept as-is
      const x = rect[0], top = rect[3];
      return { ...base, type: 'note', rect: [x, top - 22, x + 22, top], color: color || [1, 0.8, 0.1] };
    }
    default:
      return null;
  }
}

/**
 * Load a source PDF. Returns
 *   { editable, pageCount, pages:[{annots, removeRefs}], displayBytes }
 * displayBytes has the imported annotations removed, so pdf.js does not draw
 * them twice (we draw editable versions ourselves).
 */
export async function analyzeSource(bytes) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch (e) {
    return { editable: false, reason: e?.message || String(e), pages: null, displayBytes: bytes };
  }
  if (doc.isEncrypted) return { editable: false, reason: 'encrypted', pages: null, displayBytes: bytes };
  const pages = doc.getPages();
  let any = false;
  const out = pages.map((page) => {
    const annots = []; const removeRefs = [];
    const arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (arr) {
      const keep = [];
      for (let i = 0; i < arr.size(); i++) {
        const ref = arr.get(i);
        const dict = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
        let parsed = null;
        if (ref instanceof PDFRef && dict instanceof PDFDict) {
          try { parsed = parseAnnot(doc, dict); } catch { parsed = null; }
        }
        if (parsed) {
          parsed.srcRef = refKey(ref);
          // without an appearance stream every viewer improvises the look -> always rewrite
          if (!(dict.get(PDFName.of('AP')) )) parsed.noAP = true;
          annots.push(parsed);
          removeRefs.push(refKey(ref));
          const pop = dict.get(PDFName.of('Popup'));
          if (pop instanceof PDFRef) removeRefs.push(refKey(pop));
        } else keep.push(ref);
      }
      if (annots.length) {
        any = true;
        const popupSet = new Set(removeRefs);
        const filtered = keep.filter((r) => !(r instanceof PDFRef && popupSet.has(refKey(r))));
        page.node.set(PDFName.of('Annots'), doc.context.obj(filtered));
      }
    }
    return { annots, removeRefs };
  });
  let displayBytes = bytes;
  if (any) displayBytes = await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  return { editable: true, pages: out, displayBytes };
}

export async function makeBlankPdf(width, height) {
  const d = await PDFDocument.create();
  d.addPage([width, height]);
  return d.save();
}

// ---------------------------------------------------------------- geometry for appearance
function bboxOfPoints(pts, pad) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x1 = Math.min(x1, pts[i]); x2 = Math.max(x2, pts[i]);
    y1 = Math.min(y1, pts[i + 1]); y2 = Math.max(y2, pts[i + 1]);
  }
  return [x1 - pad, y1 - pad, x2 + pad, y2 + pad];
}

// Smooth polyline -> PDF path ops (quadratic midpoints converted to cubic)
export function smoothPathOps(p) {
  const n = p.length / 2;
  if (n === 1) return `${N(p[0])} ${N(p[1])} m ${N(p[0] + 0.01)} ${N(p[1])} l`;
  if (n === 2) return `${N(p[0])} ${N(p[1])} m ${N(p[2])} ${N(p[3])} l`;
  let s = `${N(p[0])} ${N(p[1])} m `;
  let px = p[0], py = p[1];
  let mx = (p[0] + p[2]) / 2, my = (p[1] + p[3]) / 2;
  s += `${N(mx)} ${N(my)} l `;
  px = mx; py = my;
  for (let i = 1; i < n - 1; i++) {
    const cx = p[i * 2], cy = p[i * 2 + 1];
    const ex = (p[i * 2] + p[i * 2 + 2]) / 2, ey = (p[i * 2 + 1] + p[i * 2 + 3]) / 2;
    const c1x = px + (2 / 3) * (cx - px), c1y = py + (2 / 3) * (cy - py);
    const c2x = ex + (2 / 3) * (cx - ex), c2y = ey + (2 / 3) * (cy - ey);
    s += `${N(c1x)} ${N(c1y)} ${N(c2x)} ${N(c2y)} ${N(ex)} ${N(ey)} c `;
    px = ex; py = ey;
  }
  s += `${N(p[p.length - 2])} ${N(p[p.length - 1])} l`;
  return s;
}

function ellipseOps(x1, y1, x2, y2) {
  const k = 0.5522847498;
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, rx = (x2 - x1) / 2, ry = (y2 - y1) / 2;
  return `${N(cx + rx)} ${N(cy)} m `
    + `${N(cx + rx)} ${N(cy + k * ry)} ${N(cx + k * rx)} ${N(cy + ry)} ${N(cx)} ${N(cy + ry)} c `
    + `${N(cx - k * rx)} ${N(cy + ry)} ${N(cx - rx)} ${N(cy + k * ry)} ${N(cx - rx)} ${N(cy)} c `
    + `${N(cx - rx)} ${N(cy - k * ry)} ${N(cx - k * rx)} ${N(cy - ry)} ${N(cx)} ${N(cy - ry)} c `
    + `${N(cx + k * rx)} ${N(cy - ry)} ${N(cx + rx)} ${N(cy - k * ry)} ${N(cx + rx)} ${N(cy)} c h`;
}

export function arrowHead(x1, y1, x2, y2, w) {
  const len = Math.max(6, w * 4.5);
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const a1 = ang + Math.PI * 0.84, a2 = ang - Math.PI * 0.84;
  return [x2 + Math.cos(a1) * len, y2 + Math.sin(a1) * len, x2, y2, x2 + Math.cos(a2) * len, y2 + Math.sin(a2) * len];
}

const rgbOp = (c, op) => `${N(c[0])} ${N(c[1])} ${N(c[2])} ${op}`;

// Local frame of a rotated text box: right/up unit vectors in user space
export function textFrame(rect, rot) {
  const r = (rot * Math.PI) / 180;
  const right = [Math.cos(r), Math.sin(r)];
  const up = [-Math.sin(r), Math.cos(r)];
  const corners = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]]];
  const dot = (p, v) => p[0] * v[0] + p[1] * v[1];
  let tl = corners[0], best = Infinity;
  for (const c of corners) { const s = dot(c, right) - dot(c, up); if (s < best - 1e-6) { best = s; tl = c; } }
  const w = Math.abs(rot % 180 === 0 ? rect[2] - rect[0] : rect[3] - rect[1]);
  const h = Math.abs(rot % 180 === 0 ? rect[3] - rect[1] : rect[2] - rect[0]);
  return { tl, right, up, w, h };
}

export const TEXT_PAD = 4;
export function rectFromFrame(tl, rot, w, h) {
  const r = (rot * Math.PI) / 180;
  const right = [Math.cos(r), Math.sin(r)], up = [-Math.sin(r), Math.cos(r)];
  const pts = [tl, [tl[0] + right[0] * w, tl[1] + right[1] * w], [tl[0] - up[0] * h, tl[1] - up[1] * h],
    [tl[0] + right[0] * w - up[0] * h, tl[1] + right[1] * w - up[1] * h]];
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
export const LINE_GAP = 1.25;

// ---------------------------------------------------------------- writing
function makeStream(doc, content, bbox, resources) {
  const dict = { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: bbox.map((v) => Math.round(v * 1000) / 1000) };
  if (resources) dict.Resources = resources;
  return doc.context.register(doc.context.flateStream(content, dict));
}

function gsResource(doc, opacity, multiply) {
  const gs = { Type: 'ExtGState', CA: opacity, ca: opacity };
  if (multiply) gs.BM = 'Multiply';
  return { ExtGState: { GS0: doc.context.obj(gs) } };
}

function pdfDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  return `D:${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(tz) / 60))}'${pad(Math.abs(tz) % 60)}'`;
}

const NOTE_ICON = (x, y, s, c) => {
  // speech-bubble note icon drawn inside [x, y, x+s, y+s]
  const k = s / 22;
  const P = (px, py) => `${N(x + px * k)} ${N(y + py * k)}`;
  const dark = c.map((v) => v * 0.55);
  return `q ${rgbOp(c, 'rg')} ${rgbOp(dark, 'RG')} ${N(0.9 * k)} w 1 j `
    + `${P(4, 21)} m ${P(18, 21)} l ${P(20.5, 21)} ${P(21, 20.5)} ${P(21, 18)} c ${P(21, 9)} l `
    + `${P(21, 6.5)} ${P(20.5, 6)} ${P(18, 6)} c ${P(9, 6)} l ${P(4.5, 1.5)} l ${P(5, 6)} l ${P(4, 6)} l `
    + `${P(1.5, 6)} ${P(1, 6.5)} ${P(1, 9)} c ${P(1, 18)} l ${P(1, 20.5)} ${P(1.5, 21)} ${P(4, 21)} c b `
    + `${N(1.1 * k)} w 1 J ${P(5, 16.5)} m ${P(17, 16.5)} l ${P(5, 13.5)} m ${P(17, 13.5)} l ${P(5, 10.5)} m ${P(13, 10.5)} l S Q`;
};

function buildAnnotation(doc, a, ctx) {
  const { context } = doc;
  const now = pdfDate();
  const common = {
    Type: 'Annot',
    F: 4,
    NM: PDFHexString.fromText(a.id),
    M: PDFString.of(now),
    T: PDFHexString.fromText(a.author || ctx.author || ''),
  };
  if (a.contents) common.Contents = PDFHexString.fromText(a.contents);
  const color = a.color || [0, 0, 0];
  const op = a.opacity ?? 1;
  let dict, content, rect, res;

  switch (a.type) {
    case 'highlight': case 'underline': case 'strikeout': {
      const all = a.quads.flat();
      rect = bboxOfPoints(all, 1);
      if (a.type === 'highlight') {
        content = `/GS0 gs ${rgbOp(color, 'rg')} ` + a.quads.map((q) =>
          `${N(q[0])} ${N(q[1])} m ${N(q[2])} ${N(q[3])} l ${N(q[6])} ${N(q[7])} l ${N(q[4])} ${N(q[5])} l h f`).join(' ');
        res = gsResource(doc, op, true);
      } else {
        content = `/GS0 gs ${rgbOp(color, 'RG')} 0 J ` + a.quads.map((q) => {
          const ux = q[0] - q[4], uy = q[1] - q[5];           // LL -> UL
          const h = Math.hypot(ux, uy) || 1;
          const t = a.type === 'underline' ? 0.07 : 0.46;
          const lw = Math.max(0.6, h * 0.065);
          const sx = q[4] + ux * t, sy = q[5] + uy * t, ex = q[6] + ux * t, ey = q[7] + uy * t;
          return `${N(lw)} w ${N(sx)} ${N(sy)} m ${N(ex)} ${N(ey)} l S`;
        }).join(' ');
        res = gsResource(doc, op, false);
      }
      dict = {
        ...common,
        Subtype: a.type === 'highlight' ? 'Highlight' : a.type === 'underline' ? 'Underline' : 'StrikeOut',
        QuadPoints: all, C: color, CA: op,
      };
      break;
    }
    case 'ink': {
      const all = a.paths.flat();
      rect = bboxOfPoints(all, a.width / 2 + 1);
      content = `/GS0 gs ${rgbOp(color, 'RG')} ${N(a.width)} w 1 J 1 j ` + a.paths.map((p) => `${smoothPathOps(p)} S`).join(' ');
      res = gsResource(doc, op, false);
      dict = { ...common, Subtype: 'Ink', InkList: a.paths, C: color, CA: op, BS: { W: a.width, S: 'S' } };
      break;
    }
    case 'square': case 'circle': {
      const [x1, y1, x2, y2] = normRect(a.rect);
      const hw = a.width / 2;
      rect = [x1 - hw, y1 - hw, x2 + hw, y2 + hw];
      const path = a.type === 'square' ? `${N(x1)} ${N(y1)} ${N(x2 - x1)} ${N(y2 - y1)} re` : ellipseOps(x1, y1, x2, y2);
      const paint = a.fill ? (a.width > 0 ? 'B' : 'f') : 'S';
      content = `/GS0 gs ${rgbOp(color, 'RG')} ${a.fill ? rgbOp(a.fill, 'rg') + ' ' : ''}${N(a.width)} w 0 j ${path} ${paint}`;
      res = gsResource(doc, op, false);
      dict = { ...common, Subtype: a.type === 'square' ? 'Square' : 'Circle', C: color, CA: op, BS: { W: a.width, S: 'S' }, RD: [hw, hw, hw, hw] };
      if (a.fill) dict.IC = a.fill;
      break;
    }
    case 'line': {
      const [x1, y1, x2, y2] = a.points;
      let pts = [x1, y1, x2, y2];
      let ops = `${N(x1)} ${N(y1)} m ${N(x2)} ${N(y2)} l S`;
      if (a.arrow) { const h = arrowHead(x1, y1, x2, y2, a.width); pts = pts.concat(h); ops += ` ${N(h[0])} ${N(h[1])} m ${N(h[2])} ${N(h[3])} l ${N(h[4])} ${N(h[5])} l S`; }
      if (a.arrowStart) { const h = arrowHead(x2, y2, x1, y1, a.width); pts = pts.concat(h); ops += ` ${N(h[0])} ${N(h[1])} m ${N(h[2])} ${N(h[3])} l ${N(h[4])} ${N(h[5])} l S`; }
      rect = bboxOfPoints(pts, a.width + 2);
      content = `/GS0 gs ${rgbOp(color, 'RG')} ${N(a.width)} w 1 J 1 j ${ops}`;
      res = gsResource(doc, op, false);
      dict = { ...common, Subtype: 'Line', L: a.points, C: color, CA: op, BS: { W: a.width, S: 'S' }, LE: [a.arrowStart ? 'OpenArrow' : 'None', a.arrow ? 'OpenArrow' : 'None'] };
      break;
    }
    case 'freetext': {
      let r = normRect(a.rect);
      const rot = a.rot || 0;
      let f = textFrame(r, rot);
      const lines = (a.text || '').split('\n');
      const size = a.fontSize;
      const font = ctx.pickFont(a.text || '');
      if (font) {
        // grow the box if the embedded font is wider than the on-screen font
        const need = Math.max(0, ...lines.map((l) => (l ? font.widthOfTextAtSize(l, size) : 0))) + TEXT_PAD * 2 + 1;
        if (need > f.w + 0.5) { r = rectFromFrame(f.tl, rot, need, f.h); f = textFrame(r, rot); }
      }
      rect = r;
      const cos = f.right[0], sin = f.right[1];
      let body = '';
      if (a.fill) {
        body += `q /GS0 gs ${rgbOp(a.fill, 'rg')} ${N(r[0])} ${N(r[1])} ${N(r[2] - r[0])} ${N(r[3] - r[1])} re f Q `;
      }
      if (a.border) {
        body += `q ${rgbOp(a.border, 'RG')} 1 w ${N(r[0] + 0.5)} ${N(r[1] + 0.5)} ${N(r[2] - r[0] - 1)} ${N(r[3] - r[1] - 1)} re S Q `;
      }
      if (font) {
        body += `q /GS0 gs BT /F1 ${N(size)} Tf ${rgbOp(color, 'rg')} `;
        const ascent = size * 0.88;
        lines.forEach((line, i) => {
          const dy = TEXT_PAD + ascent + i * size * LINE_GAP;
          const ox = f.tl[0] + f.right[0] * TEXT_PAD - f.up[0] * dy;
          const oy = f.tl[1] + f.right[1] * TEXT_PAD - f.up[1] * dy;
          if (!line) return;
          const enc = font.encodeText(line);
          body += `${N(cos)} ${N(sin)} ${N(-sin)} ${N(cos)} ${N(ox)} ${N(oy)} Tm ${enc.toString()} Tj `;
        });
        body += 'ET Q';
        res = { ...gsResource(doc, op, false), Font: { F1: font.ref } };
      } else if (ctx.rasterize) {
        // last-resort fallback: draw the text as an image
        const img = ctx.rasterize(a);
        if (img) {
          const imgObj = ctx.embedRaster(img);
          const sx = f.w, sy = f.h;
          // image local space -> user space via text frame
          const a1 = f.right[0] * sx, b1 = f.right[1] * sx, c1 = f.up[0] * sy, d1 = f.up[1] * sy;
          const ex = f.tl[0] - f.up[0] * f.h, ey = f.tl[1] - f.up[1] * f.h;
          body += `q /GS0 gs ${N(a1)} ${N(b1)} ${N(c1)} ${N(d1)} ${N(ex)} ${N(ey)} cm /Im0 Do Q`;
          res = { ...gsResource(doc, op, false), XObject: { Im0: imgObj.ref } };
        }
      }
      content = body;
      const da = `/Helv ${N(size)} Tf ${rgbOp(color, 'rg')}`;
      dict = {
        ...common, Subtype: 'FreeText', Contents: PDFHexString.fromText(a.text || ''),
        DA: PDFString.of(da),
        DS: PDFString.of(`font: ${N(size)}pt sans-serif; color: #${color.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`),
        CA: op, BS: { W: a.border ? 1 : 0 }, Q: 0,
      };
      if (a.border) dict.C = a.border;
      if (a.fill) dict.IC = a.fill;
      if (rot) dict.Rotate = rot;
      break;
    }
    case 'note': {
      const [x1, y1, x2, y2] = normRect(a.rect);
      rect = [x1, y1, x2, y2];
      content = NOTE_ICON(x1, y1, Math.min(x2 - x1, y2 - y1), color);
      dict = { ...common, Subtype: 'Text', Name: 'Comment', C: color, Open: false, F: 4 | 8 | 16 };
      break;
    }
    case 'stamp': {
      const [x1, y1, x2, y2] = normRect(a.rect);
      rect = [x1, y1, x2, y2];
      const img = ctx.images.get(a.imageKey);
      if (!img) return null;
      const rot = a.rot || 0;
      const f = textFrame(rect, rot);
      const a1 = f.right[0] * f.w, b1 = f.right[1] * f.w, c1 = f.up[0] * f.h, d1 = f.up[1] * f.h;
      const ex = f.tl[0] - f.up[0] * f.h, ey = f.tl[1] - f.up[1] * f.h;
      content = `q /GS0 gs ${N(a1)} ${N(b1)} ${N(c1)} ${N(d1)} ${N(ex)} ${N(ey)} cm /Im0 Do Q`;
      res = { ...gsResource(doc, op, false), XObject: { Im0: img.ref } };
      dict = { ...common, Subtype: 'Stamp', Name: 'Image', CA: op };
      if (rot) dict.Rotate = rot;
      break;
    }
    default:
      return null;
  }
  dict.Rect = rect.map((v) => Math.round(v * 1000) / 1000);
  dict.CreationDate = PDFString.of(a.created || now);
  const apRef = makeStream(doc, content, dict.Rect, res ? context.obj(res) : undefined);
  const obj = context.obj(dict);
  obj.set(PDFName.of('AP'), context.obj({ N: apRef }));
  // strings that context.obj would turn into names must stay strings
  return context.register(obj);
}

function prune(doc) {
  // Drop objects no longer reachable from the trailer (e.g. deleted pages),
  // so removed content really leaves the file.
  const { context } = doc;
  const seen = new Set();
  const stack = [];
  const ti = context.trailerInfo;
  for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (ti[k]) stack.push(ti[k]);
  while (stack.length) {
    const o = stack.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      const key = refKey(o);
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(context.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(refKey(ref))) context.delete(ref);
  }
}

/**
 * Build the output PDF.
 *  sources: [{ bytes, editable, imports:[{removeRefs}] }]
 *  pages:   [{ src, index, rotation, annots }]
 *  opts:    { regenerateAll, author, font:{data, psName}, fontkit, rasterize, images:Map }
 */
export async function buildPdf(sources, pages, opts = {}) {
  const loaded = new Map();
  const load = async (i) => {
    if (!loaded.has(i)) loaded.set(i, await PDFDocument.load(sources[i].bytes, { updateMetadata: false, throwOnInvalidObject: false }));
    return loaded.get(i);
  };
  const baseIndex = 0;
  const base = await load(baseIndex);
  base.setModificationDate(new Date());
  base.setProducer('pdex');
  if (opts.meta) {
    const info = base.getInfoDict();
    const set = (key, val, fn) => {
      const v = (val ?? '').trim();
      if (v) fn(v); else info.delete(PDFName.of(key));
    };
    set('Title', opts.meta.title, (v) => base.setTitle(v));
    set('Author', opts.meta.author, (v) => base.setAuthor(v));
    set('Subject', opts.meta.subject, (v) => base.setSubject(v));
    set('Keywords', opts.meta.keywords, (v) => base.setKeywords([v]));
    // an XMP packet would still carry the old values and some readers prefer it over /Info
    base.catalog.delete(PDFName.of('Metadata'));
  }

  // 1) strip imported annotations that will be rewritten or were deleted
  const usedBySource = new Map();
  pages.forEach((p) => { if (!usedBySource.has(p.src)) usedBySource.set(p.src, new Set()); usedBySource.get(p.src).add(p.index); });
  usedBySource.set(baseIndex, usedBySource.get(baseIndex) || new Set());
  const keepRefs = new Set();
  for (const p of pages) for (const a of p.annots) if (a.srcRef && !a.dirty && !a.noAP && !opts.regenerateAll) keepRefs.add(`${p.src}:${a.srcRef}`);
  for (const [si] of usedBySource) {
    const src = sources[si];
    if (!src.editable || !src.imports) continue;
    const d = await load(si);
    const dPages = d.getPages();
    src.imports.forEach((imp, pi) => {
      if (!imp.removeRefs.length) return;
      const pg = dPages[pi]; if (!pg) return;
      const arr = pg.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!arr) return;
      const keepAnnots = new Set();
      // a kept annotation keeps its popup too
      for (const r of imp.removeRefs) if (keepRefs.has(`${si}:${r}`)) {
        keepAnnots.add(r);
        const dict = d.context.lookup(PDFRef.of(...r.split(' ').map(Number)));
        const pop = dict instanceof PDFDict ? dict.get(PDFName.of('Popup')) : null;
        if (pop instanceof PDFRef) keepAnnots.add(refKey(pop));
      }
      const remove = new Set(imp.removeRefs.filter((r) => !keepAnnots.has(r)));
      const filtered = arr.asArray().filter((r) => !(r instanceof PDFRef && remove.has(refKey(r))));
      pg.node.set(PDFName.of('Annots'), d.context.obj(filtered));
    });
  }

  // 2) assemble pages in order
  const basePages = base.getPages();
  for (let i = base.getPageCount() - 1; i >= 0; i--) base.removePage(i);
  const copied = new Map(); // `${src}:${index}` -> PDFPage
  for (const [si, idxSet] of usedBySource) {
    if (si === baseIndex) continue;
    const d = await load(si);
    const idx = [...idxSet];
    const cp = await base.copyPages(d, idx);
    idx.forEach((ix, k) => copied.set(`${si}:${ix}`, cp[k]));
  }
  const usedBase = new Set();
  const outPages = [];
  for (const p of pages) {
    let page;
    if (p.src === baseIndex) {
      if (usedBase.has(p.index)) {
        const [dup] = await base.copyPages(await PDFDocument.load(sources[baseIndex].bytes, { updateMetadata: false }), [p.index]);
        page = dup;
      } else { page = basePages[p.index]; usedBase.add(p.index); }
    } else page = copied.get(`${p.src}:${p.index}`);
    base.addPage(page);
    page.setRotation(degrees(((p.rotation % 360) + 360) % 360));
    outPages.push(page);
  }

  // 2b) redaction: rebuild marked pages from the painted image; drop every object of the old page
  const flattened = new Set();
  const droppedAnnots = new Set();
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!p.flatten) continue;
    const page = outPages[i];
    const node = page.node;
    node.normalize();   // pdf-lib's own bookkeeping first, so it never touches the old resources again
    const old = node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (old) for (const r of old.asArray()) if (r instanceof PDFRef) droppedAnnots.add(refKey(r));
    for (const k of ['Contents', 'Resources', 'Annots', 'StructParents', 'Thumb', 'PieceInfo', 'Metadata', 'B', 'AA', 'Tabs', 'LastModified', 'SeparationInfo', 'VP', 'Group'])
      node.delete(PDFName.of(k));
    node.set(PDFName.of('Resources'), base.context.obj({ Font: {}, XObject: {}, ExtGState: {} }));
    node.set(PDFName.of('Contents'), base.context.obj([]));
    const [x0, y0, x1, y1] = p.flatten.view;
    for (const k of ['MediaBox', 'CropBox']) node.set(PDFName.of(k), base.context.obj([x0, y0, x1, y1]));
    for (const k of ['BleedBox', 'TrimBox', 'ArtBox']) node.delete(PDFName.of(k));
    const img = await base.embedJpg(p.flatten.jpg);
    page.drawImage(img, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    flattened.add(i);
  }
  if (flattened.size) {
    // form fields whose widgets lived on those pages
    const acro = base.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
    const fields = acro?.lookupMaybe(PDFName.of('Fields'), PDFArray);
    if (fields) {
      const keep = (ref) => {
        if (!(ref instanceof PDFRef)) return true;
        if (droppedAnnots.has(refKey(ref))) return false;
        const d = base.context.lookup(ref);
        const kids = d instanceof PDFDict ? d.lookupMaybe(PDFName.of('Kids'), PDFArray) : null;
        if (!kids) return true;
        const left = kids.asArray().filter(keep);
        if (!left.length) return false;
        d.set(PDFName.of('Kids'), base.context.obj(left));
        return true;
      };
      acro.set(PDFName.of('Fields'), base.context.obj(fields.asArray().filter(keep)));
    }
    // the structure tree can quote the removed text (ActualText, Alt): drop the tags altogether
    base.catalog.delete(PDFName.of('StructTreeRoot'));
    base.catalog.delete(PDFName.of('MarkInfo'));
    for (const pg of base.getPages()) pg.node.delete(PDFName.of('StructParents'));
  }

  // 3) fonts / images needed by new annotations
  let koreanFont = null, helv = null;
  const needsWrite = (a) => !a.srcRef || a.dirty || a.noAP || opts.regenerateAll;
  const writes = (p, a) => a.type !== 'redact' && (p.flatten || needsWrite(a));
  const texts = pages.flatMap((p) => p.annots.filter((a) => a.type === 'freetext' && writes(p, a)).map((a) => a.text || ''));
  const ocrTexts = pages.flatMap((p) => (p.ocr ? p.ocr.lines.flatMap((l) => l.words.map((w) => w.t)) : []));
  if (ocrTexts.length) texts.push(ocrTexts.join(' '));
  if (texts.length) {
    const nonLatin = texts.some((t) => /[^\u0000-\u00ff]/.test(t));
    if (nonLatin && opts.font && opts.fontkit) {
      try {
        const psName = opts.font.psName;
        const fk = opts.fontkit;
        let face = fk.create(opts.font.data);
        let faceIndex = 0;
        if (face && face.fonts) {
          const fonts = face.fonts;
          faceIndex = Math.max(0, psName ? fonts.findIndex((f) => f.postscriptName === psName) : 0);
          face = fonts[faceIndex];
        }
        if (!face?.directory?.tables?.glyf) throw new Error('font is not TrueType');
        const gids = new Set();
        for (const t of texts) for (const ch of t) if (ch !== '\n') gids.add(face.glyphForCodePoint(ch.codePointAt(0)).id);
        const stripped = stripTrueType(opts.font.data, gids, faceIndex);
        base.registerFontkit(fk);
        koreanFont = await base.embedFont(stripped, { subset: false });
      } catch (e) { console.warn('font embed failed', e); koreanFont = null; }
    }
    helv = await base.embedFont(StandardFonts.Helvetica);
  }
  const images = new Map();
  for (const p of pages) for (const a of p.annots) {
    if (a.type === 'stamp' && writes(p, a) && !images.has(a.imageKey)) {
      const im = opts.images?.get(a.imageKey);
      if (im) images.set(a.imageKey, im.type === 'png' ? await base.embedPng(im.data) : await base.embedJpg(im.data));
    }
  }
  const ctx = {
    author: opts.author,
    images,
    pickFont: (text) => {
      if (!/[^\u0000-\u00ff]/.test(text)) {
        try { helv.encodeText(text); return helv; } catch { /* fall through */ }
      }
      return koreanFont;
    },
    rasterize: opts.rasterize,
    embedRaster: (pngBytes) => { throw new Error('async'); },
  };
  // pre-embed rasterized fallbacks (rare: no Korean font on system)
  const rasters = new Map();
  if (!koreanFont && opts.rasterize) {
    for (const p of pages) for (const a of p.annots) {
      if (a.type === 'freetext' && writes(p, a) && /[^\u0000-\u00ff]/.test(a.text || '')) {
        const png = await opts.rasterize(a);
        if (png) rasters.set(a.id, await base.embedPng(png));
      }
    }
  }
  ctx.rasterize = (a) => (rasters.has(a.id) ? a.id : null);
  ctx.embedRaster = (id) => rasters.get(id);

  // 4) write annotations
  pages.forEach((p, i) => {
    const page = outPages[i];
    const fresh = [];
    for (const a of p.annots) {
      if (!writes(p, a)) continue;
      const ref = buildAnnotation(base, a, ctx);
      if (ref) fresh.push(ref);
    }
    if (!fresh.length) return;
    let arr = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!arr) { arr = base.context.obj([]); page.node.set(PDFName.of('Annots'), arr); }
    fresh.forEach((r) => {
      arr.push(r);
      const d = base.context.lookup(r);
      d.set(PDFName.of('P'), page.ref);
    });
  });

  // 5) OCR: invisible text (render mode 3) so the scan becomes selectable & searchable everywhere
  pages.forEach((p, i) => {
    if (!p.ocr || !p.ocr.lines.length) return;
    const page = outPages[i];
    const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
    const keys = new Map();
    const keyFor = (font) => {
      if (!keys.has(font)) keys.set(font, page.node.newFontDictionary(font === koreanFont ? 'OCRK' : 'OCRH', font.ref));
      return keys.get(font);
    };
    for (const ln of p.ocr.lines) for (const [wi, w] of ln.words.entries()) {
      const font = ctx.pickFont(w.t);
      if (!font) continue;
      let enc;
      // write the space after a word too: some extractors don't infer it from the gap
      try { enc = font.encodeText(ln.sep != null && wi < ln.words.length - 1 ? `${w.t} ` : w.t); } catch { continue; }
      const f = textFrame(w.r, w.rot ?? p.ocr.rot ?? 0);
      if (ln.sep != null && ln.words.length > 1) {
        // one common baseline per line: on slightly tilted scans, text extractors otherwise break the line apart
        const fs = ln.words.map((q) => textFrame(q.r, p.ocr.rot || 0));
        const lv = (q) => q.tl[0] * q.up[0] + q.tl[1] * q.up[1];
        const d = fs.reduce((a, q) => a + lv(q), 0) / fs.length - lv(f);
        if (Math.abs(d) < f.h * 0.75) f.tl = [f.tl[0] + f.up[0] * d, f.tl[1] + f.up[1] * d];
      }
      const size = Math.max(1, f.h * 0.82);
      const natural = font.widthOfTextAtSize(w.t, size) || 1;
      const bx = f.tl[0] - f.up[0] * f.h, by = f.tl[1] - f.up[1] * f.h;
      const ox = bx + f.up[0] * f.h * 0.2, oy = by + f.up[1] * f.h * 0.2;
      ops.push(
        setFontAndSize(keyFor(font), size),
        setCharacterSqueeze(Math.max(1, Math.min(1000, (f.w / natural) * 100))),
        setTextMatrix(f.right[0], f.right[1], f.up[0], f.up[1], ox, oy),
        showText(enc),
      );
    }
    ops.push(endText(), popGraphicsState());
    page.pushOperators(...ops);
  });

  prune(base);
  return base.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
}

export { PDFDocument };
