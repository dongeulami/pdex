// OCR (문자 인식) — renderer side. Prefers the native engine (its own process, started by main.js);
// if that can't load on this computer, the same code runs in a web worker with WebAssembly.
const native = window.studio?.ocr;
let mode = null, worker = null, seq = 0, idleTimer = null;
const jobs = new Map();
const threads = () => Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - (navigator.hardwareConcurrency > 4 ? 2 : 0)));
// free the engine's memory when OCR has not been used for a minute
function armIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!jobs.size) terminateWorker(); }, 60000); }
function onMessage(m) {
  const j = jobs.get(m.id); if (!j) return;
  if (m.progress != null) { j.onProgress?.(m.progress); return; }
  jobs.delete(m.id);
  if (m.error) j.reject(new Error(m.error)); else j.resolve(m.res);
}
function failAll(msg) { for (const j of jobs.values()) j.reject(new Error(msg)); jobs.clear(); }
native?.onMessage(onMessage);

function wasmWorker() {
  if (worker) return worker;
  const w = worker = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => onMessage(data);
  w.onerror = (e) => { w.terminate(); if (worker === w) worker = null; failAll(e.message || '문자 인식 엔진을 시작하지 못했습니다'); };
  return w;
}
let starting = null;
/** Start the engine (also ahead of time, while the first page is being drawn). */
export function warmUp() {
  clearTimeout(idleTimer);
  starting ||= (async () => {
    mode = !globalThis.__ocrForceWasm && native && await native.start().catch(() => false) ? 'native' : 'wasm';
    if (mode === 'wasm') wasmWorker().postMessage({ type: 'init', threads: threads() });
    return mode;
  })();
  return starting;
}
export function terminateWorker() {
  starting = null; clearTimeout(idleTimer);
  if (mode === 'native') native.stop();
  worker?.terminate(); worker = null;
  failAll('cancelled');
}

/**
 * Recognise one rendered page.
 * Returns { lines: [{ words: [{ t, box:[x0,y0,x1,y1] (image px) }], sep, cell?:[table,row,col,rowspan,colspan] }], tables }
 * `sep` is the text between this line and the next one: a space inside a cell, tabs between cells, else a line break.
 */
export async function recognizeCanvas(canvas, onProgress, tune) {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext('2d').getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8;
  const id = ++seq;
  try {
    const m = await warmUp();
    return await new Promise((resolve, reject) => {
      jobs.set(id, { resolve, reject, onProgress });
      if (m === 'native') native.run({ id, gray, w, h, tune }); else wasmWorker().postMessage({ id, gray, w, h, tune, threads: threads() }, [gray.buffer]);
    });
  } finally { armIdle(); }
}
