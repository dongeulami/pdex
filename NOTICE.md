# Third-party notices

pdex bundles or depends on the following open-source software.

| Component | License | Source |
|---|---|---|
| Electron | MIT | https://github.com/electron/electron |
| pdf.js (pdfjs-dist) | Apache-2.0 | https://github.com/mozilla/pdf.js |
| pdf-lib | MIT | https://github.com/Hopding/pdf-lib |
| @pdf-lib/fontkit | MIT | https://github.com/Hopding/fontkit |
| onnxruntime-node, onnxruntime-web | MIT | https://github.com/microsoft/onnxruntime |
| PaddleOCR models: PP-OCRv6 tiny detection, Korean PP-OCRv5 mobile recognition (`src/vendor/ocr`; scalar layers folded into the convolutions with `tools/fold_onnx.py`, output unchanged) | Apache-2.0 | https://github.com/PaddlePaddle/PaddleOCR |
| pako, tslib (inside pdf-lib) | MIT and Zlib; 0BSD | https://github.com/nodeca/pako |
| Fonts and decoders inside pdf.js (Liberation, Foxit, OpenJPEG, JBIG2, qcms, QuickJS) | see `pdfjs-dist/standard_fonts` and `pdfjs-dist/wasm` | https://github.com/mozilla/pdf.js |

License texts are in the `licenses` folder, which is also installed with the app (`resources/licenses`).
The texts for the parts inside pdf.js are shipped next to those files.
Chromium's own notices are in `LICENSES.chromium.html`.
