"""A bare head for the walking pilot without a helmet (build_walker.py, bare variant).

Under the helmet and mask the seated pilot has only a face shell, open at
the back, so the bare variant gets a head of its own, in the Head part's frame
(origin at the neck joint, -Y forward, +Z up):

- a closed, symmetric low-poly skull built from rings (16 vertices each,
  22.5 degrees apart, 0 at the front centre), with sunken eye sockets under a
  brow ridge;
- short hair: a shell standing off the skull (see _raise_hair);
- a nose, eyes (whites and pupils), brows, a mouth and ears: small closed
  pieces set into the skull.

The throat (build_walker.py stand_neck) runs up into it from below.

Materials are palette categories: skin as the face's, the eyes' whites in the
helmet's light grey, and hair, brows, pupils and mouth in the boots' near-black
(none of these has a palette colour of its own).
"""
import math

from mathutils import Vector

SKIN = 'VEHICLE_PILOT_SKIN'
HAIR = 'VEHICLE_PLANE_INTERIOR'
DARK = 'VEHICLE_PLANE_INTERIOR'
EYE_WHITE = 'VEHICLE_PILOT_HELMET'

RING_N = 16
HEAD_SQUARENESS = 2.3
# Skull rings, chin to crown: (name, height, half width, depth in front of y0, depth behind it, y0).
HEAD_RINGS = (
    ('chin', 0.035, 0.048, 0.060, 0.045, -0.035),
    ('jaw', 0.055, 0.060, 0.080, 0.070, -0.020),
    ('mouth', 0.075, 0.066, 0.092, 0.085, -0.014),
    ('nose', 0.098, 0.071, 0.100, 0.096, -0.008),
    ('cheek', 0.120, 0.076, 0.104, 0.102, -0.004),
    ('eye', 0.140, 0.077, 0.104, 0.104, 0.000),
    ('brow', 0.160, 0.078, 0.110, 0.105, 0.000),
    ('forehead', 0.190, 0.075, 0.100, 0.103, 0.005),
    ('upper', 0.214, 0.066, 0.084, 0.092, 0.008),
    ('crown', 0.234, 0.046, 0.056, 0.066, 0.010),
)
CHIN_CAP = Vector((0.0, -0.022, 0.028))
CROWN_CAP = Vector((0.0, 0.012, 0.248))
# The eye sockets: the eye ring's vertices this many steps either side of the front centre are set back.
EYE_SOCKET_STEPS = (1, 2)
EYE_SOCKET_M = 0.006
# Eyes: flat patches, one-sided, EYE_OUT_M proud of the socket, three faces each. Centre (x, z); the
# outline a diamond (inner, outer half widths; half heights up, down) cut flat above and below the
# iris, the dark band across its middle (half width); the white the two points either side of it.
EYE_CENTRE = (0.033, 0.140)
EYE_HALF_W = (0.013, 0.012)
EYE_HALF_H = (0.0065, 0.0055)
EYE_OUT_M = 0.0025
IRIS_HALF_W = 0.0051
# Brows: flat dark bars on the brow ridge, from (x, z) inner to outer, this tall, this far proud of it.
BROW = ((0.014, 0.151), (0.050, 0.155))
BROW_HALF_H = 0.003
BROW_OUT_M = 0.003
# The mouth: a dark slit, half width, bottom and top (z), this far proud of the face, in two halves
# so it follows the face's curve.
MOUTH = (0.020, 0.071, 0.076)
MOUTH_OUT_M = 0.002
# The nose: one flat front and two flat sides, by cross-sections from up on the forehead (flush with
# it, so the nose rises out of it without a step) to the tip, then back under the tip into the lip. A
# section: (z, the front's half width, how far it stands proud of the face (m), the x where the side
# runs into the face). The top and lip sections and the sides sink into the face. Under the tip the
# middle is skin and the sides are the nostrils.
NOSE_SECTIONS = (
    (0.172, 0.005, 0.0, 0.011),
    (0.099, 0.010, 0.018, 0.019),
    (0.094, 0.006, -0.002, 0.015),
)
NOSE_SIDE_IN_M = 0.003
# Ears: boxes on the skull's sides, (x in, x out, y front, y back, z low, z high).
EAR = (0.066, 0.086, -0.004, 0.030, 0.100, 0.150)
# Hair: a face of the skull is hair when its centre is above the hairline's height (m) there, by
# degrees round from the front centre: across the top of the forehead, back over the temples and
# above the ears, then behind the ears and down to the nape.
HAIRLINE = ((45, 0.195), (115, 0.170), (180, 0.100))
# The hair is a shell standing off the skull (m): thin at the hairline, fuller on the crown, with
# a lip round its edge.
HAIR_THICK_EDGE_M = 0.004
HAIR_THICK_TOP_M = 0.016
HAIR_FULL_FROM_Z = 0.19
HAIR_FULL_AT_Z = 0.25
# Away from this point the shell stands off: a little behind the face, so the back of the head is fuller.
HAIR_CENTRE = Vector((0.0, 0.010, 0.125))


def _superellipse(c, s, p):
    def f(t):
        return math.copysign(abs(t) ** (2 / p), t)
    return f(c), f(s)


def _ring(z, w, front, back, y0):
    """RING_N points round the skull at height z: 0 at the front centre, counting toward +x."""
    pts = []
    for k in range(RING_N):
        a = math.radians(360 / RING_N * k)
        x, y = _superellipse(math.sin(a), -math.cos(a), HEAD_SQUARENESS)
        pts.append(Vector((w * x if k not in (0, RING_N // 2) else 0.0, y0 + y * (front if y < 0 else back), z)))
    return pts


def _front_y(ring, x):
    """The skull's front surface y on `ring` at x >= 0, between its front vertices."""
    front = ring[:RING_N // 4 + 1]
    for p, q in zip(front, front[1:]):
        if p.x <= x <= q.x:
            t = (x - p.x) / (q.x - p.x)
            return p.y + (q.y - p.y) * t
    return front[-1].y


def bare_head_faces(hair=True):
    """The bare head as faces: lists of (corners, material name), each face wound outward.

    hair=False leaves the hair, and the skull's crown under it, out: for the head
    under a helmet, which hides them and which they would poke through."""
    rings = [_ring(z, w, f, b, y0) for _name, z, w, f, b, y0 in HEAD_RINGS]
    ring = dict(zip((r[0] for r in HEAD_RINGS), rings))
    for k in EYE_SOCKET_STEPS:
        for v in (ring['eye'][k], ring['eye'][-k]):
            v.y += EYE_SOCKET_M
    centre = Vector((0.0, 0.0, 0.14))
    faces = []

    def add(corners, material, inside):
        # Wind outward: away from a point inside the piece.
        mid = sum(corners, Vector()) / len(corners)
        n = (corners[1] - corners[0]).cross(corners[2] - corners[1])
        if n.dot(mid - inside) < 0:
            corners = corners[::-1]
        faces.append((corners, material))

    def skull_material(quad):
        mid = sum(quad, Vector()) / len(quad)
        deg = math.degrees(math.atan2(abs(mid.x), -(mid.y - 0.005)))
        line = next(z for upto, z in HAIRLINE if deg <= upto)
        return HAIR if mid.z > line else SKIN

    n = RING_N
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            quad = [a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]]
            add(quad, skull_material(quad), centre)
    for k in range(n):
        add([rings[0][(k + 1) % n], rings[0][k], CHIN_CAP], SKIN, centre)
        add([rings[-1][k], rings[-1][(k + 1) % n], CROWN_CAP], HAIR, centre)
    faces[:] = _raise_hair(faces) if hair else [f for f in faces if f[1] != HAIR]

    def solid(corners, sides, material):
        inside = sum(corners, Vector()) / len(corners)
        for side in sides:
            add([corners[i] for i in side], material, inside)

    # Boxes by 8 corners, indexed by (x, y, z) bits.
    box_sides = ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3))
    ex, ez = EYE_CENTRE
    for sx in (1, -1):
        def m(v):
            return Vector((sx * v.x, v.y, v.z))
        # Ears.
        x0, x1, y0, y1, z0, z1 = EAR
        solid([Vector((sx * x, y, z)) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)], box_sides, SKIN)
        # The eye: the diamond's inner, bottom, outer and top corners; the iris's sides cut its edges,
        # and its top and bottom join the cuts straight, leaving off the diamond's top and bottom points.
        def front(x, z):
            return Vector((sx * x, _front_y(ring['eye'], x) - EYE_OUT_M, z))
        (iw, ow), (uh, dh) = EYE_HALF_W, EYE_HALF_H
        inner, bottom, outer, top = (ex - iw, ez), (ex, ez - dh), (ex + ow, ez + 0.001), (ex, ez + uh)

        def cut(p, q, x):
            t = (x - p[0]) / (q[0] - p[0])
            return front(x, p[1] + (q[1] - p[1]) * t)
        w = IRIS_HALF_W
        ib, it = cut(inner, bottom, ex - w), cut(inner, top, ex - w)
        ob, ot = cut(outer, bottom, ex + w), cut(outer, top, ex + w)
        behind = Vector((sx * ex, _front_y(ring['eye'], ex) + 0.01, ez))
        add([front(*inner), ib, it], EYE_WHITE, behind)
        # Its top and bottom straight across, but on the socket's surface at the middle too, which
        # dips back between the cuts: a straight edge across would sink into the face.
        mb, mt = front(ex, (ib.z + ob.z) / 2), front(ex, (it.z + ot.z) / 2)
        add([ib, mb, ob, ot, mt, it], DARK, behind)
        add([front(*outer), ot, ob], EYE_WHITE, behind)
        # The brow.
        quad = []
        for x, z, dz in ((BROW[0][0], BROW[0][1], -1), (BROW[1][0], BROW[1][1], -1), (BROW[1][0], BROW[1][1], 1),
                         (BROW[0][0], BROW[0][1], 1)):
            quad.append(Vector((sx * x, _front_y(ring['brow'], x) - BROW_OUT_M, z + dz * BROW_HALF_H)))
        add(quad, DARK, Vector((sx * 0.032, 0.0, 0.153)))
    # The mouth: a slit across the face, following its curve back at the corners.
    hw, mz0, mz1 = MOUTH
    cols = []
    for x in (-hw, 0.0, hw):
        yf = _front_y(ring['mouth'], abs(x)) - MOUTH_OUT_M
        # Front bottom, front top, back top, back bottom: once round the slit's section.
        cols.append([Vector((x, yf, mz0)), Vector((x, yf, mz1)), Vector((x, yf + 0.008, mz1)), Vector((x, yf + 0.008, mz0))])
    inside = Vector((0.0, cols[1][0].y + 0.004, (mz0 + mz1) / 2))
    for c, d in zip(cols, cols[1:]):
        for i in range(4):
            j = (i + 1) % 4
            seg_inside = Vector(((c[0].x + d[0].x) / 2, inside.y, inside.z))
            add([c[i], c[j], d[j], d[i]], DARK, seg_inside)
    add(list(cols[0]), DARK, inside)
    add(list(cols[-1]), DARK, inside)
    # The nose: an open surface whose edges are inside the head.
    zs = [r[1] for r in HEAD_RINGS]

    def face_y(x, z):
        # The face's front at (x, z): between the rings above and below.
        i = max(j for j, rz in enumerate(zs) if rz <= z)
        lo, hi = rings[i], rings[i + 1]
        t = (z - zs[i]) / (zs[i + 1] - zs[i])
        return _front_y(lo, x) * (1 - t) + _front_y(hi, x) * t
    nose_inside = Vector((0.0, -0.095, 0.115))
    sections = []
    for z, front_x, out, side_x in NOSE_SECTIONS:
        # Right side, right front corner, left front corner, left side. The front corners stand out
        # alike, so the front stays flat (and symmetric).
        y = face_y(front_x, z) - out
        sections.append([Vector((side_x, face_y(side_x, z) + NOSE_SIDE_IN_M, z)), Vector((front_x, y, z)),
                         Vector((-front_x, y, z)), Vector((-side_x, face_y(side_x, z) + NOSE_SIDE_IN_M, z))])
    for band, (a, b) in enumerate(zip(sections, sections[1:])):
        underside = band == len(sections) - 2
        for k in range(3):
            mat = DARK if underside and k != 1 else SKIN
            add([a[k], a[k + 1], b[k + 1], b[k]], mat, nose_inside)
    return faces


def _raise_hair(faces):
    """The hair faces lifted off the skull into a shell, its edge joined back down by a lip.

    Faces share their corners as the same Vector objects, so a corner's identity says which faces
    meet there. Each hair face moves to the shell; each edge between a hair face and a skin face
    gets a quad from the skull up to the shell, wound to match both."""
    hair = [c for c, m in faces if m == HAIR]
    edge_faces = {}
    for corners, _m in faces:
        for a, b in zip(corners, corners[1:] + corners[:1]):
            edge_faces.setdefault(frozenset((id(a), id(b))), []).append(corners)
    hair_ids = {id(c) for c in hair}
    lifted = {}

    def lift(v):
        if id(v) not in lifted:
            t = min(max((v.z - HAIR_FULL_FROM_Z) / (HAIR_FULL_AT_Z - HAIR_FULL_FROM_Z), 0.0), 1.0)
            thick = HAIR_THICK_EDGE_M + (HAIR_THICK_TOP_M - HAIR_THICK_EDGE_M) * t * (2 - t)
            lifted[id(v)] = v + (v - HAIR_CENTRE).normalized() * thick
        return lifted[id(v)]

    out = [(c, m) for c, m in faces if m != HAIR]
    for corners in hair:
        out.append(([lift(v) for v in corners], HAIR))
        for a, b in zip(corners, corners[1:] + corners[:1]):
            if not all(id(f) in hair_ids for f in edge_faces[frozenset((id(a), id(b)))]):
                out.append(([a, b, lift(b), lift(a)], HAIR))
    return out
