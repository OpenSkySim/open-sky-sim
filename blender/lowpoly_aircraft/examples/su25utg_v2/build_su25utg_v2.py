"""Su-25UTG, low-poly, true scale (span 14.36 m): two-seat carrier trainer with tail hook.

Shape measured from a Su-25UBP reference mesh (measure.py -> measure.json and the dimensions below); gear
positions, control surface split and wing fold as on the older su25utg pack, whose origin and ground it shares.
No mesh or texture of either is used. The reference stays out of git.

    blender -b --factory-startup -P blender/lowpoly_aircraft/examples/su25utg_v2/build_su25utg_v2.py

saves data/su25utg_v2.blend and exports data/su25utg_v2_export. Frame: -Y forward, +X left, Z up, metres.
"""
import importlib
import itertools
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import delaunay_2d_cdt

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
for p in (os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'), os.path.join(REPO, 'blender', 'lowpoly_aircraft')):
    if p not in sys.path:
        sys.path.insert(0, p)
import lpj  # noqa: E402
importlib.reload(lpj)

ID = 'su25utg_v2'
M = json.load(open(os.path.join(HERE, 'measure.json')))
Y_NOSE = -7.25
lpj.set_length(14.75, ID, y_nose=Y_NOSE)

GREY, DARK, GLASS, INTERIOR = 'VEHICLE_PLANE_GREY', 'VEHICLE_PLANE_ENGINE', 'GLASS', 'VEHICLE_PLANE_INTERIOR'
METAL, GEAR_GREY, TYRE, CHROME, RIB = '#8a8784', '#9a9c9d', '#1e1e1d', '#c3c8cc', '#565b5e'
WELL = '#2b2f32'          # the wheel wells' walls
COCKPIT, PANEL, SEAT = '#141414', '#0b0b0b', '#1c2618'
SMOOTH = 32
GROUND = -2.01
DROOP = .22          # how much further (m, vertical) each leg reaches off the ground; parked it is pressed in again
SAG = .10 + DROOP


def S(y):
    return y - Y_NOSE


def V(x, y, z):
    return Vector((x, y, z))


def flip(p):
    return (-p[0], p[1], p[2])


def interp(v, pts):
    """Piecewise linear through (v, value) pairs, held at the ends."""
    if v <= pts[0][0]:
        return pts[0][1]
    for (a, fa), (b, fb) in zip(pts, pts[1:]):
        if v <= b:
            return fa + (fb - fa) * (v - a) / (b - a)
    return pts[-1][1]


PART = itertools.count()


def loft(name, rings, mats=GREY, coll='Body', smooth=SMOOTH, caps=(True, True)):
    """Closed skin through equal rings; mats: a name, or f(segment, index along the ring) -> name."""
    pick = mats if callable(mats) else (lambda i, j: mats)
    bm = bmesh.new()
    names = []

    def mi(n):
        if n not in names:
            names.append(n)
        return names.index(n)
    vr = []
    for r in rings:
        r = [Vector(q) for q in r]
        point = max((q - r[0]).length for q in r) < 1e-4
        vr.append([bm.verts.new(r[0])] if point else [bm.verts.new(q) for q in r])
    n = max(len(v) for v in vr)
    for i, (a, b) in enumerate(zip(vr, vr[1:])):
        for j in range(n):
            k = (j + 1) % n
            vs = [a[j % len(a)], b[j % len(b)], b[k % len(b)], a[k % len(a)]]
            vs = [v for t, v in enumerate(vs) if v not in vs[:t]]
            if len(vs) > 2:
                bm.faces.new(vs).material_index = mi(pick(i, j))
    if caps[0] and len(vr[0]) > 2:
        bm.faces.new(list(reversed(vr[0]))).material_index = mi(pick(0, -1))
    if caps[1] and len(vr[-1]) > 2:
        bm.faces.new(vr[-1]).material_index = mi(pick(len(vr) - 2, -1))
    return lpj.mesh_object(name, bm, names, coll, smooth_deg=smooth)


def join(target, others):
    bpy.ops.object.select_all(action='DESELECT')
    for o in others:
        o.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
    return target


def box(x0, x1, y0, y1, z0, z1, mat, coll='Body', name=None):
    ring = lambda y: [V(x0, y, z0), V(x1, y, z0), V(x1, y, z1), V(x0, y, z1)]
    return loft(name or f'Box{next(PART)}', [ring(y0), ring(y1)], mat, coll)


def pair(ob, a, b, base, parent=None, signs=None, **kw):
    """Left surface and its mirror as <base>Left / <base>Right."""
    r = lpj.mirror_object(ob, name=ob.name + '_mir')
    out = []
    for o, side, nm, f, i in ((ob, 'L', 'Left', lambda p: p, 0), (r, 'R', 'Right', flip, 1)):
        k = dict(kw)
        if signs:
            k['sign'] = signs[i]
        o = lpj.make_surface(o, f(a), f(b), base + nm, side=side, **k)
        if parent:
            o['lpa_sweep_parent'] = parent + nm
        out.append(o)
    return out


# the hoods' outer surface, measured from the reference: y -> distance from the axis (x 0, z .4) at 0, 10 .. 60
# degrees from straight up
HOOD_R = [(-3.9, (.724, .725, .667, .594, .547, .495, .464)), (-3.5, (.820, .819, .731, .653, .584, .528, .495)),
          (-3.0, (.901, .892, .814, .711, .629, .567, .528)), (-2.8, (.910, .897, .821, .715, .637, .574, .534)),
          (-2.6, (.910, .902, .827, .724, .642, .579, .541)), (-2.4, (.908, .904, .832, .731, .648, .584, .547)),
          (-2.2, (.907, .905, .838, .740, .654, .591, .552)), (-2.0, (.906, .905, .844, .746, .660, .597, .558)),
          (-1.89, (.899, .897, .845, .746, .663, .600, .557)), (-1.7, (.876, .873, .829, .735, .660, .596, .555))]


def fair(x, y, z):
    """A point of the hoods' skin moved onto one even surface, so no frame stands proud of its neighbours.
    Points outside the table, and the sills below 60 degrees, stay where they are."""
    a = math.degrees(math.atan2(abs(x), z - .4))
    if not HOOD_R[0][0] <= y <= HOOD_R[-1][0] or a >= 60:
        return (x, y, z)
    (ya, ra), (yb, rb) = next((p, q) for p, q in zip(HOOD_R, HOOD_R[1:]) if y <= q[0])
    i, f, t = min(int(a // 10), 5), a / 10 - min(int(a // 10), 5), (y - ya) / (yb - ya)
    want = (ra[i] * (1 - f) + ra[i + 1] * f) * (1 - t) + (rb[i] * (1 - f) + rb[i + 1] * f) * t
    have = math.hypot(x, z - .4)
    k = 1 + (want / have - 1) * min(1.0, (60 - a) / 8)        # fades out towards the sills
    return (x * k, y, .4 + (z - .4) * k)


# ---------------------------------------------------------------- fuselage
# Half sections of 8 points, top centre to bottom centre, so every line runs from nose to tail.
# Stations the reference hides (under the wing, inside the canopy) are read off its section plots.
NORMAL = {   # y: (x, z) * 8
    -1.89: [(0, 1.299), (.235, 1.242), (.41, .99), (.47, .76), (.545, .50), (.545, -.63), (.436, -.84), (0, -.889)],
    -1.35: [(0, 1.235), (.175, 1.205), (.26, 1.14), (.33, 1.05), (.48, .62), (.51, -.66), (.40, -.90), (0, -.911)],
    -.6: [(0, 1.12), (.165, 1.08), (.26, 1.01), (.34, .92), (.46, .46), (.47, -.80), (.37, -.954), (0, -.954)],
    .3: [(0, .968), (.16, .924), (.26, .86), (.34, .795), (.45, .43), (.45, -.83), (.36, -.993), (0, -.993)],
    1.4: [(0, .793), (.15, .749), (.25, .69), (.31, .62), (.43, .35), (.43, -.80), (.34, -.956), (0, -.963)],
    2.5: [(0, .641), (.13, .592), (.21, .545), (.28, .456), (.39, .22), (.39, -.65), (.30, -.83), (0, -.867)],
    6.95: [(0, .19), (.072, .18), (.135, .148), (.17, .11), (.19, .04), (.19, -.11), (.125, -.18), (0, -.21)],
    7.06: [(0, .13), (.05, .123), (.093, .10), (.117, .072), (.132, .027), (.132, -.073), (.087, -.12), (0, -.14)],
    7.11: [(0, .07), (.027, .066), (.05, .053), (.063, .038), (.07, .014), (.07, -.04), (.046, -.064), (0, -.075)],
}
for _k, _r in M['fuselage'].items():
    _y, _h = _r['y'], _r['hw']
    if _y in NORMAL or _y < -6.8 or -5.4 < _y < -1.3 or -1.4 < _y < 2.6:     # ahead of -6.8: the laser window
        continue
    NORMAL[_y] = [(0, _r['t0']), (.35 * _h, _r['t35']), (.6 * _h, .6 * _r['t75'] + .4 * _r['t35']), (.75 * _h, _r['t75']),
                  (_h, _r['shi']), (_h, _r['slo']), (.8 * _h, _r['b80']), (0, _r['b0'])]
# one more ring right under the windscreen's front edge, so the hull only drops to the cockpit floor inside it
_before = max(y for y in NORMAL if y < -5.44)
_k = (-5.43 - _before) / (-5.35 - _before)
_after = [(.489, .14), (.489, -.49), (.8 * .489, -.648), (0, -.671)]     # points 4..7 of the first cockpit ring
for _y in [y for y in NORMAL if -5.44 <= y < -5.35]:
    del NORMAL[_y]
NORMAL[-5.43] = [(0, .36), (.07, .36), (.19, .362), (.205, .36)] + [
    (a[0] + _k * (b[0] - a[0]), a[1] + _k * (b[1] - a[1])) for a, b in zip(NORMAL[_before][4:], _after)]
# cockpit: y: (floor z, sill x, sill z, half width, side top z, side bottom z, z at .8 hw, belly z)
TUB = {
    -5.35: (.20, .205, .36, .489, .14, -.49, -.648, -.671),
    -4.8: (-.30, .345, .40, .50, .22, -.57, -.708, -.727),
    -4.2: (-.35, .45, .43, .506, .31, -.625, -.754, -.775),
    -3.6: (-.22, .47, .49, .507, .39, -.655, -.793, -.813),
    -3.0: (-.05, .48, .555, .508, .445, -.665, -.833, -.856),
    -2.4: (.0, .48, .65, .53, .48, -.655, -.83, -.876),
    -1.9: (.26, .455, .745, .545, .50, -.63, -.84, -.889),
}


def half_ring(y):
    if y in TUB:
        fl, xs, zs, hw, shi, slo, b80, b0 = TUB[y]
        return [(0, fl), (xs - .075, fl), (xs - .05, zs - .02), (xs, zs), (hw, shi), (hw, slo), (.8 * hw, b80), (0, b0)]
    return NORMAL[y]


def ring14(y):
    h = half_ring(y)
    return [V(x, y, z) for x, z in h] + [V(-x, y, z) for x, z in reversed(h[1:-1])]


# The nose ends in the laser rangefinder's window, a flat slanted pane: (x, z) * 8, top to bottom
WINDOW = [(0, -.07), (.055, -.074), (.092, -.092), (.118, -.122), (.142, -.185), (.14, -.235), (.092, -.30), (0, -.328)]


def window_ring(scale=1.0):
    mid = -.2
    half = [(x * scale, mid + (z - mid) * scale) for x, z in WINDOW]
    return [V(x, -7.255 + (-.07 - z) * .89, z) for x, z in half + [(-x, z) for x, z in reversed(half[1:-1])]]


def body():
    ys = sorted(set(NORMAL) | set(TUB))

    def mat(i, j):
        tub = ys[i] in TUB or ys[i + 1] in TUB
        if ys[i] == -5.43 and min(j, 13 - j) == 2:          # under the windscreen frame, in its very plane
            return GREY
        return COCKPIT if tub and j >= 0 and min(j, 13 - j) <= 2 else GREY
    # the nose cap is the laser window: a dark pane in a rim of skin
    loft('Fuselage', [window_ring(.8), window_ring(), *[ring14(y) for y in ys]],
         lambda i, j: (COCKPIT if j < 0 else GREY) if i == 0 else GREY if i == 1 else mat(i - 2, j))


def glove():
    """The flat belly between fuselage and engines, under the wing."""
    rows = [(-1.75, -.74, -.3), (-1.36, -.90, .15), (-.6, -.952, .15), (.3, -.99, .15), (1.4, -.958, .08), (2.35, -.855, -.12)]     # y, belly, top
    ob = loft('Glove_L', [[V(.36, y, t), V(.50, y, t), V(.56, y, min(t, -.55)), V(.86, y, min(t, -.55)), V(.86, y, z + .03), V(.78, y, z), V(.36, y, z)]
                          for y, z, t in rows])
    return ob


# ---------------------------------------------------------------- engines
NAC = [   # y, centre x, centre z, width, height, corner radius (upper, lower)
    (-2.48, .884, -.07, .575, .785, .85, .85), (-2.41, .88, -.075, .655, .885, .85, .85),
    (-2.05, .895, -.15, .68, 1.14, .8, .8), (-1.35, .865, -.225, .68, 1.37, .65, .45),
    (-.6, .855, -.265, .69, 1.39, .5, .3), (.6, .86, -.335, .70, 1.36, .5, .3), (1.5, .89, -.46, .71, 1.31, .65, .6),
    (2.45, .875, -.545, .70, 1.03, .8, .75), (3.0, .83, -.63, .70, .80, 1.0, 1.0), (3.38, .80, -.66, .68, .68, 1.0, 1.0)]
RAKE = .15                                           # the exit's top edge stands this much further aft, per metre of height


def nacelles():
    st = [{'s': S(y), 'cx': cx, 'cz': cz, 'w': w, 'h': h, 'radii': (ru, min(1.0, rl + .28) if -2.1 < y < 2.0 else rl, rl, ru), 'mat': GREY}
          for y, cx, cz, w, h, ru, rl in NAC]
    ob = lpj.nacelle('Nacelle_L', st, n=16, intake=dict(lip=.018, depth=1.1, face=.8), nozzle=dict(lip=.03, depth=.45, face=.6, cone=.18))
    y1, x, z = NAC[-1][0], NAC[-1][1], NAC[-1][2]
    for v in ob.data.vertices:                               # slant the exit
        if abs(v.co.y - y1) < 1e-3:
            v.co.y += (v.co.z - z) * RAKE
    # the big centre cone in the nozzle, its base buried in the engine face
    circle = lambda rad, y: [V(x + rad * math.sin(math.tau * i / 10), y, z + rad * math.cos(math.tau * i / 10)) for i in range(10)]
    loft('NozzlePlug_L', [circle(.17, 2.96), circle(.15, 3.05), circle(.06, 3.25), circle(.035, 3.31)], METAL, coll='Body', smooth=None)
    return ob


def fillet():
    """The fairing between fuselage and engine behind the wing: underneath, a shallow groove; clear of the nozzle's
    duct."""
    rows = [(1.45, .13, -.94, -1.0), (1.9, .06, -.89, -.97), (2.4, -.095, -.83, -.93), (2.82, -.23, -.78, -.89),
            (3.3, -.42, -.73, -.83)]                                            # y, top, bottom of groove, bottom at the engine
    loft('Fillet_L', [[V(.28, y, t), V(.55, y, t), V(.55, y, lo), V(.40, y, hi), V(.28, y, hi)] for y, t, hi, lo in rows])


# ---------------------------------------------------------------- wing
FS = (.1, .25, .4, .6, .8)
_W = {r['x']: r for r in M['wing']}


def _row(x, src, dz=0.0, le=None, te=None):
    r = _W[src]
    return (x, le if le is not None else r['le'][0], te if te is not None else r['te'][0],
            [r['le'][1] + dz] + [t + dz for _, t, _ in r['prof']] + [r['te'][1] + dz],
            [r['le'][1] + dz] + [b + dz for _, _, b in r['prof']] + [r['te'][1] + dz])


INNER = [_row(.45, 1.4, .02, -1.21, 1.81), _row(1.4, 1.4), _row(2.5, 2.5), _row(3.75, 3.72, le=-.39)]
OUTER = [_row(3.75, 3.78, le=-.50), _row(4.72, 4.72), _row(5.7, 5.7), _row(6.75, 6.68, le=.58, te=1.68)]


def section(x, outer):
    rows = OUTER if outer else INNER
    x = min(max(x, rows[0][0]), rows[-1][0])
    for a, b in zip(rows, rows[1:]):
        if x <= b[0]:
            t = (x - a[0]) / (b[0] - a[0])
            mix = lambda p, q: p + (q - p) * t
            return mix(a[1], b[1]), mix(a[2], b[2]), [mix(p, q) for p, q in zip(a[3], b[3])], [mix(p, q) for p, q in zip(a[4], b[4])]


def skin_z(x, y, outer=False):
    le, te, top, bot = section(x, outer)
    f = min(max((y - le) / (te - le), 0.0), 1.0)
    return interp(f, list(zip((0,) + FS + (1,), top))), interp(f, list(zip((0,) + FS + (1,), bot)))


LE = lambda outer: lambda x: section(x, outer)[0]
TE = lambda outer: lambda x: section(x, outer)[1]
SLAT = lambda x: interp(x, [(1.25, -.69), (3.75, .03), (6.75, .89)])     # the slats' trailing edge
FLAP = lambda x: 1.10                                                    # flap hinge
AIL = lambda x: 1.32 + (x - 4.72) * (.23 / 1.73)                         # aileron hinge


def piece(name, xs, a, b, outer=False, fr=(0, .3, .65, 1), coll='Body', mat=GREY):
    """The wing between two chordwise lines a(x), b(x) over the spanwise stations xs."""
    rings = []
    for x in xs:
        ys = [a(x) + (b(x) - a(x)) * f for f in fr]
        z = [skin_z(min(x, 3.75) if not outer else x, y, outer) for y in ys]
        rings.append([V(x, y, t) for y, (t, _) in zip(ys, z)] + [V(x, y, bt) for y, (_, bt) in zip(reversed(ys), reversed(z))])
    return loft(name, rings, mat, coll)


FOLD_X, FLAP_BREAK, AIL_END, TIP_X, G = 4.72, 2.95, 6.45, 6.75, .008
PYLONS = [(2.02, -1.0, .15), (2.79, -.72, .43), (3.55, -.45, .70), (4.35, -.18, .97), (5.11, .48, 1.25)]


def pylon(x, y0, y1, outer):
    rings = []
    for y, drop, w in ((y0, .11, .015), (y0 + .14, .21, .045), (y1 - .14, .22, .045), (y1, .17, .02)):
        zb = skin_z(x, max(y, section(x, outer)[0] + .03), outer)[1]
        rings.append([V(x - w, y, zb + .04), V(x + w, y, zb + .04), V(x + w, y, zb - drop), V(x - w, y, zb - drop)])
    return loft(f'Pylon{next(PART)}', rings, GREY)


POD = (6.955, -.10, .225, .095)          # centre x, z, half width, half height


def pod_ring(y, k, a0=0.0, a1=math.tau, n=8):
    x, z, rx, rz = POD
    full = a1 - a0 > 6
    return [V(x + rx * k * math.cos(a0 + (a1 - a0) * i / (n if full else n - 1)), y, z + rz * k * math.sin(a0 + (a1 - a0) * i / (n if full else n - 1)))
            for i in range(n)]


def wing():
    root = piece('WingRoot_L', (.45, 1.25), LE(False), TE(False), fr=(0, .12, .3, .55, .8, 1))
    mid = piece('WingBox_L', (1.25, 2.5, 3.75), SLAT, FLAP)
    mid2 = piece('WingBox2_L', (3.75, FOLD_X - G), SLAT, FLAP, outer=True)
    join(root, [mid, mid2] + [pylon(x, a, b, x > 3.75) for x, a, b in PYLONS[:4]])
    root.name = 'Wing_L'
    lpj.mirror_object(root)

    fold = piece('Fold_L', (FOLD_X + G, 5.7, AIL_END), SLAT, AIL, outer=True)
    tip = piece('FoldTip_L', (AIL_END, TIP_X), SLAT, TE(True), outer=True)
    pod = loft('Pod_L', [pod_ring(y, k) for y, k in ((.1, .15), (.2, .62), (.5, 1.0), (1.5 - .005, 1.0))], GREY)
    join(fold, [tip, pod, pylon(*PYLONS[4], True)])

    slat_i = piece('SlatI_L', (1.25, 2.5, 3.75 - G), LE(False), SLAT, fr=(0, .3, 1))
    slat_m = piece('SlatM_L', (3.75 + G, FOLD_X - G), LE(True), SLAT, outer=True, fr=(0, .3, 1))
    slat_o = piece('SlatO_L', (FOLD_X + G, 5.7, TIP_X - .04), LE(True), SLAT, outer=True, fr=(0, .3, 1))
    flap_i = piece('FlapI_L', (1.25, 2.5, FLAP_BREAK - G), FLAP, TE(False), fr=(0, .45, 1))
    flap_o = piece('FlapO_L', (FLAP_BREAK + G, 3.75, FOLD_X - G), FLAP, TE(True), outer=True, fr=(0, .45, 1))
    ail = piece('Ail_L', (FOLD_X + G, 5.7, AIL_END - G), AIL, TE(True), outer=True, fr=(0, .45, 1))

    zf = skin_z(FOLD_X, .9, True)[0]
    pair(fold, (FOLD_X, -.1, zf), (FOLD_X, 1.7, zf), 'wingFold', control='fold', signs=(1.0, -1.0), range_deg=123)

    def low(x, line, outer):                                   # a point of the lower skin on a hinge line
        return (x, line(x), skin_z(x, line(x), outer)[1] + .015)
    pair(slat_i, low(1.25, SLAT, False), low(3.75, SLAT, False), 'slatInner', kind='slat', range_deg=14)
    pair(slat_m, low(3.75, SLAT, True), low(FOLD_X, SLAT, True), 'slat', kind='slat', range_deg=14)
    pair(slat_o, low(FOLD_X, SLAT, True), low(TIP_X, SLAT, True), 'slatOuter', 'wingFold', kind='slat', range_deg=14)
    pair(flap_i, low(1.25, FLAP, False), low(FLAP_BREAK, FLAP, False), 'flapInner', kind='flap', range_deg=30)
    pair(flap_o, low(FLAP_BREAK, FLAP, True), low(FOLD_X, FLAP, True), 'flap', kind='flap', range_deg=30)

    def mid_skin(x):
        t, b = skin_z(x, AIL(x), True)
        return (x, AIL(x), .5 * (t + b))
    pair(ail, mid_skin(FOLD_X), mid_skin(AIL_END), 'aileron', 'wingFold', kind='aileron', range_deg=18)

    # the split air brakes at the back of each tip pod, riding on the folding wing
    x, z = POD[0], POD[1]
    for nm, a0, a1, sg in (('airbrakeUpper', 0.0, math.pi, 1.0), ('airbrakeLower', math.pi, math.tau, -1.0)):
        half = [pod_ring(y, k, a0, a1, 5) for y, k in ((1.5, 1.0), (1.9, .96), (2.15, .72))]
        half = [[q + V(0, 0, .002 * sg) for q in r] for r in half]
        ob = loft(nm + '_L', half, GREY)
        pair(ob, (x - .22, 1.5, z), (x + .22, 1.5, z), nm, 'wingFold', kind='airbrake', signs=(sg, sg), range_deg=55)


# ---------------------------------------------------------------- tail
FIN_LE = lambda z: 2.75 + (z - .57) * (2.45 / 2.81)
FIN_TE = lambda z: 6.15 - (z - .40) * (.25 / 2.93)
FIN_H = lambda z: 5.153 + (z - .45) * .133


# the fin's half thickness in metres, measured from the reference: thickest close to the front, low down
FIN_F = (.025, .07, .15, .30, .48, .71, .86, 1.0)          # chord fractions
FIN_T = [(.9, (.074, .106, .147, .122, .094, .057, .032, .006)), (1.6, (.054, .083, .110, .101, .080, .051, .031, .008)),
         (2.4, (.030, .053, .059, .072, .061, .042, .026, .009)), (3.2, (.015, .028, .042, .050, .044, .030, .019, .008)),
         (3.36, (.010, .018, .030, .040, .040, .032, .026, .012))]
FIN_Z = (.18, .95, 1.6, 2.025, 2.45, 3.22, 3.36)             # section heights


def fin_part(name, z0, z1, rudder, drop0=0.0, drop1=0.0, trim=0.0):
    """A slice of the fin between heights z0, z1: ahead of the rudder's hinge line, or behind it.
    Behind it the two ends may slope: drop0, drop1 is how far each falls from the hinge to the trailing edge. trim: how much of the trailing edge is left off for the tabs."""
    rings = []
    for z in [z0] + [z for z in FIN_Z if z0 + .01 < z < z1 - .01] + [z1]:
        drop = interp(z, [(z0, drop0), (z1, drop1)])
        le, te = FIN_LE(z), FIN_TE(z)
        hinge = (FIN_H(z) - le) / (te - le)

        def point(f, side):
            zf = z - drop * max(0.0, (f - hinge) / (1 - hinge))
            thick = [interp(zf, [(row, t[k]) for row, t in FIN_T]) for k in range(len(FIN_F))]
            if not rudder and z == FIN_Z[-1] and f < hinge - .01:
                zf += .012                                     # the tip's slight crown
            return V(side * interp(f, list(zip(FIN_F, thick))), FIN_LE(zf) + (FIN_TE(zf) - FIN_LE(zf)) * f, zf)
        fs = [hinge, .86, 1 - trim / (te - le)] if rudder else [.025, .07, .15, .30, .48, hinge]
        ring = [point(f, 1) for f in fs] + [point(f, -1) for f in reversed(fs)]
        rings.append(ring if rudder else [V(0, le, z)] + ring)
    return loft(name, rings)


# the rudder. Bottom and the cut between the halves as the reference's mesh has them (which leaves a 3 cm slot there;
# here they meet). The blueprint draws the short upper half ending at 2.45 m, where the reference has an edge too,
# and two tabs along the lower half's trailing edge. (role, (bottom, top) at the hinge, fall of each end to the back)
RUDDER = (('rudderLower', (.95, 2.025), (.071, .048)), ('rudderUpper', (2.025, 2.45), (.048, .04)))
TAB = .10                                                   # the tabs' chord, ahead of the trailing edge
# name, (bottom, top), the end of it that stands off the trailing edge
TABS = (('rudderTabLower', (.877, 1.455), (.88, 1.13)), ('rudderTabUpper', (1.47, 1.975), (1.81, 1.955)))


def rudder_tab(role, z0, z1, ends):
    """A balance tab on the lower rudder: it rides on the rudder and swings the other way."""
    wide = lambda z: interp(z, [(row, t[-2]) for row, t in FIN_T]) * .4
    tab = loft(role + '_part', [[V(wide(z), FIN_TE(z) - TAB, z), V(.004, FIN_TE(z), z), V(-.004, FIN_TE(z), z),
                                 V(-wide(z), FIN_TE(z) - TAB, z)] for z in (z0, z1)], GREY)
    join(tab, [loft(f'RudderTab{next(PART)}', [[V(.006, FIN_TE(z) - .03, z), V(.006, FIN_TE(z) + .065, z),
                                                V(-.006, FIN_TE(z) + .065, z), V(-.006, FIN_TE(z) - .03, z)]
                                               for z in ends], GREY)])
    lpj.make_surface(tab, (0, FIN_TE(z0) - TAB, z0), (0, FIN_TE(z1) - TAB, z1), role, kind='rudder',
                     sign=-lpj.SURFACE_TYPES['rudder'][1][0], range_deg=15)
    tab['lpa_sweep_parent'] = 'rudderLower'


HOOK_DARK, HOOK_WHITE, HOOK_METAL = '#1c1c1c', '#efefef', '#555b61'
HOOK_SHOE = '#8d949b'
HOOK_BOLT = '#b3a77c'
SKY, TILE = '#5b8fb8', '#8a6f63'


def tail():
    cut = -.001                                            # the rudder halves overlap a hair, so no light shows between
    fin = fin_part('Fin', .18, FIN_Z[-1], False)
    base = fin_part('FinBase', .18, RUDDER[0][1][0] - cut, True, 0, RUDDER[0][2][0])
    cap = fin_part('FinCap', RUDDER[-1][1][1] + cut, FIN_Z[-1], True, RUDDER[-1][2][1], .03)    # behind the hinge, above the rudder
    join(fin, [base, cap])
    for role, (z0, z1), (drop0, drop1) in RUDDER:
        r = fin_part(role + '_part', z0 + cut, z1 - cut, True, drop0, drop1, TAB if role == 'rudderLower' else 0)
        lpj.make_surface(r, (0, FIN_H(z0), z0), (0, FIN_H(z1), z1), role, kind='rudder', range_deg=20)
    for role, (z0, z1), ends in TABS:
        rudder_tab(role, z0, z1, ends)
    # the keel fairing that carries the hook
    loft('Keel', [[V(.05, y, t), V(.05, y, b + .04), V(.02, y, b), V(-.02, y, b), V(-.05, y, b + .04), V(-.05, y, t)]
                  for y, t, b in ((3.3, -.70, -.75), (4.0, -.62, -.78), (4.85, -.50, -.775), (5.25, -.45, -.50))], GREY)
    # the bracket under the keel that holds the hook's pivot: a cheek plate each side
    for k in (1, -1):
        cheek = [(4.80, -.74), (5.18, -.53), (5.16, -.73), (5.06, -.755)]
        loft(f'HookMount{next(PART)}', [[V(x * k, y, z) for y, z in cheek] for x in (.062, .092)], HOOK_METAL)
    # the two struts the stowed hook is held up by: a thin leg each and the pad on the shank
    for y, top, pad in ((6.0, -.33, -.592), (6.55, -.22, -.422)):
        lpj.tube(f'HookStrut{next(PART)}', V(0, y - .05, top), V(0, y, pad + .03), .02, .016, 6, HOOK_METAL, 'Body')
        loft(f'HookPad{next(PART)}', [[V(x, y - .05, pad), V(x, y + .05, pad + .012), V(x, y + .05, pad + .042), V(x, y - .05, pad + .03)]
                                     for x in (-.045, .045)], HOOK_METAL)
    # tailplane with elevators
    root = ((.26, 4.12, .14), (.26, 6.15, .11))
    tip = ((2.37, 5.20, .265), (2.37, 5.97, .245))
    hinge = (.69, .60)
    stab = lpj.panel('Stab_L', root, tip, tc=.10, tc_tip=.12, chord=((0, 0), hinge))
    lpj.mirror_object(stab)
    elev = lpj.panel('Elev_L', root, tip, tc=.10, tc_tip=.12, chord=(hinge, (1, 1)))
    h = [Vector(e[0]).lerp(Vector(e[1]), f) for e, f in zip((root, tip), hinge)]
    pair(elev, tuple(h[0]), tuple(h[1]), 'elevator', kind='elevator', range_deg=20)
    # the sting above the tail cone
    loft('Sting', [[V(r * math.sin(a), y, z + r * math.cos(a)) for a in [math.tau * i / 6 for i in range(6)]]
                   for y, z, r in ((5.75, .33, .045), (6.2, .345, .095), (7.0, .315, .075), (7.45, .295, .014))], GREY)
    loft('StingWeb', [[V(.028, y, t), V(.028, y, b), V(-.028, y, b), V(-.028, y, t)]
                      for y, t, b in ((5.9, .33, .24), (6.55, .31, .17), (6.95, .28, .15))], GREY)


def pitots():
    """The two air data booms on the nose's upper sides, the right one with two sets of vanes."""
    tree = BVHTree.FromObject(bpy.data.objects['Fuselage'], bpy.context.evaluated_depsgraph_get())
    for k, n in ((1, 'L'), (-1, 'R')):
        skin = tree.ray_cast(V(.17 * k, -6.62, 3), V(0, 0, -1))[0]
        root = Vector((skin.x, skin.y, skin.z + .012))
        tip = V(.205 * k, -8.14, root.z - .02)
        at = lambda y: root.lerp(tip, (y - root.y) / (tip.y - root.y))
        boom = rods(f'Pitot{n}', [('t', [(at(-6.55) - Vector((0, 0, .025)), .016), (at(-6.72), .038), (at(-7.02), .024)], 6),
                           ('t', [(at(-7.02), .017), (at(-7.85), .013), (at(-7.9), .019), (at(-7.97), .011), (tip, .006)], 5)],
             METAL)
        for c in list(boom.users_collection):               # rods() builds gear parts; a boom is airframe
            c.objects.unlink(boom)
        bpy.data.collections['Body'].objects.link(boom)
        if k < 0:
            for m, y in enumerate((-7.42, -7.62)):
                c = at(y)
                for a in range(4):
                    out = Vector((math.sin(math.pi / 2 * a), 0, math.cos(math.pi / 2 * a)))
                    side = Vector((out.z, 0, -out.x)) * .004
                    pts = [c + Vector((0, -.05, 0)) + out * .008, c + Vector((0, .06, 0)) + out * .105, c + Vector((0, .05, 0)) + out * .008]
                    loft(f'PitotVane{m}{a}', [[q + side for q in pts], [q - side for q in pts]], METAL, coll='Body', smooth=None)


# ---------------------------------------------------------------- canopy
# The glass panes as measured on the reference (centre panes as their left half, side panes on the left), and the four
# sections of canopy skin that hold them. Everything between the panes is frame: flush with the glass, FRAME_DEPTH deep.
FRAME_DEPTH = .028

PANE_FRONT = [(0, -5.385, .379), (.188, -5.385, .379), (.15, -4.49, .894), (.067, -4.434, .923), (0, -4.434, .925)]
PANE_FRONT_SIDE = [(.247, -4.386, .829), (.219, -4.461, .835), (.233, -4.979, .564), (.271, -4.971, .465), (.307, -4.937, .393),
                   (.417, -4.252, .422), (.402, -4.23, .508), (.326, -4.319, .706)]
PANE_TOP = [(0, -4.344, .972), (.054, -4.344, .969), (.159, -4.335, .953), (.163, -3.945, 1.098), (.166, -3.471, 1.21),
            (.169, -2.999, 1.275), (.078, -2.984, 1.304), (0, -2.984, 1.306)]
PANE_TOP_MID = [(0, -3.937, 1.118), (.06, -3.937, 1.115), (0, -3.47, 1.23), (.065, -3.47, 1.227)]
PANE_HOOD_SIDE = [(.189, -4.296, .952), (.206, -4.312, .924), (.335, -4.217, .74), (.415, -4.113, .533), (.44, -4.022, .457),
                  (.468, -3.263, .567), (.449, -3.197, .671), (.413, -3.15, .843), (.311, -3.06, 1.124), (.217, -3.019, 1.224),
                  (.198, -3.039, 1.24), (.196, -3.47, 1.18), (.196, -3.937, 1.07)]
PANE_HOOD_SIDE_MID = [(.35, -3.88, .833), (.358, -3.475, .921)]
PANE_TRIANGLE = [(.175, -2.788, 1.274), (.176, -2.893, 1.271), (.311, -2.952, 1.135), (.412, -3.037, .858), (.457, -3.094, .65),
                 (.468, -3.073, .606), (.468, -2.509, .682), (.459, -2.478, .723), (.408, -2.584, .913), (.31, -2.713, 1.148)]
PANE_REAR_SIDE = [(.169, -2.669, 1.282), (.184, -2.686, 1.267), (.309, -2.628, 1.151), (.407, -2.502, .922), (.461, -2.388, .725),
                  (.466, -2.351, .708), (.442, -1.91, .795), (.427, -1.91, .835), (.368, -1.915, .992), (.304, -1.938, 1.181),
                  (.25, -1.944, 1.241), (.231, -1.972, 1.261)]

# section edges: the left half, from the top centre at the front, down, aft along the sill, and up to the top centre at the back
ARCH_1 = [(0, -4.39, .949), (.065, -4.39, .946), (.16, -4.375, .931), (.2, -4.355, .907), (.275, -4.31, .83), (.345, -4.255, .73),
          (.42, -4.16, .535), (.454, -4.07, .443)]
ARCH_2 = [(0, -2.94, 1.312), (.08, -2.94, 1.31), (.17, -2.955, 1.285), (.22, -2.975, 1.245), (.315, -3.015, 1.135), (.422, -3.105, .85),
          (.462, -3.155, .675), (.476, -3.22, .531)]
ARCH_3 = [(0, -2.715, 1.31), (.17, -2.715, 1.29), (.19, -2.73, 1.27), (.315, -2.672, 1.155), (.415, -2.548, .925), (.468, -2.432, .73),
          (.48, -2.4, .65)]
ARCH_4 = [(0, -1.89, 1.299), (.235, -1.89, 1.242), (.41, -1.89, .99), (.47, -1.89, .76)]     # the hull's ring
WS_EDGE = [(0, -5.43, .36), (.19, -5.43, .362), (.205, -5.43, .36), (.205, -5.35, .36), (.345, -4.8, .40), (.45, -4.2, .43)] + ARCH_1[::-1]
HOOD_EDGE = ARCH_1 + [(.47, -3.6, .49)] + ARCH_2[::-1]
MID_EDGE = ARCH_2 + [(.48, -3.0, .555)] + ARCH_3[::-1]
REAR_EDGE = ARCH_3 + [(.455, -1.9, .745)] + ARCH_4[::-1]


NORMAL[-1.89] = [(x, fair(x, -1.89, z)[2]) if x < 1e-4 else fair(x, -1.89, z)[::2] for x, z in NORMAL[-1.89]]


def inset(q, d):
    """q moved d towards the canopy's axis."""
    v = V(q[0], 0, q[2] - .2)
    return Vector(q) - v.normalized() * d


def both(half):
    """The closed outline from its left half; the points on the centreline are not repeated."""
    return half + [(-x, y, z) for x, y, z in reversed(half) if x > 1e-4]


def inside(p, loop):
    hit = False
    for a, b in zip(loop, loop[1:] + loop[:1]):
        if (a.y > p.y) != (b.y > p.y) and p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y):
            hit = not hit
    return hit


def glazing(name, edge, centre=(), side=(), mids=(), coll='Body'):
    """One section of canopy skin: glass where the panes are, a solid frame everywhere else inside its edge."""
    pts, index, edges = [], {}, []

    def add(p):
        k = tuple(round(c, 4) + 0.0 for c in fair(*p))
        if k not in index:
            index[k] = len(pts)
            pts.append(Vector(k))
        return index[k]

    def ring(loop):
        ids = [add(p) for p in loop]
        edges.extend(zip(ids, ids[1:] + ids[:1]))
        return ids
    outer = ring(both(edge))
    panes = [ring(both(c)) for c in centre]
    for s in side:
        panes += [ring(s), ring([(-x, y, z) for x, y, z in s])]
    for x, y, z in mids:
        add((x, y, z))
        add((-x, y, z))
    flat = [Vector((p.y, .6 * math.atan2(p.x, p.z - .2))) for p in pts]          # the canopy unrolled
    out = delaunay_2d_cdt(flat, edges, [], 0, 1e-5)
    src = [o[0] if o else None for o in out[3]]
    frame, glass = [], []
    for f in out[2]:
        ids = [src[i] for i in f]
        if None in ids:
            raise RuntimeError(f'{name}: two outlines cross near {[tuple(out[0][i]) for i in f]}')
        c = (flat[ids[0]] + flat[ids[1]] + flat[ids[2]]) / 3
        if inside(c, [flat[i] for i in outer]):
            (glass if any(inside(c, [flat[i] for i in p]) for p in panes) else frame).append(ids)
    up = sum((pts[b] - pts[a]).cross(pts[c] - pts[a]).dot(V(pts[a].x, 0, pts[a].z - .2)) for a, b, c in frame + glass)
    if up < 0:
        frame = [t[::-1] for t in frame]
        glass = [t[::-1] for t in glass]
    bm, vo, vi, vg = bmesh.new(), {}, {}, {}

    def v(store, i, d):
        if i not in store:
            store[i] = bm.verts.new(inset(pts[i], d))
        return store[i]

    def face(vs, mat):
        bm.faces.new(vs).material_index = mat
    used = {(t[i], t[(i + 1) % 3]) for t in frame for i in range(3)}
    for t in frame:
        face([v(vo, i, 0) for i in t], 0)
        face([v(vi, i, FRAME_DEPTH) for i in reversed(t)], 1)
    for a, b in used:
        if (b, a) not in used:
            face([v(vo, b, 0), v(vo, a, 0), v(vi, a, FRAME_DEPTH), v(vi, b, FRAME_DEPTH)], 0)
    for t in glass:
        face([v(vg, i, .0015) for i in t], 2)
    ob = lpj.mesh_object(name, bm, [GREY, COCKPIT, GLASS], coll, smooth_deg=25)
    bm = bmesh.new()                                        # the open sheet of glass must face out
    bm.from_mesh(ob.data)
    for f in bm.faces:
        c = f.calc_center_median()
        if f.material_index == 2 and f.normal.dot(V(c.x, 0, c.z - .2)) < 0:
            f.normal_flip()
    bm.to_mesh(ob.data)
    bm.free()
    return ob


def canopy():
    glazing('Windscreen', WS_EDGE, centre=[PANE_FRONT], side=[PANE_FRONT_SIDE])
    glazing('Arch', MID_EDGE, side=[PANE_TRIANGLE], mids=[(0, -2.83, 1.313), (.17, -2.84, 1.29)])                  # fixed, with the small windows between the hoods
    hoods = (('canopyFront', glazing('canopyFront_glass', HOOD_EDGE, centre=[PANE_TOP], side=[PANE_HOOD_SIDE],
                                     mids=PANE_TOP_MID + PANE_HOOD_SIDE_MID), (-.454, -4.07, .443), (-.476, -3.22, .531)),
             ('canopyRear', glazing('canopyRear_glass', REAR_EDGE, side=[PANE_REAR_SIDE],
                                    mids=[(0, -2.3, 1.311), (.17, -2.3, 1.298), (0, -1.975, 1.303), (0, -2.6, 1.31), (.17, -2.6, 1.293), (.325, -2.29, 1.165), (.425, -2.23, .93)]), (-.48, -2.4, .65), (-.455, -1.9, .745)))
    for role, hood, a, b in hoods:
        lpj.make_surface(hood, a, b, role, kind='canopy', range_deg=48)


EYES = [(-3.65, .90), (-2.12, 1.10)]                   # y, z of each pilot's eye
LIFT = [.05, 0]                                        # how far each pilot sits up off the seat as built
PANELS = [(-3.65, 1.01), (-2.22, 1.23)]                 # what each station's panel and hood are measured from


RECLINE = math.radians(10)                              # the seats' backs from upright
RIM, DIAL, NEEDLE, SCREEN, TRACE = '#6d7276', '#0b0b0b', '#d8d8d0', '#12351f', '#46c870'
SEAT_FRAME = '#3a3f42'
LAMP_RED, LAMP_AMBER, LAMP_GREEN = '#c03420', '#d9a321', '#2f9e4b'
# the instrument panel's left half as it faces the pilot: (x, z from the eye), bottom centre round to top centre
BOARD = [(0, -.60), (.33, -.60), (.33, -.45), (.24, -.37), (.13, -.345), (0, -.34)]
def plates(name, faces):
    """Flat details on the panels: (points, colour), each turned to face the pilot (aft) or up."""
    bm, mats = bmesh.new(), []
    for pts, mat in faces:
        if mat not in mats:
            mats.append(mat)
        bm.faces.new([bm.verts.new(q) for q in pts]).material_index = mats.index(mat)
    ob = lpj.mesh_object(name, bm, mats, 'Body')
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    for f in bm.faces:
        n = f.normal
        if (n.z if abs(n.z) > .7 else n.y) < 0:
            f.normal_flip()
    bm.to_mesh(ob.data)
    bm.free()
    return ob


# The cockpits are painted blue-grey, as on the real trainer.
TEAL, TEAL_DARK, BLACK_RING, PUSH_YELLOW, HORIZON = '#4f777d', '#3b5a60', '#15191b', '#e0c12a', '#b5752e'
# the panels' dials: x, z, radius, needle angle; the pilot's left (+x) is a full cluster, the right leaves room for the lamps
DIALS = [(.27, -.425, .030, -60), (.20, -.40, .033, 40), (.125, -.385, .026, 130), (.275, -.50, .030, 20),
              (.195, -.478, .034, -120), (.115, -.458, .034, 75), (.265, -.563, .024, 35), (.19, -.555, .030, -20),
              (.11, -.537, .034, 90), (.04, -.415, .030, -140), (.04, -.49, .032, 110),
              (-.045, -.415, .033, -45), (-.045, -.49, .033, 0), (-.12, -.46, .033, 60), (-.12, -.537, .030, -90),
              (-.045, -.56, .026, 150), (-.19, -.555, .026, 25)]


# the rear panel after the real one: x (+ the pilot's left), z, radius, needle angle; the two big ones in the middle are
# the attitude indicator (above) and the compass
REAR_PANEL = [(0, -.421, .048, 0), (0, -.521, .048, 35),
              (.105, -.388, .031, -60), (.098, -.458, .032, 130), (.103, -.530, .028, -35), (.188, -.402, .034, 40),
              (.182, -.478, .030, 90), (.196, -.545, .022, -110), (.268, -.432, .031, 20), (.266, -.510, .023, 160),
              (-.096, -.420, .032, -20), (-.096, -.492, .032, 75), (-.098, -.552, .020, -140), (-.166, -.432, .031, 55),
              (-.166, -.503, .027, -80), (-.160, -.556, .020, 10)]
REAR_PAINT = {'TEAL': '#789ca9', 'TEAL_DARK': '#587d89'}                    # the rear cockpit's lighter blue-grey


def instrument_panel(at, rear):
    """A cockpit's instrument panel, blue-grey: its hood, the dials in raised bezels, switches, knobs, labels and the
    lamp field; over the middle the gunsight in front, the hooded box of push buttons in the rear."""
    face = lambda x, z, lift=0.0: at(x, -.70 - (z + .47) * .22 + lift, z)
    half = [(x, z) for x, z in BOARD]
    outline = half + [(-x, z) for x, z in reversed(half[1:-1])]
    out = [loft(f'Board{next(PART)}', [[face(x, z, -.05) for x, z in outline], [face(x, z) for x, z in outline]], TEAL, smooth=None)]
    # the glare shield: a lip along the panel's arched top, reaching back over the dials
    top = sorted((x, z) for x, z in outline if z > -.5)
    for (xa, za), (xb, zb) in zip(top, top[1:]):
        ring = lambda x, z: [face(x, z, -.07), face(x, z, .055), at(x, -.70 - (z + .47) * .22 + .055, z + .022), at(x, -.70 - (z + .47) * .22 - .07, z + .035)]
        out.append(loft(f'Shield{next(PART)}', [ring(xa, za), ring(xb, zb)], COCKPIT, smooth=None))
    block = lambda x0, x1, y0, y1, z0, z1, mat: loft(f'PanelBox{next(PART)}', [
        [at(x0, y0, z), at(x1, y0, z), at(x1, y1, z), at(x0, y1, z)] for z in (z0, z1)], mat, smooth=None)
    flat = []
    octagon = lambda surface, x, z, k, lift: [surface(x + k * math.sin(math.tau * i / 8), z + k * math.cos(math.tau * i / 8), lift) for i in range(8)]
    rect = lambda surface, x0, x1, z0, z1, lift: [surface(x0, z0, lift), surface(x1, z0, lift), surface(x1, z1, lift), surface(x0, z1, lift)]

    def dial(x, z, rad, turn, surface, ball=DIAL):
        out.append(loft(f'Bezel{next(PART)}', [octagon(surface, x, z, rad, 0), octagon(surface, x, z, rad * .9, .009)], BLACK_RING, smooth=None))
        flat.append((octagon(surface, x, z, rad * .74, .0105), ball))
        for i in range(4):                                                      # the scale's marks
            u, w = math.sin(math.tau * i / 4 + .4), math.cos(math.tau * i / 4 + .4)
            flat.append(([surface(x + u * rad * k + w * t, z + w * rad * k - u * t, .012)
                          for k, t in ((.52, -.0018), (.52, .0018), (.70, .0018), (.70, -.0018))], NEEDLE))
        u, w = math.sin(math.radians(turn)), math.cos(math.radians(turn))
        flat.append(([surface(x + u * rad * .66, z + w * rad * .66, .013), surface(x - w * rad * .12, z + u * rad * .12, .013),
                      surface(x + w * rad * .12, z - u * rad * .12, .013)], NEEDLE))
        flat.append((octagon(surface, x, z, rad * .12, .014), SEAT_FRAME))

    def toggle(x, z, mat=NEEDLE):
        out.append(lpj.tube(f'Toggle{next(PART)}', face(x, z, 0), face(x, z + .006, .022), .0045, .0035, 4, mat, 'Body'))

    for i, (x, z, rad, turn) in enumerate(REAR_PANEL if rear else DIALS):
        dial(x, z, rad, turn, face, HORIZON if not rear and i == 11 else DIAL)
    if rear:
        # the attitude indicator's sky and ground, and its little aircraft
        half = lambda a0, k, lift: [face(k * math.sin(a0 + math.pi * i / 6), -.421 + k * math.cos(a0 + math.pi * i / 6), lift) for i in range(7)]
        flat += [(half(-math.pi / 2, .033, .0143), SKY), (half(math.pi / 2, .033, .0143), HORIZON),
                 (rect(face, -.022, -.006, -.4225, -.4195, .0147), NEEDLE), (rect(face, .006, .022, -.4225, -.4195, .0147), NEEDLE)]
        # the tape gauges, then the field of warning tiles with its row of switches
        flat.append((rect(face, -.238, -.203, -.505, -.385, .003), BLACK_RING))
        for x, top in ((-.233, -.41), (-.222, -.45), (-.211, -.43)):
            flat.append((rect(face, x, x + .006, -.497, -.393, .005), SEAT_FRAME))
            flat.append((rect(face, x, x + .006, -.497, top, .007), NEEDLE))
        flat.append((rect(face, -.318, -.246, -.488, -.366, .003), BLACK_RING))
        for i in range(4):
            for j in range(7):
                x, z = -.315 + i * .017, -.485 + j * .0168
                mat = {(0, 6): LAMP_RED, (2, 4): LAMP_AMBER}.get((i, j), TILE if (i + j) % 3 else NEEDLE)
                flat.append((rect(face, x, x + .014, z, z + .012, .006), mat))
        for x in (-.31, -.29, -.27):
            flat.append((rect(face, x, x + .016, -.535, -.505, .003), BLACK_RING))
            toggle(x + .008, -.522)
        for x0, x1, z in ((.232, .30, -.392), (-.30, -.25, -.557), (-.05, -.02, -.585)):
            flat.append((rect(face, x0, x1, z, z + .010, .004), NEEDLE))
    else:
        # the lamp field in its frame, the placards, the rows of switches and the knobs under the dials
        flat.append((rect(face, -.305, -.16, -.515, -.38, .003), BLACK_RING))
        for i in range(4):
            for j in range(4):
                x, z = -.298 + i * .034, -.509 + j * .031
                lit = {(0, 3): LAMP_RED, (1, 3): LAMP_AMBER, (3, 0): LAMP_GREEN}.get((i, j), SEAT_FRAME)
                flat.append((rect(face, x, x + .026, z, z + .022, .006), lit))
        for x0, x1, z in ((-.29, -.175, -.374), (-.15, -.095, -.385), (.235, .30, -.385), (-.02, .02, -.525)):
            flat.append((rect(face, x0, x1, z, z + .012, .004), NEEDLE))
    flat.append((rect(face, -.30, .30, -.598, -.566, .002), TEAL_DARK))
    for i in range(7):
        toggle(-.275 + i * .033, -.586, LAMP_RED if i == 0 else NEEDLE)
        toggle(.077 + i * .033, -.586, LAMP_RED if i == 6 else NEEDLE)
    for x in (-.035, .0, .035):
        out.append(lpj.tube(f'PanelKnob{next(PART)}', face(x, -.582, 0), face(x, -.582, .02), .011, .008, 6, SEAT_FRAME, 'Body'))
    for x in (-.315, .315):
        for z in (-.59, -.47):                                                  # the panel's fixing screws
            flat.append((octagon(face, x, z, .006, .003), RIM))
    if rear:
        out += [block(-.11, .11, -.74, -.665, -.365, -.245, TEAL_DARK), block(-.12, .12, -.745, -.635, -.245, -.225, PANEL),
                block(.11, .13, -.72, -.64, -.34, -.245, TEAL_DARK), block(-.13, -.11, -.72, -.64, -.34, -.245, TEAL_DARK)]
        front = lambda x, z, lift=0.0: at(x, -.665 + lift, z)
        for k in (1, -1):
            dial(.072 * k, -.278, .024, 50 * k, front)
        flat.append((rect(front, -.012, .012, -.29, -.265, .006), LAMP_RED))
        flat.append((rect(front, -.085, .085, -.268, -.250, .003), BLACK_RING))           # the row of switches on top
        for i, x in enumerate((-.072, -.05, -.028, -.006, .016, .038, .06, .078)):
            out.append(lpj.tube(f'BoxToggle{next(PART)}', front(x, -.261), front(x, -.254, .018), .004, .003, 4,
                                LAMP_RED if i in (0, 7) else NEEDLE, 'Body'))
        for z in (-.296, -.317):                                                    # two counters
            flat.append((rect(front, .089, .106, z, z + .015, .004), BLACK_RING))
            flat.append((rect(front, .092, .103, z + .004, z + .011, .006), NEEDLE))
        for row, z in enumerate((-.327, -.353)):
            for i in range(5):
                x = -.092 + i * .036
                flat.append((rect(front, x - .002, x + .029, z - .002, z + .021, .003), BLACK_RING))
                flat.append((rect(front, x, x + .027, z, z + .019, .007), SKY if row and i == 4 else DIAL if row and i == 0 else PUSH_YELLOW))
    else:
        flat.append((rect(face, -.075, .075, -.377, -.352, .003), TEAL_DARK))
        for i, mat in enumerate((LAMP_RED, LAMP_AMBER, LAMP_AMBER, LAMP_GREEN)):
            x = -.066 + i * .036
            flat.append((rect(face, x, x + .024, -.373, -.356, .006), mat))
        # the gunsight: a box on the shield, two posts and the glass they hold
        out.append(loft(f'Sight{next(PART)}', [[at(x, y, z) for x, y in ((-.065, -.73), (.065, -.73), (.055, -.66), (-.055, -.66))] for z in (-.33, -.275)],
                        TEAL_DARK, smooth=None))
        aim = lambda x, z, lift=0.0: at(x, -.66 + lift, z)
        flat += [(octagon(aim, 0, -.302, .016, .003), BLACK_RING), (octagon(aim, 0, -.302, .009, .005), SCREEN)]
        for k in (1, -1):
            out.append(lpj.tube(f'SightKnob{next(PART)}', aim(.04 * k, -.305), aim(.04 * k, -.305, .016), .008, .006, 6, SEAT_FRAME, 'Body'))
            out.append(lpj.tube(f'SightPost{next(PART)}', at(.052 * k, -.70, -.28), at(.052 * k, -.725, -.17), .006, .006, 4, RIM, 'Body'))
        glass = [at(-.05, -.695, -.268), at(.05, -.695, -.268), at(.05, -.72, -.175), at(-.05, -.72, -.175)]
        out.append(loft(f'SightGlass{next(PART)}', [glass, [q + Vector((0, .004, 0)) for q in glass]], GLASS, smooth=None))
    out.append(plates(f'Dials{next(PART)}', flat))
    return out


def rear_fittings(at, legs):
    """The two red loops of the ejection handle at the seat's front, and the red lever on the right wall."""
    out = []
    for k in (1, -1):
        ring = [legs(.043 * k + .034 * math.sin(math.tau * i / 8), -.29, -.835 + .034 * math.cos(math.tau * i / 8)) for i in range(9)]
        out += [lpj.tube(f'Loop{next(PART)}', a, b, .008, .008, 4, LAMP_RED, 'Body') for a, b in zip(ring, ring[1:])]
    out.append(lpj.tube(f'Lever{next(PART)}', at(-.34, -.42, -.69), at(-.325, -.50, -.50), .013, .013, 4, LAMP_RED, 'Body'))
    out.append(lpj.tube(f'LeverEnd{next(PART)}', at(-.325, -.50, -.50), at(-.30, -.50, -.485), .018, .018, 6, LAMP_RED, 'Body'))
    out.append(lpj.tube(f'LeftHandle{next(PART)}', at(.37, -.36, -.68), at(.33, -.34, -.62), .012, .012, 4, LAMP_RED, 'Body'))
    for y0, y1 in ((-.31, -.18), (-.14, -.01)):                             # the two black control boxes, right console
        out.append(loft(f'ConsoleBox{next(PART)}', [[at(x, y, z) for x, y in ((-.385, y0), (-.265, y0), (-.265, y1), (-.385, y1))]
                                                    for z in (-.70, -.642)], BLACK_RING, smooth=None))
        for x in (-.358, -.325, -.292):
            for y in (y0 + .033, y1 - .033):
                out.append(lpj.tube(f'BoxKnob{next(PART)}', at(x, y, -.642), at(x, y, -.622), .012, .009, 6, NEEDLE, 'Body'))
    return out


def console(at, k, wx):
    """A side console: a blue-grey desk sloping up to the wall, its switch panels, toggles, knobs, lamps and labels.
    k = 1 is the pilot's left, which carries more; wx(y, z) is the wall's half width."""
    inner, low, high = .245, -.705, -.648
    outer = lambda y: max(wx(y, high) - .006, inner + .06)
    point = lambda u, y, h=0.0: at(k * (inner + (outer(y) - inner) * u), y, low + (high - low) * u + h)    # u: 0 inner, 1 wall
    cell = lambda u0, u1, y0, y1, h: [point(u0, y0, h), point(u1, y0, h), point(u1, y1, h), point(u0, y1, h)]
    ys = (-.55, -.35, -.15, .05, .24)
    out = [loft(f'Desk{next(PART)}', [[at(k * inner, y, low - .03), point(0, y), point(1, y), at(k * outer(y), y, low - .03)] for y in ys],
                TEAL, smooth=None)]
    flat = []

    def toggle(u, y, mat=NEEDLE):
        out.append(lpj.tube(f'Flip{next(PART)}', point(u, y), point(u, y - .009, .028), .007, .0055, 4, mat, 'Body'))

    def knob(u, y, r=.019, mat=BLACK_RING):
        out.append(lpj.tube(f'Dial{next(PART)}', point(u, y), point(u, y, .022), r, r * .75, 6, mat, 'Body'))

    # the panels let into the desk, front to back: (y from, y to, what is on it)
    for y0, y1, kind in ((-.53, -.40, 'toggles'), (-.385, -.27, 'knobs'), (-.255, -.11, 'toggles'),
                         (-.095, .04, 'lamps'), (.055, .22, 'toggles' if k > 0 else 'knobs')):
        flat.append((cell(.07, .95, y0, y1, .002), TEAL_DARK))
        flat.append((cell(.16, .62, y1 - .02, y1 - .009, .004), NEEDLE))                                    # its label
        if kind == 'toggles':
            n = 5 if k > 0 else 3
            for row, u in enumerate((.30, .72)):
                for c in range(2 if row else 3):
                    y = y0 + .022 + (y1 - y0 - .06) * c / (1 if row else 2)
                    flat.append((cell(u - .08, u + .08, y - .012, y + .012, .004), BLACK_RING))
                    toggle(u, y, LAMP_RED if row and c and y0 < -.4 else NEEDLE)
                if n == 5:
                    toggle(u + .17, (y0 + y1) / 2)
        elif kind == 'knobs':
            for u, y in ((.28, y0 + .03), (.70, y0 + .03), (.28, y1 - .05)):
                knob(u, y)
                flat.append((cell(u - .02, u + .02, y - .026, y - .016, .004), NEEDLE))
            flat.append((cell(.54, .90, y1 - .06, y1 - .035, .004), DIAL))
        else:
            for a in range(3):
                for b in range(3):
                    u, y = .18 + a * .24, y0 + .012 + b * .034
                    mat = {(0, 0): LAMP_GREEN, (2, 1): LAMP_AMBER, (1, 2): PUSH_YELLOW}.get((a, b), BLACK_RING)
                    flat.append((cell(u, u + .17, y, y + .024, .004), mat))
    out.append(plates(f'Switches{next(PART)}', flat))
    return out


CUSHION, STRAP, HANDLE = '#2c3026', '#6b6248', '#d9a321'


def ejection_seat(back, legs, drop=0.0):
    """What makes the K-36 seat read: headrest wings and breakers, cushions, straps and the two booms."""
    at, block, slab = back
    out = [slab(-.17, .17, ((.182, -.80), (.224, -.34)), ((.20, -.80), (.242, -.34)), CUSHION, 'Cushion'),
           legs[1](-.17, .17, -.23, .17, -.822, -.808, CUSHION),
           block(-.135, .135, .275, .29, -.24, -.04, CUSHION)]                                           # head pad
    for k in (1, -1):
        out.append(block(*sorted((.142 * k, .172 * k)), .20, .40, -.03, .20 - drop, PANEL))                     # wings
        out.append(lpj.tube(f'Breaker{next(PART)}', at(.09 * k, .32, .21 - drop), at(.09 * k, .30, .265 - drop), .016, .004, 4, RIM, 'Body'))
        out.append(lpj.tube(f'Boom{next(PART)}', at(.205 * k, .355, -.62), at(.205 * k, .375, .19 - drop), .022, .022, 6, RIM, 'Body'))
        out.append(slab(*sorted((.055 * k, .095 * k)), ((.214, -.46), (.229, -.27)), ((.228, -.46), (.243, -.27)), STRAP, 'Harness'))
        out.append(legs[1](*sorted((.135 * k, .17 * k)), -.20, -.05, -.822, -.795, STRAP))                 # lap straps
    return out


def pedals_and_grip(legs, arms, grip=None):
    """Rudder pedals ahead of the soles, and the stick's grip with its trigger and button."""
    at, _, slab = legs
    out = []
    for k in (1, -1):
        x0, x1 = sorted((.085 * k, .195 * k))
        out.append(slab(x0, x1, ((-.885, -1.07), (-.915, -.93)), ((-.91, -1.07), (-.94, -.93)), RIM, 'Pedal'))
        out.append(lpj.tube(f'PedalArm{next(PART)}', at(.14 * k, -.92, -1.0), at(.14 * k, -1.0, -1.06), .012, .012, 4, PANEL, 'Body'))
    out += [lpj.tube(f'Grip{next(PART)}', arms[0](-.058, -.278, -.60), arms[0](-.064, -.262, -.52), .03, .026, 6, grip or SEAT, 'Body'),
            arms[1](-.078, -.05, -.268, -.244, -.522, -.50, LAMP_RED)]
    return out


def tub_wall(y, z):
    """How far out (m) the cockpit's side wall stands at y and height z."""
    ys = sorted(TUB)
    a = max((q for q in ys if q <= y), default=ys[0])
    b = min((q for q in ys if q >= y), default=ys[-1])
    k = 0 if a == b else (y - a) / (b - a)
    fl, xs, zs = (TUB[a][i] + (TUB[b][i] - TUB[a][i]) * k for i in range(3))
    return xs - .075 + .025 * min(1.0, max(0.0, (z - fl) / (zs - .02 - fl)))


def side_wing(at, k, fwd, up, wx):
    """The instrument panel's side section: its face carried on out to the wall, then folded down and aft along the
    whole bottom edge into the console, so panel and consoles are one piece."""
    yp = lambda z: -.70 - (z + .47) * .22 - fwd                              # the instrument panel's face at height z
    edge = lambda z: wx(yp(z), z + up) - .002                                # the wall there
    v = lambda q, h=0.0: at(k * q[0], q[1], q[2] + h)
    flat = lambda x, z, lift=0.0: at(k * x, yp(z) + lift, z + up)
    plate = lambda lift: [flat(.325, -.60, lift), flat(edge(-.60), -.60, lift), flat(edge(-.46), -.46, lift), flat(.325, -.45, lift)]
    out = [loft(f'Side{next(PART)}', [plate(-.05), plate(0)], TEAL, smooth=None)]
    pb, pw = (.245, yp(-.60), -.60 + up), (edge(-.60), yp(-.60), -.60 + up)  # the panel's bottom edge
    c1, c2 = (.245, -.39, -.70), (wx(-.39, -.648) - .004, -.39, -.648)       # the console's front edge
    faces = ((c1, pb, pw), (c1, pw, c2))
    out += [loft(f'Wing{next(PART)}', [[v(q) for q in tri], [v(q, -.012) for q in tri]], TEAL, smooth=None) for tri in faces]

    def fitting(q, n, big, mat=NEEDLE):
        if big:
            out.append(lpj.tube(f'WingKnob{next(PART)}', q - n * .004, q + n * .018, .017, .013, 6, BLACK_RING, 'Body'))
        else:
            out.append(lpj.tube(f'WingFlip{next(PART)}', q - n * .004, q + n * .025, .007, .0055, 4, mat, 'Body'))

    for f, w, big in ((0, (.35, .35, .30), False), (0, (.30, .50, .20), False), (1, (.45, .25, .30), False),
                      (1, (.35, .20, .45), True), (1, (.60, .20, .20), True)):
        a, b, c = (v(q) for q in faces[f])
        n = (b - a).cross(c - a).normalized()
        fitting(a * w[0] + b * w[1] + c * w[2], -n if n.z < 0 else n, big)
    for x, z, big in ((.355, -.49, True), (.352, -.535, False), (.375, -.535, False), (.355, -.575, False),
                      (.378, -.575, False)):
        fitting(flat(x, z), Vector((0, 1, .22)).normalized(), big, LAMP_RED if x < .36 and z < -.56 else NEEDLE)
    return out


def side_walls(at, ey, ez):
    """Above the consoles on each wall: a narrow strip of boxes with knobs and lamps, and a run of pipe."""
    out = []
    wx = lambda y, z: tub_wall(ey + y, ez + z)
    for k in (1, -1):
        for i, (y0, y1) in enumerate(((-.52, -.36), (-.33, -.17), (-.13, .03))):
            ring = lambda y: [at(k * (wx(y, z) + d), y, z) for d, z in ((.008, -.625), (-.022, -.625), (-.022, -.555), (.008, -.555))]
            out.append(loft(f'WallBox{next(PART)}', [ring(y0), ring(y1)], TEAL_DARK if i % 2 else TEAL, smooth=None))
            for j, mat in enumerate((BLACK_RING, (NEEDLE, LAMP_RED, LAMP_AMBER)[i], BLACK_RING, NEEDLE)):
                y = y0 + (y1 - y0) * (.14 + .24 * j)
                x = wx(y, -.59) - .022
                out.append(lpj.tube(f'WallKnob{next(PART)}', at(k * x, y, -.59), at(k * (x - .012), y, -.59), .011, .008, 4, mat, 'Body'))
        run = [(-.56, -.50), (-.30, -.52), (-.06, -.49), (.20, -.45)]
        for (ya, za), (yb, zb) in zip(run, run[1:]):
            out.append(lpj.tube(f'Pipe{next(PART)}', at(k * (wx(ya, za) - .012), ya, za), at(k * (wx(yb, zb) - .012), yb, zb),
                                .012, .012, 4, TEAL_DARK, 'Body'))
    return out


def seat_pack(at, block):
    """The roll behind the shoulders and the boxes on the headrest's sides."""
    out = [lpj.tube(f'Roll{next(PART)}', at(-.125, .272, -.275), at(.125, .272, -.275), .036, .036, 8, SEAT_FRAME, 'Body')]
    for k in (1, -1):
        out.append(block(*sorted((.172 * k, .198 * k)), .27, .37, -.25, -.08, SEAT_FRAME))
        out.append(lpj.tube(f'Hose{next(PART)}', at(.185 * k, .30, -.25), at(.15 * k, .262, -.40), .012, .012, 4, RIM, 'Body'))
    return out


def cover(name, rows, py, pz, mat):
    """A glare cover running aft into an instrument panel's hood. rows: (y, half width of the top, its middle's z,
    half width below, its z), front to back; the last ring is the hood's own forward edge (the panel at py, pz), and
    each row before it has the same arched cross-section, narrowed. The outer edges lie on the tub's wall halfway
    between its ledge and the sill."""
    ys = sorted(TUB)
    half = [(x, z) for x, z in BOARD if z > -.5]                               # the panel's top, side to middle
    arch = half + [(-x, z) for x, z in reversed(half[:-1])]
    arch = sorted(arch)
    crown = max(z for x, z in arch)
    edge = max(x for x, z in arch)

    def ring(y, top, bw, bz):
        a = max((q for q in ys if q <= y), default=ys[0])
        b = min((q for q in ys if q >= y), default=ys[-1])
        k = 0 if a == b else (y - a) / (b - a)
        xs, zs = (TUB[a][i] + (TUB[b][i] - TUB[a][i]) * k for i in (1, 2))
        xw, zw = xs - .025, zs - .01
        return [V(-xw, y, zw)] + top + [V(xw, y, zw), V(bw, y, bz), V(-bw, y, bz)]

    rings = []
    for y, rw, rz, bw, bz in rows:
        rings.append(ring(y, [V(x * rw / edge, y, rz + (z - crown) * rw / edge) for x, z in arch], bw, bz))
    # the hood's forward edge, point for point as instrument_panel makes it
    lip = [V(x, py + .20 - .70 - (z + .47) * .22 - .07, pz + z + .035) for x, z in arch]
    y = py + .20 - .70 - (crown + .47) * .22 - .07
    rings.append(ring(y, lip, rows[-1][3], rows[-1][4]))
    return loft(name, rings, mat, smooth=None)


def cockpit():
    # Everything is placed from the eye, round the sim's own seated pilot figure (its origin at the eyes): its back
    # is .17 to .27 aft, its thighs .80 below, its hands .1 to .35 ahead and its soles 1.07 below, .6 to .85 ahead.
    for n, (ey, ez) in enumerate((y, z - LIFT[n]) for n, (y, z) in enumerate(EYES)):
        py, pz = PANELS[n]

        def at(x, y, z):
            # the front seat stops at the floor: the nose gear bay's ceiling is right under it
            low = -9 if n else -.215 if ey + y > -3.81 else -.36
            return V(x, ey + y, max(ez + z, low))

        def builders(at):
            def slab(x0, x1, front, rear, mat, part):
                """A slab between two heights: front and rear are ((y, z) at the bottom, at the top)."""
                ring = lambda k: [at(x0, front[k][0], front[k][1]), at(x1, front[k][0], front[k][1]),
                                  at(x1, rear[k][0], rear[k][1]), at(x0, rear[k][0], rear[k][1])]
                return loft(f'{part}{next(PART)}', [ring(0), ring(1)], mat, smooth=None)

            def block(x0, x1, y0, y1, z0, z1, mat):
                return slab(x0, x1, ((y0, z0), (y0, z1)), ((y1, z0), (y1, z1)), mat, 'Block')
            return at, block, slab

        # The seat leans back about the eye, as the sim leans its pilot (pilotRecline): back, head box and rails turn
        # with the trunk. The pan and the pedals only move to where the hips and feet went, the grips where the
        # shoulders took the hands.
        c, sn = math.cos(RECLINE), math.sin(RECLINE)
        lean = lambda y, z: (y * c + z * sn, z * c - y * sn)                    # y aft of the eye, z above it
        shift = lambda y, z: (lean(y, z)[0] - y, lean(y, z)[1] - z)
        hip, shoulder = shift(.05, -.72), shift(.15, -.25)
        _, block, slab = builders(at)
        back = builders(lambda x, y, z: at(x, *lean(y, z)))
        legs = builders(lambda x, y, z: at(x, y + hip[0], z + hip[1]))
        arms = builders(lambda x, y, z: at(x, y + shoulder[0], z + shoulder[1]))
        fwd, up = ey - py - .20, pz - ez                                                    # where each station's panel stands
        parts = [legs[1](-.21, .21, -.25, .25, -1.07, -.82, SEAT),                                      # pan
                 back[2](-.21, .21, ((.19, -.84), (.235, -.30)), ((.34, -.84), (.36, -.30)), SEAT, 'Back'),
                 back[1](-.13, .13, .235, .40, -.30, .22 - (.13 if n else 0), PANEL),                    # headrest
                 block(-.065, .065, -.76 - fwd, -.70 - fwd, -.80 + up, -.60 + up, TEAL_DARK),            # pedestal
                 ]
        if not n:
            parts.append(legs[1](-.035, .035, -.285, -.255, -.875, -.825, LAMP_AMBER))         # ejection handle
        parts += instrument_panel(lambda x, y, z: at(x, y - fwd, z + up), bool(n))
        if n:
            parts += rear_fittings(at, legs[0])
        parts += ejection_seat(back, legs, .13 if n else 0) + pedals_and_grip(legs, arms, TEAL)     # rear: the hood is closer
        for k in (1, -1):
            parts.append(back[1](*sorted((.22 * k, .25 * k)), .24, .34, -1.07, .02, PANEL))            # seat rails
            parts.append(block(*sorted((.245 * k, .44 * k)), -.55, .24, -1.07, -.70, TEAL_DARK))                               # consoles
            parts += console(at, k, lambda y, z: tub_wall(ey + y, ez + z))
            parts += side_wing(at, k, fwd, up, lambda y, z: tub_wall(ey + y, ez + z))
        # the throttle, its grip inside the figure's left hand (which sits LIFT above the seat as built)
        up_l = LIFT[n]
        parts.append(lpj.tube(f'Throttle{n}', at(.372, -.34, -.69), arms[0](.30, -.318, -.43 + up_l), .018, .014, 6, RIM, 'Body'))
        parts.append(arms[1](.265, .33, -.35, -.29, -.44 + up_l, -.395 + up_l, BLACK_RING))              # its grip
        parts.append(lpj.tube(f'Stick{n}', legs[0](-.04, -.36, -1.05), arms[0](-.06, -.27, -.56), .022, .03, 6, PANEL, 'Body'))
        if not n:
            # The deck under the windscreen: a black ramp rising to the instrument panel's hood, its side edges on the
            # tub's walls just under the sills, so nothing shows past it.
            parts.append(cover(f'Deck{next(PART)}', [(-5.36, .19, .35, .14, .30), (-4.8, .25, .53, .20, .30)], py, pz, COCKPIT))
        else:                                                                                   # the rear hood
            parts.append(cover(f'Coaming{next(PART)}', [(py - .92, .25, pz - .35, .27, pz - .74),
                                                        (py - .80, .31, pz - .28, .27, pz - .74)], py, pz, PANEL))
        parts += side_walls(at, ey, ez) + seat_pack(*back[:2])
        if n:                                                        # the stick's boot and the switches on its head
            base = legs[0](-.04, -.36, -1.05)
            parts.append(lpj.tube(f'Boot{next(PART)}', base, base.lerp(arms[0](-.06, -.27, -.56), .28), .075, .028, 8, BLACK_RING, 'Body'))
            parts.append(arms[1](-.098, -.032, -.318, -.262, -.548, -.505, GREY))
            parts.append(arms[1](-.052, -.040, -.305, -.285, -.505, -.493, LAMP_RED))
            parts.append(arms[1](-.090, -.078, -.305, -.285, -.505, -.493, BLACK_RING))
        join(parts[0], parts[1:])
        parts[0].name = f'Seat{n}'
        if n:                                                                        # repaint the rear cockpit
            slots = parts[0].data.materials
            for i, mat in enumerate(slots):
                for key, old in (('TEAL', TEAL), ('TEAL_DARK', TEAL_DARK)):
                    if mat.name == lpj.material(old).name:
                        slots[i] = lpj.material(REAR_PAINT[key])


# ---------------------------------------------------------------- gear
def fold_to(piv, down, up):
    v, t = Vector(down) - Vector(piv), Vector(up) - Vector(piv)
    return tuple(v.cross(t).normalized()), math.degrees(v.angle(t))


def rods(name, parts, mat):
    """One gear piece from round sections and flat links. ('t', [(point, radius), ...], sides) or
    ('l', a, b, across, width at a, width at b, thickness)."""
    out = []
    for p in parts:
        n = f'{name}{next(PART)}'
        if p[0] == 't':
            pts = [Vector(q) for q, _ in p[1]]
            d = (pts[-1] - pts[0]).normalized()
            e1 = d.orthogonal().normalized()
            e2 = d.cross(e1)
            rings = [[q + (e1 * math.cos(a) + e2 * math.sin(a)) * r for a in [math.tau * i / p[2] for i in range(p[2])]] for q, (_, r) in zip(pts, p[1])]
        else:
            _, a, b, across, wa, wb, t = p
            a, b = Vector(a), Vector(b)
            u = Vector(across).normalized()
            v = (b - a).cross(u).normalized() * t / 2
            rings = [[q - u * w / 2 - v, q + u * w / 2 - v, q + u * w / 2 + v, q - u * w / 2 + v] for q, w in ((a, wa), (b, wb))]
        out.append(lpj.loft(n, rings, mat, 'Gear'))
    if len(out) > 1:
        join(out[0], out[1:])
    out[0].name = name
    return out[0]


def cylinder(name, leg, foot, eye, r1, r2):
    """A retraction jack: the barrel turns on the hull at foot, the rod is pinned to the leg at eye (leg down) and
    slides in the barrel as the leg swings."""
    foot, eye = Vector(foot), Vector(eye)
    d0 = (eye - foot).normalized()
    piv, sc, poses = leg.location.copy(), bpy.context.scene, []
    for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
        sc.frame_set(f)
        poses.append((f, piv + leg.rotation_quaternion.normalized() @ (eye - piv)))
    lengths = [(e - foot).length for _, e in poses]
    barrel, rod = min(lengths) * .9, max(lengths) - min(lengths) * .9 + .06
    b = rods(f'{name}Cylinder', [('t', [(foot, r1 * .7), (foot + d0 * .04, r1), (foot + d0 * (barrel - .02), r1), (foot + d0 * barrel, r1 * .7)], 6)], GEAR_GREY)
    p = rods(f'{name}Rod', [('t', [(eye, r2), (eye - d0 * rod, r2)], 6)], CHROME)
    turns = [(f, d0.rotation_difference((e - foot).normalized())) for f, e in poses]
    lpj.gear_part(b, foot, turns)
    lpj.gear_part(p, eye, turns)
    for f, e in poses:
        p.location = e
        p.keyframe_insert('location', frame=f)


def strut_move(a, b, stroke):
    """The slide up the strut's axis (top a, bottom b) that rises by stroke."""
    u = (Vector(a) - Vector(b)).normalized()
    return u * (stroke / u.z)


def retract(o, value):
    """Fold a sprung part with its leg while pressing its strut in by value(w), w = the share of the fold done: the
    longer unloaded leg then stows where the pressed one would. After gear_part and oleo."""
    d = json.loads(o['lpa_strut'])
    bl = lambda v: Vector((v[0], -v[2], v[1]))
    sc = bpy.context.scene
    piv = o.location.copy()
    poses = []
    for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
        sc.frame_set(f)
        poses.append((f, o.rotation_quaternion.normalized()))
    full = max(q.angle for _, q in poses)
    for f, q in poses:
        v = value(q.angle / full) / d['stroke']
        turn, at = Quaternion(), piv.copy()
        if 'angles' in d:
            a, x = d['angles'], v * (len(d['angles']) - 1)
            i = min(int(x), len(a) - 2)
            turn = Quaternion(bl(d['axis']), a[i] + (a[i + 1] - a[i]) * (x - i))
            at = bl(d['pin']) + turn @ (at - bl(d['pin']))
        at += bl(d['travel']) * v
        o.location = piv + q @ (at - piv)
        o.rotation_quaternion = q @ turn
        o.keyframe_insert('location', frame=f)
        o.keyframe_insert('rotation_quaternion', frame=f)


def oleo(leg_name, stroke, a, b, slides, up_link, low_link, pins):
    """Let a leg's strut spring: a -> b is its axis, top to bottom; slides go up it with the wheel, the two scissor
    links fold between their pins (on the housing, knee, on the foot)."""
    u = (Vector(a) - Vector(b)).normalized()
    move = u * (stroke / u.z)
    top, knee, foot = (Vector(p) for p in pins)
    l1, l2 = (knee - top).length, (knee - foot).length
    n = (knee - top).cross(foot - top).normalized()
    up, low = [], []
    for i in range(9):
        f = foot + move * i / 8
        d = f - top
        x = (l1 * l1 - l2 * l2 + d.length_squared) / (2 * d.length)
        e = d.normalized()
        k = top + e * x + e.cross(n) * math.copysign(math.sqrt(max(l1 * l1 - x * x, 0)), (knee - top).dot(e.cross(n)))
        turn = lambda v, w: math.atan2(v.cross(w).dot(n), v.dot(w))
        up.append(turn(knee - top, k - top))
        low.append(turn(knee - foot, k - f))
    for o in slides:
        lpj.strut_part(o, leg_name, stroke, move)
    lpj.strut_part(up_link, leg_name, stroke, (0, 0, 0), top, n, up)
    lpj.strut_part(low_link, leg_name, stroke, move, foot, n, low)


# the wheel wells' outlines seen from below (x, y), with the corners the reference's doors have cut off
NOSE_OUT = [(-.21, -3.62), (-.14, -3.80), (.20, -3.80), (.27, -3.62), (.27, -2.14), (-.21, -2.14)]
MAIN_OUT = [(.19, -1.36), (.62, -1.36), (.68, -1.29), (1.195, -1.29), (1.195, .02), (.19, .02)]    # as the shipped Su-25UTG's
SLOT_OUT = [(.80, .02), (1.12, .02), (1.12, .40), (.80, .40)]
# each well is shut by several doors, split and moving as on the shipped Su-25UTG: name -> outline
NOSE_DOORS = {
    'NoseDoorFront': [(-.21, -3.62), (-.14, -3.80), (.20, -3.80), (.27, -3.62), (.27, -3.33), (-.21, -3.33)],
    'NoseDoorRear': [(-.21, -3.33), (.27, -3.33), (.27, -2.14), (-.21, -2.14)],
}
MAIN_DOORS = {      # the shipped Su-25UTG's three, in proportion: the front and rear inner doors meet with a jog
    'MainDoorFront': [(.19, -1.36), (.62, -1.36), (.68, -1.29), (.93, -1.29), (.93, -.61), (.755, -.61), (.68, -.71), (.19, -.71)],
    'MainDoorRear': [(.19, -.71), (.68, -.71), (.755, -.61), (.93, -.61), (.93, .02), (.19, .02)],
    'MainDoorSide': [(.93, -1.29), (1.195, -1.29), (1.195, .02), (.93, .02)],
}
# name -> (hinge x, turn about +y for the left side (+1 drops the outboard edge), open deg, shuts again when down)
DOOR_MOVES = {
    'NoseDoorFront': (.27, -1, 98, False),
    'NoseDoorRear': (.27, -1, 98, True),
    'MainDoorFront': (.19, 1, 75, True),
    'MainDoorRear': (.19, 1, 80, False),
    'MainDoorSide': (1.195, -1, 90, True),
}
DOOR_SETTLE = {'MainDoorRear': 60}                  # swings wide, then settles to this once the leg is down
DOOR_LIFT = {'MainDoorSide': .12}                   # hinge above the skin, so the door swings clear of the folded tyre


def cut(ob, cutter, keep=False, operation='DIFFERENCE'):
    """Take the cutter out of ob (the new faces keep the cutter's material) and drop the cutter, unless keep."""
    old, mod = ob.data, ob.modifiers.new('cut', 'BOOLEAN')
    mod.operation, mod.solver, mod.object, mod.material_mode = operation, 'EXACT', cutter, 'TRANSFER'
    bpy.context.view_layer.update()
    new = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    ob.modifiers.remove(mod)
    ob.data = new
    bpy.data.meshes.remove(old)
    if not keep:
        bpy.data.objects.remove(cutter, do_unlink=True)


def prism(poly, z0, z1, mat):
    ring = lambda z: [V(x, y, z) for x, y in poly]
    return loft(f'Prism{next(PART)}', [ring(z0), ring(z1)], mat, coll='Body', smooth=None)


def copy_of(ob):
    o = ob.copy()
    o.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(o)
    return o


def door_skin(name, sources, outline, top, thick):
    """A door made of the airframe's own polygons inside its outline, so it meets the opening without a crack.
    The sources are fused first: the door follows whichever of them is lowest."""
    base = copy_of(sources[0])
    for o in sources[1:]:
        cut(base, copy_of(o), operation='UNION')
    cut(base, prism(outline, -1.7, top, 'SKIN_CUT'), operation='INTERSECT')
    bm = bmesh.new()
    bm.from_mesh(base.data)
    walls = {i for i, m in enumerate(base.data.materials) if m.name == 'SKIN_CUT'}
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in walls or f.normal.z > -.12], context='FACES')
    me = base.data
    bpy.data.objects.remove(base, do_unlink=True)
    bpy.data.meshes.remove(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=.002)
    for f in bm.faces:
        f.material_index = 0
    new = bmesh.ops.extrude_face_region(bm, geom=bm.faces[:], use_keep_orig=True)['geom']
    bmesh.ops.translate(bm, verts=[g for g in new if isinstance(g, bmesh.types.BMVert)], vec=(0, 0, thick))
    ob = lpj.mesh_object(name, bm, [GREY], 'Gear', smooth_deg=SMOOTH)
    ob['thick'] = thick
    return ob


def rim(outline, d=.04):
    """The outline drawn in by d, as closed lines: the frame round a door's inner face."""
    pts = [Vector(p) for p in outline]
    area = sum(a.x * b.y - b.x * a.y for a, b in zip(pts, pts[1:] + pts[:1]))
    k = 1 if area > 0 else -1
    inner = []
    for i, p in enumerate(pts):
        a, b = (p - pts[i - 1]).normalized(), (pts[(i + 1) % len(pts)] - p).normalized()
        na, nb = Vector((-a.y, a.x)) * k, Vector((-b.y, b.x)) * k
        inner.append(p + (na + nb) * d / (1 + na.dot(nb)))
    return [(tuple(a), tuple(b)) for a, b in zip(inner, inner[1:] + inner[:1])]


def ribs(door, lines, w=.045, h=.016, n=6):
    """Stiffeners on a shut door's inner face, along lines ((x, y), (x, y))."""
    tree = BVHTree.FromObject(door, bpy.context.evaluated_depsgraph_get())
    out = []
    for (x0, y0), (x1, y1) in lines:
        along = V(x1 - x0, y1 - y0, 0).normalized()
        side = V(-along.y, along.x, 0) * w / 2
        rings = []
        for i in range(n + 1):
            p = V(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, -5)
            hit = tree.ray_cast(p, V(0, 0, 1))[0]
            if hit is None:
                continue
            q = V(p.x, p.y, hit.z + door['thick'] - .004)
            rings.append([q - side, q + side, q + side + V(0, 0, h), q - side + V(0, 0, h)])
        out.append(loft(f'Rib{next(PART)}', rings, GREY, 'Gear', smooth=None))      # a gear part has one material
    name = door.name
    join(door, out)
    door.name = name


def bays():
    """Open the three wheel wells and return the doors (modelled shut)."""
    fus, nac, glv = (bpy.data.objects[n] for n in ('Fuselage', 'Nacelle_L', 'Glove_L'))
    nose = [door_skin(n, [fus], o, -.24, .018) for n, o in NOSE_DOORS.items()]
    main = [door_skin(n + '_L', [nac, glv, fus], o, -.48, .022) for n, o in MAIN_DOORS.items()]
    slot = door_skin('LegDoor_L', [nac, glv], SLOT_OUT, -.56, .015)
    cut(fus, prism(NOSE_OUT, -1.7, -.24, WELL))
    for k in (1, -1):
        cut(fus, prism([(k * x, y) for x, y in (MAIN_OUT if k > 0 else MAIN_OUT[::-1])], -1.7, -.48, WELL))
    for ob in (nac, glv):
        cut(ob, prism(MAIN_OUT, -1.7, -.48, WELL))
        cut(ob, prism(SLOT_OUT, -1.7, -.56, WELL))
    for door, (n, o) in zip(nose, NOSE_DOORS.items()):
        ribs(door, rim(o) + ([((-.17, y), (.23, y)) for y in (-3.1, -2.62)] if n == 'NoseDoorRear' else []))
    cross = {'MainDoorFront': ((.23, -1.02), (.89, -1.02)), 'MainDoorRear': ((.23, -.30), (.89, -.30))}
    for door, (n, o) in zip(main, MAIN_DOORS.items()):
        ribs(door, rim(o) + ([cross[n]] if n in cross else []))      # clear of the folded tyre
    return nose, main, slot


def move_door(door, name, k=1):
    """Hinge a shut door on its edge along y and key it as DOOR_MOVES says; k -1 for the right side."""
    x, turn, deg, shuts = DOOR_MOVES[name]
    lift = DOOR_LIFT.get(name, 0.0)
    inward = .004 if x < .5 else -.004                      # a point just inside the door, for the hinge's height
    ys = [(door.matrix_world @ v.co).y for v in door.data.vertices]
    at = (k * x, (min(ys) + max(ys)) / 2, under_door(door, k * (x + inward)) + lift)
    keys = lpj.door_keys((0, turn * k, 0), deg, shuts)
    if name in DOOR_SETTLE:
        keys[-1] = (keys[-1][0], Quaternion((0, turn * k, 0), math.radians(DOOR_SETTLE[name])))
    lpj.gear_part(door, at, keys)


def nose_gear(doors):
    piv = V(.09, -3.60, -.62)
    knee0, axle0 = V(.09, -3.62, -1.36), V(.09, -3.335, GROUND + .265)
    move = strut_move(piv, knee0, DROOP)
    knee, axle = knee0 - move, axle0 - move              # unloaded: the leg hangs further out
    reach = (axle0 - piv).length                         # it folds, and stows, as the pressed leg
    ax, ang = fold_to(piv, axle0, (.09, piv.y + math.sqrt(reach * reach - .07 ** 2), piv.z + .07))
    keys = lpj.leg_keys(ax, ang)
    tyre = lpj.wheel('NoseWheel', axle, .265, .16, sides=12, mat=TYRE)
    hub = lpj.wheel('NoseHub', axle, .13, .175, sides=8, mat=GEAR_GREY)
    side = (1, 0, 0)
    strut = rods('NoseStrut', [
        ('t', [(piv + V(0, 0, .06), .05), (piv, .072), (V(.09, -3.61, -1.08), .072)], 8),
        ('t', [(V(.09, -3.609, -1.04), .088), (V(.09, -3.611, -1.11), .088)], 8),
        ('t', [(piv + V(.17, 0, 0), .035), (piv - V(.17, 0, 0), .035)], 6)], GEAR_GREY)
    piston = rods('NosePiston', [('t', [(V(.09, -3.609, -1.04), .046), (knee, .046)], 8)], CHROME)
    fork = rods('NoseFork', [('t', [(knee + V(0, 0, .03), .055), (knee - V(0, 0, .03), .055)], 6),
                             *[('t', [(knee + V(.035 * k, 0, 0), .045), (V(.09 + .115 * k, -3.50, -1.55) - move, .034), (axle + V(.115 * k, 0, 0), .03)], 6) for k in (1, -1)],
                             ('t', [(axle + V(.13, 0, 0), .028), (axle - V(.13, 0, 0), .028)], 6)], GEAR_GREY)
    top, foot = V(.09, -3.53, -1.02), V(.09, -3.53, -1.37) - move
    pins = top, V(.09, -3.40, (top.z + foot.z) / 2), foot
    links = [rods('NoseLinkUp', [('l', pins[0], pins[1], side, .12, .07, .028)], GEAR_GREY),
             rods('NoseLinkLow', [('l', pins[1], pins[2], side, .07, .11, .028)], GEAR_GREY)]
    for o in (strut, piston, fork, tyre, hub, *links):
        lpj.gear_part(o, piv, keys)
    oleo('nose', .22 + DROOP, piv, knee0, (piston, fork, tyre, hub), *links, pins)
    for o in (piston, fork, tyre, hub, *links):
        retract(o, lambda w: DROOP * w)
    cylinder('Nose', strut, (.09, -3.72, -.40), (.09, -3.605, -.95), .036, .018)
    for door, name in zip(doors, NOSE_DOORS):
        move_door(door, name)


def main_gear(doors_l, slot_l):
    doors_r = [lpj.mirror_object(d, n + '_R', 'Gear') for d, n in zip(doors_l, MAIN_DOORS)]
    slot_r = lpj.mirror_object(slot_l, 'LegDoor_R', 'Gear')
    for n, k, doors, slot in (('L', 1, doors_l, slot_l), ('R', -1, doors_r, slot_r)):
        piv, axle = V(.98 * k, .30, -.76), V(1.57 * k, .625, GROUND + .465)
        stow = V(.675 * k, -.62, -.66)
        v1, off = axle - piv, stow - piv                   # the pressed leg: the unloaded one stows the same
        along = off.normalized()
        ext = v1.length - off.length
        v2 = off + along * ext

        turn = v1.rotation_difference(v2)
        ax, ang = turn.to_axis_angle()
        keys = lpj.leg_keys(tuple(ax), math.degrees(ang))
        end = V(1.36 * k, .625, -1.50)                       # the strut's lower end, at the wheel's inner face
        D = lambda t: piv.lerp(end, t)
        move = strut_move(piv, end, DROOP)                  # unloaded: wheel and piston hang this much further out
        wheel0, axle = axle, axle - move
        tyre = lpj.wheel(f'MainWheel{n}', axle, .465, .34, sides=14, mat=TYRE)
        hub = lpj.wheel(f'MainHub{n}', axle, .23, .355, sides=10, mat=GEAR_GREY)
        leg = rods(f'MainStrut{n}', [
            ('t', [(piv + V(0, 0, .07), .07), (piv, .105), (D(.55), .09)], 8),
            ('t', [(D(.52), .11), (D(.62), .11)], 8),
            ('t', [(piv + V(0, .2, 0), .045), (piv - V(0, .2, 0), .045)], 6)], GEAR_GREY)
        piston = rods(f'MainPiston{n}', [('t', [(D(.55), .06), (D(.90) - move, .06)], 8)], CHROME)
        foot = rods(f'MainFoot{n}', [('t', [(D(.86) - move, .082), (end - move, .082)], 8), ('t', [(end - move, .055), (axle, .055)], 6)], GEAR_GREY)
        along_leg = (end - piv).normalized()
        out = V(k * .5, -.87, 0)                              # scissors ahead of the leg
        out = (out - along_leg * out.dot(along_leg)).normalized()
        top, low = D(.50) + out * .09, D(.90) - move + out * .09
        knee = (top + low) / 2 + out * .12
        pins = top, knee, low
        across = along_leg.cross(out)
        links = [rods(f'MainLinkUp{n}', [('l', top, knee, across, .16, .09, .03)], GEAR_GREY),
                 rods(f'MainLinkLow{n}', [('l', knee, low, across, .09, .16, .03)], GEAR_GREY)]
        for o in (leg, piston, foot, *links):
            lpj.gear_part(o, piv, keys)
        # the wheel also turns on its leg, to lie flat under the intake
        flat = V(k, 0, 0).rotation_difference(V(0, 0, 1))
        sc, poses = bpy.context.scene, []
        for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
            sc.frame_set(f)
            q = leg.rotation_quaternion.normalized()
            w = min(1.0, q.angle / ang)
            poses.append((f, piv + q @ (wheel0 - piv - move * (1 - w)) - along * ext * w, Quaternion().slerp(flat, w ** 3)))
        for o in (tyre, hub):
            lpj.gear_part(o, axle, [(f, q) for f, _, q in poses])
            for f, at, _ in poses:
                o.location = at
                o.keyframe_insert('location', frame=f)
        oleo('left' if k > 0 else 'right', .26 + DROOP, D(.55), D(.90), (tyre, hub, piston, foot), *links, pins)
        for o in (piston, foot, *links):
            retract(o, lambda w: DROOP * w)
        # the strip over the leg's slot rides on the leg: shut when folded
        slot.data.transform(Matrix.Translation(piv) @ turn.inverted().to_matrix().to_4x4() @ Matrix.Translation(-piv))
        slot.name = f'LegDoor_{n}'
        lpj.gear_part(slot, piv, keys)
        cylinder('Main' + n, leg, (.52 * k, .34, -.52), D(.38), .042, .022)
        for door, name in zip(doors, MAIN_DOORS):
            door.name = f'{name}_{n}'
            if name != 'MainDoorRear':
                move_door(door, name, k)
                continue
            # a lug near its rear end, and a stay from the leg that meets it when the gear is down
            tree = BVHTree.FromObject(door, bpy.context.evaluated_depsgraph_get())
            base = tree.ray_cast(V(.75 * k, -.07, -5), V(0, 0, 1))[0] + V(0, 0, .018)
            top = base + V(0, 0, .07)
            join(door, [rods(f'Lug{n}', [('t', [(base, .03), (top, .024)], 6)], GREY)])
            door.name = f'{name}_{n}'
            move_door(door, name, k)
            met = door.location + Quaternion((0, k, 0), math.radians(DOOR_SETTLE[name])) @ (top - door.location)
            stay = rods(f'MainDoorStay{n}', [('t', [(met, .022), (D(.53), .022)], 6)], GEAR_GREY)
            lpj.gear_part(stay, piv, keys)


def under_door(door, x):
    return min(v.co.z for v in door.data.vertices if abs((door.matrix_world @ v.co).x - x) < .02)


def hook():
    from lpa.tailhook import build_tailhook
    P = lambda y, z: [0.0, z, -y]
    hinge, stowed, down = (5.1, -.69), (6.8, -.41), (6.25, -1.70)
    e = build_tailhook({'tailhook': {'hinge': P(*hinge), 'stowed_tip': P(*stowed), 'tip': P(*down), 'radius': .05}}, ID)
    bpy.context.scene['lpa_tailhook'] = json.dumps(e)                  # the sim's swing, from the shared builder
    bpy.data.objects.remove(bpy.data.objects['Tailhook'])            # but the Su-25UTG's own hook for its shape

    # Drawn about the hinge: s runs out along the arm, d is the side that hangs below, stowed or lowered.
    Q = lambda x, d, s: Vector((x, -s, d))
    L = math.dist(down, hinge)
    path = [(.0, .0), (.15 * L, .022), (.58 * L, .085), (L - .05, .005)]          # (s, d): the shank's kink
    at = lambda s: next(da + (db - da) * (s - sa) / (sb - sa) for (sa, da), (sb, db) in zip(path, path[1:]) if s <= sb + 1e-6)
    rad = lambda s: .062 - .022 * s / L
    def beam(name, a, b, mat):
        """A length of the arm, I-shaped in section (an H laid on its side): a flange above and below a thin web."""
        bm = bmesh.new()
        rings = []
        for s_, d, r in (a, b):
            h, w, f, t = 1.3 * r, 1.15 * r, .45 * r, .24 * r            # half height, half width, flange, half web
            section = [(-w, -h), (w, -h), (w, -h + f), (t, -h + f), (t, h - f), (w, h - f), (w, h), (-w, h),
                       (-w, h - f), (-t, h - f), (-t, -h + f), (-w, -h + f)]
            rings.append([bm.verts.new(Q(x, d + dz, s_)) for x, dz in section])
        for ring in rings:
            bm.faces.new(ring)
        for k in range(12):
            m = (k + 1) % 12
            bm.faces.new((rings[0][k], rings[0][m], rings[1][m], rings[1][k]))
        return lpj.mesh_object(name, bm, [mat], 'Hook')

    def box(name, x, a, b, mat):
        """A square-cut piece of the hook: half width x, from (s, d top, d bottom) a to the same b."""
        bm = bmesh.new()
        rings = [[bm.verts.new(Q(u, d, s_)) for u, d in ((-x, top), (x, top), (x, foot), (-x, foot))] for s_, top, foot in (a, b)]
        for ring in rings:
            bm.faces.new(ring)
        for k in range(4):
            bm.faces.new((rings[0][k], rings[0][(k + 1) % 4], rings[1][(k + 1) % 4], rings[1][k]))
        return lpj.mesh_object(name, bm, [mat], 'Hook')

    cuts = [c for c in (.17, .40, .55, .72, .86, 1.03, 1.17, 1.34) if c < L - .2] + [L - .075]    # ending on the bolt
    out = [box(f'HookRoot{next(PART)}', .075, (-.05, -.07, .07), (cuts[0], at(cuts[0]) - 1.3 * rad(cuts[0]), at(cuts[0]) + 1.3 * rad(cuts[0])), HOOK_DARK)]
    for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
        stops = [a] + [q for q, _ in path if a < q < b] + [b]                     # a band may run round the kink
        for u, v in zip(stops, stops[1:]):
            end = v + (.014 if v < cuts[-1] else 0)                              # overlapped, so a bend shows no notch
            dv = at(v) + (end - v) * (at(v) - at(u)) / (v - u)
            out.append(beam(f'HookBand{next(PART)}', (u, at(u), rad(u)), (end, dv, rad(v)), HOOK_WHITE if i % 2 else HOOK_DARK))
    out.append(box(f'HookPin{next(PART)}', .105, (-.028, -.028, .028), (.028, -.028, .028), HOOK_METAL))
    # the shoe, as on the real hook point: two lugs on a bolt through the arm's end, and below them a wide forging,
    # rounded behind, with a throat for the wire and a lip flaring out under it
    base = at(L - .1)
    def solid(name, rings, mat):
        bm = bmesh.new()
        loops = [[bm.verts.new(Q(*v)) for v in ring] for ring in rings]
        n = len(loops[0])
        bm.faces.new(loops[0])
        bm.faces.new(loops[-1])
        for lo, hi in zip(loops, loops[1:]):
            for k in range(n):
                bm.faces.new((lo[k], lo[(k + 1) % n], hi[(k + 1) % n], hi[k]))
        return lpj.mesh_object(name, bm, [mat], 'Hook')
    lug = [(-.145, -.043), (-.105, -.074), (-.025, -.074), (.04, -.042), (.066, .022), (-.035, .03), (-.145, .045)]   # (s - L, d), its foot sunk in the shoe
    for k in (-1, 1):
        out.append(solid(f'HookLug{next(PART)}', [[(x * k, base + d, L + t) for t, d in lug] for x in (.048, .1)], HOOK_METAL))
    def prism(name, x0, x1, r, mat):
        ring = [(r * math.cos(i * math.pi / 3), r * math.sin(i * math.pi / 3)) for i in range(6)]
        return solid(name, [[(x, base + dd, L - .1 + ds) for ds, dd in ring] for x in (x0, x1)], mat)
    out.append(prism(f'HookBolt{next(PART)}', -.13, .13, .022, HOOK_BOLT))
    for x0, x1 in ((-.132, -.102), (.102, .132)):
        out.append(prism(f'HookNut{next(PART)}', x0, x1, .041, HOOK_BOLT))
    for x0, x1 in ((-.148, -.13), (.13, .148)):                                  # the pin's ends past the nuts
        out.append(prism(f'HookPinEnd{next(PART)}', x0, x1, .019, HOOK_DARK))
    # levels from the top down: (d, half width, front s - L); the rear end is flat, rounded into the sides, with no
    # groove behind: throat and lip are in front
    levels = [(.0, .11, -.04), (.024, .114, -.028), (.066, .078, -.008), (.102, .128, -.068), (.134, .123, -.076), (.17, .09, -.046)]
    back = .09
    rings = []
    for d, w, front in levels:
        r = min(.6 * w, .06)                                                   # the corners' radius
        corner = [(w - r + r * math.cos(math.radians(a)), back - r + r * math.sin(math.radians(a))) for a in (0, 30, 60, 90)]
        rim = [(-w, front), (0.0, front + .01), (w, front)] + corner + [(-x, t) for x, t in reversed(corner)]
        rings.append([(x, base + d, L + t) for x, t in rim])
    out.append(solid(f'HookShoe{next(PART)}', rings, HOOK_SHOE))
    for c, half in ((.19, .022), (.58 * L, .018), (L - .23, .016)):              # straps round the arm
        a, b = c - half, c + half
        out.append(box(f'HookStrap{next(PART)}', 1.15 * rad(c) + .007, *[(q, at(q) - 1.3 * rad(q) - .007, at(q) + 1.3 * rad(q) + .007) for q in (a, b)], HOOK_METAL))
    top = lambda q: at(q) - 1.3 * rad(q)                                          # the damper's ear on top, near the hinge
    out.append(box(f'HookEar{next(PART)}', .016, (.27, top(.27) - .002, top(.27) + .012), (.31, top(.31) - .05, top(.31) + .012), HOOK_METAL))
    out.append(box(f'HookEar{next(PART)}', .016, (.31, top(.31) - .05, top(.31) + .012), (.36, top(.36) - .002, top(.36) + .012), HOOK_METAL))
    join(out[0], out[1:])
    out[0].name = 'Tailhook'


def build():
    body()
    glove()
    fillet()
    nacelles()
    wing()
    tail()
    pitots()
    canopy()
    cockpit()
    nose_doors, main_doors, slot = bays()
    lpj.mirror_object(bpy.data.objects['Nacelle_L'])
    for o in [o for o in bpy.data.objects if o.name.startswith('Nozzle') and o.name.endswith('_L')]:
        lpj.mirror_object(o)
    lpj.mirror_object(bpy.data.objects['Glove_L'])
    lpj.mirror_object(bpy.data.objects['Fillet_L'])
    nose_gear(nose_doors)
    main_gear(main_doors, slot)
    hook()
    for o in bpy.data.objects:                              # flat shading throughout: every polygon shows
        if o.type == 'MESH':
            o.data.polygons.foreach_set('use_smooth', [False] * len(o.data.polygons))
            o.data.update()
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return lpj.stats()


def export(out=os.path.join(REPO, 'data', ID + '_export')):
    ey, ez = EYES[0]
    lpj.finish(ID, 'Su-25UTG v2', cockpit=(0, ey - .01, ez), pilot_seats=[(0, y, z) for y, z in EYES],
               pilot_recline=math.degrees(RECLINE),
               description='Su-25UTG, low-poly, true scale: two-seat carrier trainer with folding wings, slats, flaps, split air brakes, '
                           'two opening canopies, animated gear and tail hook.', rest_height=-GROUND + DROOP, gear_sag=SAG)
    tip = (7.18, 1.2, -.10)
    bpy.context.scene['lpa_wingtips'] = [lpj.to_body(tip), lpj.to_body(flip(tip))]
    return lpj.export(out)


if __name__ == '__main__':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    importlib.reload(lpj)
    lpj.set_length(14.75, ID, y_nose=Y_NOSE)
    stats = build()
    print('STATS', {k: v for k, v in stats.items() if k in ('Body', 'Surfaces', 'Gear', 'Shadow')})
    os.makedirs(os.path.join(REPO, 'data'), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(REPO, 'data', ID + '.blend'))
    if '--no-export' not in sys.argv:
        print('EXPORT', export())
