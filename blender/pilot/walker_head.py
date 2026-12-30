"""A bare head for the pilot figure (build_walker.py), in the Head part's frame (origin at the neck
joint, -Y forward, +Z up).

Under the helmet and mask the seated pilot has only a face shell, open at the back, so the figure
has a head of its own, low-poly and symmetric (the right half, +x, is laid out and
mirrored). Its skin is shaded smooth (build_walker.py smooth_skin), its hair flat:

- the face, FACE_ROWS: rows of points from the jaw line up to the hairline, each from the middle
  of the face round to the ear, laid along its features (lips, nose, eye sockets, brow ridge,
  cheekbones, jaw);
- the skull behind the ears and over the top, from a few coarse rings (SKULL_RINGS);
- short hair with temples and sideburns: a smooth shell standing off the skull (_raise_hair);
- eyes with lids, set into the sockets, and ears.

The throat (build_walker.py stand_neck) runs up into it from below.

The helmet, its lining, the caps and the ear defenders (crewDress.ts) are cut to this skull's outline
and hair: keep SKULL_RINGS and the hair's height when the face changes.

Materials: the skin is the palette's; the rest are plain colours ('#rrggbb', as they look at noon,
models.ts rawColorFor), which the game takes to night as it does the crew's clothes.
"""
import math

from mathutils import Vector

SKIN = 'VEHICLE_PILOT_SKIN'
# Skin in shadow: eyelids, inside the ears.
SKIN_SHADE = '#b98d72'
# Under the nose: a light shade only, so that its tip shows from the front.
NOSE_UNDER = '#bd9279'
LIPS = '#c0927b'
MOUTH = '#8a6150'
HAIR = '#3a2d23'
BROW = '#3b2f26'
EYE_WHITE = '#c9c2b8'
IRIS = '#54483c'
PUPIL = '#2a221d'

RING_N = 16
HEAD_SQUARENESS = 2.3
# The skull's outline, chin to crown: (height, half width, depth in front of y0, depth behind it, y0).
SKULL_RINGS = (
    (0.035, 0.048, 0.060, 0.045, -0.035),
    (0.055, 0.060, 0.080, 0.070, -0.020),
    (0.075, 0.066, 0.092, 0.085, -0.014),
    (0.098, 0.071, 0.100, 0.096, -0.008),
    (0.120, 0.076, 0.104, 0.102, -0.004),
    (0.140, 0.077, 0.104, 0.104, 0.000),
    (0.160, 0.078, 0.110, 0.105, 0.000),
    (0.190, 0.075, 0.100, 0.103, 0.005),
    (0.214, 0.066, 0.084, 0.092, 0.008),
    (0.234, 0.046, 0.056, 0.066, 0.010),
    (0.244, 0.025, 0.031, 0.037, 0.011),
)
# The back of the head has rings at these heights only; the last is the face's top row's.
BACK_Z = (0.058, 0.080, 0.100, 0.135, 0.170, 0.198)
# Rings right round over the face and the back.
TOP_Z = (0.214, 0.234, 0.244)
CHIN_CAP = Vector((0.0, -0.020, 0.046))
CROWN_CAP = Vector((0.0, 0.012, 0.248))

# The face's rows, jaw to hairline; in each, points (x, y, z) in mm from the middle of the face (0)
# to the ear (7). By column: 1 the nose's ridge and the lips' bow, 2 the nose's wing and the brow's
# inner end, 3 the mouth's corner and the eye's inner one, 4 the eye's outer corner, 5 the cheekbone
# and temple, 6 the jaw's angle and the sideburn's front, 7 the ear.
FACE_ROWS = (
    ('jaw', ((0, -82, 30), (10, -81, 30), (20, -76, 31), (31, -66, 34), (42, -50, 40), (52, -30, 48), (60, -8, 58), (66, 12, 74))),
    ('chin', ((0, -94.5, 39), (11, -93, 39), (22, -87.5, 40), (35, -75.5, 44), (48, -57.5, 51), (59, -35, 60), (66.5, -10, 71), (70, 12, 84))),
    ('crease', ((0, -96, 55), (9, -95.3, 55), (20, -91.5, 56), (33, -82, 60), None, None, None, None)),
    ('lip_low', ((0, -97.6, 68.2), (7, -97.3, 68.2), (14, -94.6, 69.5), (21, -90, 72.7), None, None, None, None)),
    ('lip_full', ((0, -98.9, 70.9), (7, -98.5, 70.9), (14, -95.2, 71.7), (21.2, -90, 73.3), (49, -69, 79), (64, -42, 85), (72, -11, 95), (74.5, 12, 106))),
    ('mouth_low', ((0, -98.3, 74), (7, -97.9, 74), (14, -94.9, 74), (21.4, -90, 73.9), None, None, None, None)),
    ('mouth_up', ((0, -98.4, 74.8), (7, -98, 74.8), (14, -95, 74.8), (21.4, -90, 74.4), None, None, None, None)),
    ('lip_up', ((0, -100.2, 78), (6, -99.8, 78.4), (13, -96, 77.4), (21.2, -90.2, 74.9), None, None, None, None)),
    ('nose_base', ((0, -106, 97.5), (3, -105, 97.5), (7.5, -99, 97.5), (12.5, -93.5, 96), (48.5, -76, 97), (65.5, -49.5, 102), (73.5, -12, 107), (75.5, 12, 117))),
    ('nose_under', ((0, -113.5, 99.5), (3.4, -112, 99.6), (7.8, -102.5, 99.6), (12.4, -93, 99.5), None, None, None, None)),
    ('nose_tip', ((0, -118, 104.5), (3.3, -115.8, 104.5), (7.8, -104, 104), (12.6, -92.4, 104), None, None, None, None)),
    ('cheek', ((0, -112.6, 125), (3.4, -110.8, 125), (8, -101.5, 124), (15, -90.5, 120), (48.5, -79.5, 118), (66, -54.5, 121), (76.5, -14, 126), (76.5, 12, 131))),
    ('socket_low', ((0, -112, 136), (4, -110, 136), (10.5, -97, 134), (20, -86.3, 131), (47, -80.5, 132), (65, -56.5, 140), (77, -14, 143), (77, 12, 144))),
    ('socket_top', ((0, -109, 146), (5, -108, 146), (11.5, -98.5, 146.5), (20, -86, 147), (47, -80.5, 147), (63.5, -60, 150), (77, -14, 152), (77, 12, 152))),
    ('brow', ((0, -110, 154), (6, -110.5, 153.5), (13.5, -109.5, 151.5), (28, -104.5, 154), (47, -91.5, 155), (59, -75.5, 153), (77, -14, 160), (77, 12, 160))),
    ('brow_top', ((0, -109, 162), (6, -109, 161.5), (14, -109, 158), (28, -104, 160.5), (47, -91.5, 160.5), (59.5, -75.5, 155), (77, -14, 168), (77, 12, 168))),
    ('forehead', ((0, -99, 181), (10, -98.5, 181), (20, -96.5, 181), (32, -91, 181), (46, -80, 180), (60, -60, 178), (75, -15, 181), (76, 12, 181))),
    ('hairline', ((0, -91, 195.5), (10, -90, 196), (20, -87, 198.5), (32, -80, 201), (45, -70.5, 198.5), (58, -53, 194), (72, -14, 198), (73.5, 12, 198))),
)
# Faces between two rows, by the lower row's name and the column they start at, in other than skin.
FACE_COLOURS = {
    ('lip_low', 0): LIPS, ('lip_low', 1): LIPS, ('lip_low', 2): LIPS,
    ('lip_full', 0): LIPS, ('lip_full', 1): LIPS, ('lip_full', 2): LIPS,
    ('mouth_low', 0): MOUTH, ('mouth_low', 1): MOUTH, ('mouth_low', 2): MOUTH,
    ('mouth_up', 0): LIPS, ('mouth_up', 1): LIPS, ('mouth_up', 2): LIPS,
    ('nose_base', 0): NOSE_UNDER, ('nose_base', 1): NOSE_UNDER, ('nose_base', 2): NOSE_UNDER,
    ('brow', 2): BROW, ('brow', 3): BROW, ('brow', 4): BROW,
    # The temples and the sideburns.
    ('forehead', 6): HAIR, ('brow_top', 6): HAIR, ('brow', 6): HAIR, ('socket_top', 6): HAIR,
}
# Faces the hair's edge crosses slantwise: only the half up and toward the ear is hair.
HAIR_SLANTS = {('forehead', 5), ('socket_low', 6)}
# The cheek, from this column out, has only these rows up to the eyes.
CHEEK_COLUMN = 4
CHEEK_ROWS = ('jaw', 'chin', 'lip_full', 'nose_base', 'cheek')
# The back of the head is hair above this height just behind the ear, and above this from there round.
HAIR_BACK_Z = (0.135, 0.100)

# The eye, a ball set into the socket: its middle, its size (m).
EYE = Vector((0.0325, -0.0720, 0.1395))
EYE_R = 0.0180
# Its opening, (x, z) from the middle in mm: the corners, and the lids' edges between them.
EYE_IN, EYE_OUT = (-12.5, -1.4), (13.2, 0.4)
EYE_UP = ((-4.4, 2.9), (4.8, 3.2))
EYE_DOWN = ((-3.6, -3.5), (4.2, -3.3))
IRIS_HALF_W = 5.4
PUPIL_SHARE = 0.40
# The lids stand this far off the ball, and go this far up and down to their creases (mm).
LID_M = 0.0014
LID_UP = ((-14.0, 0.2), (-4.8, 7.4), (5.2, 7.8), (15.4, 2.2))
LID_DOWN = ((-14.0, -2.8), (-4.0, -7.6), (4.2, -7.6), (14.8, -1.8))
# How far back into the socket the creases run (m).
LID_BACK_M = 0.007

# The ear's outline from its front top, (y, z) in mm, going back and down; how far it stands out
# from the head at the front and per mm further back; its hollow.
EAR = ((0, 147), (11, 156), (23, 151), (26, 138), (17, 114), (6, 102), (-1, 113))
EAR_X = 0.0785
EAR_SLOPE = 0.50
EAR_HOLLOW = 0.58
EAR_HOLLOW_M = 0.005

# The hair is a shell standing off the skull (m): thin at the hairline and the sides, fuller on the
# crown, with a lip round its edge.
HAIR_THICK_EDGE_M = 0.003
HAIR_THICK_TOP_M = 0.013
HAIR_FULL_FROM_Z = 0.165
HAIR_FULL_AT_Z = 0.245
# Away from this point the shell stands off: a little behind the face, so the back of the head is fuller.
HAIR_CENTRE = Vector((0.0, 0.010, 0.125))


def _superellipse(c, s, p):
    def f(t):
        return math.copysign(abs(t) ** (2 / p), t)
    return f(c), f(s)


def _half_ring(z):
    """The skull's outline at height z from its front centre (0) round +x to the back centre (RING_N / 2)."""
    i = max(j for j in range(len(SKULL_RINGS) - 1) if SKULL_RINGS[j][0] <= z)
    lo, hi = SKULL_RINGS[i], SKULL_RINGS[i + 1]
    t = (z - lo[0]) / (hi[0] - lo[0])
    w, front, back, y0 = (a + (b - a) * t for a, b in zip(lo[1:], hi[1:]))
    pts = []
    for k in range(RING_N // 2 + 1):
        a = math.radians(360 / RING_N * k)
        x, y = _superellipse(math.sin(a), -math.cos(a), HEAD_SQUARENESS)
        pts.append(Vector((w * x if k not in (0, RING_N // 2) else 0.0, y0 + y * (front if y < 0 else back), z)))
    return pts


def _zip(a, b):
    """Triangles between two lines of points side by side, of any number each: always the shorter
    of the two ways on. Wound as a[i], a[i + 1], b[j]."""
    i = j = 0
    tris = []
    while i < len(a) - 1 or j < len(b) - 1:
        on_a = j == len(b) - 1 or (i < len(a) - 1 and (a[i + 1] - b[j]).length <= (b[j + 1] - a[i]).length)
        if on_a:
            tris.append([a[i], a[i + 1], b[j]])
            i += 1
        else:
            tris.append([a[i], b[j + 1], b[j]])
            j += 1
    return tris


def _skull_half():
    """The right half of the head without eyes and ears, wound outward; corners shared by identity."""
    faces = []
    rows = [[p and Vector(p) / 1000 for p in pts] for _name, pts in FACE_ROWS]
    names = [name for name, _pts in FACE_ROWS]
    def quad(low, high, c):
        a, b, across, up = low[1][c], low[1][c + 1], high[1][c + 1], high[1][c]
        if (low[0], c) in HAIR_SLANTS:
            return [([a, b, up], SKIN), ([b, across, up], HAIR)]
        mat = FACE_COLOURS.get((low[0], c), SKIN)
        # On the cheek, cut along the diagonal that stands out, so that it is smooth, not streaked.
        if c >= CHEEK_COLUMN and (across - a).cross(up - b).dot(b - a) < 0:
            return [([a, b, up], mat), ([b, across, up], mat)]
        return [([a, b, across], mat), ([a, across, up], mat)]
    # Between two rows, column by column. Below the eyes the cheek has fewer rows than the middle of
    # the face, with a strip between the two.
    named = list(zip(names, rows))
    cheek = [named[names.index(name)] for name in CHEEK_ROWS]
    top = names.index(CHEEK_ROWS[-1])
    for r, (low, high) in enumerate(zip(named, named[1:])):
        for c in range(CHEEK_COLUMN - 1 if r < top else 7):
            faces.extend(quad(low, high, c))
    for low, high in zip(cheek, cheek[1:]):
        for c in range(CHEEK_COLUMN, 7):
            faces.extend(quad(low, high, c))
    for tri in _zip([row[CHEEK_COLUMN] for _n, row in cheek], [row[CHEEK_COLUMN - 1] for row in rows[:top + 1]]):
        faces.append((tri, SKIN))
    rows = [row for name, row in named[:top] if name in CHEEK_ROWS] + rows[top:]
    ear = [row[7] for row in rows]
    top_row = rows[-1]
    # The back: from the ear line round to the back's middle.
    back = [_half_ring(z)[RING_N // 4 + 1:] for z in BACK_Z]

    def back_hair(face, z):
        return HAIR if sum(v.z for v in face) / len(face) > z else SKIN
    for t in _zip([ring[0] for ring in back], ear):
        faces.append((t, back_hair(t, HAIR_BACK_Z[0])))
    for lo, hi in zip(back, back[1:]):
        for k in range(len(lo) - 1):
            quad = [lo[k], lo[k + 1], hi[k + 1], hi[k]]
            faces.append((quad, back_hair(quad, HAIR_BACK_Z[1])))
    # Over the top.
    below = top_row + back[-1]
    for z in TOP_Z:
        ring = _half_ring(z)
        faces.extend((t, HAIR) for t in _zip(below, ring))
        below = ring
    faces.extend(([a, b, CROWN_CAP], HAIR) for a, b in zip(below, below[1:]))
    # The underside, jaw line to throat.
    under = rows[0] + back[0]
    faces.extend(([b, a, CHIN_CAP], SKIN) for a, b in zip(under, under[1:]))
    return faces


def _on_eye(p, out=0.0, back=0.0):
    x, z = p[0] / 1000, p[1] / 1000
    r = EYE_R + out
    return EYE + Vector((x, back - math.sqrt(max(r * r - x * x - z * z, 0.0)), z))


def _eye():
    """The right eye: white, iris and pupil side by side on the ball (none over another, which would
    flicker far off), and the lids round them."""
    faces = []
    rim_up = [EYE_IN, *EYE_UP, EYE_OUT]
    rim_down = [EYE_IN, *EYE_DOWN, EYE_OUT]
    iris = [(-IRIS_HALF_W, 0.2), EYE_DOWN[0], EYE_DOWN[1], (IRIS_HALF_W, 0.2), EYE_UP[1], EYE_UP[0]]
    pupil = [(x * PUPIL_SHARE, z * PUPIL_SHARE * 1.15) for x, z in iris]

    def flat(points, mat):
        faces.append(([_on_eye(p) for p in points], mat))
    flat([EYE_IN, iris[1], iris[0]], EYE_WHITE)
    flat([EYE_IN, iris[0], iris[5]], EYE_WHITE)
    flat([EYE_OUT, iris[3], iris[2]], EYE_WHITE)
    flat([EYE_OUT, iris[4], iris[3]], EYE_WHITE)
    for i in range(6):
        j = (i + 1) % 6
        flat([iris[i], iris[j], pupil[j], pupil[i]], IRIS)
    flat(pupil, PUPIL)

    def band(lower, upper, mat):
        for i in range(len(lower) - 1):
            faces.append(([lower[i], lower[i + 1], upper[i + 1], upper[i]], mat))
    # The upper lid: the lashes' dark edge, the lid, and its crease back into the socket.
    ball = [_on_eye(p) for p in rim_up]
    edge = [_on_eye((x, z + 0.9), LID_M) for x, z in rim_up]
    crease = [_on_eye(p, LID_M) for p in LID_UP]
    band(ball, edge, PUPIL)
    band(edge, crease, SKIN_SHADE)
    band(crease, [v + Vector((0, LID_BACK_M, 0.001)) for v in crease], SKIN_SHADE)
    # The lower lid.
    ball = [_on_eye(p) for p in rim_down]
    edge = [_on_eye((x, z - 0.5), LID_M) for x, z in rim_down]
    # It runs back into the cheek below, with no ledge to catch the light.
    crease = [_on_eye(p, LID_M, LID_BACK_M) for p in LID_DOWN]
    band(edge, ball, SKIN_SHADE)
    band(crease, edge, SKIN)
    return faces


def _ear():
    """The right ear: a rim round a hollow, standing out toward the back, and its back to the head."""
    faces = []

    def at(y, z):
        return Vector((EAR_X + EAR_SLOPE * max(y, 0) / 1000, y / 1000, z / 1000))
    my = sum(p[0] for p in EAR) / len(EAR)
    mz = sum(p[1] for p in EAR) / len(EAR)
    rim = [at(*p) for p in EAR]
    hollow = [at(my + (y - my) * EAR_HOLLOW, mz + (z - mz) * EAR_HOLLOW) for y, z in EAR]
    middle = at(my, mz) - Vector((EAR_HOLLOW_M, 0, 0))
    root = [Vector((0.070, my / 1000 + (v.y - my / 1000) * 0.7, v.z)) for v in rim]
    n = len(EAR)
    for i in range(n):
        j = (i + 1) % n
        faces.append(([rim[j], rim[i], hollow[i], hollow[j]], SKIN))
        faces.append(([hollow[j], hollow[i], middle], SKIN_SHADE))
        faces.append(([rim[i], rim[j], root[j], root[i]], SKIN))
    return faces


def _mirrored(faces):
    """The faces and their mirror images; points on the middle line are shared."""
    twins = {}

    def twin(v):
        if v.x == 0.0:
            return v
        if id(v) not in twins:
            twins[id(v)] = Vector((-v.x, v.y, v.z))
        return twins[id(v)]
    return faces + [([twin(v) for v in reversed(corners)], mat) for corners, mat in faces]


def _cut(faces):
    """Four-cornered faces as two triangles each, so that both halves of the face are cut alike."""
    out = []
    for c, mat in faces:
        out.extend((([c[0], c[1], c[2]], mat), ([c[0], c[2], c[3]], mat)) if len(c) == 4 else ((c, mat),))
    return out


def bare_head_faces(hair=True):
    """The bare head as faces: lists of (corners, material name), each face wound outward.

    hair=False leaves the hair, and the skull's crown under it, out: for the head
    under a helmet, which hides them and which they would poke through. The sideburns
    and temples are then skin."""
    skull = _mirrored(_cut(_skull_half()))
    if hair:
        skull = _raise_hair(skull)
    else:
        def bald(corners, mat):
            low = max(v.z for v in corners) <= 0.2015 and sum(v.y for v in corners) / len(corners) < 0.015
            return (corners, SKIN) if mat == HAIR and low and min(v.z for v in corners) < 0.193 else (corners, mat)
        skull = [f for f in (bald(*f) for f in skull) if f[1] != HAIR]
    return skull + _mirrored(_cut(_eye() + _ear()))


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
