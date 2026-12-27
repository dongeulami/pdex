// Minimal TrueType "glyph stripper".
// Keeps glyph IDs unchanged (so CIDToGIDMap /Identity stays valid) but empties the
// outline data of every glyph that is not needed. This avoids the glyph-renumbering
// bugs of pdf-lib's built-in subsetter while still producing small PDFs.

const KEEP = new Set(['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'prep', 'gasp', 'glyf', 'loca']);

function tag(dv, o) { return String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3)); }

export function faceOffsets(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag(dv, 0) !== 'ttcf') return [0];
  const n = dv.getUint32(8);
  return Array.from({ length: n }, (_, i) => dv.getUint32(12 + i * 4));
}

export function stripTrueType(bytes, glyphIds, faceIndex = 0) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = faceOffsets(bytes)[faceIndex] ?? 0;
  const numTables = dv.getUint16(off + 4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const r = off + 12 + i * 16;
    tables[tag(dv, r)] = { offset: dv.getUint32(r + 8), length: dv.getUint32(r + 12) };
  }
  if (!tables.glyf || !tables.loca || !tables.head || !tables.maxp) throw new Error('not a TrueType-outline font');
  const slice = (t) => bytes.subarray(tables[t].offset, tables[t].offset + tables[t].length);
  const head = slice('head').slice();
  const headDv = new DataView(head.buffer);
  const longLoca = headDv.getInt16(50) === 1;
  const numGlyphs = dv.getUint16(tables.maxp.offset + 4);
  const locaDv = new DataView(bytes.buffer, bytes.byteOffset + tables.loca.offset, tables.loca.length);
  const loca = new Uint32Array(numGlyphs + 1);
  for (let g = 0; g <= numGlyphs; g++) loca[g] = longLoca ? locaDv.getUint32(g * 4) : locaDv.getUint16(g * 2) * 2;
  const glyf = slice('glyf');
  const gdv = new DataView(glyf.buffer, glyf.byteOffset, glyf.byteLength);

  // close the set over composite glyph components
  const keep = new Set([0, ...[...glyphIds].filter((g) => g >= 0 && g < numGlyphs)]);
  const queue = [...keep];
  while (queue.length) {
    const g = queue.pop();
    const s = loca[g], e = loca[g + 1];
    if (e - s < 10) continue;
    if (gdv.getInt16(s) >= 0) continue;
    let p = s + 10;
    for (let guard = 0; guard < 64; guard++) {
      const flags = gdv.getUint16(p); const comp = gdv.getUint16(p + 2);
      if (!keep.has(comp) && comp < numGlyphs) { keep.add(comp); queue.push(comp); }
      p += 4 + (flags & 1 ? 4 : 2);
      if (flags & 8) p += 2; else if (flags & 0x40) p += 4; else if (flags & 0x80) p += 8;
      if (!(flags & 0x20)) break;
    }
  }

  // new glyf + long loca
  let total = 0;
  for (const g of keep) total += ((loca[g + 1] - loca[g]) + 3) & ~3;
  const newGlyf = new Uint8Array(total);
  const newLoca = new Uint8Array((numGlyphs + 1) * 4);
  const nlDv = new DataView(newLoca.buffer);
  let pos = 0;
  for (let g = 0; g < numGlyphs; g++) {
    nlDv.setUint32(g * 4, pos);
    if (keep.has(g)) {
      const s = loca[g], e = loca[g + 1];
      newGlyf.set(glyf.subarray(s, e), pos);
      pos += ((e - s) + 3) & ~3;
    }
  }
  nlDv.setUint32(numGlyphs * 4, pos);
  headDv.setInt16(50, 1);
  headDv.setUint32(8, 0); // checkSumAdjustment

  // post format 3 (drop glyph names)
  let post = null;
  if (tables.post) {
    post = new Uint8Array(32);
    post.set(slice('post').subarray(0, Math.min(32, tables.post.length)));
    new DataView(post.buffer).setUint32(0, 0x00030000);
    for (let i = 16; i < 32; i++) post[i] = 0;
  }

  const out = {};
  for (const t of Object.keys(tables)) if (KEEP.has(t)) out[t] = slice(t);
  out.head = head; out.glyf = newGlyf; out.loca = newLoca;
  if (post) out.post = post;
  return writeSfnt(out);
}

function checksum(data) {
  let sum = 0;
  const padded = data.length % 4 ? (() => { const a = new Uint8Array((data.length + 3) & ~3); a.set(data); return a; })() : data;
  const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  for (let i = 0; i < padded.length; i += 4) sum = (sum + dv.getUint32(i)) >>> 0;
  return sum;
}

function writeSfnt(tables) {
  const tags = Object.keys(tables).sort();
  const n = tags.length;
  let size = 12 + n * 16;
  for (const t of tags) size += (tables[t].length + 3) & ~3;
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, n);
  const es = Math.floor(Math.log2(n));
  dv.setUint16(6, 2 ** es * 16); dv.setUint16(8, es); dv.setUint16(10, n * 16 - 2 ** es * 16);
  let pos = 12 + n * 16;
  tags.forEach((t, i) => {
    const d = tables[t];
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) dv.setUint8(r + k, t.charCodeAt(k));
    dv.setUint32(r + 4, checksum(d));
    dv.setUint32(r + 8, pos);
    dv.setUint32(r + 12, d.length);
    buf.set(d, pos);
    pos += (d.length + 3) & ~3;
  });
  return buf;
}
