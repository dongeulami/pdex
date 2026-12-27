// OCR in a utility process with native ONNX Runtime (about 5x faster than WebAssembly).
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
const port = process.parentPort;
let engine = null;
try {
  const ort = createRequire(import.meta.url)('onnxruntime-node');
  const { init, recognize } = await import('./ocr-core.js');
  const cores = os.cpus().length;
  await init(ort, async (p) => new Uint8Array(await readFile(new URL(p, import.meta.url))), {
    executionProviders: ['cpu'], intraOpNumThreads: Math.max(1, Math.min(6, cores > 4 ? Math.ceil(cores / 2) : cores)), logSeverityLevel: 3,
  });
  engine = recognize;
  port.postMessage({ ready: true });
} catch (e) { port.postMessage({ failed: String(e?.message || e) }); }
port.on('message', async ({ data: m }) => {
  try {
    const res = await engine(m, (f) => port.postMessage({ id: m.id, progress: f }));
    port.postMessage({ id: m.id, res: { ...res, engine: 'native' } });
  } catch (e) { port.postMessage({ id: m.id, error: String(e?.message || e) }); }
});
