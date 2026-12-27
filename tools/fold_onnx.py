"""Makes the PaddleOCR ONNX models cheaper without changing their output.

PP-LCNet blocks follow every convolution with a scalar scale and bias (Mul, Add). Those are
folded into the convolution's own weights here, once, instead of being computed for every pixel.
usage: python fold_onnx.py in.onnx out.onnx
"""
import sys, collections, numpy as np, onnx
from onnx import numpy_helper as nh

m = onnx.load(sys.argv[1]); g = m.graph
init = {i.name: nh.to_array(i) for i in g.initializer}
for n in g.node:
    if n.op_type == 'Constant':
        for a in n.attribute:
            if a.name == 'value': init[n.output[0]] = nh.to_array(a.t)
same = {n.output[0]: n.input[0] for n in g.node if n.op_type == 'Identity'}
def const(x):
    while x in same: x = same[x]
    return init.get(x)
uses = collections.Counter(i for n in g.node for i in n.input)
for o in g.output: uses[o.name] += 1
made = {o: n for n in g.node for o in n.output}
new, dead, folded = {}, set(), collections.Counter()
def weights(c):
    if c.name not in new:
        w = const(c.input[1]); b = const(c.input[2]) if len(c.input) > 2 and c.input[2] else None
        if w is None: return None
        new[c.name] = [w.astype(np.float64), (b if b is not None else np.zeros(w.shape[0])).astype(np.float64)]
    return new[c.name]
for i, n in enumerate(g.node):
    if not n.name: n.name = f'n{i}'
changed = True
while changed:
    changed = False
    for n in list(g.node):
        if n.op_type not in ('Mul', 'Add', 'BatchNormalization') or id(n) in dead: continue
        xs = [i for i in n.input if const(i) is None]
        if len(xs) != 1: continue
        c = made.get(xs[0])
        if c is None or c.op_type != 'Conv' or uses[c.output[0]] != 1: continue
        w = weights(c)
        if w is None: continue
        N = w[0].shape[0]; sh = (N,) + (1,) * (w[0].ndim - 1)
        if n.op_type == 'BatchNormalization':
            s, b, mu, v = [const(i).astype(np.float64) for i in n.input[1:5]]
            eps = next((a.f for a in n.attribute if a.name == 'epsilon'), 1e-5); k = s / np.sqrt(v + eps)
            w[0] = w[0] * k.reshape(sh); w[1] = (w[1] - mu) * k + b
        else:
            k = const(next(i for i in n.input if i != xs[0])).astype(np.float64)
            if k.size == 1: k = np.full(N, k.reshape(-1)[0])
            elif k.size == N and (k.ndim == 1 and N == 1 or k.ndim >= 3 and k.shape[-3] == N): k = k.reshape(-1)
            else: continue
            if n.op_type == 'Mul': w[0] = w[0] * k.reshape(sh); w[1] = w[1] * k
            else: w[1] = w[1] + k
        folded[n.op_type] += 1
        old = c.output[0]; c.output[0] = n.output[0]; made[n.output[0]] = c; made.pop(old, None)
        g.node.remove(n); changed = True
# the same scale/bias after an activation: move it forward into the next convolution
def scalar(n):
    k = [const(i) for i in n.input if const(i) is not None]
    return float(k[0].reshape(-1)[0]) if len(k) == 1 and k[0].size == 1 else None
def reader(x):
    r = [n for n in g.node if x in n.input]
    return r[0] if len(r) == 1 and uses[x] == 1 else None
def unpadded(c): return not any(any(a.ints) for a in c.attribute if a.name == 'pads') and not any(a.name == 'auto_pad' and a.s not in (b'NOTSET', b'VALID') for a in c.attribute)
def src(n): return next(i for i in n.input if const(i) is None)
def bypass(n):
    for r in g.node:
        for k, i in enumerate(r.input):
            if i == n.output[0]: r.input[k] = src(n)
    g.node.remove(n)
changed = True
while changed:
    changed = False
    for n in list(g.node):
        if n.op_type not in ('Mul', 'Add') or scalar(n) is None or len([i for i in n.input if const(i) is None]) != 1: continue
        c, v = reader(n.output[0]), scalar(n)
        if c is None: continue
        if n.op_type == 'Mul' and c.op_type == 'Add' and scalar(c) is not None and v:   # a*x+b = a*(x+b/a)
            d = reader(c.output[0])
            if d is None or d.op_type != 'Conv' or d.input[0] != c.output[0] or weights(d) is None: continue
            nm = f'{c.name}_ba'; g.initializer.append(nh.from_array(np.array([scalar(c) / v], np.float32), nm)); init[nm] = np.array([scalar(c) / v], np.float32)
            for k, i in enumerate(c.input):
                if const(i) is not None: c.input[k] = nm
            weights(d)[0] *= v; bypass(n)
        elif c.op_type == 'Conv' and c.input[0] == n.output[0] and weights(c) is not None and (n.op_type == 'Mul' or unpadded(c)):
            w = weights(c)
            if n.op_type == 'Mul': w[0] *= v
            else: w[1] += v * w[0].reshape(w[0].shape[0], -1).sum(1)
            bypass(n)
        else: continue
        folded['fwd ' + n.op_type] += 1; changed = True
for c in g.node:
    if c.name in new and c.op_type == 'Conv':
        for k, a in enumerate(new[c.name]):
            name = f'{c.name}_f{k}'; g.initializer.append(nh.from_array(a.astype(np.float32), name))
            if k < len(c.input): c.input[k + 1 if k else 1] = name
            else: c.input.append(name)
        c.input[1] = f'{c.name}_f0'
        if len(c.input) > 2: c.input[2] = f'{c.name}_f1'
        else: c.input.append(f'{c.name}_f1')
used = {i for n in g.node for i in n.input} | {o.name for o in g.output}
while True:   # drop what nothing reads any more
    gone = [n for n in g.node if not any(o in used for o in n.output)]
    if not gone: break
    for n in gone: g.node.remove(n)
    used = {i for n in g.node for i in n.input} | {o.name for o in g.output}
keep = [i for i in g.initializer if i.name in used]; del g.initializer[:]; g.initializer.extend(keep)
del g.value_info[:]
onnx.checker.check_model(m); onnx.save(m, sys.argv[2])
print('folded', dict(folded), 'nodes left', collections.Counter(n.op_type for n in g.node).most_common(9))
