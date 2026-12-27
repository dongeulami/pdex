import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const fontkit = require('@pdf-lib/fontkit');
const { analyzeSource, buildPdf } = await import('../src/pdfio.js');
const font = { data: new Uint8Array(fs.readFileSync(process.env.HOME + '/.fonts/NanumGothic.ttf')), psName: null };
const bytes = new Uint8Array(fs.readFileSync('fixtures/annotated.pdf'));
const info = await analyzeSource(bytes);
const pages = info.pages.map((p, i) => ({ src: 0, index: i, rotation: 0, annots: structuredClone(p.annots).map(a => ({ ...a, dirty: false })) }));
for (const [name, regen] of [['plain', false], ['compat', true]]) {
  const out = await buildPdf([{ bytes, editable: true, imports: info.pages }], pages, { font, fontkit, regenerateAll: regen, images: new Map() });
  fs.writeFileSync(`out/${name}.pdf`, out);
  // round trip: re-open and make sure nothing is lost or duplicated
  const again = await analyzeSource(out);
  console.log(name, 'annots after reopen:', again.pages[0].annots.map(a => a.type).join(','), '| noAP left:', again.pages[0].annots.filter(a => a.noAP).length);
}
