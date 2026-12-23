"""pdex icon: the waving pdex ghost (ghost.py) on a #e2ee83 tile."""
import re, sys, math
import numpy as np, cv2, cairosvg, cairocffi as cairo

S = 1024; SS = 4          # supersample factor
W = S * SS
M = 100                   # macOS icon grid margin
LIME = '#e2ee83'

def hexc(h): h = h.lstrip('#'); return np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)

def squircle_mask(size, m, r, k=0.6):
    surf = cairo.ImageSurface(cairo.FORMAT_A8, size, size); c = cairo.Context(surf)
    x = y = m; w = h = size - 2 * m
    c.move_to(x + r, y); c.line_to(x + w - r, y)
    c.curve_to(x + w - r * (1 - k), y, x + w, y + r * (1 - k), x + w, y + r)
    c.line_to(x + w, y + h - r)
    c.curve_to(x + w, y + h - r * (1 - k), x + w - r * (1 - k), y + h, x + w - r, y + h)
    c.line_to(x + r, y + h)
    c.curve_to(x + r * (1 - k), y + h, x, y + h - r * (1 - k), x, y + h - r)
    c.line_to(x, y + r)
    c.curve_to(x, y + r * (1 - k), x + r * (1 - k), y, x + r, y); c.close_path(); c.fill()
    return np.frombuffer(surf.get_data(), np.uint8).reshape(size, surf.get_stride())[:, :size].astype(np.float32) / 255

def main(out, ghost_h=600, outline='#1f2412'):
    import ghost as G
    # ghost bbox in its own 1024 box -> place it centred (nudged left/down for the raised arm)
    gx0, gy0, gx1, gy1 = 288, 222, 746, 830
    scale = ghost_h * SS / (gy1 - gy0)
    ox = W / 2 - (gx0 + gx1) / 2 * scale - 10 * SS
    oy = W / 2 - (gy0 + gy1) / 2 * scale + 14 * SS
    def render(mode):
        surf = cairo.ImageSurface(cairo.FORMAT_A8, W, W); c = cairo.Context(surf)
        c.translate(ox, oy); c.scale(scale, scale); G.draw(c, mode)
        return np.frombuffer(surf.get_data(), np.uint8).reshape(W, surf.get_stride())[:, :W].astype(np.float32) / 255
    line = render('line')
    body = render('body')

    # ---- compose at supersampled size
    rgb = np.zeros((W, W, 3), np.float32); A = np.zeros((W, W), np.float32)
    def over(col, al):
        nonlocal rgb, A
        al = np.clip(al, 0, 1)[..., None]
        col = np.broadcast_to(col, (W, W, 3))
        oa = al[..., 0] + A * (1 - al[..., 0])
        rgb = np.where(oa[..., None] > 1e-6, (col * al + rgb * A[..., None] * (1 - al)) / np.maximum(oa[..., None], 1e-6), 0)
        A = oa
    tile = squircle_mask(W, M * SS, 230 * SS)
    blur = lambda a, s: cv2.GaussianBlur(a, (0, 0), s * SS)
    sh = lambda a, dy: cv2.warpAffine(a, np.float32([[1, 0, 0], [0, 1, dy * SS]]), (W, W))
    over(hexc('#5c6620'), blur(sh(tile, 20), 26) * 0.26)                 # tile shadow
    yy = np.linspace(0, 1, W, dtype=np.float32)[:, None, None]
    base = hexc(LIME)
    grad = (base * 1.05).clip(0, 1) * (1 - yy) + (base * 0.93) * yy        # gentle top-to-bottom light, centred on #e2ee83
    over(np.broadcast_to(grad, (W, W, 3)).copy(), tile)
    edge = np.clip(tile - blur(tile, 10), 0, 1)
    gy = cv2.Sobel(blur(tile, 10), cv2.CV_32F, 0, 1, ksize=5)
    lit = np.clip(-gy, 0, None); lit /= lit.max() + 1e-6
    dark = np.clip(gy, 0, None); dark /= dark.max() + 1e-6
    over(np.ones(3, np.float32), lit * tile * 0.5)
    over(hexc('#9aa83a'), dark * tile * 0.3)
    # ghost: soft floating shadow, white body, outline
    over(hexc('#6d7a1c'), blur(sh(body, 26), 22) * 0.30 * tile)
    over(np.ones(3, np.float32), body)
    over(hexc('#eef3d2'), np.clip(blur(sh(body, -10), 8) * -1 + body, 0, 1) * 0.0)  # (kept for tuning)
    over(hexc(outline), line)

    small = cv2.resize(np.dstack([rgb, A]), (S, S), interpolation=cv2.INTER_AREA)
    out_img = np.dstack([small[..., 2::-1], small[..., 3]]) * 255
    cv2.imwrite(out, np.clip(out_img, 0, 255).astype(np.uint8))

if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 600)
