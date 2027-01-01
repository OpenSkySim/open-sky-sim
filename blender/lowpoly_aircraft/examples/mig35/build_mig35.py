"""MiG-35 (two-seat), low-poly from the start: dimensions from measure.json (measure.py), no mesh copied, no reducer.

    blender -b --factory-startup -P build_mig35.py -- <out dir>      builds, saves <out dir>/mig35.blend and exports the pack

Frame: Blender -Y forward, +X left wing, +Z up; s = metres aft of the pitot tip (17.56 m to the stabilator tips).
The fuselage is one half, mirrored, with lines from nose to tail. The gear bays are part of its rings and the doors are
made of the same points, so a shut door meets the hull without a crack.
"""
import itertools
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
for p in (os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'), os.path.join(REPO, 'blender', 'lowpoly_aircraft')):
    if p not in sys.path:
        sys.path.insert(0, p)
import lpj  # noqa: E402

ID = 'mig35'
M = json.load(open(os.path.join(HERE, 'measure.json')))
lpj.set_length(M['length'], ID)
Y = lpj.Y
GREY, DARK, GLASS = 'VEHICLE_PLANE_GREY', 'VEHICLE_PLANE_ENGINE', 'GLASS'
BLACK, SEAT, BAY, RIB = '#141516', '#1d1f20', '#3a3f41', '#565b5e'
RADOME, GLARE, JOINT0 = '#464a4f', '#25272a', 2.6                # radome, dull black panel ahead of the windscreen, and where they meet: from the photos
METAL, PETAL, PETAL2 = '#8a8784', '#5c5955', '#4d4a47'
GEAR_GREY, TYRE, CHROME = '#9a9c9d', '#1e1e1d', '#c3c8cc'
SMOOTH = 32
PART = itertools.count()
lerp = lambda a, b, t: a + (b - a) * t
table = lambda *pts: (lambda v: float(np.interp(v, *zip(*pts))))
P3 = lambda x, s, z: Vector((x, Y(s), z))


# ---------------------------------------------------------------- helpers
def skin(name, rings, mats=GREY, coll='Body', caps=(True, True), closed=True, smooth=SMOOTH):
    """Loft of rings of equal length; mats(i, j): material of the face between rings i, i+1 and points j, j+1 (None: open)."""
    mat = mats if callable(mats) else lambda i, j: mats
    bm, names = bmesh.new(), []

    def face(vs, m):
        vs = [v for t, v in enumerate(vs) if all((v.co - w.co).length > 2e-5 for w in vs[:t])]
        if m is not None and len(vs) > 2:
            if m not in names:
                names.append(m)
            bm.faces.new(vs).material_index = names.index(m)
    V = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(V[0])
    for i, (a, b) in enumerate(zip(V, V[1:])):
        for j in range(n if closed else n - 1):
            face([a[j], b[j], b[(j + 1) % n], a[(j + 1) % n]], mat(i, j))
    for on, r, i in ((caps[0], V[0], 0), (caps[1], V[-1], len(V) - 2)):
        if on == 'strip':                                        # a thin, bent outline: outer half against inner half
            for j in range(n // 2 - 1):
                face([r[j], r[j + 1], r[n - 2 - j], r[n - 1 - j]], mat(i, 0))
        elif on:
            face(r, mat(i, 0) or GREY)
    for v in [v for v in bm.verts if not v.link_faces]:
        bm.verts.remove(v)
    return lpj.mesh_object(name, bm, names, coll, smooth_deg=smooth)


def join(target, others):
    bpy.ops.object.select_all(action='DESELECT')
    for o in (*others, target):
        o.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
    return target


def box(name, secs, mat, coll='Body'):
    """secs: (s, x0, x1, z0, z1)"""
    return skin(name, [[P3(x0, s, z0), P3(x1, s, z0), P3(x1, s, z1), P3(x0, s, z1)] for s, x0, x1, z0, z1 in secs], mat, coll, smooth=None)


def rods(name, parts, mat, coll='Gear'):
    """One piece from round sections ('t', [(point, radius), ...], sides) and flat links ('l', a, b, across, wa, wb, thick)."""
    out = []
    for p in parts:
        if p[0] == 't':
            pts = [Vector(q) for q, _ in p[1]]
            d = (pts[-1] - pts[0]).normalized()
            e1 = d.orthogonal().normalized()
            e2 = d.cross(e1)
            rings = [[q + (e1 * math.cos(a) + e2 * math.sin(a)) * r for a in [math.tau * i / p[2] for i in range(p[2])]] for q, (_, r) in zip(pts, p[1])]
        else:
            _, a, b, across, wa, wb, t = p
            a, b, u = Vector(a), Vector(b), Vector(across).normalized()
            v = (b - a).cross(u).normalized() * t / 2
            rings = [[q - u * w / 2 - v, q + u * w / 2 - v, q + u * w / 2 + v, q - u * w / 2 + v] for q, w in ((a, wa), (b, wb))]
        out.append(skin(f'{name}~{next(PART)}', rings, mat, coll))
    if len(out) > 1:
        join(out[0], out[1:])
    out[0].name = name
    return out[0]


def flip(p):
    return Vector((-p[0], p[1], p[2]))


def pair(ob, a, b, base, **kw):
    """ob (left) and its mirror as surfaces base + Left / Right, hinged on a -> b."""
    right = lpj.mirror_object(ob, base + '~R')
    lpj.make_surface(ob, tuple(a), tuple(b), base + 'Left', side='L', **kw)
    lpj.make_surface(right, tuple(flip(a)), tuple(flip(b)), base + 'Right', side='R', **kw)


# ---------------------------------------------------------------- fuselage
# lower edge of the glass ahead, then of the hood's metal skirt: (s, half width, z)
# with its corners on the hull's own stations, so both edges run together
SILL = [(3.80, 0, .757), (3.90, .18, .766), (4.0, .255, .764), (4.4, .395, .778), (4.75, .429, .836), (5.4, .454, .886), (6.1, .459, .935), (6.8, .447, .982),
        (7.985, .416, .985)]
END, PIVOT = 7.985, (8.06, .92)                                  # end of the cockpit opening; the hood's axis, inside the hull behind it
# The hood's solid rear part ends on the spine in an S: from the top down, then back into a tongue along the hull's edge. (x, s, z), hull edge to top;
# the hull has corners at 0, 1, 3 and 6, the others lie on straight lines between them.
REAR = [(.416, END, .985), (.300, END, 1.105), (.250, 7.865, 1.2075), (.200, 7.745, 1.310), (.133, 7.757, 1.342), (.067, 7.768, 1.374), (0, 7.780, 1.406)]
sill = lambda s: tuple(float(np.interp(s, [q[0] for q in SILL], [q[i] for q in SILL])) for i in (1, 2))
FLOOR = table((4.4, .30), (5.9, .30), (6.0, .42), (END, .42))
NOSE_BAY, SLOT = (7.0, 9.10), 5.87                             # two doors behind the leg, a slot ahead of it for the brace
WELL = (9.10, 12.60)                                             # main gear bay
JOINT, JOINT2 = 10.64, 11.65                                                    # wheel door in front, strut door behind
BRAKE = (13.55, 14.94)                                           # airbrake on the spine
FAIR = {  # skin under the wing root, wing side to engine side; the doors are cut from these lines
    8.78: ((1.66, .066), (1.42, .004), (1.20, -.030), (1.15, -.040), (1.10, -.050)), 9.10: ((1.68, .060), (1.42, .002), (1.19, -.042), (1.165, -.13), (1.14, -.22)),
    9.40: ((1.68, .055), (1.42, .0), (1.18, -.053), (1.17, -.22), (1.16, -.39)), 10.2: ((1.67, .046), (1.45, -.045), (1.217, -.212), (1.207, -.305), (1.197, -.40)),
    10.64: ((1.66, .045), (1.48, -.06), (1.305, -.204), (1.26, -.225), (1.217, -.246)), 11.2: ((1.66, .054), (1.55, -.05), (1.41, -.11), (1.34, -.19), (1.245, -.253)),
    11.8: ((1.66, .05), (1.514, -.088), (1.43, -.13), (1.363, -.147), (1.285, -.24)), 12.6: ((1.66, .03), (1.45, -.11), (1.40, -.137), (1.345, -.158), (1.333, -.222)),
    13.4: ((1.55, -.02), (1.48, -.03), (1.43, -.035), (1.39, -.04), (1.355, -.06)), 14.2: ((1.39, -.05), (1.385, -.05), (1.38, -.05), (1.375, -.06), (1.36, -.08)),
    14.64: ((1.375, -.056), (1.37, -.056), (1.36, -.056), (1.35, -.06), (1.34, -.08))}
WELL_IN = table((9.1, .40), (10.3, .40), (10.64, .75), (11.0, 1.05), (11.65, 1.15), (12.6, 1.20))     # how far in the bay reaches: over the intake where the wheel lies
BELLY = table((7.0, -.297), (7.46, -.302), (7.8, -.310), (8.78, -.337), (9.4, -.343), (10.2, -.426), (11.0, -.452), (11.8, -.432), (12.6, -.303), (13.4, -.2085),
              (14.2, -.144), (14.64, -.115))
SIDE = table((7.0, -.216), (8.2, -.206), (8.78, -.241), (9.4, -.335), (10.2, -.426), (11.0, -.452), (11.8, -.432), (12.6, -.306), (13.4, -.209), (14.2, -.144), (14.64, -.128))
BACK = {  # the spine behind the canopy: height at each x
    7.8: ((0, 1.406), (0.06, 1.395), (0.12, 1.372), (0.18, 1.33), (0.24, 1.262), (0.3, 1.115), (0.36, 1.066), (0.42, 0.993)),
    8.2: ((0, 1.317), (0.06, 1.305), (0.12, 1.271), (0.18, 1.197), (0.24, 1.123), (0.3, 1.083), (0.36, 1.028), (0.42, 0.939)),
    8.78: ((0, 1.183), (0.06, 1.163), (0.12, 1.118), (0.18, 1.098), (0.24, 1.062), (0.3, 1.019), (0.36, 0.957), (0.42, 0.843)),
    9.38: ((0, 1.059), (0.06, 1.055), (0.12, 1.044), (0.18, 1.024), (0.24, 0.991), (0.3, 0.939), (0.36, 0.864), (0.42, 0.754)),
    10.2: ((0, 0.958), (0.06, 0.953), (0.12, 0.94), (0.18, 0.918), (0.24, 0.885), (0.3, 0.832), (0.36, 0.747), (0.42, 0.636)),
    11.0: ((0, 0.888), (0.06, 0.869), (0.12, 0.84), (0.18, 0.817), (0.24, 0.781), (0.3, 0.722), (0.36, 0.634), (0.42, 0.523)),
    11.8: ((0, 0.759), (0.06, 0.752), (0.12, 0.741), (0.18, 0.719), (0.24, 0.681), (0.3, 0.607), (0.36, 0.51), (0.42, 0.422)),
    12.61: ((0, 0.657), (0.06, 0.649), (0.12, 0.632), (0.18, 0.603), (0.24, 0.555), (0.3, 0.468), (0.36, 0.389), (0.42, 0.346))}
TAIL = {  # the skin over spine and engine, from the sections: height at each x
    13.4: ((0, .541), (.07, .53), (.15, .495), (.28, .358), (.36, .31), (.42, .292), (.5, .284), (.6, .309), (.68, .336), (.8, .362), (.892, .363), (.98, .35), (1.1, .307), (1.2, .248), (1.3, .183)),
    14.2: ((0, .467), (.07, .447), (.15, .36), (.28, .234), (.36, .22), (.42, .223), (.5, .243), (.6, .285), (.68, .315), (.8, .339), (.892, .343), (.98, .334), (1.1, .294), (1.2, .242), (1.3, .173)),
    14.64: ((0, .362), (.07, .334), (.15, .221), (.28, .142), (.36, .132), (.42, .147), (.5, .209), (.6, .266), (.68, .298), (.8, .324), (.892, .329), (.98, .322), (1.1, .282), (1.2, .228), (1.3, .131))}
NOZZLE = .892, -.275                                             # axis of the engine
WEB, COWL = 14.72, 15.08                                         # spine and cowl part here; the cowl's edge over the nozzle
STING = {  # tail boom between the nozzles: three points above, the shoulder, two below, the keel
    14.72: ((0, .340), (.07, .310), (.17, .195), (.350, .100), (.305, -.098), (.15, -.110), (0, -.112)), 15.08: ((0, .240), (.06, .212), (.15, .150), (.290, .085), (.245, -.062), (.12, -.080), (0, -.083)),
    15.32: ((0, .180), (.05, .168), (.13, .128), (.243, .062), (.190, -.042), (.09, -.052), (0, -.054)), 15.52: ((0, .132), (.05, .126), (.10, .108), (.175, .055), (.130, -.018), (.06, -.027), (0, -.028)),
    15.59: ((0, .115), (.035, .111), (.075, .097), (.128, .053), (.095, -.004), (.045, -.012), (0, -.013)), 15.645: ((0, .092), (.018, .090), (.036, .082), (.060, .054), (.045, .022), (.02, .016), (0, .016))}

LINES = ((.12, .15, .14, .07), (.24, .29, .25, .15), (.36, .44, .35, .26), (.46, .58, .47, .42), (.58, .86, .80, .66), (1.02, 1.12, 1.10, .94))    # x of the upper lines


def fair(s):
    ks = sorted(FAIR)
    return [(float(np.interp(s, ks, [FAIR[k][i][0] for k in ks])), float(np.interp(s, ks, [FAIR[k][i][1] for k in ks]))) for i in range(5)]


def round_half(row):
    s, zc, r = row
    r = [v if v is not None and (s != 3.6 or i != 4) else .5 for i, v in enumerate(r)]
    at = lambda a: (np.interp(-a, [-90 + 15 * i for i in range(13)], r))
    pt = lambda a: (float(at(a) * math.cos(math.radians(a))), float(zc + at(a) * math.sin(math.radians(a))))
    return [pt(a) for a in np.linspace(90, 0, 9)] + [pt(a) for a in np.linspace(0, -90, 10)]


SHOULDER = {4.45: ((.455, .65), (.485, .42), (.49, .25), (.485, .13)), 4.75: ((.475, .66), (.50, .40), (.508, .20), (.565, .11))}     # from the sections


def measured_top():
    """{s: nine points, centre to edge}, as the skin runs without cockpit and airbrake"""
    out = {}
    for s, z0, *c in M['top']:
        c = [tuple(p) for p in c]
        if s < 7.5:                                             # beside the canopy: sill, then down to the strake
            m = ((c[3][0] + c[4][0]) / 2, (c[3][1] + c[4][1]) / 2 + .01)
            out[s] = [None, None, None, sill(s), *(SHOULDER[s] if s in SHOULDER else (c[1], c[2], c[3], m)), c[4]]
            continue
        if s in (13.75,):
            continue
        if s in BACK:
            c = [*BACK[s][1:], *[q for q in c if q[0] > .43]]
            z0 = BACK[s][0][1]
        if s in TAIL:
            c = [*TAIL[s][1:], c[-1]]
            z0 = TAIL[s][0][1]
        xs, zs = zip((0, z0), *c)
        x = [0, *(table((8.2, o), (12, a), (13.25, b), (14.64, d))(s) for o, a, b, d in LINES), min(1.40, lerp(1.12, xs[-1], table((13.25, .55), (14.64, .27))(s))), xs[-1]]
        z = [float(np.interp(v, xs, zs)) for v in x]
        out[s] = list(zip(x, z))
    ks = [s for s in sorted(out) if 7.7 < s < 13]                # iron the measured kinks out along each line
    for _ in range(3):
        old = {s: list(out[s]) for s in ks}
        for a, s, b in zip(ks, ks[1:], ks[2:]):
            f = (s - a) / (b - a)
            for j in range(1, 8):
                out[s][j] = (old[s][j][0], lerp(old[s][j][1], lerp(old[a][j][1], old[b][j][1], f), .6))
    return out


def measured_bottom(s, edge):
    row = {x: z for r in M['bottom'] if r[0] == s for x, z in r[1:] if z is not None and x < edge[0] - .01}
    if 7.4 < s < 8.5:                                           # the intake hangs below: the skin above it
        row.update({.5: -.14, .8: -.085, 1.1: -.035})
    xs = sorted(row) + [edge[0]]
    zs = [row[x] for x in sorted(row)] + [edge[1]]
    at = lambda x: (x, float(np.interp(x, xs, zs)))
    return [at(.36 + (edge[0] - .36) * f) for f in (.85, .65, .45, .3, .15)] + [at(.36), at(.30), at(.12), at(0)]


RINGS = []                                                       # (s, 9 upper points, 10 lower points), left half, whole skin


def rings():
    top = measured_top()
    for row in M['round'][:-2]:
        h = round_half(row)
        if row[0] <= 3.0:                                       # half the lines are enough on the radome
            for i in (1, 3, 5, 7, 10, 12, 14, 16):
                h[i] = h[i + 1]
        RINGS.append((row[0], h[:9], h[9:]))
    RINGS.append((4.0, [(0, .765), (.09, .765), (.18, .765), (.255, .765), (.365, .65), (.44, .47), (.475, .28), (.478, .14), (.475, .06)],
                  [(.475, .06), (.46, .0), (.44, -.05), (.41, -.10), (.37, -.155), (.32, -.21), (.27, -.257), (.22, -.29), (.10, -.322), (0, -.334)]))
    for s in sorted(top):
        t = list(top[s])
        if 8.78 <= s <= 12.61:                                      # the skin reaches the wing root: no slit beside it
            t[8] = (max(t[8][0], 1.66), t[8][1])
        if s < 7.5:
            x, z = sill(s)
            t[:3] = [(0, z), (x * .4, z), (x * .8, z)]
        if s < 8.5:
            b = [t[8]] + measured_bottom(s, t[8])
            if s > 7:
                b[7:] = [(.30, SIDE(s)), (.12, lerp(BELLY(s), SIDE(s), .3)), (0, BELLY(s))]
        else:
            e = (t[8][0], float(np.interp(s, [8.78, 9.38, 10.2, 11, 11.8, 12.61, 13.4, 14.64], [t[8][1], .057, .049, .054, .057, .034, -.02, -.056])))
            b = [e, *fair(s), (.37, -.20), (.30, SIDE(s)), (.12, lerp(BELLY(s), SIDE(s), .3)), (0, BELLY(s))]
        RINGS.append((s, t, b))
    arc = lambda rr: [(NOZZLE[0] + q * math.cos(a), NOZZLE[1] + q * math.sin(a)) for q, a in zip(rr, (math.radians(v) for v in (139, 114, 89, 64, 40)))]
    for s, q in STING.items():                                   # behind it: sting, and cowl round the nozzle's upper half
        out, in_ = {WEB: (arc((.61, .611, .597, .587, .565)), arc([.49] * 5)), COWL: (arc([.530] * 5), arc([.47] * 5))}.get(s, ([q[3]] * 5, [q[3]] * 5))
        t, b = [*q[:4], *out], [out[4], *in_[3::-1], out[0], *q[3:]]
        RINGS.append((s, t, b))


def ring(s):
    """The whole skin at any station, between the measured ones."""
    k = next(i for i, r in enumerate(RINGS) if r[0] >= s - 1e-6)
    b = RINGS[k]
    if abs(b[0] - s) < 1e-6:
        return list(b[1]), list(b[2])
    a = RINGS[k - 1]
    f = (s - a[0]) / (b[0] - a[0])
    mix = lambda p, q: [(lerp(u[0], v[0], f), lerp(u[1], v[1], f)) for u, v in zip(p, q)]
    t, u = mix(a[1], b[1]), mix(a[2], b[2])
    if 8.78 < s < 14.64:
        u[1:6] = fair(s)
    return t, u


def under_belly(s, x):
    """Height of the skin that closes the belly over the engine, between its two edges."""
    b = ring(s)[1]
    return float(np.interp(x, (b[6][0], b[5][0]), (b[6][1], b[5][1])))


def well(s):
    """The main bay's outer and inner upper corner and the inner edge of its floor."""
    t, b = ring(s)
    xs, zs = zip(*t)
    x0, x1 = b[1][0] - .03, WELL_IN(s)
    z0, z1 = float(np.interp(x0, xs, zs)) - .04, min(float(np.interp(x1, xs, zs)) - .05, .50)
    over = max(lerp(z0, z1, f) - float(np.interp(lerp(x0, x1, f), xs, zs)) + .03 for f in np.linspace(0, 1, 12))
    d = max(over, 0)
    return [(x0, z0 - d), (x1, z1 - d), (x1, under_belly(s, x1) + .015)]


def nose_fittings():
    """The refuelling probe lying in the left side, the sensor bump beside the sight, blades below, vanes and air data probes on the sides."""
    a, d = P3(.415, 3.19, .425), (P3(.425, 3.80, .475) - P3(.415, 3.19, .425)) / .61
    at = lambda s: a + d * (s - 3.19)
    rods('RefuelProbe', [('t', [(at(s), r) for s, r in ((3.19, .016), (3.25, .040), (3.40, .045))], 8)], '#33363a', 'Body')
    rods('RefuelProbeArm', [('t', [(at(s), r) for s, r in ((3.40, .045), (3.41, .054), (3.60, .056), (3.61, .066), (3.80, .070), (4.05, .014))], 8)], GREY, 'Body')
    arc = [math.pi * i / 4 for i in range(5)]
    skin('SensorBump', [[P3(.182 + w * math.cos(v), s, z + h * math.sin(v)) for v in arc] for s, w, z, h in ((3.08, .008, .525, .01), (3.14, .062, .52, .075), (3.25, .078, .535, .09), (3.48, .012, .60, .02))],
         GLARE, caps=(False, False), closed=False)
    blade = lambda pts, t: skin(f'NoseBit~{next(PART)}', [[Vector(p) + t * k for p in pts] for k in (-1, 1)], GREY, smooth=None)
    bits = [blade([P3(0, s, -.30), P3(0, s + .13, -.30), P3(0, s + .19, z), P3(0, s + .15, z)], Vector((.006, 0, 0))) for s, z in ((3.05, -.488), (3.82, -.439))]
    for k in (1, -1):
        bits.append(blade([P3(.44 * k, 2.87, .03), P3(.557 * k, 3.02, .035), P3(.557 * k, 3.07, .035), P3(.44 * k, 3.07, .03)], Vector((0, 0, .006))))
    for x0, x, s0, s, z in ((-.43, -.627, 4.05, 3.87, .472), (-.46, -.571, 4.05, 3.96, .224)):
        bits.append(rods(f'NoseBit~{next(PART)}', [('t', [(P3(x0, s0 + .04, z), .012), (P3(x, s0, z + .004), .010)], 4), ('t', [(P3(x, s0 + .03, z + .004), .015), (P3(x, s, z), .006)], 5)], GREY, 'Body'))
    ob = join(bits[0], bits[1:])
    ob.name = 'NoseBits'


def fuselage():
    rings()
    E = .002
    cut = [s for s, *_ in RINGS] + [SLOT, NOSE_BAY[0], NOSE_BAY[1], WELL[0], 9.4, JOINT, JOINT2, WELL[1], BRAKE[1]]
    walls = {4.4: 'tub', END: 'tub', WELL[0]: 'well', WELL[1]: 'well', BRAKE[0]: 'brake', BRAKE[1]: 'brake', SLOT: 'slot', NOSE_BAY[0]: 'slot', NOSE_BAY[1]: 'nose'}
    ss = sorted({round(s, 3) for s in cut + list(walls)} - {4.45, 9.38, 12.61})
    seq = [q for s in ss for q in ((s - E / 2, s, 0), (s + E / 2, s, 1)) if s in walls or q[2] == 0]
    out, info, prof = [[P3(0, 1.05, -.174)] * 36, [P3(.028 * math.sin(a), 1.09, -.169 + .028 * math.cos(a)) for a in [math.tau * i / 36 for i in range(36)]]], [1.05, 1.09], []
    for at, s, after in seq:
        inside = lambda a, b: (a < s < b) or (s == a and after) or (s == b and not after)
        t, b = ring(s)
        if s == END and after:                                   # the spine takes over the hood's section
            t[:4] = [REAR[k][::2] for k in (6, 3, 1, 0)]
        if 4.0 <= s < END or s == END and not after:           # the hood's edge, not a mean of the rings around
            t[3] = sill(s)
        if inside(4.4, END):
            x, z = sill(s)
            t[:3] = [(0, FLOOR(s)), (.2, FLOOR(s)), (x - .03, FLOOR(s))]
        if inside(*WELL):
            b[2:5] = well(s)
        if inside(*BRAKE):                                       # a shallow well under the panel
            x, z = t[3]
            t[:3] = [(0, z - .05), (x * .5, z - .05), (x - .006, z - .05)]
        prof.append((s, at, t + b))
        info.append(at if s in walls else s)
    for s, at, q in prof:                                        # a wall only where the skin steps
        twin = next((r for t_, a_, r in prof if t_ == s and a_ != at), q)
        lean = lambda j, z: REAR[(6, 3, 1, 0)[j]][1] - s if s == END and j < 4 and z > .9 else 0     # the wall behind the hood follows its edge
        h = [P3(x, (s if math.hypot(x - u, z - v) < 1e-6 else at) + lean(j, z), z) for j, ((x, z), (u, v)) in enumerate(zip(q, twin))]
        out.append(h + [flip(p) for p in reversed(h[1:-1])])
    n = len(out[1])                                              # points 0..8 above, 9..18 below, then the mirror image
    out.append([P3(0, 15.66, .06)] * n)
    info.append(15.66)

    def mat(i, j):
        a, b = info[i], info[i + 1]
        j = min(j, n - 1 - j)                                    # both halves alike
        m = .5 * (a + b)
        if m < JOINT0:
            return RADOME
        if m < 4.0 and j < 4:
            return GLARE
        if m > WEB and j in (3, 14) or m > COWL and 3 < j < 14:
            return None                                          # sting and cowl are apart; the cowl ends
        if 4.0 < m < END + 5e-4 and j < 3:
            return BLACK
        if WELL[0] - .01 < m < WELL[1] + .01 and 10 <= j <= 13:
            return BAY
        if BRAKE[0] - .01 < m < BRAKE[1] + .01 and j < 3:
            return BAY
        if NOSE_BAY[0] < m < NOSE_BAY[1] and j >= 16 or SLOT < m < NOSE_BAY[0] and j == 17:
            return None                                          # the doors go here
        return GREY
    ob = skin('Fuselage', out, mat, caps=(False, False))
    # nose bay: walls and roof inside the opening
    walls_ = []
    for a, b, k, roof in ((SLOT, NOSE_BAY[0], 8, .02), (NOSE_BAY[0], NOSE_BAY[1], 7, .46)):
        rows = [[P3(*q) for q in ((x, s, z), (x, s, roof), (-x, s, roof), (-x, s, z))] for s in stations(a, b) for x, z in [ring(s)[1][k]]]
        o = skin(f'BayWall~{next(PART)}', rows, BAY, closed=False, caps=(False, False), smooth=None)
        ends = [skin(f'BayEnd~{next(PART)}', [[r[0], r[3]], [r[1], r[2]]], BAY, closed=False, caps=(False, False), smooth=None) for r in (rows[0], rows[-1])]
        walls_ += [o, *ends]
    bay = join(walls_[0], walls_[1:])
    bay.name = 'NoseBay'
    face_in(bay, lambda c: Vector((0, c.y, -.15)))
    lpj.tube('Probe', P3(0, 0, -.30), P3(0, 1.13, -.163), .010, .024, 6, '#8d9194', 'Body')
    nose_fittings()


def stations(a, b):
    """The hull's own stations from a to b: whatever follows the skin uses these."""
    inner = [s for s, *_ in RINGS if a + .01 < s < b - .01 and s not in (4.45, 9.38, 12.61)]
    extra = [s for s in (SLOT, *NOSE_BAY, WELL[0], 9.4, JOINT, JOINT2, WELL[1]) if a + .01 < s < b - .01]
    return [a, *sorted({*inner, *extra}), b]


def face_in(ob, eye):
    """Turn the faces of an open shell towards eye(face centre)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.normal_update()
    bmesh.ops.reverse_faces(bm, faces=[f for f in bm.faces if f.normal.dot(eye(f.calc_center_median()) - f.calc_center_median()) < 0])
    bm.to_mesh(ob.data)
    bm.free()


# ---------------------------------------------------------------- canopy and cockpit
def hood_line(s0, lean, ring):
    """Points of a leaning section from the hull's edge up to the top."""
    z = 1.0
    for _ in range(20):
        x, z = sill(s0 + lean * (z - 1))
    return [P3(x, s0 + lean * (z - 1), z)] + [P3(x if i < len(ring) - 1 else 0, s0 + lean * (z - 1), z) for i, (x, z) in enumerate(ring)]


def shell(name, lines, bars, rail=None, coll='Body', deep=.03):
    """Glass over leaning sections. bars: spans between two lines that are frame; the lowest strip is the metal edge along the
    hull (as measured, or `rail` high). All metal is flush with the glass outside and `deep` inwards."""
    rows = []
    for q in lines:
        r = [P3(*c) for c in q] if q is REAR else hood_line(*q)
        if rail:
            r[1] = r[0].lerp(r[2], rail / (r[2] - r[0]).length)
        rows.append(r + [flip(p) for p in reversed(r[:-1])])
    n = len(rows[0])
    metal = lambda i, j: i in bars or j in (0, n - 2)
    ob = skin(name, rows, lambda i, j: GREY if metal(i, j) else GLASS, coll, closed=False, caps=(False, False))
    axis = lambda c: Vector((0, c.y, .8))
    face_in(ob, lambda c: c + (c - axis(c)))
    into = lambda p, d=deep: p + (Vector((0, p.y, max(p.z - .25, .95))) - p).normalized() * d
    last = lambda i: .0005 if lines[i] is REAR else deep         # the rear edge slides over the spine: the lining tapers out
    strip = lambda rings: skin(f'Bar~{next(PART)}', rings, GREY, coll, closed=False, caps=(False, False), smooth=None)
    spans = [(i, next(k for k in range(i + 1, len(rows)) if k not in bars)) for i in bars if i - 1 not in bars]     # neighbours share one lining
    under = [strip([[a, into(a), into(b, last(k)), b] for a, b in zip(rows[i], rows[k])]) for i, k in spans]
    for j0, j1 in () if rail else ((0, 1), (n - 1, n - 2)):                      # the metal edge's underside, inner side and top
        under.append(strip([[r[j0], r[j0] + Vector((-math.copysign(last(i), r[j0].x), 0, .004)), into(r[j1], last(i)), r[j1]] for i, r in enumerate(rows)]))
    return join(ob, under)


HOOD_OPEN = 36                                                   # with PIVOT the closest fit to a side photo that never touches the hull


def hood_mechanism(hood):
    """The hood's axis lies inside the hull, just behind and below its rear edge: every part of that edge lifts as it slides back over the
    spine. The brackets show on the cockpit's rear wall; two rams behind the rear seat push the hood up."""
    h = P3(0, *PIVOT)
    side = Vector((.4, 0, 0))
    lpj.make_surface(hood, tuple(h + side), tuple(h - side), 'canopy', kind='canopy', sign=-1.0, range_deg=HOOD_OPEN)
    lugs = []
    for k in (1, -1):
        at = lambda x: P3(x * k, END - .05, .90)
        lugs.append(rods(f'HoodLug~{next(PART)}', [('l', at(.35), at(.35) + Vector((0, -.05, -.22)), (1, 0, 0), .04, .04, .05), ('t', [(at(.31), .016), (at(.385), .016)], 6)], GEAR_GREY, 'Body'))
    ob = join(lugs[0], lugs[1:])
    ob.name = 'HoodHinge'
    n, reach = 12, []
    for name, k in (('Left', 1), ('Right', -1)):
        foot, eye = P3(.352 * k, 7.41, .53), P3(.352 * k, 7.10, 1.05)
        L = (eye - foot).length
        turn, across, d0 = [], None, (eye - foot).normalized()
        for i in range(n + 1):
            e = h + Matrix.Rotation(math.radians(-HOOD_OPEN * i / n), 3, 'X') @ (eye - h) - foot
            turn.append(math.degrees(math.atan2(e.z, e.y) - math.atan2(d0.z, d0.y)))
            reach.append(e.length)
        turn = [(a + 180) % 360 - 180 for a in turn]
        barrel = rods('HoodBarrel' + name, [('t', [(foot, .024), (foot + d0 * (L - .06), .024)], 8)], GEAR_GREY)
        rod = rods('HoodRod' + name, [('t', [(eye, .013), (eye - d0 * (L - .03), .013)], 6)], CHROME)
        ride = [a + HOOD_OPEN * i / n for i, a in enumerate(turn)]                 # the rod rides on the hood, so it only turns by the difference
        for o, at, role, ang in ((barrel, foot, 'hoodBarrel' + name, turn), (rod, eye, 'hoodRod' + name, ride)):
            a = Vector((.05, 0, 0))
            lpj.make_surface(o, tuple(at + a), tuple(at - a), role, kind='canopy', sign=math.copysign(1.0, ang[-1]), range_deg=abs(ang[-1]))
            o['lpa_curve'] = [v / ang[-1] for v in ang]
        rod['lpa_sweep_parent'] = 'canopy'
    print('HOOD ram length', round(reach[0], 3), round(reach[n], 3), 'barrel + rod', round(2 * reach[0] - .09, 3))


def canopy():
    tip = 3.8
    # windscreen: from a point on the deck to its own frame
    H = M['hood']
    ws = shell('Windscreen', H['windscreen'], (4,), rail=.02)
    nose = hood_line(*H['windscreen'][0])
    nose += [flip(p) for p in reversed(nose[:-1])]
    front = skin('WindscreenTip', [[P3(0, tip, .757)] * len(nose), nose], GLASS, closed=False, caps=(False, False))
    face_in(front, lambda c: c + Vector((0, -.5, 1)))
    join(ws, [front])
    hood = shell('Hood', [*H['hood'], REAR], (0, 5, 9, 10))
    hood_mechanism(hood)
    # cockpit: two seats, panels, coamings, all black
    parts = []
    for s, z in ((5.52, .30), (6.98, .42)):
        parts += [box(f'Seat~{next(PART)}', [(s - .42, -.21, .21, z + .02, z + .24), (s + .06, -.21, .21, z + .02, z + .22)], SEAT),
                  skin(f'Back~{next(PART)}', [[P3(x, q, zz) for x, q in ((-.21, s - .02), (.21, s - .02), (.21, s + .12), (-.21, s + .12))]
                                                   if zz < z + .3 else [P3(x, q + .16, zz) for x, q in ((-.17, s - .02), (.17, s - .02), (.17, s + .10), (-.17, s + .10))]
                                                   for zz in (z + .02, z + .92)], SEAT, smooth=None)]
    panel = lambda s0, s1, zt, zb: skin(f'Panel~{next(PART)}', [[P3(-w, s0, zb), P3(w, s0, zb), P3(w * .9, s1, zt), P3(-w * .9, s1, zt)] for w in (.36,)] +
                                       [[P3(-w, s0 - .3, zb), P3(w, s0 - .3, zb), P3(w * .75, s1 - .3, zt - .02), P3(-w * .75, s1 - .3, zt - .02)] for w in (.34,)], BLACK, smooth=None)
    parts += [panel(4.86, 4.80, .98, .5), panel(6.28, 6.22, 1.14, .6)]
    parts += [box(f'Hud~{next(PART)}', [(4.62, -.075, .075, .96, 1.06), (4.80, -.075, .075, .96, 1.10)], BLACK)]
    parts += [box(f'Deck~{next(PART)}', [(7.34, -.31, .31, .42, .92), (END - .01, -.31, .31, .42, .90)], BLACK)]
    parts += [box(f'Side~{next(PART)}', [(4.9, x0, x1, .3, .66), (7.3, x0, x1, .42, .78)], BLACK) for x0, x1 in ((.25, .37), (-.37, -.25))]
    ob = join(parts[0], parts[1:])
    ob.name = 'Cockpit'
    # infrared sight: a see-through ball with a gold head in it, right of the centreline, and its fairing
    c = P3(-.165, 3.52, .755)
    ball = lambda r, n, m: [[c + Vector((r * math.sin(b) * math.cos(a), -r * math.cos(b), r * math.sin(b) * math.sin(a))) for a in [math.tau * i / n for i in range(n)]]
                            for b in [math.pi * k / m for k in range(m + 1)]]
    skin('IRST_Glass', ball(.088, 10, 6), GLASS, caps=(False, False))
    skin('IRST_Sensor', ball(.05, 6, 3), '#b08d3c', caps=(False, False))
    skin('IRST_Fairing', [[P3(-.165 + r * math.cos(a), s, z + h * math.sin(a)) for a in [math.tau * i / 8 for i in range(8)]]
                          for s, z, r, h in ((3.53, .715, .080, .080), (3.68, .725, .075, .075), (3.92, .72, .03, .03))], GLARE)


# ---------------------------------------------------------------- engines
def nacelle():
    rows = {r[0]: r[1] for r in M['nacelle']}
    fit = {}
    cuts = (8.1, 8.6, WELL[0], 9.4, 10.2, JOINT, 11.0, 11.8, 12.61, 13.4, 14.2)
    for s, a, b in ((WELL[0], 8.6, 9.4), (JOINT, 10.2, 11.0)):      # two more where the wheel door's edge bends
        rows[s] = [tuple(np.array(p) + (np.array(q) - np.array(p)) * (s - a) / (b - a)) if p and q else p or q for p, q in zip(rows[a], rows[b])]
    ROUND = [110, 172, 198, 220, 241, 261, 280, 299, 319, 340, 362, 388]     # angles of the 12 points where the engine is round
    polar = lambda a, q: (NOZZLE[0] + q * math.cos(math.radians(a)), NOZZLE[1] + q * math.sin(math.radians(a)))
    inner = table((8, .360), (9.4, .350), (11.8, .335), (13.4, .335), (14.2, .345))
    roof = table((6.8, -.18), (8.6, -.20), (9.4, -.04), (11.0, .05), (12.6, .20), (13.4, .26), (14.2, .27), (14.6, .27))
    for s in cuts:
        r = [tuple(p) if p else None for p in rows[s]]
        r[0] = (inner(s), -.28)
        zt, xo = roof(s), max(r[9][0], r[8][0] - .02)
        r[9] = (xo - (.03 if s > 9 else 0), max(r[9][1], -.30))
        if 9 < s < 13:                                          # flat top just under the belly: the wheel lies over it
            r[9] = (ring(s)[1][5][0] - .004, ring(s)[1][5][1] - .006)      # meets the doors' lower edge
        under = lambda x: (x, under_belly(s, x) - .03) if 9 < s < 13 else (x, min(zt, float(np.interp(x, *zip(*ring(s)[0]))) - .05))
        fit[s] = [under(inner(s) + .03), *r, under(xo - .06)]     # 12 points: inner side down, bottom, outer side up
        if s > 13:                                               # towards the nozzle the points spread evenly round it
            a, q = zip(*[(math.degrees(math.atan2(z - NOZZLE[1], x - NOZZLE[0])) % 360, math.hypot(x - NOZZLE[0], z - NOZZLE[1])) for x, z in r])
            for i in range(1, 11):
                w = lerp(a[i - 1] if i < 10 else a[9] + 360 * (a[9] < 90), ROUND[i], min((s - 12.61) / 1.99, 1))
                fit[s][i] = polar(w, float(np.interp(w, *zip(*sorted(zip([v + 360 * (v < 90) for v in a], q))))))
    lip_s = lambda z: 6.85 + (-.18 - z) / .73 * 1.12           # the raked opening
    base = [(x, z) for x, z in fit[8.1]]
    base[:2] = (.365, -.18), (.360, -.30)
    base[4:] = (.43, -.935), (.62, -.93), (.80, -.915), (.96, -.905), (1.10, -.89), (1.10, -.60), (1.075, -.30), (1.045, -.18)     # sharp corners
    cx, cz = .72, -.55
    inset = lambda pts, t: [(x + math.copysign(min(t, abs(cx - x)), cx - x), z + math.copysign(min(t, abs(cz - z)), cz - z)) for x, z in pts]
    lip = [P3(x, lip_s(z), z) for x, z in base]
    lip_in = [P3(x, lip_s(z) + .015, z) for x, z in inset(base, .035)]
    duct = lambda s, x0, x1, z0, z1, c=.03: [P3(x, s, z) for x, z in ((x0, z1), (x0, z1 - .12), (x0, lerp(z1, z0, .5)), (x0, z0 + c * 1.6), (x0 + c * .4, z0 + c * .5), (x0 + c, z0),
                                                                          (.5 * (x0 + x1), z0), (x1 - c, z0), (x1 - c * .4, z0 + c * .5), (x1, z0 + c * 1.6), (x1, lerp(z1, z0, .5)), (x1, z1))]
    seq = [(duct(9.05, .50, 1.03, -.84, -.37, .06), DARK), (duct(8.6, .46, 1.03, -.85, -.275, .06), DARK), (lip_in, GREY), (lip, GREY)]
    seq += [([P3(x, s, z) for x, z in fit[s]], GREY) for s in cuts]
    seq += [([P3(x, s, z) for x, z in (polar(a, q) for a in ROUND)], GREY) for s, q in ((14.66, .530), (15.05, .508))]
    mats = [m for _, m in seq]
    ob = skin('Nacelle_L', [p for p, _ in seq], lambda i, j: (PETAL if j % 2 else PETAL2) if mats[i] == 'petal' else mats[i] if i else DARK)
    # the nozzle: twelve petals with narrow seals between them, a bright inner ring and a plain dark pipe
    C = lambda s, q: [P3(x, s, z) for i in range(12) for a in (30 * i - 10, 30 * i + 10) for x, z in [polar(a, q)]]
    noz = [(C(15.04, .500), 'petal'), (C(15.06, .512), 'petal'), (C(15.34, .528), 'petal'), (C(15.95, .432), METAL), (C(15.95, .418), METAL), (C(16.05, .408), METAL),
           (C(16.05, .386), DARK), (C(15.50, .372), DARK), (C(15.12, .33), DARK)]
    join(ob, [skin('Nozzle', [p for p, _ in noz], lambda i, j: (PETAL2 if j % 2 else PETAL) if noz[i][1] == 'petal' else noz[i][1])])
    # what lpj.nacelle_check needs to know about the two openings
    ob['lpj_nacelle'] = json.dumps({'intake': {'centre': list(P3(.72, 7.4, -.55)), 'dir': [0, 1, 0], 'w': .60, 'h': .56, 'lip': .035}, 'nozzle': {'centre': list(P3(NOZZLE[0], 16.05, NOZZLE[1])), 'dir': [0, -1, 0], 'w': .77, 'h': .77, 'lip': .022}})
    lpj.mirror_object(ob)


# ---------------------------------------------------------------- wings and tails
G = .008
LE = lambda x: 8.79 + (x - 1.72) * .9039
H_SLAT = table((1.72, 9.15), (3.59, 10.74), (5.57, 12.45))
H_FLAP = lambda x: 12.44 + (x - 1.82) * .2944
H_AIL = lambda x: 12.90 + (x - 3.63) * .3118
WX = (1.72, 2.6, 3.6, 4.5, 5.45, 5.9)
W_LE = table(*zip(WX, (.12, .08, .035, -.005, -.045, -.045)))
W_S = [table(*zip(WX, v)) for v in ((.21, .158, .102, .045, -.005, -.025), (.071, .039, .003, -.03, -.062, -.06))]
W_M = [table(*zip(WX, v)) for v in ((.280, .2105, .138, .0705, -.002, -.025), (.048, .0224, -.009, -.04, -.070, -.06))]
W_H = [table(*zip(WX, v)) for v in ((.205, .162, .103, .048, -.010, -.03), (.052, .0355, .003, -.03, -.060, -.055))]
W_TE = table(*zip(WX, (.088, .086, .042, .005, -.035, -.043)))


def wing():
    def row(x, front, back, sharp=False, blunt=False):          # six points round the fixed box
        mid = .5 * (front + back)
        f = (W_LE(x), W_LE(x)) if sharp else (W_S[0](x), W_S[1](x))
        b = (W_TE(x) + .004, W_TE(x) - .004) if blunt else (W_H[0](x), W_H[1](x))
        return [P3(x, front, f[0]), P3(x, mid, W_M[0](x)), P3(x, back, b[0]), P3(x, back, b[1]), P3(x, mid, W_M[1](x)), P3(x, front, f[1])]
    te = lambda x: 13.52 + (x - 3.63) * .1765
    rows = [row(1.66, H_SLAT(1.72), 12.39), row(2.6, H_SLAT(2.6), H_FLAP(2.6)), row(3.62, H_SLAT(3.62), H_FLAP(3.62)), row(3.624, H_SLAT(3.624), H_AIL(3.63)),
            row(4.5, H_SLAT(4.5), H_AIL(4.5)), row(5.334, H_SLAT(5.334), H_AIL(5.334)), row(5.338, H_SLAT(5.338), te(5.338), blunt=True), row(5.574, H_SLAT(5.57), te(5.574), blunt=True),
            row(5.578, LE(5.578), te(5.578), True, True), row(5.80, 12.56, 13.86, True, True), row(5.93, 13.02, 13.72, True, True)]
    lpj.mirror_object(skin('Wing_L', rows))

    def slat(name, xs):
        def r(x):
            a, b = LE(x), H_SLAT(x) - G
            m = lerp(a, b, .3)
            up = lambda i, f: lerp(W_LE(x), W_S[i](x), f)
            return [P3(x, a, W_LE(x)), P3(x, m, up(0, .62)), P3(x, b, W_S[0](x)), P3(x, b, W_S[1](x)), P3(x, m, up(1, .62))]
        return skin(name, [r(x) for x in xs])
    low = lambda x, h, w: P3(x, h(x), w[1](x) + .01)
    pair(slat('Slat1', (1.735, 2.6, 3.59 - G)), low(1.735, H_SLAT, W_S), low(3.58, H_SLAT, W_S), 'slatInner', kind='slat', range_deg=20)
    pair(slat('Slat2', (3.59 + G, 4.5, 5.57 - G)), low(3.6, H_SLAT, W_S), low(5.56, H_SLAT, W_S), 'slat', kind='slat', range_deg=20)

    def trail(name, xs, h, end):
        r = lambda x: [P3(x, h(x) + G, W_H[0](x)), P3(x, end(x), W_TE(x) + .004), P3(x, end(x), W_TE(x) - .004), P3(x, h(x) + G, W_H[1](x))]
        return skin(name, [r(x) for x in xs])
    mid = lambda x, h: P3(x, h(x), .5 * (W_H[0](x) + W_H[1](x)))
    pair(trail('Flap', (1.82, 2.6, 3.62 - G), H_FLAP, lambda x: 13.70), mid(1.82, H_FLAP), mid(3.61, H_FLAP), 'flap', kind='flap', range_deg=30)
    pair(trail('Ail', (3.63 + G, 4.5, 5.33 - G), H_AIL, te), mid(3.64, H_AIL), mid(5.32, H_AIL), 'aileron', kind='aileron', range_deg=20)
    for x, s0, s1, zb in ((2.45, 9.86, 12.04, -.27), (3.30, 10.56, 12.70, -.30), (3.95, 11.12, 13.28, -.32), (4.50, 11.50, 13.34, -.36)):
        zw = lambda s: W_M[1](x) + .03
        o = skin(f'Pylon{x:.2f}_L', [[P3(x + d, s0, zw(s0)), P3(x + d, s1, zw(s1)), P3(x + d, s1 - .12, zb), P3(x + d, s0 + .28, zb)] for d in (-.04, .04)], GREY, smooth=None)
        lpj.mirror_object(o)


def tails():
    # stabilators: all-moving, a little droop, notch in the leading edge
    zc, th = (lambda x: -.015 - .064 * (x - 1.8)), table((1.8, .052), (3.4, .026), (3.95, .008))
    def r(x, a, b):
        m, q = lerp(a, b, .38), lerp(a, b, .08)
        return [P3(x, a, zc(x)), P3(x, q, zc(x) + .5 * th(x)), P3(x, m, zc(x) + th(x)), P3(x, b, zc(x) + .004), P3(x, b, zc(x) - .004), P3(x, m, zc(x) - th(x)), P3(x, q, zc(x) - .5 * th(x))]
    te = lambda x: 16.98 + (x - 1.90) * .388
    st = skin('Stab', [r(1.87, 14.19, te(1.87)), r(2.86, 15.24, te(2.86)), r(2.87, 15.16, te(2.87)), r(3.37, 15.78, 17.55), r(3.74, 16.24, 17.48), r(3.88, 16.52, 17.02), r(3.93, 16.75, 16.80)])
    pair(st, P3(1.80, 15.75, zc(1.8)), P3(3.9, 15.75, zc(3.9)), 'elevator', kind='stabilator', range_deg=20)
    # fins: one piece each, the rudder apart
    xc, t = (lambda z: 1.759 + .1055 * (z - .6)), table((.5, .056), (1.2, .054), (1.8, .050), (2.3, .037), (2.6, .030), (2.85, .008))
    le = table((.15, 11.25), (.57, 12.60), (.77, 13.26), (1.2, 13.75), (2.85, 15.66))
    te = table((.15, 16.07), (.57, 16.095), (2.62, 16.19), (2.85, 15.70))
    hz = lambda z: 15.38 + (z - .57) * .2984
    def f(z, whole):
        a, b, h = le(z), te(z), min(hz(z), lerp(le(z), te(z), .8))
        q, e = lerp(a, h, .28), .005 if whole else t(z)
        b = b if whole else h
        X = lambda s, d: P3(xc(z) + d, s, z)
        return [X(a, 0), X(q, .85 * t(z)), X(h, t(z)), X(b, e), X(b, -e), X(h, -t(z)), X(q, -.85 * t(z))]
    lpj.mirror_object(skin('Fin_L', [f(.02, True), f(.57, True), f(.572, False), f(.77, False), f(1.808, False), f(1.81, True), f(2.62, True), f(2.85, True)]))
    rud = skin('Rud', [[P3(xc(z) + d, s, z) for s, d in ((hz(z) + G, t(z)), (te(z), .005), (te(z), -.005), (hz(z) + G, -t(z)))] for z in (.572 + G, 1.808 - G)])
    pair(rud, P3(xc(.57), hz(.57), .57), P3(xc(1.81), hz(1.81), 1.81), 'rudder', kind='rudder', range_deg=25)
    # booms that carry them
    b = [(12.1, 1.55, 1.78, .06, .23), (12.6, 1.50, 1.815, .02, .205), (13.4, 1.36, 1.815, -.036, .160), (14.2, 1.36, 1.815, -.056, .112), (15.0, 1.385, 1.79, -.058, .056), (15.54, 1.41, 1.77, -.05, .025), (16.10, 1.68, 1.74, -.035, -.005)]
    boom = skin('Boom_L', [[P3(x0, s, .5 * (z0 + z1)), P3(x0 + .03, s, z0), P3(x1 - .02, s, z0), P3(x1, s, .5 * (z0 + z1)), P3(x1 - .02, s, z1), P3(x0 + .03, s, z1)] for s, x0, x1, z0, z1 in b])
    join(boom, [box('Dispenser', [(13.28, 1.33, 1.485, -.375, -.03), (14.50, 1.34, 1.50, -.375, -.05), (14.74, 1.34, 1.46, -.32, -.07)], GREY)])
    lpj.mirror_object(boom)


# ---------------------------------------------------------------- airbrake with its jack
BRAKE_OPEN = 48


def airbrake():
    S = [BRAKE[0], *stations(*BRAKE)[1:]]
    rows = []
    for s in S:
        t = ring(s)[0][:4]
        up = [P3(x, s, z) for x, z in t]
        dn = [P3(x * .97, s, z - .03) for x, z in t]
        rows.append([flip(p) for p in reversed(up[1:])] + up + list(reversed(dn)) + [flip(p) for p in dn[1:]])
    ob = skin('Brake', rows, GREY, caps=('strip', 'strip'))
    h = P3(0, BRAKE[0], ring(BRAKE[0])[0][3][1] + .02)
    side = Vector((.3, 0, 0))
    lpj.make_surface(ob, tuple(h + side), tuple(h - side), 'speedbrake', kind='airbrake', range_deg=BRAKE_OPEN)
    foot, eye = P3(0, 13.70, .22), P3(0, 14.42, .345)
    d = (eye - foot).normalized()
    L = (eye - foot).length
    barrel = rods('BrakeBarrel', [('t', [(foot - d * .08, .034), (foot + d * (L - .12), .034)], 8)], GEAR_GREY)
    rod = rods('BrakeRod', [('t', [(eye, .018), (eye - d * (L - .1), .018)], 6)], CHROME)
    n, turn = 12, []
    for i in range(n + 1):
        e = h + Matrix.Rotation(math.radians(BRAKE_OPEN * i / n), 3, 'X') @ (eye - h) - foot
        turn.append(math.degrees(math.atan2(e.z, e.y) - math.atan2(d.z, d.y)))
    # the rod rides on the panel, so it only turns by the difference
    for o, at, role, sg, ang in ((barrel, foot, 'brakeBarrel', 1.0, turn), (rod, eye, 'brakeRod', -1.0, [BRAKE_OPEN * i / n - a for i, a in enumerate(turn)])):
        lpj.make_surface(o, tuple(at + side), tuple(at - side), role, kind='airbrake', sign=sg, range_deg=ang[-1])
        o['lpa_curve'] = [a / ang[-1] for a in ang]
    rod['lpa_sweep_parent'] = 'speedbrake'
    return turn


# ---------------------------------------------------------------- landing gear
STROKE = .30


def oleo(leg, a, b, slides, links, pins):
    """a -> b: the strut's axis, top to bottom; slides go up it, the scissor links fold between pins (housing, knee, foot)."""
    u = (Vector(a) - Vector(b)).normalized()
    move = u * (STROKE / u.z)
    top, knee, foot = (Vector(p) for p in pins)
    l1, l2 = (knee - top).length, (knee - foot).length
    n = (knee - top).cross(foot - top).normalized()
    up, low = [], []
    turn = lambda v, w: math.atan2(v.cross(w).dot(n), v.dot(w))
    for i in range(9):
        f = foot + move * i / 8
        d = f - top
        x = (l1 * l1 - l2 * l2 + d.length_squared) / (2 * d.length)
        e = d.normalized()
        k = top + e * x + e.cross(n) * math.copysign(math.sqrt(max(l1 * l1 - x * x, 0)), (knee - top).dot(e.cross(n)))
        up.append(turn(knee - top, k - top))
        low.append(turn(knee - foot, k - f))
    for o in slides:
        lpj.strut_part(o, leg, STROKE, move)
    lpj.strut_part(links[0], leg, STROKE, (0, 0, 0), top, n, up)
    lpj.strut_part(links[1], leg, STROKE, move, foot, n, low)


def cylinder(name, leg, foot, eye, barrel, rod, r1, r2):
    """A jack: the barrel turns on the hull at foot, the rod is pinned to the leg at eye (leg down)."""
    foot, eye = Vector(foot), Vector(eye)
    d0 = (eye - foot).normalized()
    b = rods(name + 'Cylinder', [('t', [(foot, r1), (foot + d0 * barrel, r1)], 8)], GEAR_GREY)
    p = rods(name + 'Rod', [('t', [(eye, r2), (eye - d0 * rod, r2)], 6)], CHROME)
    sc, poses, piv = bpy.context.scene, [], leg.location.copy()
    for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
        sc.frame_set(f)
        e = piv + leg.rotation_quaternion.normalized() @ (eye - piv)
        poses.append((f, e, d0.rotation_difference((e - foot).normalized())))
    lpj.gear_part(b, foot, [(f, q) for f, _, q in poses])
    lpj.gear_part(p, eye, [(f, q) for f, _, q in poses])
    for f, e, _ in poses:
        p.location = e
        p.keyframe_insert('location', frame=f)
    return [round((e - foot).length, 2) for _, e, _ in (poses[0], poses[-1])]


def nose_gear():
    piv, axle = P3(0, 7.05, -.09), P3(0, 7.135, -1.855)
    keys = lpj.leg_keys((1, 0, 0), 101)                          # aft and up
    top, end = P3(0, 7.03, -1.16), P3(0, 7.03, -1.52)
    strut = rods('NoseStrut', [('t', [(P3(0, 7.05, -.05), .06), (P3(0, 7.04, -.2), .078), (P3(0, 7.03, -1.2), .078)], 8), ('t', [(P3(0, 7.03, -1.02), .098), (P3(0, 7.03, -1.12), .098)], 8),
                               ('t', [(P3(-.24, 7.05, -.09), .035), (P3(.24, 7.05, -.09), .035)], 6), ('l', P3(0, 7.0, -.82), P3(0, 6.93, -.86), (1, 0, 0), .10, .07, .10),
                               ('t', [(P3(0, 7.05, -.93), .02), (P3(.17, 7.14, -.93), .02)], 6), ('t', [(P3(.17, 7.12, -.93), .055), (P3(.17, 7.20, -.93), .055)], 8)], GEAR_GREY)
    piston = rods('NosePiston', [('t', [(P3(0, 7.03, -1.05), .056), (end, .056)], 8)], CHROME)
    fork = rods('NoseFork', [('t', [(P3(0, 7.03, -1.46), .068), (P3(0, 7.03, -1.58), .068)], 8), ('l', P3(0, 7.03, -1.52), axle, (1, 0, 0), .10, .07, .09), ('t', [(axle - Vector((.24, 0, 0)), .035), (axle + Vector((.24, 0, 0)), .035)], 6)], GEAR_GREY)
    slides = [piston, fork]
    for n, k in (('L', 1), ('R', -1)):
        c = axle + Vector((.14 * k, 0, 0))
        slides += [lpj.wheel(f'NoseWheel{n}', c, .275, .15, sides=12, mat=TYRE), lpj.wheel(f'NoseHub{n}', c, .14, .165, sides=8, mat=GEAR_GREY)]
    pins = P3(0, 6.95, -1.14), P3(0, 6.80, -1.34), P3(0, 6.95, -1.54)
    links = [rods('NoseLinkUp', [('l', pins[0], pins[1], (1, 0, 0), .11, .08, .028)], GEAR_GREY), rods('NoseLinkLow', [('l', pins[1], pins[2], (1, 0, 0), .08, .11, .028)], GEAR_GREY)]
    for o in (strut, *slides, *links):
        lpj.gear_part(o, piv, keys)
    oleo('nose', top, end, slides, links, pins)
    return cylinder('Nose', strut, P3(0, 5.93, -.17), P3(0, 6.93, -.86), 1.02, 1.0, .05, .028)


MAIN = 1.38, 11.40, .07                                        # the main leg's pivot
# How the left main leg folds, as turns from the lowered pose: found by a search for a smooth path on which wheel, leg and links
# clear the hull, the engine housing and the open doors. (share of the way up, quaternion)
FOLD = ((0, (1, 0, 0, 0)), (.30, (.92709, -.26153, -.20967, -.16773)), (.50, (.80873, -.40136, -.31110, -.29679)), (.65, (.69784, -.48050, -.35235, -.39748)),
        (.78, (.60772, -.52518, -.36390, -.47162)), (.89, (.54060, -.54581, -.37041, -.52216)), (1, (.48993, -.54806, -.39368, -.55192)))


def fold_keys(k, steps=14):
    """Gear keys along FOLD, mirrored for the right leg (k = -1)."""
    out = []
    for i in range(steps, -1, -1):
        t = i / steps
        n = max(m for m in range(len(FOLD) - 1) if FOLD[m][0] <= t)
        (t0, a), (t1, b) = FOLD[n], FOLD[n + 1]
        q = Quaternion(a).normalized().slerp(Quaternion(b).normalized(), (t - t0) / (t1 - t0))
        out.append((lerp(lpj.GEAR_FRAMES[1], lpj.GEAR_MID, t), Quaternion((q.w, q.x, q.y * k, q.z * k))))
    return [(lpj.GEAR_FRAMES[0], out[0][1]), *out]


def main_gear():
    rep = {}
    for n, k in (('L', 1), ('R', -1)):
        D = lambda x, s, z: P3(x * k, s, z)
        piv, axle = D(*MAIN), D(1.62, 11.22, -1.72)
        foot = D(1.38, 11.22, -1.72)
        keys = fold_keys(k)
        r = .42
        tyre = lpj.wheel(f'MainWheel{n}', axle, r, .24, sides=14, mat=TYRE)
        hub = lpj.wheel(f'MainHub{n}', axle, .21, .255, sides=10, mat=GEAR_GREY)
        a, b = D(1.38, 11.24, -1.12), D(1.38, 11.22, -1.60)
        strut = rods(f'MainStrut{n}', [('t', [(D(1.38, 11.34, .10), .08), (D(1.38, 11.31, -.35), .09), (D(1.38, 11.24, -1.12), .085)], 8), ('t', [(D(1.38, 11.24, -1.03), .105), (D(1.38, 11.24, -1.16), .105)], 8),
                                          ('t', [(D(1.27, 11.34, .07), .045), (D(1.49, 11.34, .07), .045)], 6), ('l', D(1.38, 11.32, -.42), D(1.38, 11.46, -.42), (1, 0, 0), .09, .07, .10)], GEAR_GREY)
        piston = rods(f'MainPiston{n}', [('t', [(D(1.38, 11.24, -1.05), .064), (b, .064)], 8)], CHROME)
        ax_ = rods(f'MainFoot{n}', [('t', [(D(1.38, 11.22, -1.56), .078), (D(1.38, 11.22, -1.80), .078)], 8), ('t', [(foot, .05), (axle, .05)], 6)], GEAR_GREY)
        pins = D(1.38, 11.35, -1.12), D(1.38, 11.56, -1.37), D(1.38, 11.33, -1.62)
        links = [rods(f'MainLinkUp{n}', [('l', pins[0], pins[1], (1, 0, 0), .13, .09, .03)], GEAR_GREY), rods(f'MainLinkLow{n}', [('l', pins[1], pins[2], (1, 0, 0), .09, .13, .03)], GEAR_GREY)]
        slides = [tyre, hub, piston, ax_]
        for o in (strut, *slides, *links):
            lpj.gear_part(o, piv, keys)
        oleo('left' if k > 0 else 'right', a, b, slides, links, pins)
        rep[n] = cylinder(f'Main{n}', strut, D(1.43, 12.50, .02), D(1.38, 11.46, -.42), .86, .82, .045, .026)
    return rep


def door(name, rows, thick, hinge, axis, deg, inner, when=(0, 1)):
    """A door from the hull's own points (rows), with an inner side `thick` towards `inner`; `when`: its share of the doors' opening time."""
    mid = lambda p: p + (inner(p) - p).normalized() * thick
    ob = skin(name, [list(r) + [mid(p) for p in reversed(r)] for r in rows], GREY, 'Gear', caps=('strip', 'strip'), smooth=SMOOTH)
    c = sum((p for r_ in rows for p in r_), Vector()) / sum(len(r_) for r_ in rows) - hinge
    low = lambda a: (Matrix.Rotation(math.radians(a), 3, axis) @ c).z
    (f0, shut), (f1, wide), *rest = lpj.door_keys(axis, deg if low(deg) < low(-deg) else -deg)      # doors open down
    keys = [(f0, shut), *([(lerp(f0, f1, when[0]), shut)] if when[0] else []), (lerp(f0, f1, when[1]), wide), *([(f1, wide)] if when[1] < 1 else []), *rest]
    lpj.gear_part(ob, tuple(hinge), keys)
    return ob


WHEEL_DOOR, JACK_DOOR = 115, 120                                 # wide open, clear of the wheel and the jack


def doors():
    for n, k in (('L', 1), ('R', -1)):
        m = (lambda p: p) if k > 0 else flip
        for name, a, b, i0, deg in (('NoseDoor', *NOSE_BAY, 7, 88), ('NoseSlot', SLOT, NOSE_BAY[0], 8, 90)):
            rows = [[m(P3(x, s, z)) for x, z in ring(s)[1][i0:]] for s in stations(a, b)]
            h0, h1 = rows[0][0], rows[-1][0]
            door(name + n, rows, .018, (h0 + h1) / 2, (h1 - h0) * k, deg, lambda p: p + Vector((0, 0, 1)))
        part = lambda a, b, lo, hi: [[m(P3(x, s + (.0015 if s == a else 0), z)) for x, z in ring(s)[1][lo:hi]] for s in stations(a, b)]
        into = lambda p: Vector((1.52 * k, p.y, .16))
        for name, a, b, edge, deg in (('WheelDoor', WELL[0], JOINT, -1, WHEEL_DOOR), ('StrutDoor', JOINT, JOINT2, 0, 75), ('JackDoor', JOINT2, WELL[1], -1, JACK_DOOR)):
            rows = part(a, b, 1, 6)
            h0, h1 = rows[0][edge], rows[-1][edge]
            if name == 'WheelDoor':                                 # hinged along its lowest edge, so no part of it swings up into the bay
                low = sorted(sorted((r[edge] for r in rows), key=lambda p: p.z)[:2], key=lambda p: p.y)
                h0, h1 = (low[0] + (low[1] - low[0]) * ((e.y - low[0].y) / (low[1].y - low[0].y)) for e in (h0, h1))
            # the jack's door opens first, the strut's after it: together they would brush
            door(name + n, rows, .02, (h0 + h1) / 2, (h1 - h0) * k, deg, into, {'JackDoor': (0, .5), 'StrutDoor': (.5, 1)}.get(name, (0, 1)))


def build():
    for c in ('Body', 'Surfaces', 'Gear', 'Hook', 'Shadow'):
        lpj.clear(c)
    fuselage()
    canopy()
    nacelle()
    wing()
    tails()
    airbrake()
    rep = {'nose jack': nose_gear(), 'main': main_gear()}
    doors()
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return {'gear': rep, 'stats': lpj.stats()}


def export(out):
    lpj.finish(ID, 'MiG-35', cockpit=P3(0, 5.27, 1.32), pilot_seats=[P3(0, 5.32, 1.32), P3(0, 6.80, 1.40)],
               description='MiG-35 (two-seat), low-poly, true scale: leading-edge flaps, flaps, ailerons, all-moving tails, airbrake, canopy, animated gear.',
               rest_height=2.13, gear_sag=.12)
    tip = P3(5.93, 13.4, -.04)
    bpy.context.scene['lpa_wingtips'] = [lpj.to_body(tip), lpj.to_body(flip(tip))]
    return lpj.export(out)


if __name__ == '__main__' and '--' in sys.argv:
    out_ = os.path.abspath(sys.argv[sys.argv.index('--') + 1])
    os.makedirs(out_, exist_ok=True)
    for o_ in list(bpy.data.objects):                            # the factory scene's cube, lamp and camera
        bpy.data.objects.remove(o_, do_unlink=True)
    print('BUILT', json.dumps(build(), default=str))
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_, 'mig35.blend'))
