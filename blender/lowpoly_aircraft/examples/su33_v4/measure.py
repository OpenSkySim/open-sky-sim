"""Su-33 v4: measure the high-detail reference data/Su-33WT.blend into measure.json.

Run through the Blender connector (exec) with the reference loaded in the collection
su33_v4_ref, moved by (0, DY, DZ) into the build frame (Blender -Y forward, +X left, +Z up,
true scale: probe tip to tail 21.84 m, 21.02 m without the probe). Only dimensions leave this
script: section curves, planform edges and thicknesses. No mesh or texture is copied.

    rings    per station: the half section's top curve (centre -> edge) and bottom curve
    glass    per station: canopy top z
    canopy   per station: radius of the canopy's outside about the sill's middle, every 15 deg
    panels   per lifting part and span: leading / trailing edge and upper / lower z per chord cut
    fin, ventral  per height: leading / trailing edge s, x range
"""
import json
import math
import os

import bpy
import numpy as np

HERE = os.path.join(os.path.dirname(os.path.dirname(bpy.data.filepath)), 'blender', 'lowpoly_aircraft', 'examples', 'su33_v4')  # opened from <repo>/data
REF = 'su33_v4_ref'
Y_NOSE = -13.8 + 2.88
SKIN = ('#fuse_273_0', '#fuse_273_1', '#fuse_273_2', '#fuse_273_3', '#fuse_273_4', '#tail_312_0', '#tail_312_1',
        '#tail1_', '#airbrake_l_', '#blister1_269_0')
DOORS = ('#gear_c_', '#gear_c6_')
GLASS = ('#blister1_269_2', '#fuse_273_6', '#blister1_269_0')
WING = ('#wing_l_', '#wing1_l_', '#slat_l_', '#slat1_l_', '#flap_l_', '#flap1_l_', '#flap2_l_', '#flap3_l_', '#flaperon_l_')
STAB = ('#elevator0_',)
CANARD = ('#pgo_l_',)
FIN = ('#tail_312_0', '#rudder0_321')

_G = {}


def geo(pats):
    if pats not in _G:
        Vs, Ts, n = [], [], 0
        for o in bpy.data.collections[REF].objects:
            if o.type != 'MESH' or not any(p in o.name for p in pats):
                continue
            me = o.data
            V = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get('co', V)
            M = np.array(o.matrix_world)
            V = V.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
            me.calc_loop_triangles()
            t = np.empty(len(me.loop_triangles) * 3, int)
            me.loop_triangles.foreach_get('vertices', t)
            Vs.append(V)
            Ts.append(t.reshape(-1, 3) + n)
            n += len(V)
        _G[pats] = np.concatenate(Vs), np.concatenate(Ts)
    return _G[pats]


def cut(pats, axis, at):
    """Section segments (m, 2, 2) of the parts at coordinate `at` of `axis`; the other two axes in order."""
    V, T = geo(pats)
    d = V[:, axis] - at + 1.3e-6
    s = d[T] > 0
    k = s.sum(1)
    T = T[(k == 1) | (k == 2)]
    s = d[T] > 0
    odd = np.where(s.sum(1)[:, None] == 1, s, ~s).argmax(1)      # the vertex alone on its side
    r = np.arange(len(T))
    a = T[r, odd]
    out = []
    for j in (1, 2):
        b = T[r, (odd + j) % 3]
        f = d[a] / (d[a] - d[b])
        out.append((V[a] + (V[b] - V[a]) * f[:, None])[:, [i for i in range(3) if i != axis]])
    return np.stack(out, 1)


def ray(seg, p, q):
    """Distances along unit direction q from p to every segment it crosses."""
    a, b = seg[:, 0] - p, seg[:, 1] - p
    n = np.array([-q[1], q[0]])
    da, db = a @ n, b @ n
    m = (da > 0) != (db > 0)
    a, b, da, db = a[m], b[m], da[m], db[m]
    h = a + (b - a) * (da / (da - db))[:, None]
    t = h @ q
    return t[t > 1e-4]


def hull(pts):
    pts = sorted(map(tuple, pts))

    def half(ps):
        o = []
        for p in ps:
            while len(o) > 1 and (o[-1][0] - o[-2][0]) * (p[1] - o[-2][1]) - (o[-1][1] - o[-2][1]) * (p[0] - o[-2][0]) <= 0:
                o.pop()
            o.append(p)
        return o[:-1]
    return half(pts) + half(pts[::-1])


# sill of the canopy (x, z) per station, read off the section plots
SILL = [(3.95, 0.02, 1.02), (4.5, 0.29, 1.08), (5.0, 0.37, 1.12), (5.5, 0.41, 1.20), (6.0, 0.40, 1.27), (6.5, 0.38, 1.34),
        (7.0, 0.33, 1.40), (7.5, 0.25, 1.45), (8.0, 0.12, 1.48), (8.25, 0.02, 1.49)]


def sill(s):
    a = np.array(SILL)
    return float(np.interp(s, a[:, 0], a[:, 1])), float(np.interp(s, a[:, 0], a[:, 2]))


# outer edge of the body slab from the plots: (s, half width, z top, z bottom); None = measured
EDGE = [(8.75, 1.86, None, None), (9.0, 1.90, .385, .315), (10.4, 1.91, .40, .33), (10.75, 1.95, .42, .36), (11.0, 2.03, .47, .36),
        (11.5, 2.06, .53, .36), (12.0, 2.29, .575, .37), (12.28, 2.45, .60, .37), (13.25, 2.47, .628, .37), (14.0, 2.48, .616, .37), (14.75, 2.49, .578, .365),
        (15.55, 2.50, .52, .36), (15.65, 2.22, .47, .33), (16.5, 2.22, .39, .30), (17.0, 2.22, .30, .25), (17.5, 2.22, .23, .18),
        (17.56, .63, None, .07), (19.0, .60, None, .07), (19.5, .57, .12, .07), (20.55, .52, .10, .07), (20.65, .285, .10, .075),
        (21.0, .27, .15, .10), (21.5, .17, None, None)]


def edge(s):
    a = [e for e in EDGE]
    hw = float(np.interp(s, [e[0] for e in a], [e[1] for e in a]))
    zt = [(e[0], e[2]) for e in a if e[2] is not None]
    zb = [(e[0], e[3]) for e in a if e[3] is not None]
    return hw, float(np.interp(s, *zip(*zt))), float(np.interp(s, *zip(*zb)))


def round_section(s):
    """Nose to mid cockpit: radial rays from inside, farthest skin."""
    seg = cut(SKIN + DOORS, 1, Y_NOSE + s)
    if 6.3 < s < 7.2:                                            # the mirrors / aerials stand off the skin
        pass
    zc = 0.33 if s > 4.9 else float(0.5 * (seg[..., 1].max() + seg[..., 1].min()))
    c = np.array([0.0, zc])
    if s < 4.95:
        pts = np.array(hull(seg.reshape(-1, 2)[np.abs(seg.reshape(-1, 2)[:, 0]) < 1.0]))
        seg = np.stack([pts, np.roll(pts, -1, 0)], 1)
    out = []
    for k in range(121):
        a = math.pi / 2 - math.pi * k / 120
        t = ray(seg, c, np.array([math.cos(a) + 1e-9, math.sin(a)]))
        if len(t):
            out.append((a, float(t.max())))
    if s > 4.95:                                                 # drop spikes (aerials): local median
        r = np.array([v for _, v in out])
        med = np.array([np.median(r[max(0, i - 6):i + 7]) for i in range(len(r))])
        i_e = int(np.argmax(r * np.cos([a for a, _ in out])))
        r = np.where((np.abs(r - med) > 0.05) & (np.abs(np.arange(len(r)) - i_e) > 8), med, r)
        out = [(a, float(v)) for (a, _), v in zip(out, r)]
    pts = [(max(0.0, v * math.cos(a)), zc + v * math.sin(a)) for a, v in out]
    e = max(range(len(pts)), key=lambda i: pts[i][0])
    return pts[:e + 1], pts[e:]


def slab_section(s):
    """LERX to tail: the upper skin as z(x); the underside is a straight line between the engines."""
    hw, zt, zb = edge(s)
    seg = cut(SKIN, 1, Y_NOSE + s)
    top = []
    for k in range(161):
        x = hw * 0.995 * k / 160
        t = ray(seg, np.array([x + 1e-6, -3.0]), np.array([0.0, 1.0]))
        z = float(t.max()) - 3.0 if len(t) else None
        if s > 15.4 and 0.66 < x < 1.78:                         # the engine humps belong to the nacelles
            z = None
        if s > 15.2 and x > 1.98:                                # the fin stands here
            z = None
        top.append([x, z])
    has = [e for e in EDGE if e[2] is not None]
    known = [(x, z) for x, z in top if z is not None]
    if has and (s < 17.5 or s > 19.2) and s < 21.2:
        known = [p for p in known if p[0] < hw - (0.10 if 12.4 < s < 15.6 else 0.03)] + [(hw, zt)]
    top = [(x, float(np.interp(x, *zip(*known)))) for x, _ in top]
    if s >= 21.2:
        return round_section(s)
    zc = float(np.interp(s, [8.7, 11.5, 14.0, 16.0, 21.0], [.065, .08, .09, .08, .08]))
    if s < 17.5:
        k = 0.10 if s < 15.6 else -0.01
        bot = [(hw, zb), (0.6, zc + 0.35 * (zb - zc) if s < 15.6 else zc + k), (0.0, zc)]
        if s < 11.2:
            bot = [(hw, zb), (hw * .5, .5 * (zb + zc)), (0.0, zc)]
    else:
        bot = [(hw, zb), (hw * .5, zb), (0.0, zb)]
    return top + [(hw, max(zt, zb) if s < 17.5 or s > 19.2 else top[-1][1])], bot


STATIONS = [0.85, 1.0, 1.4, 1.9, 2.5, 3.2, 3.95, 4.5, 4.98, 5.02, 5.5, 6.0, 6.4, 6.8, 7.18, 7.22, 7.6, 8.0, 8.3, 8.75, 9.5, 9.8, 10.4,
            11.0, 11.5, 12.0, 12.3, 13.25, 14.0, 14.75, 15.55, 15.65, 16.25, 17.0, 17.5, 17.56, 18.3, 19.0, 19.6, 20.38, 20.65,
            21.0, 21.5]


def sections():
    out = []
    for s in STATIONS:
        top, bot = round_section(s) if s < 8.72 else slab_section(s)
        out.append({'s': s, 'top': [[round(v, 4) for v in p] for p in top], 'bot': [[round(v, 4) for v in p] for p in bot]})
    return out


def glass():
    out = []
    for s in np.arange(4.0, 8.3, 0.1):
        seg = cut(GLASS, 1, Y_NOSE + s)
        t = ray(seg, np.array([0.003, 0.0]), np.array([0.0, 1.0]))
        w = seg.reshape(-1, 2)
        x_s, z_s = sill(s)
        w = w[(w[:, 1] > z_s) & (np.abs(w[:, 0]) < 0.6)]
        if len(t):
            out.append([round(float(s), 2), round(float(t.max()), 4), round(float(np.abs(w[:, 0]).max()), 4) if len(w) else 0])
    return out


def canopy():
    """Per station: distance from the middle of the sill line to the canopy's outside, every 15 deg from 15 to 90 (straight up)."""
    out = []
    for s in np.arange(4.0, 9.01, 0.05):
        seg = cut(GLASS + SKIN, 1, Y_NOSE + s)
        z = sill(s)[1]
        row = []
        for a in range(15, 91, 15):
            t = ray(seg, np.array([0.003, z]), np.array([math.cos(math.radians(a)), math.sin(math.radians(a))]))
            t = t[t < .75]
            row.append(round(float(t.max()), 4) if len(t) else None)
        out.append([round(float(s), 2), row])
    return out


def chord(pats, axis, at, fr, lo=None, hi=None, keep=None):
    """Edges and thickness of a panel in the plane axis = at: [s_le, s_te, [[upper, lower] per fr]]."""
    seg = cut(pats, axis, at)
    if axis == 2:
        seg = seg[..., ::-1]                                     # (y, x)
    if keep is not None:
        m = (seg[..., 1].min(1) > keep[0]) & (seg[..., 1].max(1) < keep[1])
        seg = seg[m]
    a = float(seg[..., 0].min()) if lo is None else Y_NOSE + lo
    b = float(seg[..., 0].max()) if hi is None else Y_NOSE + hi
    th = []
    for f in fr:
        y = a + (b - a) * min(max(f, .004), .996)
        t = ray(seg, np.array([y, -9.0]), np.array([1e-9, 1.0]))
        th.append([round(float(t.max()) - 9, 4), round(float(t.min()) - 9, 4)] if len(t) else None)
    return [round(a - Y_NOSE, 4), round(b - Y_NOSE, 4), th]


CUTS = [0, .06, .15, .3, .5, .7, .85, 1]


def panels():
    out = {'cuts': CUTS, 'wing': [], 'stab': [], 'canard': [], 'fin': [], 'ventral': []}
    for x in (2.55, 3.0, 3.45, 3.65, 4.5, 5.3, 5.42, 6.3, 7.0, 7.2):
        out['wing'].append([x] + chord(WING, 0, x, CUTS, keep=(.2, .8)))
    for x in (2.30, 2.7, 3.05, 3.4, 3.7, 4.05, 4.2, 4.5, 4.8, 4.88):
        out['stab'].append([x] + chord(STAB, 0, x, CUTS, keep=(-.4, .02)))
    for x in (1.95, 2.2, 2.6, 3.0, 3.2):
        out['canard'].append([x] + chord(CANARD, 0, x, CUTS))
    for z in (.5, .8, 1.2, 1.8, 2.4, 2.66, 2.72, 3.2, 3.45, 3.6, 3.68):
        out['fin'].append([z] + chord(FIN, 2, z, CUTS, keep=(2.02, 2.28)))
    for z in (-.3, -.5, -.8, -1.0, -1.1):
        out['ventral'].append([z] + chord(('#tail_312_0',), 2, z, CUTS, keep=(2.02, 2.3)))
    return out


def box(pat):
    P = geo((pat,))[0]
    lo, hi = P.min(0), P.max(0)
    return {'x': [round(float(lo[0]), 3), round(float(hi[0]), 3)], 's': [round(float(lo[1]) - Y_NOSE, 3), round(float(hi[1]) - Y_NOSE, 3)],
            'z': [round(float(lo[2]), 3), round(float(hi[2]), 3)]}


M = {'y_nose': Y_NOSE, 'length': 21.84, 'sill': SILL, 'sections': sections(), 'glass': glass(), 'canopy': canopy(), 'panels': panels(),
     'boxes': {k: box(p) for k, p in {'main_wheel': '#wheel_l_', 'nose_wheels': '#wheel_c_', 'main_leg': '#gear_l1_', 'nose_leg': '#gear_c1_',
                                      'hook': '#hook_', 'irst': '#optic1_', 'rail': '#pylon_7_259_0', 'airbrake': '#airbrake_l_',
                                      'nozzle': '#nozzle1_', 'main_door': '#gear_l14_', 'main_door2': '#gear_l9_',
                                      'nose_door': '#gear_c_', 'nose_door2': '#gear_c6_', 'seat': '#seat_01'}.items()}}
json.dump(M, open(os.path.join(HERE, 'measure.json'), 'w'))
result = {'boxes': M['boxes'], 'glass': M['glass'][::4], 'fin': [[r[0], r[1], r[2], r[3][3]] for r in M['panels']['fin']],
          'ventral': [[r[0], r[1], r[2], r[3][3]] for r in M['panels']['ventral']],
          'stab': [[r[0], r[1], r[2], r[3][3]] for r in M['panels']['stab']], 'canard': [[r[0], r[1], r[2], r[3][3]] for r in M['panels']['canard']],
          'wing': [[r[0], r[1], r[2], r[3]] for r in M['panels']['wing']]}
