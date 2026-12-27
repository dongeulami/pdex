import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const fontkit = require('@pdf-lib/fontkit');
const { analyzeSource, buildPdf, newId } = await import('../src/pdfio.js');

const bytes = new Uint8Array(fs.readFileSync('fixtures/annotated.pdf'));
const info = await analyzeSource(bytes);
console.log('editable', info.editable, 'page0 imported:', info.pages[0].annots.map(a => a.type + ':' + (a.contents||a.text||'')), 'removeRefs', info.pages[0].removeRefs);
console.log('hl quads', JSON.stringify(info.pages[0].annots[0].quads));
const H = 841.89;
const pages = info.pages.map((p, i) => ({ src: 0, index: i, rotation: i === 2 ? 90 : 0, annots: structuredClone(p.annots).map(a => ({...a, dirty:false})) }));
const A = pages[0].annots;
// modify the imported free text, keep the highlight untouched, delete the note
A.find(a => a.type === 'freetext').dirty = true;
pages[0].annots = A.filter(a => a.type !== 'note');
pages[0].annots.push(
  { id: newId(), type: 'highlight', quads: [[58, H-170, 330, H-170, 58, H-152, 330, H-152]], color: [1, .88, .3], opacity: 1 },
  { id: newId(), type: 'underline', quads: [[58, H-194, 300, H-194, 58, H-176, 300, H-176]], color: [1, .23, .19], opacity: 1 },
  { id: newId(), type: 'strikeout', quads: [[58, H-218, 300, H-218, 58, H-200, 300, H-200]], color: [1, .23, .19], opacity: 1 },
  { id: newId(), type: 'ink', paths: [[100, 300, 130, 340, 160, 300, 190, 340, 220, 300]], width: 3, color: [0, .4, 1], opacity: 1 },
  { id: newId(), type: 'square', rect: [250, 280, 350, 340], width: 2, color: [1, .2, .2], fill: [1, 1, .6], opacity: 0.9 },
  { id: newId(), type: 'circle', rect: [370, 280, 470, 340], width: 2, color: [.2, .7, .3], fill: null, opacity: 1 },
  { id: newId(), type: 'line', points: [100, 250, 250, 230], arrow: true, width: 2, color: [1, .5, 0], opacity: 1 },
  { id: newId(), type: 'freetext', rect: [100, 500, 300, 540], text: '한글 텍스트 상자\n두 번째 줄 ABC', fontSize: 14, color: [0, 0, 0], rot: 0, opacity: 1 },
  { id: newId(), type: 'note', rect: [480, 600, 502, 622], contents: '새 메모: 확인 필요', color: [1, .8, .1], opacity: 1 },
);
pages[2].annots.push({ id: newId(), type: 'freetext', rect: [300, 300, 340, 500], text: '회전된 페이지 글', fontSize: 16, color: [0, 0, .6], rot: 90, opacity: 1 });
const font = { data: new Uint8Array(fs.readFileSync(process.env.HOME + '/.fonts/NanumGothic.ttf')), psName: null };
const t0 = Date.now();
const out = await buildPdf([{ bytes, editable: true, imports: info.pages }], pages, { author: 'tester', font, fontkit, images: new Map() });
console.log('built', out.length, 'bytes in', Date.now() - t0, 'ms');
fs.writeFileSync('out/io_out.pdf', out);
