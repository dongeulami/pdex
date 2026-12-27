import fs from 'fs';
const { PDFDocument } = await import('../node_modules/pdf-lib/dist/pdf-lib.esm.js');
const out = await PDFDocument.create();
const srcs = ['fixtures/english.pdf', 'fixtures/korean.pdf', 'fixtures/comic.pdf'];
for (let i = 0; i < 40; i++) {
  const d = await PDFDocument.load(fs.readFileSync(srcs[i % 3]));
  const pages = await out.copyPages(d, d.getPageIndices());
  pages.forEach((p) => out.addPage(p));
}
fs.writeFileSync('fixtures/big.pdf', await out.save());
console.log(out.getPageCount());
