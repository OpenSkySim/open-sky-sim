"""Su-33 'Flanker-D', low-poly, built with the lowpoly-jet skill (.claude/skills/lowpoly-jet).

Inputs (all in this folder, made from the repo's high-detail reference data/Su-33_clean.blend):
    measure.json   measure.py: the reference's skin sampled in columns per station, the nacelle
                   walls, canopy glass, fin points and gear parts, scaled to the published
                   length 21.185 m (F = 21.185 / 20.86) in the reference's own frame
                   (Blender -Y forward, +X left wing, +Z up, probe tip at y = -10.714)
    data/su33_v3_refs/*.png + refs.json   make_refs.py: ortho silhouettes of the reference
                   (side, top, front, rear, bottom) at 0.01 m/px unscaled, for the overlays

The reference's outer wing panels, flaps, ailerons and stabilator tips lost their pivots in
the import (they sit at the origin), so those come from the reference's fold rib and wing
lines extended at the published 42 deg leading-edge sweep to the 14.70 m span, with the
stabilator from the published three-view (examples/su33/make_drawing.py).

Run headless (or exec() through the Blender connector):
    blender -b --factory-startup --python-exit-code 1 -P build_su33_v3.py -- OUT_DIR
Writes OUT_DIR/lp_su33.aircraft.pack (+ glbs), data/su33_v3.blend and overlay renders.
"""
import importlib
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
sys.path.insert(0, os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'))
import lpj  # noqa: E402
importlib.reload(lpj)

ID = 'lp_su33'
M = json.load(open(os.path.join(HERE, 'measure.json')))
F = M['F']
L = 21.185
lpj.set_length(L, ID, y_nose=M['nose_y'])
Y = lpj.Y
GREY = 'VEHICLE_PLANE_GREY'
DARK = 'VEHICLE_PLANE_ENGINE'
METAL = '#8a8784'
METAL_DARK = '#5c5955'
GLASS = 'GLASS'
GEAR_GREY = '#9a9c9d'
TYRE = '#1e1e1d'
RADOME = '#c9cbc9'


def tab(points):
    """Piecewise-linear function of s from [(s, v), ...]."""
    pts = sorted(points)

    def f(s):
        if s <= pts[0][0]:
            return pts[0][1]
        for (a, va), (b, vb) in zip(pts, pts[1:]):
            if s <= b:
                return va + (vb - va) * (s - a) / (b - a)
        return pts[-1][1]
    return f


# ------------------------------------------------------------------ body sections from the reference
BODY = {round(b['s'], 3): b for b in M['body']}
U = (0.0, 0.25, 0.5, 0.72, 0.87, 0.97)          # column fractions of the half width; the edge is one more point

# side-view spine (centre top), the reference's side silhouette where the skin is open (airbrake
# bay, cockpit), so the loft runs smooth under the separate canopy and airbrake
spine = tab([(0.75, 0.01), (1.0, 0.14), (1.5, 0.38), (2.0, 0.57), (2.5, 0.74), (3.0, 0.89), (3.5, 1.01),
             (4.0, 1.10), (4.4, 1.12), (5.0, 1.02), (6.5, 1.04), (7.0, 1.12), (7.5, 1.60), (8.0, 1.54),
             (8.5, 1.50), (9.0, 1.46), (9.5, 1.40), (10.0, 1.28), (11.0, 1.14), (12.0, 1.03), (13.0, 0.97),
             (13.5, 0.89), (14.0, 0.83), (15.0, 0.72), (16.0, 0.64), (17.0, 0.56), (18.0, 0.51), (19.0, 0.50),
             (20.0, 0.46), (20.5, 0.42), (21.0, 0.29), (21.185, 0.18)])
keel = tab([(0.75, 0.01), (1.0, -0.06), (1.5, -0.16), (2.0, -0.23), (2.5, -0.26), (3.0, -0.29), (3.5, -0.28),
            (4.0, -0.25), (4.5, -0.23), (5.0, -0.18), (5.5, -0.12), (6.0, -0.08), (6.5, -0.04), (7.5, 0.0),
            (9.0, 0.03), (10.0, 0.05), (16.0, 0.05), (16.75, -0.28), (20.0, -0.26), (20.5, -0.22),
            (21.0, 0.06), (21.185, 0.16)])
# half width of the centre body: the reference out to the boom line, then the tail between the nozzles
edge_rear = tab([(16.25, 2.1), (16.75, 1.75), (17.25, 1.0), (17.75, 0.62), (19.0, 0.52), (19.5, 0.45),
                 (20.0, 0.36), (20.5, 0.25), (21.0, 0.11), (21.185, 0.0)])
z_edge_rear = tab([(16.25, 0.42), (17.0, 0.30), (17.75, 0.18), (19.0, 0.10), (20.0, 0.06), (20.5, 0.08),
                   (21.0, 0.14), (21.185, 0.17)])
deck = tab([(4.3, 1.12), (5.0, 1.0), (6.5, 1.02), (7.0, 1.1), (7.6, 1.45)])   # under the canopy
nac_outer = lambda s: 1.85                                          # the nacelle's clip box edge


def edge_at(s):
    if s >= 16.25:
        return edge_rear(s)
    b = BODY[round(round(s * 4) / 4, 3)]
    return min(b['edge'], 2.1)


def crossings(s, x):
    """The reference skin's z crossings at (x, s), from the nearest sampled column."""
    b = BODY[round(round(s * 4) / 4, 3)]
    best = min(b['cols'], key=lambda c: abs(c[0] - x))
    return best[1] if abs(best[0] - x) < 0.12 else []


def top_z(s, x, hw):
    if 4.3 < s < 7.6 and x < 0.56:
        return deck(s) - 0.12 * max(0.0, x - 0.3) / 0.26
    if s >= 16.25:
        zs = [z for z in crossings(s, x) if z < spine(s) + 0.05]
        z_e = z_edge_rear(s)
        lin = spine(s) + (z_e - spine(s)) * (x / max(hw, 1e-6)) ** 1.6
        return max(zs) if zs and x < hw * 0.9 and abs(max(zs) - lin) < 0.25 else lin
    cap = spine(s) + 0.04
    if x > 1.8 and s > 14.5:
        cap = 0.6                                       # fin roots
    zs = [z for z in crossings(s, x) if z <= cap]
    if x < 0.05 or not zs or (9.6 < s < 13.0 and x < 0.6):
        if x < 0.05:
            return spine(s)
        return None
    return max(zs)


def bot_z(s, x, hw):
    if x < 0.05:
        return keel(s)
    if s >= 16.25:
        z_e = z_edge_rear(s)
        return keel(s) + (z_e - keel(s)) * (x / max(hw, 1e-6)) ** 1.6
    if 9.7 <= s < 10.25 and 0.56 <= x <= nac_outer(10.5) + 0.03:
        return 0.33                                     # just above the raked intake's upper lip
    if s >= 10.25:
        if x < 0.56:
            return keel(s)
        if x <= nac_outer(s) + 0.03:
            return 0.05                                 # hidden inside the nacelle
        zs = [z for z in crossings(s, x) if z >= 0.2]
        return min(zs) if zs else 0.38
    zs = crossings(s, x)
    if 6.4 < s < 9.8 and x < 0.3:
        return keel(s) + 0.08 * x / 0.3                 # nose-gear bay: a flat floor for the doors
    return min(zs) if zs else None


def half_section(s):
    hw = edge_at(s)
    if hw < 0.01:
        return None
    top, bot = [], []
    for u in U:
        x = u * hw
        top.append([x, top_z(s, x, hw)])
        bot.append([x, bot_z(s, x, hw)])
    # the edge point: mid of the outermost column's crossings
    zs = crossings(s, hw * 0.995) if s < 16.25 else []
    z_e = z_edge_rear(s) if s >= 16.25 else (0.5 * (max(zs) + min(zs)) if zs else None)
    return {'s': s, 'hw': hw, 'top': top, 'bot': bot, 'edge': z_e}


STATIONS = [0.75, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0, 9.5,
            10.0, 10.5, 11.0, 11.5, 12.0, 13.0, 14.0, 15.0, 15.5, 16.0, 16.25, 16.75, 17.25, 17.75, 18.5,
            19.25, 20.0, 20.5, 21.0, 21.185]


def fill_gaps(secs):
    """Missing samples (open bays, cockpit, airbrake well, no data) by interpolation along s at
    the same column; then a light 1-2-1 smoothing along s of everything but the ends."""
    keys = [('top', i) for i in range(len(U))] + [('bot', i) for i in range(len(U))] + [('edge', None)]
    for kind, i in keys:
        vals = [(sec[kind][i][1] if i is not None else sec[kind]) for sec in secs]
        known = [(k, v) for k, v in enumerate(vals) if v is not None]
        for k, v in enumerate(vals):
            if v is None:
                a = max((p for p in known if p[0] < k), default=None, key=lambda p: p[0])
                b = min((p for p in known if p[0] > k), default=None, key=lambda p: p[0])
                if a and b:
                    sa, sb = secs[a[0]]['s'], secs[b[0]]['s']
                    v = a[1] + (b[1] - a[1]) * (secs[k]['s'] - sa) / (sb - sa)
                else:
                    v = (a or b)[1]
                if i is None:
                    secs[k][kind] = v
                else:
                    secs[k][kind][i][1] = v
    for sec in secs:                                    # keep top above bottom
        for i in range(len(U)):
            if sec['top'][i][1] < sec['bot'][i][1] + 0.02:
                mid = 0.5 * (sec['top'][i][1] + sec['bot'][i][1])
                sec['top'][i][1], sec['bot'][i][1] = mid + 0.01, mid - 0.01
        lo = max(sec['bot'][-1][1], min(sec['top'][-1][1], sec['edge']))
        sec['edge'] = lo
    return secs


def body():
    secs = fill_gaps([half_section(s) for s in STATIONS[:-1]])
    rings = []
    for sec in secs:
        y = Y(sec['s'])
        half = [Vector((x, y, z)) for x, z in sec['top']] + [Vector((sec['hw'], y, sec['edge']))] + \
               [Vector((x, y, z)) for x, z in reversed(sec['bot'])]
        other = [Vector((-p.x, p.y, p.z)) for p in reversed(half[1:-1])]
        rings.append(half + other)
    n = len(rings[0])
    tail = Vector((0.0, Y(STATIONS[-1]), 0.17))
    rings.append([tail.copy() for _ in range(n)])
    first = rings[0]
    nose = sum(first, Vector()) / len(first)
    rings[0] = [nose.copy() for _ in range(n)]
    ob = lpj.loft('Fuselage', rings, GREY, 'Body', smooth_deg=38)
    return ob, secs


def radome_and_probe():
    lpj.tube('Probe', (0, Y(0.0), 0.0), (0, Y(0.9), 0.0), 0.012, 0.03, 6, '#5a5a5a', 'Body')


# ------------------------------------------------------------------ canopy (windscreen fixed, canopy opens)
CAN = [(4.36, 0.10, 1.17), (4.56, 0.28, 1.30), (4.76, 0.31, 1.41), (4.96, 0.36, 1.52), (5.16, 0.42, 1.62),
       (5.36, 0.48, 1.71), (5.56, 0.51, 1.78), (5.76, 0.52, 1.82), (6.16, 0.52, 1.835), (6.56, 0.47, 1.80),
       (6.96, 0.36, 1.74), (7.36, 0.24, 1.66), (7.6, 0.14, 1.60)]
CAN_SPLIT = 5.36


def canopy_ring(s, hw, top, n=5):
    """Glass section: from the sill (x = hw, z = deck) over the top and back down, 2n-1 points."""
    sill = deck(s) - 0.02
    pts = []
    for i in range(n):
        a = math.pi / 2 * i / (n - 1)
        pts.append(Vector((hw * math.cos(a) ** 0.8, Y(s), sill + (top - sill) * math.sin(a) ** 1.35)))
    return pts + [Vector((-p.x, p.y, p.z)) for p in reversed(pts[:-1])]


def canopy():
    rings_ws = [canopy_ring(s, hw, t) for s, hw, t in CAN if s <= CAN_SPLIT]
    rings_cp = [canopy_ring(s, hw, t) for s, hw, t in CAN if s >= CAN_SPLIT]
    # glass rings are open at the bottom: close each part with the deck below
    ws = _glass('Windscreen', rings_ws, 'Body')
    cp = _glass('Canopy', rings_cp, 'Body')
    return ws, cp


def _glass(name, rings, collection):
    closed = []
    for r in rings:
        sill_mid = Vector((0.0, r[0].y, r[0].z - 0.05))
        closed.append(r + [sill_mid])
    return lpj.loft(name, closed, GLASS, collection)


# ------------------------------------------------------------------ nacelles: raked intake -> round nozzle
# measured 1:1 from the reference: the raked intake, its thick upper lip under the LERX, the slab
# side walls and the duct; the round rear (nozzle fairing, metal nozzle) is drawn
NAC_WALL = tab([(10.0, 1.31), (10.5, 1.33), (11.0, 1.38), (12.0, 1.47), (13.0, 1.56), (14.0, 1.60),
                (15.0, 1.68)])                         # the reference's outer wall, for the clip box
NAC_N = 24
NAC_LIP = (9.5, 11.0)
NAC_OPEN = (0.95, -0.28)                   # a point in the opening, seen from ahead
NAC_MEASURED = [11.5, 12.0, 12.75, 13.5, 14.25, 15.0]
NAC_COMPARE = [11.5, 12.0, 12.75, 13.5, 14.25, 15.0]
NAC_REAR = [
    {'s': 16.5, 'cx': 1.13, 'cz': -0.15, 'w': 1.22, 'h': 1.28, 'radii': (0.95, 0.95, 0.95, 0.95)},
    {'s': 17.6, 'cx': 1.14, 'cz': -0.16, 'w': 1.20, 'h': 1.22, 'mat': METAL},
    {'s': 18.6, 'cx': 1.15, 'cz': -0.18, 'w': 1.12, 'h': 1.12, 'mat': METAL_DARK},
    {'s': 19.6, 'cx': 1.15, 'cz': -0.22, 'w': 0.98, 'h': 0.98},
]
# the reference's nacelle is a trapezoid, wider at the top: x 0.55-1.78 under the LERX, 0.75-1.6
# at the bottom (z -0.82), around a duct of x 0.83-1.45; the box keeps the pylons, the gear bay
# and the LERX out
nac_centre = lambda s: (1.15, -0.35)
def nac_box(s):
    """Clip box of the nacelle at s. At the lip (s < 11.3) it hugs the intake's slab walls, so
    the fuselage side (x 0.45) and the glove fairing outboard (x 1.6) stay out."""
    k = min(1.0, max(0.0, (s - 11.3) / 0.3))
    return (0.53 - 0.08 * k, 1.50 + 0.38 * k, -0.90, 0.30)


def load_reference():
    """The high-detail reference's hull (su33_body), scaled to the published length, hidden
    from renders and export: the intake is measured from it and compared against it."""
    name = f'{ID}_ref'
    col = bpy.data.collections.get(name)
    if col is None:
        with bpy.data.libraries.load(os.path.join(REPO, 'data', 'Su-33_clean.blend')) as (src, dst):
            dst.collections = ['su33_body']
        col = dst.collections[0]
        col.name = name
        bpy.context.scene.collection.children.link(col)
        for o in col.objects:
            o.matrix_world = Matrix.Scale(F, 4) @ o.matrix_world
    for o in col.objects:
        o.hide_render = True
    bpy.context.view_layer.update()
    near = []
    for o in col.objects:
        if o.type != 'MESH':
            continue
        vs = [o.matrix_world @ Vector(c) for c in o.bound_box]
        if max(v.x for v in vs) > 0.5 and min(v.y for v in vs) < Y(15.5) and max(v.y for v in vs) > Y(9.5) \
                and min(v.z for v in vs) < 0.0:
            near.append(o)
    return near


def nacelles(ref):
    rings, meas = lpj.measure_nacelle(ref, NAC_N, NAC_LIP, NAC_MEASURED, nac_centre, nac_box,
                                      open_centre=NAC_OPEN)
    left = lpj.nacelle('Nacelle_L', rings + NAC_REAR, n=NAC_N,
                       intake={**meas, 'depth': 2.2, 'face': 0.8, 'spinner': 0.15},
                       nozzle={'lip': 0.03, 'depth': 0.7, 'face': 0.75, 'cone': 0.35},
                       mat=GREY, dark=DARK)
    cmp = lpj.nacelle_compare(left, ref, NAC_COMPARE, nac_centre, nac_box, open_centre=NAC_OPEN,
                              lip_range=NAC_LIP, duct_to=11.4)
    right = lpj.mirror_object(left)
    return left, right, cmp, meas


# ------------------------------------------------------------------ booms (tail beams) and fins
BOOM = [(14.75, 0.50, 0.22), (16.0, 0.45, -0.26), (17.0, 0.40, -0.28), (18.0, 0.38, -0.28),
        (18.5, 0.29, -0.28), (19.0, -0.08, -0.28), (19.5, -0.16, -0.27), (20.08, -0.235, -0.255)]


def booms():
    n = 8
    rings = []
    for s, zt, zb in BOOM:
        w = 0.34 if s < 19.8 else 0.08
        shp = lpj.shape_ring(w, max(zt - zb, 0.02), (1, 1, 1, 1), n)
        rings.append([Vector((1.93 + x, Y(s), 0.5 * (zt + zb) + z)) for x, z in shp])
    ob = lpj.loft('Boom_L', rings, GREY, 'Body')
    return ob, lpj.mirror_object(ob)


FIN_X = 2.06
FIN_ROOT = (15.15, 18.45, 0.32)          # LE s, TE s, z
FIN_TIP = (17.75, 18.68, 3.50)


def fins():
    root = ((FIN_X, Y(FIN_ROOT[0]), FIN_ROOT[2]), (FIN_X, Y(FIN_ROOT[1]), FIN_ROOT[2]))
    tip = ((FIN_X, Y(FIN_TIP[0]), FIN_TIP[2]), (FIN_X, Y(FIN_TIP[1]), FIN_TIP[2]))
    # the rudder: from z 0.95 up to 3.30, hinge 0.85 m ahead of the TE at the bottom, 0.55 at the top
    # split the fin into: lower fin (below the rudder), main fin (fixed, ahead of the hinge), the
    # rudder and the fin tip above it
    def at(z):
        f = (z - FIN_ROOT[2]) / (FIN_TIP[2] - FIN_ROOT[2])
        le = FIN_ROOT[0] + (FIN_TIP[0] - FIN_ROOT[0]) * f
        te = FIN_ROOT[1] + (FIN_TIP[1] - FIN_ROOT[1]) * f
        return le, te
    z0, z1 = 0.95, 3.30
    (le0, te0), (le1, te1) = at(z0), at(z1)
    h0 = 1 - 0.85 / (te0 - le0)
    h1 = 1 - 0.55 / (te1 - le1)
    P = lambda s, z: (FIN_X, Y(s), z)
    parts = []
    parts.append(lpj.panel('Fin_Lower_L', (P(FIN_ROOT[0], FIN_ROOT[2]), P(FIN_ROOT[1], FIN_ROOT[2])),
                           (P(le0, z0), P(te0, z0)), tc=0.045, up=(1, 0, 0), mat=GREY, collection='Body'))
    parts.append(lpj.panel('Fin_L', (P(le0, z0), P(te0, z0)), (P(le1, z1), P(te1, z1)), tc=0.045, tc_tip=0.04,
                           chord=((0, 0), (h0, h1)), up=(1, 0, 0), mat=GREY, collection='Body'))
    parts.append(lpj.panel('Fin_Tip_L', (P(le1, z1), P(te1, z1)), (P(FIN_TIP[0], FIN_TIP[2]), P(FIN_TIP[1], FIN_TIP[2])),
                           tc=0.04, up=(1, 0, 0), mat=GREY, collection='Body'))
    rud = lpj.panel('Rudder_L', (P(le0, z0), P(te0, z0)), (P(le1, z1), P(te1, z1)), tc=0.045, tc_tip=0.04,
                    chord=((h0, h1), (1, 1)), up=(1, 0, 0), mat=GREY, collection='Body')
    ha = P(le0 + h0 * (te0 - le0), z0)
    hb = P(le1 + h1 * (te1 - le1), z1)
    for p in parts:
        lpj.mirror_object(p)
    rud_r = lpj.mirror_object(rud)
    lpj.make_surface(rud, ha, hb, 'rudderLeft', kind='rudder', side='L', range_deg=25)
    lpj.make_surface(rud_r, (-ha[0], ha[1], ha[2]), (-hb[0], hb[1], hb[2]), 'rudderRight', kind='rudder', side='R',
                     range_deg=25)
    return rud, rud_r


# ------------------------------------------------------------------ wing: inner (fixed) + folding outer
X_ROOT, X_FOLD, X_TIP = 2.05, 3.55, 7.15
Z_ROOT, ANHEDRAL = 0.46, math.radians(2.5)
LE = lambda x: 10.72 + 0.88 * (x - 2.0)                 # wing + slat leading edge (42 deg), the reference's
TE = tab([(X_ROOT, 17.45), (X_TIP, 16.75)])               # flap / aileron trailing edge
HINGE_TE = tab([(X_ROOT, 16.45), (X_TIP, 15.95)])         # flap / aileron hinge line
HINGE_LE = lambda x: LE(x) + 0.50                         # slat hinge line
Z = lambda x: Z_ROOT - math.tan(ANHEDRAL) * (x - X_ROOT)
X_AIL = 5.15                                              # flap / aileron break on the outer panel
GAP = 0.01


def wpt(x, s):
    return (x, Y(s), Z(x))


def chord_frac(x, s):
    return (s - LE(x)) / (TE(x) - LE(x))


def wing_part(name, x0, x1, a, b, tc0=0.05, tc1=None, coll='Body'):
    """Wing strip between spans x0 and x1, chord fractions a..b (each a pair per end or one value)."""
    root = (wpt(x0, LE(x0)), wpt(x0, TE(x0)))
    tip = (wpt(x1, LE(x1)), wpt(x1, TE(x1)))
    return lpj.panel(name, root, tip, tc=tc0, tc_tip=tc1, chord=(a, b), mat=GREY, collection=coll)


def wing():
    hs = lambda x: chord_frac(x, HINGE_LE(x))
    ht = lambda x: chord_frac(x, HINGE_TE(x))
    xi0, xi1 = X_ROOT, X_FOLD - GAP
    xo0, xo1 = X_FOLD + GAP, X_TIP
    out = {}
    # inner wing (fixed), inner slat, inner flap (flaperon)
    out['inner'] = wing_part('Wing_Inner_L', xi0, xi1, ((hs(xi0), hs(xi1))), ((ht(xi0), ht(xi1))), 0.05, 0.048)
    out['slatInner'] = wing_part('Slat_Inner_L', xi0 + 0.25, xi1, (0, 0), (hs(xi0 + 0.25), hs(xi1)), 0.05, 0.048)
    out['flapInner'] = wing_part('Flap_Inner_L', xi0 + 0.1, xi1, (ht(xi0 + 0.1), ht(xi1)), (1, 1), 0.05, 0.048)
    # outer (folding) wing, outer slat, flap, aileron
    out['fold'] = wing_part('Wing_Fold_L', xo0, xo1, (hs(xo0), hs(xo1)), (ht(xo0), ht(xo1)), 0.048, 0.04)
    out['slat'] = wing_part('Slat_L', xo0, xo1 - 0.05, (0, 0), (hs(xo0), hs(xo1 - 0.05)), 0.048, 0.04)
    out['flap'] = wing_part('Flap_L', xo0, X_AIL - GAP, (ht(xo0), ht(X_AIL - GAP)), (1, 1), 0.048, 0.044)
    out['aileron'] = wing_part('Aileron_L', X_AIL + GAP, xo1 - 0.1, (ht(X_AIL + GAP), ht(xo1 - 0.1)), (1, 1), 0.044, 0.04)
    # the wing-tip launch rail, on the fold panel
    rail = lpj.tube('Rail_L', (X_TIP + 0.06, Y(LE(X_TIP) - 0.35), Z(X_TIP) - 0.02),
                    (X_TIP + 0.06, Y(TE(X_TIP) + 0.05), Z(X_TIP) - 0.02), 0.055, 0.055, 6, GREY, 'Body')
    out['rail'] = rail
    return out


def merge_into(target, others):
    """Join meshes (same material) into target."""
    bpy.ops.object.select_all(action='DESELECT')
    for o in others:
        o.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
    return target


def wing_surfaces(w):
    """Hinges, roles and parents as the sim's Su-33 (aircraftRegistry buildSu33Def)."""
    xi0, xi1 = X_ROOT, X_FOLD - GAP
    xo0, xo1 = X_FOLD + GAP, X_TIP
    merge_into(w['fold'], [w['rail']])
    pairs = []
    for key in ('inner', 'slatInner', 'flapInner', 'fold', 'slat', 'flap', 'aileron'):
        pairs.append((key, w[key], lpj.mirror_object(w[key])))
    R = lambda p: (-p[0], p[1], p[2])
    for key, ob_l, ob_r in pairs:
        for ob, side, nm in ((ob_l, 'L', 'Left'), (ob_r, 'R', 'Right')):
            mir = (lambda p: p) if side == 'L' else R
            if key == 'inner':
                continue
            if key == 'fold':
                a, b = mir(wpt(X_FOLD, LE(X_FOLD))), mir(wpt(X_FOLD, TE(X_FOLD)))
                lpj.make_surface(ob, a, b, f'wingFold{nm}', control='fold', sign=1.0 if side == 'L' else -1.0,
                                 range_deg=126.0)
                continue
            if key in ('slatInner', 'slat'):
                x0, x1 = (xi0, xi1) if key == 'slatInner' else (xo0, xo1)
                a, b = mir(wpt(x0, HINGE_LE(x0))), mir(wpt(x1, HINGE_LE(x1)))
                # slat hinge on the lower skin: droops the nose down
                a, b = (a[0], a[1], a[2] - 0.03), (b[0], b[1], b[2] - 0.03)
                ob2 = lpj.make_surface(ob, a, b, f'{key}{nm}', kind='slat', side=side, range_deg=25)
            else:
                x0, x1 = {'flapInner': (xi0, xi1), 'flap': (xo0, X_AIL), 'aileron': (X_AIL, xo1)}[key]
                a, b = mir(wpt(x0, HINGE_TE(x0))), mir(wpt(x1, HINGE_TE(x1)))
                kind = 'aileron' if key == 'aileron' else 'flap'
                rng = {'flapInner': 35, 'flap': 30, 'aileron': 20}[key]
                ob2 = lpj.make_surface(ob, a, b, f'{key}{nm}', kind=kind, side=side, range_deg=rng)
            if key in ('slat', 'flap', 'aileron'):
                ob2['lpa_sweep_parent'] = f'wingFold{nm}'


# ------------------------------------------------------------------ canards and stabilators
def canards():
    zc = 0.52
    root = ((1.55, Y(8.55), zc), (1.55, Y(10.3), zc))
    tip = ((3.12, Y(10.52), zc + 0.04), (3.12, Y(10.95), zc + 0.04))
    ob = lpj.panel('Canard_L', root, tip, tc=0.045, tc_tip=0.04, mat=GREY, collection='Body')
    obr = lpj.mirror_object(ob)
    piv = 9.75
    lpj.make_surface(ob, (1.55, Y(piv), zc), (3.12, Y(piv), zc + 0.04), 'canardLeft', kind='canard', side='L',
                     range_deg=20)
    lpj.make_surface(obr, (-1.55, Y(piv), zc), (-3.12, Y(piv), zc + 0.04), 'canardRight', kind='canard', side='R',
                     range_deg=20)


ZS = -0.10
STAB_ROOT = (2.12, 16.95, 20.55)          # x, LE s, TE s at the boom
STAB_FOLD = 2.78
STAB_TIP = (4.95, 19.35, 20.30)
STAB_PIVOT_S = 19.05


def stabs():
    def at(x):
        f = (x - STAB_ROOT[0]) / (STAB_TIP[0] - STAB_ROOT[0])
        return (STAB_ROOT[1] + (STAB_TIP[1] - STAB_ROOT[1]) * f, STAB_ROOT[2] + (STAB_TIP[2] - STAB_ROOT[2]) * f)
    P = lambda x, s: (x, Y(s), ZS - 0.02 * (x - STAB_ROOT[0]))
    (a0, b0), (a1, b1) = at(STAB_ROOT[0]), at(STAB_FOLD - GAP)
    (c0, d0) = at(STAB_FOLD + GAP)
    inner = lpj.panel('Stab_L', (P(STAB_ROOT[0], a0), P(STAB_ROOT[0], b0)), (P(STAB_FOLD - GAP, a1), P(STAB_FOLD - GAP, b1)),
                      tc=0.045, tc_tip=0.043, mat=GREY, collection='Body')
    outer = lpj.panel('Stab_Fold_L', (P(STAB_FOLD + GAP, c0), P(STAB_FOLD + GAP, d0)),
                      (P(STAB_TIP[0], STAB_TIP[1]), P(STAB_TIP[0], STAB_TIP[2])), tc=0.043, tc_tip=0.035,
                      mat=GREY, collection='Body')
    inner_r, outer_r = lpj.mirror_object(inner), lpj.mirror_object(outer)
    piv = lambda x: (x, Y(STAB_PIVOT_S), ZS)
    lpj.make_surface(inner, piv(0.0), piv(STAB_FOLD), 'elevatorLeft', kind='stabilator', side='L',
                     control='stabilatorLeft', range_deg=20)
    lpj.make_surface(inner_r, piv(0.0), piv(-STAB_FOLD), 'elevatorRight', kind='stabilator', side='R',
                     control='stabilatorRight', range_deg=20)
    # tips fold up about the fold rib (fore-aft hinge)
    fa, fb = (STAB_FOLD, Y(c0), ZS), (STAB_FOLD, Y(d0), ZS)
    lpj.make_surface(outer, fa, fb, 'stabFoldLeft', control='fold', sign=1.0, range_deg=90.0)
    lpj.make_surface(outer_r, (-fa[0], fa[1], fa[2]), (-fb[0], fb[1], fb[2]), 'stabFoldRight', control='fold',
                     sign=-1.0, range_deg=90.0)
    outer['lpa_sweep_parent'] = 'elevatorLeft'
    outer_r['lpa_sweep_parent'] = 'elevatorRight'


# ------------------------------------------------------------------ dorsal airbrake
def airbrake():
    s0, s1, hw = 8.05, 10.45, 0.44
    bm = bmesh.new()
    sec = lambda s: [Vector((x, Y(s), z)) for x, z in
                     ((hw, spine(s) - 0.17), (0.25, spine(s) - 0.05), (0.0, spine(s) + 0.012),
                      (-0.25, spine(s) - 0.05), (-hw, spine(s) - 0.17))]
    a, b = sec(s0), sec(s1)
    up = Vector((0, 0, 1))
    va = [bm.verts.new(p + up * 0.012) for p in a]
    vb = [bm.verts.new(p + up * 0.012) for p in b]
    ia = [bm.verts.new(p - up * 0.03) for p in a]
    ib = [bm.verts.new(p - up * 0.03) for p in b]
    for i in range(4):
        bm.faces.new((va[i], va[i + 1], vb[i + 1], vb[i]))
        bm.faces.new((ia[i + 1], ia[i], ib[i], ib[i + 1]))
        bm.faces.new((va[i + 1], va[i], ia[i], ia[i + 1]))
        bm.faces.new((vb[i], vb[i + 1], ib[i + 1], ib[i]))
    bm.faces.new((va[0], vb[0], ib[0], ia[0]))
    bm.faces.new((vb[4], va[4], ia[4], ib[4]))
    ob = lpj.mesh_object('Airbrake', bm, GREY, 'Body')
    lpj.make_surface(ob, (0.4, Y(s0), spine(s0) - 0.02), (-0.4, Y(s0), spine(s0) - 0.02), 'speedbrake',
                     kind='airbrake', range_deg=52)


# ------------------------------------------------------------------ landing gear (modelled down, doors shut)
GROUND = -2.03


def fold_to(pivot, down, up):
    """Axis and angle (deg) that swing the point `down` about `pivot` onto the direction of `up`."""
    v = Vector(down) - Vector(pivot)
    t = Vector(up) - Vector(pivot)
    return tuple(v.cross(t).normalized()), math.degrees(v.angle(t))


def gear():
    # nose: twin wheels, retracts forward into the bay under the cockpit
    nr, nw, ns = 0.307, 0.17, 8.66
    n_axle = (0.0, Y(ns), GROUND + nr)
    n_piv = (0.0, Y(8.55), 0.30)
    pieces = []
    for side in (1, -1):
        pieces.append(lpj.wheel(f'NoseWheel{"L" if side > 0 else "R"}', (0.135 * side, n_axle[1], n_axle[2]), nr, nw,
                                sides=10, mat=TYRE))
    strut = lpj.tube('NoseStrut', n_piv, (0.0, n_axle[1] + 0.02, n_axle[2] + 0.05), 0.07, 0.06, 6, GEAR_GREY)
    axle = lpj.tube('NoseAxle', (0.25, n_axle[1], n_axle[2]), (-0.25, n_axle[1], n_axle[2]), 0.04, 0.04, 6, GEAR_GREY)
    merge_into(strut, [axle])
    keys = lpj.leg_keys((-1, 0, 0), 100.0)
    for p in pieces + [strut]:
        lpj.gear_part(p, n_piv, keys)
    # nose bay doors: two long doors either side of the bay centreline, hinged at the outer edge
    for side, nm in ((1, 'L'), (-1, 'R')):
        zb0, zb1 = keel(6.6) - 0.012, keel(8.9) - 0.012
        x_in, x_out = 0.005 * side, 0.24 * side
        corners = [(x_in, Y(6.6), zb0), (x_out, Y(6.6), zb0 + 0.02), (x_out, Y(8.9), zb1 + 0.02), (x_in, Y(8.9), zb1)]
        door = lpj.plate(f'NoseDoor{nm}', corners, 0.02, normal=(0, 0, -1), mat=GREY)
        hinge = (x_out, Y(7.75), zb0 + 0.02)
        lpj.gear_part(door, hinge, lpj.door_keys((0, -side, 0), 90.0))
    # mains: single wheels, retract forward, wheel turned flat into the wing root
    mr, mw, ms, mx = 0.388, 0.22, 14.13, 1.94
    m_axle_z = GROUND + mr
    for side, nm in ((1, 'L'), (-1, 'R')):
        piv = (1.80 * side, Y(14.0), 0.48)
        tyre = lpj.wheel(f'MainWheel{nm}', (mx * side, Y(ms), m_axle_z), mr, mw, sides=12, mat=TYRE)
        leg = lpj.tube(f'MainStrut{nm}', piv, (1.83 * side, Y(ms) - 0.02, m_axle_z + 0.08), 0.085, 0.07, 6, GEAR_GREY)
        ax = lpj.tube(f'MainAxle{nm}', (1.80 * side, Y(ms), m_axle_z), ((mx + 0.12) * side, Y(ms), m_axle_z), 0.045,
                      0.045, 6, GEAR_GREY)
        merge_into(leg, [ax])
        strut_dir = (Vector(piv) - Vector((1.83 * side, Y(ms) - 0.02, m_axle_z + 0.08))).normalized()
        # fold forward and a little inboard: the wheel lies flat above the intake duct, where the
        # hull is deep enough for the tyre (the wing root outboard is thinner than the tyre)
        axis, ang = fold_to(piv, (mx * side, Y(ms), m_axle_z), (1.40 * side, Y(12.0), 0.345))
        # the twist about the strut that leaves the tyre flat (its axle vertical) once folded
        q = Quaternion(Vector(axis), math.radians(ang))
        d = Vector(strut_dir)
        xa = Vector((1, 0, 0)) - d * d.x
        xa.normalize()
        ca, cb = (q @ xa).z, (q @ d.cross(xa)).z
        twist = math.degrees(math.atan2(cb, ca))
        keys = lpj.leg_keys(axis, ang, twist=(tuple(strut_dir), twist))
        for p in (tyre, leg):
            lpj.gear_part(p, piv, keys)
        # bay door under the wing root outboard of the nacelle, hinged on the boom side, opens down
        z_d = 0.355
        x0, x1 = 1.47 * side, 1.92 * side
        corners = [(x0, Y(11.5), z_d), (x1, Y(11.5), z_d), (x1, Y(14.3), z_d), (x0, Y(14.3), z_d)]
        if side < 0:
            corners = list(reversed(corners))
        door = lpj.plate(f'MainDoor{nm}', corners, 0.02, normal=(0, 0, -1), mat=GREY)
        lpj.gear_part(door, (x1, Y(13.0), z_d), lpj.door_keys((0, -1, 0) if side > 0 else (0, 1, 0), 95.0))


# ------------------------------------------------------------------ build
def build(out_dir):
    for c in ('Body', 'Surfaces', 'Gear', 'Shadow', 'Hook'):
        lpj.clear(c)
    for nm in ('Cube', 'Camera', 'Light'):
        if nm in bpy.data.objects:
            bpy.data.objects.remove(bpy.data.objects[nm])
    refdir = os.path.join(REPO, 'data', 'su33_v3_refs')
    refs = json.load(open(os.path.join(refdir, 'refs.json')))
    for view in ('side', 'top', 'front', 'rear'):
        v = refs['views'][view]
        lpj.add_reference(f'Ref_{view}', os.path.join(refdir, f'{view}_mask.png'), view, v['k'] * F,
                          v['origin_px'], (0.0, 0.0, 0.0))
    ref = load_reference()
    nl, nr, cmp, meas = nacelles(ref)
    body()
    radome_and_probe()
    canopy()
    booms()
    fins()
    w = wing()
    wing_surfaces(w)
    canards()
    stabs()
    airbrake()
    # canopy opens about its rear frame (the sim's 'fold' channel, parked only)
    cp = bpy.data.objects['Canopy']
    lpj.make_surface(cp, (0.4, Y(7.45), 1.55), (-0.4, Y(7.45), 1.55), 'canopy', kind='canopy', sign=-1.0, range_deg=40)
    gear()
    return {'compare': cmp, 'lip_plane': meas['lip_plane']}


def _inside_any(p, objs):
    """p inside any closed mesh of objs (ray parity upward)."""
    from mathutils.bvhtree import BVHTree
    for o in objs:
        tree = _TREES.get(o.name)
        if tree is None:
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bm.transform(o.matrix_world)
            tree = _TREES[o.name] = BVHTree.FromBMesh(bm)
        n, q = 0, p.copy()
        while True:
            hit = tree.ray_cast(q, Vector((0, 0, 1)), 50.0)
            if hit[0] is None:
                break
            n += 1
            q = hit[0] + Vector((0, 0, 1e-4))
        if n % 2:
            return True
    return False


_TREES = {}


def sign_checks():
    """Each surface at +1 moves the way the sim's controls mean (lpj.preview)."""
    def pose(name, v):
        o = bpy.data.objects[name]
        lpj.preview(o, v)
        bpy.context.view_layer.update()
        return [o.matrix_world @ x.co for x in o.data.vertices]
    def moved(name, pick, comp):
        rest = pose(name, 0.0)
        i = pick(rest)
        out = pose(name, 1.0)[i][comp] - rest[i][comp]
        pose(name, 0.0)
        return out
    te = lambda vs: max(range(len(vs)), key=lambda k: vs[k].y)
    le = lambda vs: min(range(len(vs)), key=lambda k: vs[k].y)
    tip = lambda vs: max(range(len(vs)), key=lambda k: abs(vs[k].x))
    want = {}
    for sd in ('Left', 'Right'):
        want[f'flapInner{sd}'] = moved(f'flapInner{sd}', te, 2) < 0
        want[f'flap{sd}'] = moved(f'flap{sd}', te, 2) < 0
        want[f'slat{sd}'] = moved(f'slat{sd}', le, 2) < 0
        want[f'slatInner{sd}'] = moved(f'slatInner{sd}', le, 2) < 0
        want[f'wingFold{sd}'] = moved(f'wingFold{sd}', tip, 2) > 0
        want[f'stabFold{sd}'] = moved(f'stabFold{sd}', tip, 2) > 0
        want[f'elevator{sd}'] = moved(f'elevator{sd}', te, 2) > 0
        want[f'rudder{sd}'] = moved(f'rudder{sd}', te, 0) < 0
    want['aileronLeft'] = moved('aileronLeft', te, 2) < 0
    want['aileronRight'] = moved('aileronRight', te, 2) > 0
    want['canopy'] = moved('canopy', le, 2) > 0
    want['speedbrake'] = moved('speedbrake', te, 2) > 0
    return want


def gear_checks():
    body = [o for o in lpj.coll('Body').objects if o.type == 'MESH']
    out = {}
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    doors = [o for o in lpj.coll('Gear').objects if 'Door' in o.name]
    _TREES.clear()
    for o in lpj.coll('Gear').objects:
        if 'Door' in o.name:
            continue
        vs = [o.matrix_world @ v.co for v in o.data.vertices]
        outside = sum(1 for p in vs if not _inside_any(p, body))
        out[f'up:{o.name}'] = f'{outside}/{len(vs)} verts outside the hull'
    lpj.gear_pose(1.0)
    bpy.context.view_layer.update()
    for o in lpj.coll('Gear').objects:
        if 'Wheel' in o.name:
            out[f'down:{o.name}:min_z'] = round(min((o.matrix_world @ v.co).z for v in o.data.vertices), 3)
    _TREES.clear()
    return out


def checks(out_dir):
    res = {'signs': sign_checks(), 'gear': gear_checks()}
    lpj.gear_pose(0.0)
    for nm in ('Nacelle_L', 'Nacelle_R'):
        res[nm] = lpj.nacelle_check(bpy.data.objects[nm], others=('Body',))
    res['stats'] = lpj.stats()
    os.makedirs(out_dir, exist_ok=True)
    for view in ('side', 'top', 'front', 'rear'):
        lpj.render_view(f'Ref_{view}', os.path.join(out_dir, f'model_{view}.png'), ('Body', 'Surfaces'))
    mid = lambda s: Vector((1.13, Y(s), -0.2))
    lpj.render_closeup(os.path.join(out_dir, 'intake_34.png'), mid(10.6), (0.6, -1.0, -0.15), 5.0)
    lpj.render_closeup(os.path.join(out_dir, 'nozzle_34.png'), mid(19.4), (0.5, 1.0, 0.1), 5.0)
    lpj.render_closeup(os.path.join(out_dir, 'su33_34.png'), Vector((0, Y(11), 0.5)), (1.0, -0.9, 0.55), 30.0, 50, (1400, 900))
    lpj.render_closeup(os.path.join(out_dir, 'su33_34_rear.png'), Vector((0, Y(11), 0.5)), (0.9, 1.0, 0.6), 30.0, 50, (1400, 900))
    lpj.render_closeup(os.path.join(out_dir, 'su33_below.png'), Vector((0, Y(11), 0.0)), (-0.6, -0.7, -1.0), 30.0, 50, (1400, 900))
    # parked on deck: gear down, wings and stabilators folded, canopy open
    lpj.gear_pose(1.0)
    parked = [o for o in lpj.coll('Surfaces').objects if o.get('lpa_control') == 'fold']
    for o in parked:
        lpj.preview(o, 1.0)
    # children of the folding panels follow their parents for the picture
    rest = {o.name: o.location.copy() for o in lpj.coll('Surfaces').objects}
    for o in lpj.coll('Surfaces').objects:
        par = o.get('lpa_sweep_parent')
        if par:
            p_ob = bpy.data.objects[par]
            o.rotation_mode = 'QUATERNION'
            ax = p_ob['lpa_axis']
            q = Quaternion(Vector((ax[0], -ax[2], ax[1])), p_ob['lpa_sign'] * math.radians(p_ob['lpa_range_deg']))
            o.location = p_ob.location + q @ (o.location - p_ob.location)
            o.rotation_quaternion = q
    bpy.context.view_layer.update()
    lpj.render_closeup(os.path.join(out_dir, 'su33_parked.png'), Vector((0, Y(11), 0.0)), (1.0, -1.1, 0.45), 30.0, 50, (1400, 900))
    for o in lpj.coll('Surfaces').objects:
        o.location = rest[o.name]
        lpj.preview(o, 0.0)
    lpj.gear_pose(0.0)
    return res


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = argv[0] if argv else os.path.join(REPO, 'data', 'su33_v3_export')
    work = argv[1] if len(argv) > 1 else os.path.join(REPO, 'data', 'su33_v3_check')
    built = build(out)
    res = checks(work)
    res['intake_1to1'] = built
    print('[su33] checks', json.dumps(res, default=str))
    lpj.finish(ID, 'Su-33 (low-poly)', cockpit=(0.0, Y(5.9), 1.42), pilot_seats=[(0.0, Y(6.1), 1.05)],
               description='Su-33 Flanker-D rebuilt with the lowpoly-jet skill from the high-detail reference: '
                           'folding wings and stabilators, canopy, airbrake, animated gear.')
    tip = (X_TIP + 0.06, Y(0.5 * (LE(X_TIP) + TE(X_TIP))), Z(X_TIP))
    bpy.context.scene['lpa_wingtips'] = [lpj.to_body(tip), lpj.to_body((-tip[0], tip[1], tip[2]))]
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(REPO, 'data', 'su33_v3.blend'))
    print('[su33] export', lpj.export(out))
