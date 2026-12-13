"""A bare head for the walking pilot without a helmet (build_walker.py, bare variant).

Under the helmet and mask the seated pilot has only a face shell, open at
the back, so the bare variant gets a head of its own: a closed, symmetric
low-poly skull built from rings (12 vertices each, 30 degrees apart, 0 at
the front centre), with a nose, ears and short hair, in the Head part's frame
(origin at the neck joint, -Y forward, +Z up). The throat (build_walker.py
stand_neck) runs up into it from below.

Materials are palette categories: skin as the face's, the hair in the boots'
near-black (no palette colour of its own).
"""
import math

from mathutils import Vector

SKIN = 'VEHICLE_PILOT_SKIN'
HAIR = 'VEHICLE_PLANE_INTERIOR'

RING_N = 12
HEAD_SQUARENESS = 2.3
# Skull rings, chin to crown: (name, height, half width, depth in front of y0, depth behind it, y0).
HEAD_RINGS = (
    ('jaw', 0.035, 0.048, 0.060, 0.045, -0.035),
    ('mouth', 0.075, 0.066, 0.090, 0.085, -0.012),
    ('cheek', 0.115, 0.074, 0.105, 0.100, -0.005),
    ('brow', 0.155, 0.078, 0.108, 0.104, 0.000),
    ('forehead', 0.195, 0.075, 0.098, 0.102, 0.005),
    ('crown', 0.228, 0.056, 0.068, 0.078, 0.010),
)
CHIN_CAP = Vector((0.0, -0.022, 0.028))
CROWN_CAP = Vector((0.0, 0.012, 0.246))
# The nose: the cheek ring's front vertex pulled forward to this y.
NOSE_TIP_Y = -0.128
# Ears: boxes on the skull's sides, (x in, x out, y front, y back, z low, z high).
EAR = (0.066, 0.086, -0.004, 0.030, 0.100, 0.150)
# Hair covers every face of the skull whose centre is above HAIRLINE_Z, and at the back and
# sides (centre behind HAIR_BACK_Y) down to HAIR_NAPE_Z.
HAIRLINE_Z = 0.185
HAIR_BACK_Y = 0.035
HAIR_NAPE_Z = 0.095


def _superellipse(c, s, p):
    def f(t):
        return math.copysign(abs(t) ** (2 / p), t)
    return f(c), f(s)


def _ring(z, w, front, back, y0):
    """12 points round the skull at height z: 0 at the front centre, counting toward +x."""
    pts = []
    for k in range(RING_N):
        a = math.radians(360 / RING_N * k)
        x, y = _superellipse(math.sin(a), -math.cos(a), HEAD_SQUARENESS)
        pts.append(Vector((w * x if k not in (0, RING_N // 2) else 0.0, y0 + y * (front if y < 0 else back), z)))
    return pts


def bare_head_faces():
    """The bare head as faces: lists of (corners, material name), each face wound outward."""
    rings = [_ring(z, w, f, b, y0) for _name, z, w, f, b, y0 in HEAD_RINGS]
    names = [r[0] for r in HEAD_RINGS]
    rings[names.index('cheek')][0].y = NOSE_TIP_Y
    centre = Vector((0.0, 0.0, 0.14))
    faces = []

    def add(corners, material):
        # Wind outward: away from the head's centre (the ears' boxes from their own).
        mid = sum(corners, Vector()) / len(corners)
        n = (corners[1] - corners[0]).cross(corners[2] - corners[1])
        if n.dot(mid - material[1]) < 0:
            corners = corners[::-1]
        faces.append((corners, material[0]))

    def skull_material(corners):
        mid = sum(corners, Vector()) / len(corners)
        if mid.z > HAIRLINE_Z or (mid.y > HAIR_BACK_Y and mid.z > HAIR_NAPE_Z):
            return HAIR
        return SKIN

    n = RING_N
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            quad = [a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]]
            add(quad, (skull_material(quad), centre))
    for k in range(n):
        tri = [rings[0][(k + 1) % n], rings[0][k], CHIN_CAP]
        add(tri, (SKIN, centre))
        tri = [rings[-1][k], rings[-1][(k + 1) % n], CROWN_CAP]
        add(tri, (HAIR, centre))
    x0, x1, y0, y1, z0, z1 = EAR
    for sx in (1, -1):
        c = [Vector((sx * x, y, z)) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
        ear_centre = sum(c, Vector()) / 8
        # The box's six sides by corner index (x, y, z bits).
        for side in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
            add([c[i] for i in side], (SKIN, ear_centre))
    return faces
