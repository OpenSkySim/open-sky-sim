"""MiG-35 (two-seat): measure the reference data/mig35_refs/source/MiG35.blend into measure.json.

    blender -b --factory-startup --disable-autoexec data/mig35_refs/source/MiG35.blend -P <this file>

The reference (a third-party download, kept out of git) has its nose on +X in units of 10 cm; here it is turned to
Blender -Y forward, +X left wing, +Z up, metres. Station s = metres aft of the pitot tip. Only dimensions leave this
script: heights, half widths, radii and edges. No mesh or texture is copied.
"""
import json
import math
import os

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
Y0 = -12.23                                                      # pitot tip


def load(name):
    o = bpy.data.objects['MiG-35-' + name]
    V = np.empty(len(o.data.vertices) * 3)
    o.data.vertices.foreach_get('co', V)
    M = np.array(o.matrix_world)
    V = V.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
    V = np.stack([V[:, 1], -V[:, 0] - Y0 * 10, V[:, 2]], 1) * .1  # x left, s aft, z up
    o.data.calc_loop_triangles()
    T = np.empty(len(o.data.loop_triangles) * 3, int)
    o.data.loop_triangles.foreach_get('vertices', T)
    return V, T.reshape(-1, 3)


def pieces(V, T, tol=1e-3):
    """Triangles per loose part, points closer than tol taken as one; largest first."""
    key = {}
    idx = np.array([key.setdefault(tuple(k), len(key)) for k in np.round(V / tol).astype(int)])
    top = list(range(len(key)))

    def root(i):
        while top[i] != i:
            top[i] = top[top[i]]
            i = top[i]
        return i
    for a, b, c in idx[T]:
        top[root(a)] = root(b)
        top[root(b)] = root(c)
    r = np.array([root(i) for i in idx[T[:, 0]]])
    return sorted((T[r == k] for k in np.unique(r)), key=len, reverse=True)


def cut(VT, axis, at):
    V, T = VT
    d = V[:, axis] - at + 1.3e-6
    s = d[T] > 0
    k = s.sum(1)
    T = T[(k == 1) | (k == 2)]
    s = d[T] > 0
    odd = np.where(s.sum(1)[:, None] == 1, s, ~s).argmax(1)
    r, out = np.arange(len(T)), []
    a = T[r, odd]
    for j in (1, 2):
        b = T[r, (odd + j) % 3]
        f = d[a] / (d[a] - d[b])
        out.append((V[a] + (V[b] - V[a]) * f[:, None])[:, [i for i in range(3) if i != axis]])
    return np.stack(out, 1)


def hits(seg, p, q):
    """Distances from p along unit q to the segments crossed."""
    a, b = seg[:, 0] - p, seg[:, 1] - p
    n = np.array([-q[1], q[0]])
    da, db = a @ n, b @ n
    m = (da > 0) != (db > 0)
    a, b, da, db = a[m], b[m], da[m], db[m]
    t = (a + (b - a) * (da / (da - db))[:, None]) @ q
    return np.sort(t[t > 1e-4])


AIR = load('Airframe')
SHELL = (AIR[0], pieces(*AIR)[0])
SHUT, CANOPY = load('LandingClosed'), load('Canopy')
join = lambda *g: (np.concatenate([v for v, _ in g]), np.concatenate([t + sum(len(v) for v, _ in g[:i]) for i, (_, t) in enumerate(g)]))
SKIN = join(SHELL, SHUT)
r4 = lambda v: None if v is None else round(float(v), 4)


def column(VT, s, x, lo=-3.0, hi=5.0):
    """(top, bottom) of the skin at (x, s) between lo and hi."""
    t = hits(cut(VT, 1, s), np.array([x + 1.7e-4, lo]), np.array([0., 1.])) + lo
    t = t[t < hi]
    return (r4(t.max()), r4(t.min())) if len(t) else (None, None)


TOP = {  # station: x of the upper lines, centre to edge ('e': the edge itself)
    4.45: (.43, .47, .50, .53, 'e'), 4.75: (.43, .47, .50, .55, 'e'), 5.4: (.43, .49, .53, .64, 'e'), 6.1: (.42, .49, .54, .75, 'e'),
    6.8: (.41, .49, .56, .85, 'e'), 7.46: (.39, .49, .58, 1.0, 'e'), 7.8: (.29, .45, .58, 1.1, 'e'), 8.2: (.27, .43, .57, 1.15, 'e'), 8.78: (.30, .44, .58, 1.15, 'e'),
    9.38: (.33, .45, .58, 1.15, 1.70), 10.2: (.33, .45, .58, 1.15, 1.70), 11.0: (.32, .44, .58, 1.15, 1.66), 11.8: (.31, .42, .56, .9, 1.62),
    12.61: (.27, .38, .56, .88, 1.60), 13.4: (.25, .35, .50, .88, 1.60), 13.75: (.22, .33, .48, .88, 1.45), 14.2: (.18, .28, .42, .88, 1.40), 14.64: (.17, .26, .42, .88, 1.38)}
out = {'length': 17.56, 'round': [], 'top': [], 'bottom': [], 'canopy': [], 'doors': [], 'nacelle': [], 'sting': []}

for s in (1.2, 1.35, 1.5, 1.7, 2.0, 2.3, 2.6, 3.0, 3.6, 4.0, 4.3):  # nose: radii every 15 deg, straight up to straight down
    seg = cut(SHELL, 1, s)
    P = seg.reshape(-1, 2)
    P = P[np.abs(P[:, 0]) < .03]
    zc = .5 * (P[:, 1].max() + P[:, 1].min())
    row = []
    for a in range(90, -91, -15):
        t = hits(seg, np.array([1e-5, zc]), np.array([math.cos(math.radians(a)), math.sin(math.radians(a))]))
        row.append(r4(t.max()) if len(t) else None)
    out['round'].append([s, r4(zc), row])
for s, xs in TOP.items():
    P = cut(SHELL, 1, s).reshape(-1, 2)
    P = P[(P[:, 1] > -.2) & (P[:, 1] < .5) & (P[:, 0] < 1.75)]
    e = P[P[:, 0].argmax()]
    out['top'].append([s, column(SHELL, s, 0)[0]] + [[r4(e[0]), r4(e[1])] if x == 'e' else [x, column(SHELL, s, x)[0]] for x in xs])
    out['bottom'].append([s] + [[x, column(SKIN, s, x)[1]] for x in (0, .15, .30, .5, .8, 1.1, 1.4, 1.68)])
for s in (14.7, 15.0, 15.3, 15.6):
    P = cut(SHELL, 1, s).reshape(-1, 2)
    P = P[np.abs(P[:, 0]) < .36]
    out['sting'].append([s] + ([r4(np.abs(P[:, 0]).max()), column(SHELL, s, 0)[0], column(SHELL, s, 0)[1], column(SHELL, s, .2)[0]] if len(P) else []))
for s in (3.9, 4.1, 4.3, 4.5, 4.72, 4.76, 5.1, 5.5, 6.05, 6.1, 6.5, 7.0, 7.44, 7.47):   # glass: half outline from the lower edge up, at even steps
    P = cut(CANOPY, 1, s)
    P = P[(P[..., 0] > -1e-3).all(1)]
    q = P.reshape(-1, 2)
    if not len(q):
        continue
    zl = q[q[:, 0] > q[:, 0].max() - .05][:, 1].min()
    ring = []
    for k in range(7):
        a = math.radians(2 + 88 * k / 6)
        t = hits(P, np.array([-1e-5, zl]), np.array([math.cos(a), math.sin(a)]))
        ring.append([r4(t.max() * math.cos(a)), r4(zl + t.max() * math.sin(a))] if len(t) else None)
    out['canopy'].append([s, r4(q[:, 0].max()), r4(zl), ring])
for s in (9.40, 9.8, 10.2, 10.6, 10.7, 11.2, 11.8, 12.2, 12.6):  # main doors, shut: outer edge, elbow, lower edge
    P = cut(SHUT, 1, s).reshape(-1, 2)
    P = P[P[:, 0] > 1]
    a, b = P[P[:, 0].argmax()], P[P[:, 1].argmin()]
    n = np.array([-(b - a)[1], (b - a)[0]]) / np.linalg.norm(b - a)
    c = P[np.abs((P - a) @ n).argmax()]
    out['doors'].append([s, *[[r4(v) for v in p] for p in (a, c, b)]])
for s in (7.0, 7.4, 7.8, 8.1, 8.6, 9.4, 10.2, 11.0, 11.8, 12.61, 13.4, 14.2, 14.6, 14.7, 15.0, 15.4, 15.8, 16.0):
    seg = cut(SHELL, 1, s)
    box = s < 14.65
    c = np.array([.78 + .013 * (s - 8), -.5]) if box else np.array([.885, -.27])
    row = []
    for a in ((152, 190, 213, 235, 253, 273, 293, 312, 333, 388) if box else range(0, 360, 30)):
        d = np.array([math.cos(math.radians(a)), math.sin(math.radians(a))])
        t = hits(seg, c, d)
        t = t[t < .75]
        row.append([r4(v) for v in c + d * t.max()] if len(t) else None)
    out['nacelle'].append([s, row])
# The hood's frames lean, so its sections are cut along leaning lines: s = s0 + lean * (z - 1). Each gives the outer skin
# (half width, height) from the lower edge of the glass to the top.
from mathutils import Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402
both = join(AIR, CANOPY)
tree = BVHTree.FromPolygons([Vector(v) for v in both[0]], both[1].tolist())
EDGE = [(3.88, .763), (4.06, .763), (4.34, .77), (4.66, .822)], [(4.84, .963), (7.34, 1.13)]      # glass, lower edge
BOW, MID, REAR = (4.766, -.304), (6.085, -.065), (7.284, .409)
LINES = {'windscreen': [(3.9, 0), (3.9917, -.035), (4.3645, -.16), (4.55, -.23), (BOW[0] - .046, BOW[1]), (BOW[0] - .003, BOW[1])],
         'hood': [(BOW[0] + .003, BOW[1]), (BOW[0] + .046, BOW[1]), (5.08, -.25), (5.38, -.19), (5.72, -.12), (MID[0] - .025, MID[1]), (MID[0] + .025, MID[1]), (6.46, .08), (6.805, .2),
                  (REAR[0] - .043, REAR[1]), REAR]}
out['hood'] = {}
for (part, lines), edge in zip(LINES.items(), EDGE):
    out['hood'][part] = []
    for s0, lean in lines:
        z0 = 1.0
        for _ in range(20):
            z0 = float(np.interp(s0 + lean * (z0 - 1), *zip(*edge)))
        ring = []
        for a in (0, 16, 33, 51, 70, 89.9):
            q = Vector((math.cos(math.radians(a)), lean * math.sin(math.radians(a)), math.sin(math.radians(a))))
            h = tree.ray_cast(Vector((0, s0 + lean * (z0 - 1), z0)) + q * 1.2, -q)[0]
            ring.append([r4(h.x), r4(h.z)])
        out['hood'][part].append([s0, lean, ring])
out['lip'] = []                                                  # rake of the intake: lowest skin at x .78, front to rear
for s in np.arange(6.4, 8.5, .1):
    t = column(SHELL, float(s), .78)
    u = column(SHELL, float(s), 1.02)
    out['lip'].append([r4(s), t[1], u[1]])


def lifting(x, ss, lo, hi):
    return [[s, *column(SHELL, s, x, lo, hi)] for s in ss]


LE = lambda x: 8.79 + (x - 1.72) * .904
out['wing'] = {x: lifting(x, [round(LE(x) + f, 3) for f in (.05, .25, .5, 1.0, 1.8)] + [t - .02 for t in tr], -.4, .5)
               for x, tr in ((1.75, (12.42, 13.68)), (2.6, (12.67, 13.70)), (3.55, (12.95, 13.70)), (3.68, (12.90, 13.52)), (4.5, (13.17, 13.67)), (5.3, (13.42, 13.80)))}
SLE = lambda x: 14.2 + (x - 1.88) * 1.08
out['stab'] = {x: lifting(x, [round(SLE(x) + f, 3) for f in (.04, .3, .8, 1.5, 2.3)], -.4, .3) for x in (1.95, 2.6, 3.3, 3.8)}
out['fin'] = {}
for z in (.6, .8, 1.2, 1.8, 2.3, 2.6):                           # x range of the fin at height z, front to rear
    seg = cut(SHELL, 2, z)
    P = seg.reshape(-1, 2)
    P = P[(P[:, 0] > 1.6) & (P[:, 0] < 2.3)]
    s0, s1 = P[:, 1].min(), P[:, 1].max()
    row = []
    for f in (.05, .3, .6, .9):
        s = s0 + (s1 - s0) * f
        t = hits(seg[..., ::-1], np.array([s, 1.5]), np.array([0., 1.])) + 1.5
        t = t[t < 2.3]
        row.append([r4(s), r4(t.min()), r4(t.max())] if len(t) else [r4(s), None, None])
    out['fin'][z] = [r4(s0), r4(s1), row]
json.dump(out, open(os.path.join(HERE, 'measure.json'), 'w'))
for k, v in out.items():
    if isinstance(v, dict):
        for a, b in v.items():
            print('M', k, a, b)
    elif isinstance(v, list):
        for a in v:
            print('M', k, a)
