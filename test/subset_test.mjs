import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const fontkit = require('@pdf-lib/fontkit');
const { PDFDocument, rgb } = await import('../node_modules/pdf-lib/dist/pdf-lib.esm.js');
const data = fs.readFileSync(process.env.HOME + '/.fonts/NanumGothic.ttf');
const f = fontkit.create(data);
for (const ch of '한글텍회전된') { const g = f.glyphForCodePoint(ch.codePointAt(0)); console.log(ch, g.id, g.constructor.name, g.isComposite ?? '', f.directory.tables.glyf ? 'ttf':''); }
for (const subset of [true, false]) {
  const d = await PDFDocument.create(); d.registerFontkit(fontkit);
  const font = await d.embedFont(data, { subset });
  const p = d.addPage([400, 120]);
  p.drawText('한글 텍스트 상자 회전된 페이지', { x: 10, y: 60, size: 20, font, color: rgb(0,0,0) });
  fs.writeFileSync(`out/sub_${subset}.pdf`, await d.save());
}
