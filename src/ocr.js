// OCR (문자 인식) with tesseract.js — runs fully offline with bundled Korean + English data.
import Tesseract from '../node_modules/tesseract.js/dist/tesseract.esm.min.js';

const base = (p) => new URL(p, import.meta.url).href;
let workerPromise = null;
let progressCb = null;
let idleTimer = null;
// free the engine's memory (~100 MB) when OCR has not been used for a minute
function armIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(() => { terminateWorker(); }, 60000); }

export function getWorker() {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker(['kor', 'eng'], 1 /* LSTM */, {
      workerPath: base('../node_modules/tesseract.js/dist/worker.min.js'),
      corePath: base('../node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js'),
      langPath: base('./vendor/tessdata'),
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none',
      logger: (m) => { if (m.status === 'recognizing text' && progressCb) progressCb(m.progress); },
    }).then(async (w) => {
      // keep Korean words together and preserve inter-word spaces
      await w.setParameters({ preserve_interword_spaces: '1' });
      return w;
    }).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

export async function terminateWorker() {
  if (!workerPromise) return;
  try { (await workerPromise).terminate(); } catch {}
  workerPromise = null;
}

/**
 * Recognise one rendered page image.
 * Returns lines: [{ words: [{ t, box:[x0,y0,x1,y1] (image px), conf }] }]
 */
export async function recognizeCanvas(canvas, onProgress) {
  clearTimeout(idleTimer);
  const w = await getWorker();
  progressCb = onProgress;
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  try {
    const { data } = await w.recognize(blob, {}, { blocks: true, text: false });
    const lines = [];
    for (const b of data.blocks || []) {
      for (const par of b.paragraphs || []) {
        for (const ln of par.lines || []) {
          const words = (ln.words || [])
            .filter((wd) => wd.text && wd.text.trim() && wd.confidence > 35)
            .map((wd) => ({ t: wd.text.trim(), box: [wd.bbox.x0, wd.bbox.y0, wd.bbox.x1, wd.bbox.y1], conf: Math.round(wd.confidence) }));
          if (words.length) lines.push({ words: mergeHangul(words) });
        }
      }
    }
    return lines;
  } finally { progressCb = null; armIdle(); }
}

// Tesseract often reports every Hangul syllable as a separate word. Glue neighbours whose gap is
// much narrower than a real space, so copied text reads "아시아의 인구" instead of "아 시 아 의 인구".
const HANGUL = /[\u3131-\u318e\uac00-\ud7a3]/;
function mergeHangul(words) {
  if (words.length < 2) return words;
  const hs = words.map((w) => w.box[3] - w.box[1]).sort((a, b) => a - b);
  const h = hs[Math.floor(hs.length / 2)] || 1;
  // measured on Korean scans: syllable gaps < ~0.3 em, real spaces above it
  const thr = h * 0.3;
  const out = [{ ...words[0], box: words[0].box.slice() }];
  for (let i = 1; i < words.length; i++) {
    const prev = out[out.length - 1], w = words[i];
    const gap = w.box[0] - prev.box[2];
    const hangulJoin = HANGUL.test(prev.t.slice(-1)) || HANGUL.test(w.t[0]);
    if (hangulJoin && gap < thr) {
      prev.t += w.t;
      prev.box = [Math.min(prev.box[0], w.box[0]), Math.min(prev.box[1], w.box[1]), Math.max(prev.box[2], w.box[2]), Math.max(prev.box[3], w.box[3])];
      prev.conf = Math.min(prev.conf, w.conf);
    } else out.push({ ...w, box: w.box.slice() });
  }
  return out;
}
