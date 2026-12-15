"""The walking pilot's suit: one closed, symmetric, low-poly mesh, modelled standing.

build_walker.py calls build_suit() with the standing rest skeleton (arms
hanging a little out from the sides, legs straight) and the boots' rest
boxes, the sleeves ending at SLEEVE_END over the bare hands, and skins the result to the parts' bones.

Built as rings:

- Torso: 12 vertices a ring (0 at the front centre, 6 at the back centre,
  30 degrees apart), at the crotch (and seat), waist, chest,
  shoulders, shoulder tops and collar, capped at the neck inside the head.
- Arms: 8 vertices a ring. Each grows out of an 8-vertex hole in the torso's
  side (chest, shoulder and shoulder-top rings, columns 2 to 4, column 3 of
  the shoulder ring left out), with a ring at the deltoid rounding the turn
  from shoulder to arm, one under it and one at the elbow, to a squared cuff at the sleeve's end, closed
  flat over the hand's top.
- Legs: 8 vertices a ring. Each grows out of its half of the crotch ring
  (columns 0 to 6) and one crotch vertex the legs share, with rings at the
  upper thigh (full, set in toward the crotch, flat where the thighs meet), and at the knee, to a cuff
  on the boot's top, closed flat inside the boot.

Only the left half and the centre line are built: bmesh's mirror makes the
right half and welds the centre line, so the mesh is symmetric across x = 0
by construction, with no doubled vertex on the centre line. Every edge is
shared by exactly two faces (checked: build_suit raises otherwise).

Standing frame: feet on z = 0, -Y forward, +Z up, +X the pilot's left, metres.
"""
import math

import bmesh
from mathutils import Vector

# Per vertex, what it is (int layer 'suit_role'): the weights follow from it (build_walker.skin_weights).
ROLE_LAYER = 'suit_role'
TORSO, CROTCH_SIDE, CROTCH_CENTRE, ARMPIT, SHOULDER, SHOULDER_TOP, ARM, LEG, DELTOID = range(9)

TORSO_N = 12
LIMB_N = 8
TORSO_SQUARENESS = 2.1  # superellipse exponent: 2 is an ellipse, higher is boxier
LIMB_SQUARENESS = 2.0
# The corners' rounding: Laplacian smoothing passes over the finished suit, and their strength.
SMOOTH_PASSES = 8
SMOOTH_FACTOR = 0.35
SMOOTH_INFLATE = -0.37
CUFF_SQUARENESS = 2.6   # the cuffs end the sleeves and meet the boots, a little squarer


def superellipse(c, s, p):
    """Point on a unit superellipse of exponent p at direction (c, s): (x, y)."""
    def f(t):
        return math.copysign(abs(t) ** (2 / p), t)
    return f(c), f(s)


def torso_ring(z, w, d_front, d_back, y0):
    """Left half and centre of a torso ring: columns 0 (front centre) to 6 (back centre), 30 degrees apart."""
    out = []
    for k in range(7):
        a = math.radians(30 * k)
        x, y = superellipse(math.sin(a), -math.cos(a), TORSO_SQUARENESS)
        out.append(Vector((0.0 if k in (0, 6) else w * x, y0 + y * (d_front if y < 0 else d_back), z)))
    return out


def limb_ring(centre, e1, e2, r1, r2, p=LIMB_SQUARENESS):
    """8 vertices round a limb: 0 outward (e1), counting toward e2 (the back), 45 degrees apart."""
    out = []
    for i in range(LIMB_N):
        a = math.radians(45 * i)
        x, y = superellipse(math.cos(a), math.sin(a), p)
        out.append(centre + e1 * (r1 * x) + e2 * (r2 * y))
    return out


# ---- Shape (standing, metres) --------------------------------------------------
# Torso rings: (name, height from (joint, offset), half width, front depth, back depth, centre y).
# The collar's centre y is from collar_base's (the suit's neck), the others' from the body's axis (y = 0).
TORSO_RINGS = (
    # The crotch and waist as wide as the thighs' tops (build_walker.py's STAND_HIP_X).
    ('crotch', ('hip_c', -0.06), 0.169, 0.112, 0.130, 0.008),  # the seat's fullness too
    ('waist', ('hip_c', 0.13), 0.168, 0.118, 0.108, 0.005),
    # The chest, shoulders and shoulder tops as wide as the arms hanging from them
    # (build_walker.py's SHOULDER_OUT_M); the chest not under the waist's width.
    ('chest', ('shoulder_L', -0.19), 0.165, 0.140, 0.115, 0.012),
    ('shoulder', ('shoulder_L', -0.01), 0.158, 0.135, 0.108, 0.010),
    ('shoulder_top', ('shoulder_L', 0.0325), 0.145, 0.121, 0.082, 0.020),
    ('collar', ('collar_base', 0.0), 0.067, 0.069, 0.069, 0.0),  # round the base of the neck
)
# Seen from the side the collar's top is nearly flat, rising this much (m) from its front to its back.
COLLAR_RISE_BACK_M = 0.013
NECK_CAP_UP_M = 0.05

# The arm hole (left), relative to the shoulder joint: (ring, column) -> offset (x out, y back, z up).
# Its top rounds over the shoulder: highest toward the neck, falling to the deltoid's outer edge.
ARM_HOLE = {
    ('shoulder_top', 3): (0.0325, 0.0, 0.0375),
    ('shoulder_top', 2): (0.0025, -0.050, 0.0425), ('shoulder_top', 4): (0.0025, 0.049, 0.0425),
    ('shoulder', 2): (-0.0275, -0.067, -0.010), ('shoulder', 4): (-0.0275, 0.061, -0.010),
    ('chest', 2): (-0.045, -0.055, -0.090), ('chest', 3): (-0.040, 0.0, -0.100), ('chest', 4): (-0.045, 0.050, -0.090),
}
# The hole in the order of the first arm ring's vertices: outward, then round toward the back.
ARM_HOLE_LOOP = (('shoulder_top', 3), ('shoulder_top', 4), ('shoulder', 4), ('chest', 4),
                 ('chest', 3), ('chest', 2), ('shoulder', 2), ('shoulder_top', 2))
ARM_HOLE_ROLE = {'shoulder_top': SHOULDER_TOP, 'shoulder': SHOULDER, 'chest': ARMPIT}

# Between the shoulder (the arm hole) and the first upper arm ring, the deltoid: a ring halfway between
# them, pushed out from the arm's axis by this much (m) on its outer side, fading to none at the armpit.
DELTOID_BULGE_M = 0.014
# Upper arm rings: (distance down from the shoulder joint, half width out, half depth, shift out).
UPPER_ARM_RINGS = ((0.11, 0.066, 0.066, 0.008),)
# Round the elbow: (distance from the elbow joint, + is down the forearm, half width, half depth).
ELBOW_RINGS = ((0.0, 0.056, 0.057),)
# The bare hands, palm to the thigh, fingers down: blocks of rings of four corners, each ring
# (distance from the elbow along the forearm, offset out, offset back, half width out, half depth).
# "Out" is away from the body, so the palm faces -out; the thumb points forward (-back).
# The sleeve ends at SLEEVE_END (its cuff sized from it); the wrist starts inside the sleeve.
SLEEVE_END = (0.235, 0.0, 0.0, 0.030, 0.042)
HAND_PALM = (
    (0.228, 0.0, 0.0, 0.017, 0.034),     # the heel of the hand, inside the sleeve
    (0.343, -0.004, 0.0, 0.015, 0.041),  # knuckles
)
# Relaxed fingers: two segments each (from the knuckle: length m), each turned further in toward
# the palm (degrees from straight down the forearm); the fingers further back curl more, as a
# hanging hand's do. Per finger: (offset back at the knuckle, spread back at the tip, extra length,
# extra curl in degrees).
FINGER_SEGMENTS_M = (0.040, 0.036)
FINGER_CURL_DEG = (16.0, 56.0)
FINGER_KNUCKLE = (0.337, -0.004)  # distance along the forearm, offset out
# Half width (toward the palm) and half depth at the knuckle, the joint and the tip.
FINGER_SECTION = ((0.012, 0.0125), (0.0105, 0.0115), (0.008, 0.009))
FINGERS = ((-0.027, -0.004, 0.0, 0.0), (0.0, 0.0, 0.004, 5.0), (0.027, 0.004, -0.004, 10.0))
HAND_THUMB = (  # resting along the front finger, its tip turned in a little
    (0.282, -0.006, -0.030, 0.011, 0.011),
    (0.344, -0.020, -0.050, 0.008, 0.008),
)
# The sleeve's cuff: this far above SLEEVE_END, this fraction of its size.
CUFF_ABOVE_GLOVE_M = 0.008
CUFF_OF_GLOVE = 0.85

# Leg rings (left leg, round its axis): (height from (joint, offset), half width, half depth, shift back).
# The thighs (the rings above the knee) are this much fuller, their tops this far in from the hip joints,
# fading to none at the knee; where they meet, their inner sides flatten this far off the centre line.
THIGH_SCALE = 1.2
THIGH_IN_M = 0.03
THIGH_INNER_MIN_X = 0.006
LEG_RINGS = (
    (('hip_L', -0.17), 0.096 * THIGH_SCALE, 0.096 * THIGH_SCALE, 0.0),
    (('knee_L', 0.0), 0.085, 0.083, -0.003),
)
# The trouser cuff on the boot's top: this far above it, half width and depth (m), shift back.
TROUSER_CUFF = (0.015, 0.062, 0.066, -0.005)
# The crotch vertex the legs share: this far under the crotch ring.
CROTCH_DROP_M = 0.05


def forearm_frame(j, s):
    """The rest forearm of side s: elbow, direction down it, square to it outward (in the arm's plane), back."""
    el = j['elbow_' + s]
    fore = (j['hand_' + s] - el).normalized()
    sx = 1 if s == 'L' else -1
    out = Vector((-fore.z * sx, 0, fore.x * sx)).normalized()
    return el, fore, out, Vector((0, 1, 0))


def glove_faces(j, s):
    """A bare hand at rest for side s, as faces (lists of corners): palm, three fingers and a thumb,
    each a closed block, mirror images left and right."""
    el, fore, out, back = forearm_frame(j, s)

    def block(spec, start_cap=False):
        rings = []
        for d, u, v, w, h in spec:
            c = el + fore * d + out * u + back * v
            rings.append([c + out * w - back * h, c + out * w + back * h,
                          c - out * w + back * h, c - out * w - back * h])
        return block_of(rings, start_cap)

    def block_of(rings, start_cap=False):
        faces = ([rings[0][::-1]] if start_cap else []) + [rings[-1]]
        for a, b in zip(rings, rings[1:]):
            for i in range(4):
                faces.append([a[i], a[(i + 1) % 4], b[(i + 1) % 4], b[i]])
        return faces

    def finger(v, spread, extra, curl):
        """A relaxed finger: rings square to its bending segments, in the forearm/out plane."""
        d, u = FINGER_KNUCKLE
        degs = [c + curl for c in FINGER_CURL_DEG]
        lengths = list(FINGER_SEGMENTS_M)
        lengths[0] += extra
        pts = [(d, u)]
        for length, deg in zip(lengths, degs):
            a = math.radians(deg)
            d, u = d + length * math.cos(a), u - length * math.sin(a)
            pts.append((d, u))
        # Each ring square to the mean of the segments meeting at it.
        ring_degs = [degs[0]] + [(x + y) / 2 for x, y in zip(degs, degs[1:])] + [degs[-1]]
        rings = []
        for i, ((d, u), deg, (w, h)) in enumerate(zip(pts, ring_degs, FINGER_SECTION)):
            a = math.radians(deg)
            n = out * math.cos(a) + fore * math.sin(a)  # square to the segment, toward the back of the hand
            c = el + fore * d + out * u + back * (v + spread * i / (len(pts) - 1))
            rings.append([c + n * w - back * h, c + n * w + back * h, c - n * w + back * h, c - n * w - back * h])
        return block_of(rings)

    faces = block(HAND_PALM) + block(HAND_THUMB)
    for spec in FINGERS:
        faces += finger(*spec)
    if s == 'R':  # mirrored: keep the faces turned outward
        faces = [f[::-1] for f in faces]
    return faces


def glove_top(j):
    """The left sleeve's end (SLEEVE_END): centre, half width out, half depth."""
    el, fore, out, _back = forearm_frame(j, 'L')
    d, u, v, w, h = SLEEVE_END
    return el + fore * d + out * u + _back * v, w, h


def build_suit(j, boot_top):
    """The suit, standing, as a bmesh with the int layer ROLE_LAYER.

    j: standing rest joints (build_walker.standing_skeleton); the sleeves run
    to the gloves' top faces (glove_faces). boot_top: the boots' top as z (m).
    """
    bm = bmesh.new()
    role = bm.verts.layers.int.new(ROLE_LAYER)

    def vert(co, r):
        v = bm.verts.new(co)
        v[role] = r
        return v

    def quads(a, b):
        """Faces between two equal-length vertex rows, open at the ends."""
        for i in range(len(a) - 1):
            bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))

    def tube(a, b):
        """Faces between two closed rings of the same count, vertex i to vertex i."""
        n = len(a)
        for i in range(n):
            bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))

    fixed = set()  # kept as modelled by the smoothing: the cuffs, the collar and the neck cap

    def end(ring):
        """Close a flat limb ring (hidden inside a hand or boot) with one face."""
        bm.faces.new(ring)
        fixed.update(ring)

    def cap(ring, centre, r):
        c = vert(centre, r)
        n = len(ring)
        for i in range(n):
            bm.faces.new((ring[i], ring[(i + 1) % n], c))

    # Torso: the left half, its centre-line columns 0 and 6 at x = 0.
    sh = j['shoulder_L']
    rows = {}
    for name, (joint, off), w, df, db, y0 in TORSO_RINGS:
        pts = torso_ring(j[joint].z + off, w, df, db, y0 + (j['collar_base'].y if name == 'collar' else 0.0))
        if name == 'collar':
            front, back = min(p.y for p in pts), max(p.y for p in pts)
            for p in pts:
                p.z += COLLAR_RISE_BACK_M * (p.y - front) / (back - front)
        row = []
        for k, p in enumerate(pts):
            if (name, k) == ('shoulder', 3):
                row.append(None)  # the middle of the arm hole
                continue
            if (name, k) in ARM_HOLE:
                o = ARM_HOLE[(name, k)]
                row.append(vert(sh + Vector(o), ARM_HOLE_ROLE[name]))
                continue
            r = TORSO
            if name == 'crotch':
                r = CROTCH_CENTRE if k in (0, 6) else CROTCH_SIDE
            row.append(vert(p, r))
        rows[name] = row
    names = [r[0] for r in TORSO_RINGS]
    for lo, hi in zip(names, names[1:]):
        a, b = rows[lo], rows[hi]
        for i in range(6):
            if None in (a[i], a[i + 1], b[i], b[i + 1]):
                continue  # the arm hole
            bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
    collar = rows['collar']
    neck_cap = vert(Vector((0, j['collar_base'].y + 0.01, j['collar_base'].z + NECK_CAP_UP_M)), TORSO)
    for i in range(6):
        bm.faces.new((collar[i], collar[i + 1], neck_cap))

    # Left arm: out of the hole, hanging along its rest direction.
    upper = (j['elbow_L'] - sh).normalized()
    out = Vector((-upper.z, 0, upper.x))  # square to the arm, outward (the arm hangs down and a little out)
    back = Vector((0, 1, 0))
    rings = [[rows[n][k] for n, k in ARM_HOLE_LOOP]]
    for d, r1, r2, shift in UPPER_ARM_RINGS:
        rings.append([vert(p, ARM) for p in limb_ring(sh + upper * d + out * shift, out, back, r1, r2)])
    # The deltoid, rounding the turn from the shoulder down the arm.
    hole, first = rings[0], rings[1]
    deltoid = []
    for i, (a, b) in enumerate(zip(hole, first)):
        m = (a.co + b.co) / 2
        axis_pt = sh + upper * (m - sh).dot(upper)
        radial = m - axis_pt
        radial = radial.normalized() if radial.length > 1e-9 else out
        outer = (1 + math.cos(math.radians(45 * i))) / 2  # 1 on the outside, 0 at the armpit
        deltoid.append(vert(m + radial * DELTOID_BULGE_M * outer, DELTOID))
    rings.insert(1, deltoid)
    el = j['elbow_L']
    g_centre, g_half_w, g_half_d = glove_top(j)
    fore_len = (g_centre - el).length
    _el, fore, fore_out, _back = forearm_frame(j, 'L')

    def along_fore(d):
        return el + fore * d if d >= 0 else el + upper * d
    for d, r1, r2 in ELBOW_RINGS:
        e1 = fore_out if d > 0 else out
        rings.append([vert(p, ARM) for p in limb_ring(along_fore(d), e1, back, r1, r2)])
    cuff_c = el + fore * (fore_len - CUFF_ABOVE_GLOVE_M)
    cuff = (g_half_w * CUFF_OF_GLOVE, g_half_d * CUFF_OF_GLOVE)
    rings.append([vert(p, ARM) for p in limb_ring(cuff_c, fore_out, back, *cuff, p=CUFF_SQUARENESS)])
    for a, b in zip(rings, rings[1:]):
        tube(a, b)
    end(rings[-1])

    # Left leg: out of its half of the crotch ring and the shared crotch vertex.
    cr = rows['crotch']
    crotch = vert(Vector((0, cr[0].co.y * 0.5 + cr[6].co.y * 0.5, cr[0].co.z - CROTCH_DROP_M)), CROTCH_CENTRE)
    hip = j['hip_L']
    # The crotch ring's half in the order of the leg rings: outward (column 3), then toward the back.
    rings = [[cr[3], cr[4], cr[5], cr[6], crotch, cr[0], cr[1], cr[2]]]
    leg_out, leg_back = Vector((1, 0, 0)), Vector((0, 1, 0))
    knee, ankle = j['knee_L'], j['ankle_L']

    def leg_x(z):
        """The leg's axis at height z: straight from the hip in to the ankle."""
        return hip.x + (ankle.x - hip.x) * (hip.z - z) / (hip.z - ankle.z)

    for (joint, off), r1, r2, shift in LEG_RINGS:
        z = j[joint].z + off
        inward = THIGH_IN_M * min(1.0, max(0.0, (z - knee.z) / (hip.z - 0.17 - knee.z)))
        c = Vector((leg_x(z) - inward, shift, z))
        pts = limb_ring(c, leg_out, leg_back, r1, r2)
        for p in pts:
            p.x = max(p.x, THIGH_INNER_MIN_X)
        rings.append([vert(p, LEG) for p in pts])
    above, r1, r2, shift = TROUSER_CUFF
    c = Vector((leg_x(boot_top + above), shift, boot_top + above))
    rings.append([vert(p, LEG) for p in limb_ring(c, leg_out, leg_back, r1, r2, p=CUFF_SQUARENESS)])
    for a, b in zip(rings, rings[1:]):
        tube(a, b)
    end(rings[-1])

    # The right half: mirrored across x = 0, the centre line welded.
    centre = [v for v in bm.verts if abs(v.co.x) < 1e-9]
    for v in centre:
        v.co.x = 0.0
    fixed.update(collar)
    fixed.update(v for v in bm.verts if v.co.z > collar[0].co.z)
    fixed_keys = {(round(abs(v.co.x), 6), round(v.co.y, 6), round(v.co.z, 6)) for v in fixed}
    bmesh.ops.mirror(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], axis='X', merge_dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    smooth_corners(bm, fixed_keys)
    check_closed(bm)
    return bm


def smooth_corners(bm, fixed_keys):
    """Round the suit's corners (shoulders, hips, crotch, knees, elbows) with Taubin smoothing, no faces
    added: each pass pulls every vertex toward its neighbours' mean, then pushes it back out a little
    further, so the suit keeps its size. The vertices in fixed_keys (|x|, y, z) stay put. Left and
    right are made exact mirror images again afterwards."""
    def key(v):
        return (round(abs(v.co.x), 6), round(v.co.y, 6), round(v.co.z, 6))
    pairs, left = {}, {}
    for v in bm.verts:
        if v.co.x > 1e-9:
            left[key(v)] = v
    for v in bm.verts:
        if v.co.x < -1e-9:
            pairs[v] = left[key(v)]
    movable = [v for v in bm.verts if key(v) not in fixed_keys]
    for _ in range(SMOOTH_PASSES):
        for factor in (SMOOTH_FACTOR, SMOOTH_INFLATE):
            moved = {}
            for v in movable:
                ring = [e.other_vert(v).co for e in v.link_edges]
                mean = sum(ring, Vector()) / len(ring)
                moved[v] = v.co + (mean - v.co) * factor
            for v, co in moved.items():
                v.co = co
    for v in bm.verts:
        if abs(v.co.x) < 1e-4 and v not in pairs and v not in left.values():
            v.co.x = 0.0
    for r, l in pairs.items():
        r.co = Vector((-l.co.x, l.co.y, l.co.z))


def triangulate_smooth(bm):
    """Cut each four-sided face into two triangles along the diagonal that folds less, so flat-shaded
    the suit reads as a smooth surface, not a crumple; the left side (-x) cut as the mirror of the
    right's, so the two catch the light alike. Faces with more corners are cut as Blender sees fit."""
    def key(co, sx=1):
        return (round(sx * co.x, 5) + 0.0, round(co.y, 5), round(co.z, 5))

    def fold(a, b, c, d):
        # The two triangles (a, b, c) and (a, c, d) across the diagonal a-c: the angle between them.
        n1 = (b - a).cross(c - a)
        n2 = (c - a).cross(d - a)
        if n1.length < 1e-12 or n2.length < 1e-12:
            return math.pi
        return n1.angle(n2)
    def flatter(f):
        v = [x.co for x in f.verts]
        return (0, 2) if fold(v[0], v[1], v[2], v[3]) <= fold(v[1], v[2], v[3], v[0]) else (1, 3)
    quads = [f for f in bm.faces if len(f.verts) == 4]
    chosen = {}  # right side quad's corner keys -> the diagonal's two corner keys
    for f in quads:
        if f.calc_center_median().x > -1e-6:
            diag = flatter(f)
            chosen[frozenset(key(x.co) for x in f.verts)] = {key(f.verts[i].co) for i in diag}
    for f in quads:
        vs = list(f.verts)
        # A left quad cut as its right twin is; one without a twin (a pose not symmetric) on its own.
        want = chosen.get(frozenset(key(x.co, -1) for x in vs)) if f.calc_center_median().x < -1e-6 else None
        if want is not None:
            diag = (0, 2) if {key(vs[0].co, -1), key(vs[2].co, -1)} == want else (1, 3)
        else:
            diag = flatter(f)
        i, j = diag
        k, m = (i + 1) % 4, (i + 3) % 4
        mat, smooth = f.material_index, f.smooth
        bm.faces.remove(f)
        for tri in ((vs[i], vs[k], vs[j]), (vs[i], vs[j], vs[m])):
            t = bm.faces.new(tri)
            t.material_index, t.smooth = mat, smooth
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3], ngon_method='BEAUTY')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def check_closed(bm):
    """Raise unless the mesh is closed, manifold, welded and symmetric across x = 0."""
    bad = [e for e in bm.edges if len(e.link_faces) != 2]
    if bad:
        raise ValueError(f'suit: {len(bad)} edges not shared by two faces, e.g. '
                         f'{[tuple(round(c, 3) for c in v.co) for v in bad[0].verts]}')
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        raise ValueError(f'suit: {len(loose)} loose vertices')
    key = {tuple(round(c, 6) for c in v.co) for v in bm.verts}
    if len(key) != len(bm.verts):
        seen, dup = set(), []
        for v in bm.verts:
            k = tuple(round(c, 6) for c in v.co)
            if k in seen:
                dup.append(k)
            seen.add(k)
        raise ValueError(f'suit: {len(dup)} vertices on top of each other, e.g. {dup[:3]}')
    unmirrored = [k for k in key if (round(-k[0], 6) + 0.0, k[1], k[2]) not in key]
    if unmirrored:
        raise ValueError(f'suit: {len(unmirrored)} vertices without a mirror, e.g. {unmirrored[0]}')
    if not all(f.normal.length > 0 for f in bm.faces):
        raise ValueError('suit: degenerate face')
