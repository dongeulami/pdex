import sys, json, cv2, numpy as np
label = sys.argv[1]
info = json.load(open(f'out/q_{label}.json')); d = info['dpr']
shot = cv2.imread(f'out/q_{label}.png', cv2.IMREAD_GRAYSCALE).astype(np.float32)
ideal = cv2.imread(f'out/q_{label}_ideal.png', cv2.IMREAD_GRAYSCALE).astype(np.float32)
x, y = info['rect'][0] * d, info['rect'][1] * d
h, w = ideal.shape
# best integer alignment around the expected position
best = None
for dy in range(-2, 3):
    for dx in range(-2, 3):
        X, Y = int(round(x)) + dx, int(round(y)) + dy
        crop = shot[Y:Y + h, X:X + w]
        if crop.shape != ideal.shape: continue
        m = np.abs(crop[40:-40, 40:-40] - ideal[40:-40, 40:-40]).mean()
        if best is None or m < best[0]: best = (m, crop)
mad, crop = best
sharp = lambda a: cv2.Laplacian(a, cv2.CV_32F).var()
print(f"{label}: dpr={d} canvas={info['canvas']} css={[round(v,2) for v in info['css']]}  mean|diff|={mad:.2f}  sharpness app/ideal={sharp(crop)/sharp(ideal):.3f}")
cv2.imwrite(f'out/q_{label}_crop.png', np.hstack([crop[120:300, 60:420], ideal[120:300, 60:420]]))
