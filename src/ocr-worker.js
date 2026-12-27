// OCR in a web worker with the WebAssembly build of ONNX Runtime. Used when the native one can't load.
import * as ort from '../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs';
import { init, recognize } from './ocr-core.js';
const url = (p) => new URL(p, import.meta.url).href;
const load = async (p) => new Uint8Array(await (await fetch(url(p))).arrayBuffer());
function start(threads) {
  ort.env.wasm.wasmPaths = url('../node_modules/onnxruntime-web/dist/');
  ort.env.wasm.numThreads = self.crossOriginIsolated ? threads : 1;
  ort.env.logLevel = 'error';
  return init(ort, load, { executionProviders: ['wasm'] });
}
self.onmessage = async ({ data: m }) => {
  try {
    await start(m.threads);
    if (m.type === 'init') return;
    const res = await recognize(m, (f) => self.postMessage({ id: m.id, progress: f }));
    self.postMessage({ id: m.id, res: { ...res, engine: 'wasm' } });
  } catch (e) { self.postMessage({ id: m.id, error: String(e?.message || e) }); }
};
