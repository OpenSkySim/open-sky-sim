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
COCKPIT, PANEL, SEAT = '#141414', '#0b0b0b', '#1b1b1a'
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
    -7.25: [(0, -.07), (.025, -.07), (.04, -.075), (.052, -.082), (.062, -.095), (.062, -.112), (.048, -.128), (0, -.13)],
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
    if _y in NORMAL or -5.4 < _y < -1.3 or -1.4 < _y < 2.6:
        continue
    NORMAL[_y] = [(0, _r['t0']), (.35 * _h, _r['t35']), (.6 * _h, .6 * _r['t75'] + .4 * _r['t35']), (.75 * _h, _r['t75']),
                  (_h, _r['shi']), (_h, _r['slo']), (.8 * _h, _r['b80']), (0, _r['b0'])]
# one more ring right under the windscreen's front edge, so the hull only drops to the cockpit floor inside it
_before = max(y for y in NORMAL if y < -5.44)
_k = (-5.43 - _before) / (-5.35 - _before)
_after = [(.489, .14), (.489, -.49), (.8 * .489, -.648), (0, -.671)]     # points 4..7 of the first cockpit ring
for _y in [y for y in NORMAL if -5.44 <= y < -5.35]:
    del NORMAL[_y]
NORMAL[-5.43] = [(0, .36), (.07, .36), (.2, .362), (.235, .36)] + [
    (a[0] + _k * (b[0] - a[0]), a[1] + _k * (b[1] - a[1])) for a, b in zip(NORMAL[_before][4:], _after)]
# cockpit: y: (floor z, sill x, sill z, half width, side top z, side bottom z, z at .8 hw, belly z)
TUB = {
    -5.35: (.20, .235, .36, .489, .14, -.49, -.648, -.671),
    -4.8: (.20, .345, .40, .50, .22, -.57, -.708, -.727),
    -4.2: (-.01, .45, .43, .506, .31, -.625, -.754, -.775),
    -3.6: (-.005, .47, .49, .507, .39, -.655, -.793, -.813),
    -3.0: (.07, .48, .555, .508, .445, -.665, -.833, -.856),
    -2.4: (.16, .48, .65, .53, .48, -.655, -.83, -.876),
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


def body():
    ys = sorted(set(NORMAL) | set(TUB))

    def mat(i, j):
        tub = ys[i] in TUB or ys[i + 1] in TUB
        if ys[i] == -5.43 and min(j, 13 - j) == 2:          # under the windscreen frame, in its very plane
            return GREY
        return COCKPIT if tub and j >= 0 and min(j, 13 - j) <= 2 else GREY
    loft('Fuselage', [ring14(y) for y in ys], mat)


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
    # the two braces the stowed hook rests against
    for y, top, foot in ((6.0, -.33, -.50), (6.55, -.22, -.41)):
        loft(f'HookBrace{next(PART)}', [[V(.018, y + d, top), V(.018, y + d * .35, foot), V(-.018, y + d * .35, foot), V(-.018, y + d, top)]
                                        for d in (-.14, .10)], GREY)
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
    for k in (1, -1):
        lpj.tube(f'Pitot{"L" if k > 0 else "R"}', (.20 * k, -8.14, -.19), (.15 * k, -6.9, -.24), .012, .022, 5, METAL, 'Body')


# ---------------------------------------------------------------- canopy
# The glass panes as measured on the reference (centre panes as their left half, side panes on the left), and the four
# sections of canopy skin that hold them. Everything between the panes is frame: flush with the glass, FRAME_DEPTH deep.
FRAME_DEPTH = .028

PANE_FRONT = [(0, -5.385, .379), (.188, -5.385, .379), (.15, -4.49, .894), (.067, -4.434, .923), (0, -4.434, .925)]
PANE_FRONT_SIDE = [(.247, -4.386, .829), (.219, -4.461, .835), (.233, -4.979, .564), (.284, -4.971, .465), (.307, -4.937, .393),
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
WS_EDGE = [(0, -5.43, .36), (.2, -5.43, .362), (.235, -5.43, .36), (.235, -5.35, .36), (.345, -4.8, .40), (.45, -4.2, .43)] + ARCH_1[::-1]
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


EYES = [(-3.45, .98, .04), (-2.15, 1.07, .18)]          # y, z of the pilot's eye, floor under the seat


def cockpit():
    for n, (ey, ez, fl) in enumerate(EYES):
        parts = [box(-.22, .22, ey - .12, ey + .24, fl - .05, fl + .17, SEAT),
                 loft(f'Back{n}', [[V(x, ey + .20 + dy, z) for x, dy in ((-.2, 0), (.2, 0), (.2, .12), (-.2, .12))]
                                   for z, dy in ((fl + .1, 0), (ez - .16, 0))], SEAT),
                 box(-.13, .13, ey + .17, ey + .31, ez - .18, ez + .08, SEAT)]
        py = ey - .74
        parts += [box(-.33, .33, py - .05, py + .02, fl - .03, ez - .36, PANEL),
                  box(-.27, .27, py - .10, py + .06, ez - .36, ez - .31, COCKPIT),
                  box(-.07, .07, py - .02, py + .03, ez - .31, ez - .20, PANEL)]      # sight
        for k in (1, -1):
            parts.append(box(*sorted((.25 * k, .38 * k)), ey - .55, ey + .24, fl - .03, fl + .24, PANEL))
        parts.append(lpj.tube(f'Stick{n}', (0, ey - .36, fl - .02), (0, ey - .30, fl + .32), .022, .03, 6, PANEL, 'Body'))
        join(parts[0], parts[1:])
        parts[0].name = f'Seat{n}'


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
    e = build_tailhook({'tailhook': {'hinge': P(5.1, -.69), 'stowed_tip': P(6.8, -.41), 'tip': P(6.25, -1.70),
                                     'radius': .05, 'fork': .35, 'fork_width': .22}}, ID)
    bpy.context.scene['lpa_tailhook'] = json.dumps(e)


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
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return lpj.stats()


def export(out=os.path.join(REPO, 'data', ID + '_export')):
    ey, ez, _ = EYES[0]
    lpj.finish(ID, 'Su-25UTG v2', cockpit=(0, ey - .01, ez), pilot_seats=[(0, y + .14, z) for y, z, _ in EYES],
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
