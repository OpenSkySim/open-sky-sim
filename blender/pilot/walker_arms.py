"""The walking pilot's arms: build_walker.py calls remodel_arms() on its copy of pilot.blend.

pilot.blend itself (the ejection-seat pilot) is never saved with these
changes: build_walker.py saves its result as pilot_walk.blend.

The seated pilot's sleeves are made for sitting: bulky, the left forearm
about 15 cm short of the right. So, still seated:

1. The left glove moves forward along the forearm to where an arm as long as
   the right one puts it.
2. The Suit's sleeves are cut off at the shoulder (the plane through the
   shoulder joint square to the upper arm): the part of the raglan sleeve
   over the shoulder stays, its cut left open.
3. A new arm grows out of that cut, part of the Suit mesh: a tube whose
   first ring is the cut itself, so sleeve and arm are one surface. It is full
   under the shoulder, narrows to the elbow, is full again below it and
   narrows to the wrist inside the glove, with rings close round the elbow so
   the skinned arm (build_walker.py) bends there smoothly.

Same frame as the pilot: origin = eye point, -Y forward, +Z up, metres. The
joints must match SEATED_JOINTS in build_walker.py.
"""
import bmesh
import bpy
from mathutils import Vector

JOINTS = {
    'shoulder_L': Vector((0.19, 0.15, -0.25)), 'shoulder_R': Vector((-0.19, 0.15, -0.25)),
    'elbow_L': Vector((0.27, 0.04, -0.53)), 'elbow_R': Vector((-0.27, 0.04, -0.53)),
    # Glove centres: the left hand on the throttle, the right on the stick.
    'hand_L': Vector((0.32, -0.29, -0.41)), 'hand_R': Vector((-0.09, -0.25, -0.58)),
}
# Where pilot.blend has the left glove, before step 1.
SEATED_HAND_L = Vector((0.30, -0.15, -0.46))

# The arm's rings past the shoulder cut: (bone, distance along it from its
# start (m), or from its end when negative, radius (m)). 'elbow' is the
# ring in the elbow's bisecting plane.
RINGS = (
    ('upper', 0.03, 0.056),   # still mostly the shoulder cut's shape (see SHOULDER_TAPER_M)
    ('upper', 0.07, 0.054),   # deltoid and biceps
    ('upper', 0.15, 0.050),
    ('upper', -0.05, 0.045),
    ('elbow', 0.0, 0.043),
    ('fore', 0.05, 0.042),
    ('fore', 0.13, 0.038),    # the forearm's fullest
    ('fore', -0.0, 0.030),    # the wrist, inside the glove
)
WRIST_IN_GLOVE_M = 0.05  # the wrist sits this far back from the glove's centre
# Down the upper arm from the cut, its rings turn from the cut's own lopsided shape into round, over this length (m).
SHOULDER_TAPER_M = 0.10
# Vertex attribute on the Suit: +1 / -1 for the left / right sleeve's shoulder piece and arm, 0 elsewhere.
ARM_LAYER = 'arm_side'


def islands(bm):
    """The mesh's connected shells, as lists of vertices."""
    seen, out = set(), []
    for v in bm.verts:
        if v in seen:
            continue
        island, stack = [], [v]
        seen.add(v)
        while stack:
            u = stack.pop()
            island.append(u)
            for e in u.link_edges:
                w = e.other_vert(u)
                if w not in seen:
                    seen.add(w)
                    stack.append(w)
        out.append(island)
    return out


def centre(island):
    return sum((v.co for v in island), Vector()) / len(island)


def edit_world(name, fn):
    """Run fn(bm) on object name's mesh, in world coordinates."""
    ob = bpy.data.objects[name]
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.transform(ob.matrix_world)
    fn(bm)
    bm.transform(ob.matrix_world.inverted())
    bm.normal_update()
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def move_left_glove(bm):
    shift = JOINTS['hand_L'] - SEATED_HAND_L
    for island in islands(bm):
        c = centre(island)
        if c.x > 0.12 and -0.7 < c.z < -0.3:
            for v in island:
                v.co += shift


def cut_loop(bm, co, no, sx):
    """The open loop the sleeve cut left on this side, ordered round the arm."""
    edges = [e for e in bm.edges if e.is_boundary
             and all(abs((v.co - co).dot(no)) < 1e-4 and v.co.x * sx > 0 for v in e.verts)]
    loop = [edges[0].verts[0]]
    left = set(edges)
    while left:
        e = next(e for e in left if loop[-1] in e.verts)
        left.discard(e)
        w = e.other_vert(loop[-1])
        if w is not loop[0]:
            loop.append(w)
    return loop


def trim_sleeves_and_grow_arms(bm):
    """Cut each sleeve at the shoulder, keep the part over the shoulder, and grow the new arm out of the cut."""
    arm = bm.verts.layers.int.new(ARM_LAYER)
    for s, sx in (('L', 1), ('R', -1)):
        co = JOINTS['shoulder_' + s]
        no = (JOINTS['elbow_' + s] - co).normalized()
        sleeve = next(i for i in islands(bm) if centre(i).x * sx > 0.06 and centre(i).z > -0.5)
        geom = sleeve + list({e for v in sleeve for e in v.link_edges}) \
            + list({f for v in sleeve for f in v.link_faces})
        res = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no)
        verts = set(sleeve) | {g for g in res['geom'] if isinstance(g, bmesh.types.BMVert)}
        bmesh.ops.delete(bm, geom=[v for v in verts if v.is_valid and (v.co - co).dot(no) > 1e-4], context='VERTS')
        loop = cut_loop(bm, co, no, sx)
        for v in [v for v in verts if v.is_valid] + grow_arm(bm, s, loop):
            v[arm] = sx
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def grow_arm(bm, s, loop):
    """Tube from the socket's loop to the wrist: each ring keeps the loop's vertex angles round the arm. Returns its new vertices."""
    j = JOINTS
    sh, el, hand = j['shoulder_' + s], j['elbow_' + s], j['hand_' + s]
    wrist = hand - (hand - el).normalized() * WRIST_IN_GLOVE_M
    up, fore = (el - sh).normalized(), (wrist - el).normalized()
    c0 = sum((v.co for v in loop), Vector()) / len(loop)
    # Each loop vertex's direction from the arm's axis.
    dirs = [((v.co - c0) - up * (v.co - c0).dot(up)).normalized() for v in loop]
    elbow_no = (up + fore).normalized()
    rot_fore = up.rotation_difference(fore)
    rings = [loop]
    for bone, d, r in RINGS:
        if bone == 'upper' and 0 < d < SHOULDER_TAPER_M:
            t = d / SHOULDER_TAPER_M
            f = t * t * (3 - 2 * t)
            c = sh + up * d
            rings.append([bm.verts.new((v.co + up * d) * (1 - f) + (c + dv * r) * f) for v, dv in zip(loop, dirs)])
            continue
        if bone == 'upper':
            c, rot = (sh + up * d) if d > 0 else (el + up * d), None
        elif bone == 'elbow':
            # The upper arm's ring slid along it onto the bisecting plane (a mitre), so the bend keeps its girth.
            rings.append([bm.verts.new(el + dv * r - up * (dv * r).dot(elbow_no) / up.dot(elbow_no)) for dv in dirs])
            continue
        else:
            c, rot = (el + fore * d) if d > 0 else (wrist + fore * d), rot_fore
        # A ring square to its bone.
        rings.append([bm.verts.new(c + (rot @ dv if rot else dv) * r) for dv in dirs])
    n = len(loop)
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            k2 = (k + 1) % n
            bm.faces.new((a[k], a[k2], b[k2], b[k]))
    # Close the wrist (inside the glove).
    end = bm.verts.new(sum((v.co for v in rings[-1]), Vector()) / n)
    for k in range(n):
        bm.faces.new((rings[-1][k], rings[-1][(k + 1) % n], end))
    return [v for r in rings[1:] for v in r] + [end]


def remodel_arms():
    edit_world('PaddingGlovesBoots', move_left_glove)
    edit_world('Suit', trim_sleeves_and_grow_arms)
