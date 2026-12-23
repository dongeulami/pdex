const T = require('tesseract.js');
(async () => {
  const w = await T.createWorker(['kor', 'eng'], 1, { langPath: __dirname + '/../src/vendor/tessdata', cacheMethod: 'none', gzip: true });
  await w.setParameters({ preserve_interword_spaces: '1' });
  const { data } = await w.recognize('out/scan-000.png', {}, { blocks: true });
  for (const b of data.blocks) for (const p of b.paragraphs) for (const l of p.lines) {
    const ws = l.words; const h = l.bbox.y1 - l.bbox.y0;
    console.log(ws.map((x, i) => x.text + (i < ws.length - 1 ? `(${ws[i + 1].bbox.x0 - x.bbox.x1})` : '')).join(' '), ' h=', h);
  }
  await w.terminate();
})();
