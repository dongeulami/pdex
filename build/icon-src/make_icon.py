"""pdex icon: a sheet of paper that is a ghost, flying in from the bottom-left corner of a #e2ee83 tile.
Original artwork, built from plain geometry. usage: python make_icon.py ../icon.png"""
import sys, math
import numpy as np, cv2, cairocffi as cairo

S = 1024; Q = 3; W = S * Q
MARGIN, RADIUS = 100, 230          # macOS icon grid
INK = (0.122, 0.141, 0.071); LIME = (0.886, 0.933, 0.514); FOLD = (.77, .84, .36)
HW, H, F, R = 190, 640, 118, 56    # half width, height, folded corner, round corner
TILT, SIZE, AT = 13, 980, (386, 672)   # degrees, long side in px, centre on the tile

def warp(x, t):                    # the sheet narrows into one curling wisp (outside the tile)
    q = max(0, min(1, (t - .42) / .58)); w = (1 - q * q * (3 - 2 * q)) ** .8
    return x * w - 150 * q ** 1.7 + 46 * math.sin(q * math.pi * 1.05) * q - 10 * q
def T(x, y):
    X = warp(x, y / H); y -= H / 2; a = math.radians(TILT)
    return X * math.cos(a) - y * math.sin(a), X * math.sin(a) + y * math.cos(a)
def poly(c, pts):
    c.move_to(*pts[0])
    for p in pts[1:]: c.line_to(*p)
    c.close_path(); c.fill()
def oval(c, x, y, rx, ry, a=0):
    c.save(); c.translate(*T(x, y)); c.rotate(math.radians(TILT) + a); c.scale(rx, ry); c.arc(0, 0, 1, 0, 2 * math.pi); c.restore(); c.fill()

def ghost(c):
    P = [(-HW + R + R * math.cos(a), R + R * math.sin(a)) for a in np.linspace(math.pi, 1.5 * math.pi, 25)]
    P += [(HW - F, 0)] + [(HW - F + F * i / 30, F * i / 30) for i in range(1, 31)]
    P += [(HW, F + (H - F) * i / 160) for i in range(1, 161)] + [(-HW, H - (H - R) * i / 160) for i in range(160)]
    Z = [T(*p) for p in P]; lo, hi = np.min(Z, 0), np.max(Z, 0); k = SIZE / max(hi - lo); m = (lo + hi) / 2
    c.translate(*AT); c.scale(k, k); c.translate(-m[0], -m[1])
    c.set_source_rgb(1, 1, 1); poly(c, Z)
    q = 26; A = np.linspace(0, math.pi / 2, 14)
    c.set_source_rgb(*FOLD)
    poly(c, [T(*p) for p in [(HW - F, 0)] + [(HW - F + q - q * math.cos(a), F - q + q * math.sin(a)) for a in A] + [(HW, F)]])
    c.set_source_rgb(*INK)
    oval(c, -60, 196, 31, 52, .10); oval(c, 68, 196, 31, 52, -.10); oval(c, 5, 292, 17, 24)

def squircle():
    s = cairo.ImageSurface(cairo.FORMAT_A8, W, W); c = cairo.Context(s); c.scale(Q, Q)
    a, b, r, k = MARGIN, S - MARGIN, RADIUS, .4 * RADIUS
    c.move_to(a + r, a); c.line_to(b - r, a); c.curve_to(b - k, a, b, a + k, b, a + r); c.line_to(b, b - r)
    c.curve_to(b, b - k, b - k, b, b - r, b); c.line_to(a + r, b); c.curve_to(a + k, b, a, b - k, a, b - r)
    c.line_to(a, a + r); c.curve_to(a, a + k, a + k, a, a + r, a); c.close_path(); c.fill()
    return np.frombuffer(s.get_data(), np.uint8).reshape(W, s.get_stride())[:, :W].astype(np.float32) / 255

def main(out):
    tile = squircle(); blur = lambda a, s: cv2.GaussianBlur(a, (0, 0), s * Q)
    drop = lambda a, dy: cv2.warpAffine(a, np.float32([[1, 0, 0], [0, 1, dy * Q]]), (W, W))
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, W); c = cairo.Context(s); c.scale(Q, Q); ghost(c)
    L = np.frombuffer(s.get_data(), np.uint8).reshape(W, W, 4).astype(np.float32) / 255; al = L[..., 3]
    y = np.linspace(0, 1, W, dtype=np.float32)[:, None, None]; base = np.array(LIME[::-1], np.float32)
    col = np.broadcast_to((base * 1.05).clip(0, 1) * (1 - y) + base * .93 * y, (W, W, 3))
    sh = (drop(blur(al, 20), 22) * .28)[..., None]
    col = col * (1 - sh) + np.array([28, 122, 109], np.float32) / 255 * sh
    col = col * (1 - al[..., None]) + L[..., :3]
    # faint shade along the rim, so the white body keeps the tile's shape on a white background
    rim = (np.clip(1 - blur(tile, 7), 0, 1) * tile * al * .62)[..., None]
    col = col * (1 - rim) + np.array([70, 176, 160], np.float32) / 255 * rim
    ts = drop(blur(tile, 26), 20) * .26; A = tile + ts * (1 - tile)
    rgb = (col * tile[..., None] + np.array([32, 102, 92], np.float32) / 255 * (ts * (1 - tile))[..., None]) / np.maximum(A, 1e-6)[..., None]
    img = cv2.resize(np.dstack([rgb * A[..., None], A]), (S, S), interpolation=cv2.INTER_AREA)
    img[..., :3] /= np.maximum(img[..., 3:], 1e-6)
    cv2.imwrite(out, (img * 255).clip(0, 255).astype(np.uint8))

if __name__ == '__main__':
    main(sys.argv[1])
