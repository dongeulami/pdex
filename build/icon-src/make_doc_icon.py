"""Document icon for .pdf files opened with pdex: a white page with the pdex badge bottom-right.
Writes build/pdf.png (1024), build/pdf.ico and build/pdf.icns."""
import os, io, cairocffi as cairo, numpy as np, cv2
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__)); out = os.path.join(here, '..')
S = 1024
surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, S, S); c = cairo.Context(surf)
# page (macOS document grid: ~ 0.8 x 1.0 of the canvas)
x0, y0, x1, y1, fold, r = 200, 70, 824, 954, 190, 34
def page_path():
    c.new_path(); c.move_to(x0 + r, y0); c.line_to(x1 - fold, y0); c.line_to(x1, y0 + fold)
    c.line_to(x1, y1 - r); c.arc(x1 - r, y1 - r, r, 0, 1.5708); c.line_to(x0 + r, y1)
    c.arc(x0 + r, y1 - r, r, 1.5708, 3.1416); c.line_to(x0, y0 + r); c.arc(x0 + r, y0 + r, r, 3.1416, 4.7124); c.close_path()
# soft shadow
sh = cairo.ImageSurface(cairo.FORMAT_A8, S, S); cs = cairo.Context(sh)
c_bak = c; c = cs; page_path(); cs.set_source_rgba(0, 0, 0, 1); cs.fill(); c = c_bak
a = np.frombuffer(sh.get_data(), np.uint8).reshape(S, sh.get_stride())[:, :S].astype(np.float32)
a = cv2.GaussianBlur(np.roll(a, 14, 0), (0, 0), 18) * 0.28
img = np.zeros((S, S, 4), np.float32); img[..., 3] = a
page_path(); c.set_source_rgb(1, 1, 1); c.fill_preserve(); c.set_source_rgba(0, 0, 0, .16); c.set_line_width(5); c.stroke()
# folded corner
c.new_path(); c.move_to(x1 - fold, y0); c.line_to(x1 - fold, y0 + fold - 26); c.arc_negative(x1 - fold + 26, y0 + fold - 26, 26, 3.1416, 1.5708)
c.line_to(x1, y0 + fold); c.close_path(); c.set_source_rgb(.93, .94, .90); c.fill_preserve(); c.set_source_rgba(0, 0, 0, .14); c.stroke()
# text lines
c.set_source_rgb(.80, .82, .78)
for i, (yy, w) in enumerate([(330, 380), (400, 440), (470, 410), (540, 440), (610, 300)]):
    c.rectangle(x1 - 70 - w, yy, w, 26); c.fill()
c.set_source_rgb(.55, .58, .50); c.select_font_face('DejaVu Sans', 0, 1); c.set_font_size(110)
c.move_to(x0 + 70, 250); c.show_text('PDF')
pg = np.frombuffer(surf.get_data(), np.uint8).reshape(S, S, 4).astype(np.float32)   # premultiplied BGRA
al = pg[..., 3:4] / 255
img = pg + img * (1 - al)          # page over shadow (both premultiplied; shadow is black)
# badge
ic = cv2.imread(os.path.join(out, 'icon.png'), cv2.IMREAD_UNCHANGED)
ys, xs = np.where(ic[..., 3] > 8); cxx, cyy = (xs.min() + xs.max()) // 2, (ys.min() + ys.max()) // 2; cc = max(xs.max() - xs.min(), ys.max() - ys.min())
crop = ic[cyy - cc // 2:cyy + cc // 2 + 1, cxx - cc // 2:cxx + cc // 2 + 1]
B = 470; b = cv2.resize(crop, (B, B), interpolation=cv2.INTER_AREA).astype(np.float32)
ba = b[..., 3:4] / 255; bp = np.dstack([b[..., :3] * ba, b[..., 3:4]])
bx, by = S - B - 110, S - B - 40
img[by:by + B, bx:bx + B] = bp + img[by:by + B, bx:bx + B] * (1 - ba)
# un-premultiply -> RGBA
A = img[..., 3:4]; rgb = np.where(A > 0, img[..., :3] * 255 / np.maximum(A, 1e-6), 0)
rgba = np.dstack([rgb[..., 2::-1], A]).clip(0, 255).astype(np.uint8)
im = Image.fromarray(rgba, 'RGBA'); im.save(os.path.join(out, 'pdf.png'))
im.save(os.path.join(out, 'pdf.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
im.save(os.path.join(out, 'pdf.icns'))
print('ok')
