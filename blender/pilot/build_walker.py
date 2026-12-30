"""Build the game's one pilot (blender/pilot/pilot_walk.blend) from pilot.blend.

Run from the repository root, then export with export_pilot_walk.py (to assets/pilot.glb):

    blender -b blender/pilot/pilot.blend -P blender/pilot/build_walker.py
    blender -b blender/pilot/pilot_walk.blend -P blender/pilot/export_pilot_walk.py

One figure for every use: it walks and stands, sits in a chair, and sits in a
cockpit (the Sit clip, in the seated pilot's frame; its ejection seat is
exported on its own by export_seat.py). Its head (walker_head.py's) comes in
parts that follow the Head bone (HEAD_FOLLOWERS): the game shows the scalp and
hair bare-headed, or the helmet, its lining, the mask and the hose.

The helmet, mask and boots are the seated pilot's (Helmet, Face,
MaskHose, PaddingGlovesBoots), stood up, the helmet over the bare head (the
seated face shell goes), and the suit and gloves are its own
(walker_body.py): the suit one closed, symmetric low-poly mesh, modelled
standing. pilot.blend is left as it is;
the result is saved as pilot_walk.blend.

1. Skeleton: the seated figure's joints (SEATED_JOINTS, measured off the
   mesh) give each bone its seated position and length, and a standing pose
   with the same bone lengths.
2. Parts: one per bone (BONES), the parts the game animates, each with its
   origin at its joint. Head, gloves and boots are rigid, the seated mesh
   moved to standing; the other parts carry only a hidden marker.
3. Body: the suit (walker_body.py), stored in the rest pose (the Rest
   clip: legs straight, arms hanging a little out from the sides). Each
   vertex follows up to three bones by weight, blended across each joint,
   and the game bends it to the parts' pose every frame
   (src/script/scene/entities/pilotBody.ts), so no joint shows. It stays
   flat-shaded.
4. The Sit clip puts the parts back where they sat in the seated pilot.

Frame: origin on the ground between the feet, -Y forward, +Z up, metres
(the glTF exporter turns that into the game's +Z forward, +Y up).

The game flattens every node's transform when it loads a model (models.ts)
and plays a clip per mesh, by node name (render/helpers.ts). So the parts are
NOT parented: the forward kinematics below poses the jointed figure in
Python, and each part is keyed with its resulting world transform. Each clip
(Rest, Idle, Walk, Run, Chair, Sit) is an NLA track of the same name on every part, which the
exporter (NLA_TRACKS mode) merges into one glTF animation per clip.

Every part is keyed on every frame of every clip (Sit is one still frame), so switching clips never
leaves a part where another clip put it.
"""
import math
import os
import sys

import bpy
import bmesh
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from walker_body import (  # noqa: E402
    ARMPIT, ARM, CROTCH_CENTRE, CROTCH_SIDE, DELTOID, LEG, ROLE_LAYER, SHOULDER, SHOULDER_TOP, TORSO, build_suit,
    triangulate_smooth,
    glove_faces)
from walker_head import HAIR, bare_head_faces  # noqa: E402

FPS = 24
OUT_BLEND = os.path.join(os.getcwd(), 'blender', 'pilot', 'pilot_walk.blend')

# Moved rigidly with a bone (head, gloves, boots); the walker's suit is its own (walker_body.py).
RIGID_OBJECTS = ('Helmet', 'Face', 'MaskHose', 'PaddingGlovesBoots')
HEAD_OBJECTS = {'Helmet', 'Face', 'MaskHose'}
SUIT_MATERIAL = 'VEHICLE_PILOT_SUIT'
# The skeleton's bones, in the order the Body's _SKIN_BONES index them:
# keep in step with PILOT_BONES in src/script/scene/entities/pilotBody.ts.
BONES = ('Pelvis', 'Torso', 'Head', 'UpperArmL', 'ForearmL', 'UpperArmR', 'ForearmR',
         'ThighL', 'ShinL', 'FootL', 'ThighR', 'ShinR', 'FootR')
# Parts that move exactly as the Head does, shown or hidden by the game as the pilot wears the helmet
# or not (keep in step with pilotFigure.ts): the scalp the helmet covers and the hair (bare-headed),
# and the helmet with its lining, the mask and the hose (helmeted). The Head itself, the face, shows
# either way.
HEAD_FOLLOWERS = ('Scalp', 'Hair', 'HeadGear')

# ---- 1. Skeleton -------------------------------------------------------------

# Joints of the seated figure (pilot.blend frame: origin at the eye point,
# -Y forward, +Z up, +X the pilot's left), measured off its mesh. The
# left hand is put as far down the forearm as the right, so both arms are as long.
SEATED_JOINTS = {
    'hip_c': Vector((0.0, 0.05, -0.72)),
    'neck': Vector((0.0, 0.12, -0.18)),
    'shoulder_L': Vector((0.19, 0.15, -0.25)), 'shoulder_R': Vector((-0.19, 0.15, -0.25)),
    'elbow_L': Vector((0.27, 0.04, -0.53)), 'elbow_R': Vector((-0.27, 0.04, -0.53)),
    # Glove centres: the left hand on the throttle, the right on the stick.
    'hand_L': Vector((0.32, -0.29, -0.41)), 'hand_R': Vector((-0.09, -0.25, -0.58)),
    'hip_L': Vector((0.10, 0.05, -0.72)), 'hip_R': Vector((-0.10, 0.05, -0.72)),
    'knee_L': Vector((0.13, -0.36, -0.62)), 'knee_R': Vector((-0.13, -0.36, -0.62)),
    'ankle_L': Vector((0.14, -0.63, -0.96)), 'ankle_R': Vector((-0.14, -0.63, -0.96)),
}
SEATED_SOLE_Z = -1.07
# The pelvis joint (what the pelvis part turns about) sits this far up the spine from the hips.
WAIST_ABOVE_HIP = 0.09
PELVIS_ABOVE_HIP = 0.03
# The rest pose: legs straight, the hips this far out from the centre line (m), the ankles in a little
# closer, so the legs hang nearly straight down and the feet stand close together; arms straight, this
# far out from the sides. (walker_body.py's crotch and waist rings are as wide as the hips.)
STAND_HIP_X = 0.085
# The boots (10 cm wide) five centimetres apart, the legs nearly straight down from the hips.
STAND_ANKLE_X = 0.075
ARM_REST_OUT_DEG = 6.0
# Standing, the neck (and the head on it) sits this much higher and further forward than the seated spine puts it (m).
NECK_RAISE_M = -0.005
NECK_FORWARD_M = 0.0
# The head (with the throat) sits this much higher and further forward than the suit's collar
# is built round (m): the suit is made round 'collar_base', the neck before this move.
HEAD_UP_M = 0.02
HEAD_FORWARD_M = 0.04
# Standing, the shoulders (and the arms hanging from them) sit this much lower than the seated torso puts them (m).
SHOULDER_DROP_M = 0.04
# The walker's bare hands are in the face's skin.
HAND_MATERIAL = 'VEHICLE_PILOT_SKIN'
# ... and this much further in to each side (m): the arms hang close to the body
# (walker_body.py's shoulder rings are narrowed to match).
SHOULDER_OUT_M = -0.01

# Bones: name -> (seated head joint, seated tail joint, part it belongs to).


def seated_bones():
    j = SEATED_JOINTS
    spine = (j['neck'] - j['hip_c']).normalized()
    waist = j['hip_c'] + spine * WAIST_ABOVE_HIP
    bones = {
        'Pelvis': (j['hip_c'] - spine * 0.05, waist, 'Pelvis'),
        'Torso': (waist, j['neck'], 'Torso'),
        'Head': (j['neck'], j['neck'] + Vector((0, 0, 0.25)), 'Head'),
    }
    for s in ('L', 'R'):
        bones['UpperArm' + s] = (j['shoulder_' + s], j['elbow_' + s], 'UpperArm' + s)
        bones['Forearm' + s] = (j['elbow_' + s], j['hand_' + s], 'Forearm' + s)
        bones['Thigh' + s] = (j['hip_' + s], j['knee_' + s], 'Thigh' + s)
        bones['Shin' + s] = (j['knee_' + s], j['ankle_' + s], 'Shin' + s)
        bones['Foot' + s] = (j['ankle_' + s], j['ankle_' + s] + Vector((0, -0.2, -0.08)), 'Foot' + s)
    return bones, waist


def standing_skeleton():
    """Standing joints (world, feet on z = 0) with the seated bone lengths, and each bone's seated->standing transform."""
    j = SEATED_JOINTS
    bones, waist_seated = seated_bones()
    L = lambda a, b: (j[a] - j[b]).length
    ankle_up = j['ankle_L'].z - SEATED_SOLE_Z
    knee_z = ankle_up + L('knee_L', 'ankle_L')
    hip_z = knee_z + L('hip_L', 'knee_L')
    spine_len = (j['neck'] - j['hip_c']).length
    st = {
        'hip_c': Vector((0, 0, hip_z)),
        'waist': Vector((0, 0, hip_z + WAIST_ABOVE_HIP)),
        'pelvis': Vector((0, 0, hip_z + PELVIS_ABOVE_HIP)),
        'collar_base': Vector((0, -NECK_FORWARD_M, hip_z + spine_len + NECK_RAISE_M)),
    }
    st['neck'] = st['collar_base'] + Vector((0, -HEAD_FORWARD_M, HEAD_UP_M))
    # The torso stands upright: rotate the seated spine onto +Z about the hips.
    spine_seated = (j['neck'] - j['hip_c']).normalized()
    r_torso = spine_seated.rotation_difference(Vector((0, 0, 1)))
    for s, sx in (('L', 1), ('R', -1)):
        # The shoulders stay where they are on the torso; the arms hang from them, a little out.
        sh = st['hip_c'] + r_torso @ (j['shoulder_' + s] - j['hip_c']) + Vector((sx * SHOULDER_OUT_M, 0, -SHOULDER_DROP_M))
        a = math.radians(ARM_REST_OUT_DEG)
        arm = Vector((sx * math.sin(a), 0, -math.cos(a)))
        st['shoulder_' + s] = sh
        st['elbow_' + s] = sh + arm * L('shoulder_' + s, 'elbow_' + s)
        st['hand_' + s] = st['elbow_' + s] + arm * L('elbow_' + s, 'hand_' + s)
        st['hip_' + s] = Vector((sx * STAND_HIP_X, 0, hip_z))
        # The legs lean in from the hips, straight: the knee on the line to the ankle.
        knee_x = STAND_HIP_X + (STAND_ANKLE_X - STAND_HIP_X) * (hip_z - knee_z) / (hip_z - ankle_up)
        st['knee_' + s] = Vector((sx * knee_x, 0, knee_z))
        st['ankle_' + s] = Vector((sx * STAND_ANKLE_X, 0, ankle_up))

    xf = {}  # bone -> (rotation, seated pivot, standing pivot)
    xf['Pelvis'] = (r_torso, j['hip_c'], st['hip_c'])
    xf['Torso'] = (r_torso, j['hip_c'], st['hip_c'])
    # The head was upright in the seat and stays so.
    xf['Head'] = (Quaternion(), j['neck'], st['neck'])
    for s in ('L', 'R'):
        def limb(a, b):
            return (j[b] - j[a]).normalized().rotation_difference((st[b] - st[a]).normalized()), j[a], st[a]
        xf['UpperArm' + s] = limb('shoulder_' + s, 'elbow_' + s)
        xf['Forearm' + s] = limb('elbow_' + s, 'hand_' + s)
        xf['Thigh' + s] = limb('hip_' + s, 'knee_' + s)
        xf['Shin' + s] = limb('knee_' + s, 'ankle_' + s)
        # Boots were flat on the cockpit floor and stay flat on the ground.
        xf['Foot' + s] = (Quaternion(), j['ankle_' + s], st['ankle_' + s])
    return st, bones, xf


# ---- 2. Rigid parts and the skinned body ---------------------------------------

def shell_bone(name, centre):
    """The bone a rigid shell (a connected piece of a source mesh but the suit) follows."""
    s = 'L' if centre.x > 0 else 'R'
    if name in HEAD_OBJECTS:
        return 'Head'
    # PaddingGlovesBoots:
    if centre.z > SEATED_JOINTS['shoulder_L'].z:
        return 'Head'  # the padding round the face
    if centre.z < SEATED_JOINTS['ankle_L'].z + 0.03:
        return 'Foot' + s
    # Gloves: the stick hand rests near the middle, a little to the right.
    return 'Forearm' + ('L' if centre.x > 0.12 else 'R')


def shell_of(bm):
    """Per vertex: the list of vertices of the connected shell it belongs to."""
    shell = {}
    for v in bm.verts:
        if v in shell:
            continue
        island, stack, seen = [], [v], {v}
        while stack:
            u = stack.pop()
            island.append(u)
            for e in u.link_edges:
                w = e.other_vert(u)
                if w not in seen:
                    seen.add(w)
                    stack.append(w)
        for u in island:
            shell[u] = island
    return shell


def centre_of(verts):
    return sum((v.co for v in verts), Vector()) / len(verts)


def rigid_pieces():
    """Faces of the rigid source objects, seated, by bone: bone -> list of (corner positions, material name)."""
    pieces = {}
    for name in RIGID_OBJECTS:
        src = bpy.data.objects[name]
        bm = bmesh.new()
        bm.from_mesh(src.data)
        bm.transform(src.matrix_world)
        mats = [m.name for m in src.data.materials]
        bone = {}
        for v, island in shell_of(bm).items():
            if v not in bone:
                b = shell_bone(name, centre_of(island))
                for u in island:
                    bone[u] = b
        for f in bm.faces:
            pieces.setdefault(bone[f.verts[0]], []).append(([v.co.copy() for v in f.verts], mats[f.material_index]))
        bm.free()
    return pieces


# The face's neck, head-local at rest, below the jaw: squeezed front to back toward this y, by this much.
NECK_BELOW_Z = 0.035
# The throat: an even column this round (m), from the jaw down to a ring this far under the
# collar's top, centred in the collar (the head sits HEAD_FORWARD_M in front of it).
NECK_RADIUS_M = 0.060
NECK_INTO_COLLAR_M = 0.03
# The column's top ring: this far above the throat's own top edge (which ends inside the head, under
# its separate underside), so the head's underside sits on the column with no gap.
NECK_ABOVE_JAW_M = 0.03


def stand_neck(bm, names):
    """Stand the face's neck up under the head, an even column.

    Seated, the neck runs down and back into the reclined torso: a tube from
    the jaw (its top ring, the face's edge) to its bottom ring, the skin-only
    vertices below NECK_BELOW_Z. Standing, the jaw ring stays as it is (the
    face must match the seated pilot's); a new ring NECK_ABOVE_JAW_M above it,
    inside the head, starts the column, NECK_RADIUS_M round, down to the bottom ring under the
    collar's top, centred in the collar, so the throat leans a little forward
    up to the head.
    """
    skin = names.index('VEHICLE_PILOT_SKIN')
    bottom = [v for v in bm.verts if v.co.z < NECK_BELOW_Z and v.link_faces
              and all(f.material_index == skin for f in v.link_faces)]
    tube = {f for v in bottom for f in v.link_faces}
    top = list({u for f in tube for u in f.verts if u.co.z >= NECK_BELOW_Z})
    top_y = sum(u.co.y for u in top) / len(top)
    bottom_y = sum(v.co.y for v in bottom) / len(bottom)

    def around(co, centre_y):
        return math.atan2(co.x, co.y - centre_y)
    top.sort(key=lambda u: around(u.co, top_y))
    bottom.sort(key=lambda v: around(v.co, bottom_y))
    assert len(top) == len(bottom), (len(top), len(bottom))
    # In the head's frame the collar's centre is HEAD_FORWARD_M behind, its top HEAD_UP_M below.
    mid = []
    for u, v in zip(top, bottom):
        d = Vector((u.co.x, u.co.y - top_y))
        d = d * (NECK_RADIUS_M / d.length)
        mid.append(bm.verts.new((d.x, top_y + d.y, u.co.z + NECK_ABOVE_JAW_M)))
        v.co = Vector((d.x, HEAD_FORWARD_M + d.y, -(HEAD_UP_M + NECK_INTO_COLLAR_M)))
    bmesh.ops.delete(bm, geom=list(tube), context='FACES_ONLY')
    n = len(top)
    throat = []
    for a_ring, b_ring in ((top, mid), (mid, bottom)):
        for i in range(n):
            quad = [a_ring[i], b_ring[i], b_ring[(i + 1) % n], a_ring[(i + 1) % n]]
            f = bm.faces.new(quad)
            f.material_index = skin
            f.normal_update()
            centre = sum((q.co for q in quad), Vector()) / 4
            outward = Vector((centre.x, centre.y - top_y, 0))
            if f.normal.dot(outward) < 0:
                f.normal_flip()
            throat.append(f)
    return throat


# The walker's helmet against the seated pilot's (head_parts).
HELMET_SCALE = 1.15
# The helmet's lining (helmet_lining): its inside this far off the head (m), so it rests on it.
LINING_OFF_HEAD_M = 0.003


def faces_bm(faces):
    """A mesh of (corners, material name) faces, welded and cut into mirrored triangles; and its
    material names, in material index order."""
    names = sorted({m for _c, m in faces})
    bm = bmesh.new()
    for corners, mat in faces:
        f = bm.faces.new([bm.verts.new(c) for c in corners])
        f.material_index = names.index(mat)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    triangulate_mirrored(bm)
    return bm, names


def head_parts(bm, names, throat):
    """The Head bone's four parts, from the seated head in bm (the Head part's frame): returns
    {part name: (bmesh, material names)}.

    - Head: the face, throat, ears, eyes and the rest of walker_head.py's head that shows with the
      helmet on or off.
    - Scalp: that head's faces the helmet hides, every corner of them behind its shell seen from the
      head's middle: shown bare-headed.
    - Hair: the hair, standing off the skull: shown bare-headed.
    - HeadGear: the seated pilot's helmet HELMET_SCALE times its size, lined inside down to the head,
      and the mask and hose, which stay on the face."""
    def key(c):
        return tuple(round(x, 6) for x in c)
    skin = names.index('VEHICLE_PILOT_SKIN')
    gear = names.index('VEHICLE_PILOT_GEAR')
    head_faces = [([v.co.copy() for v in f.verts], 'VEHICLE_PILOT_SKIN') for f in throat]
    # The gear: the seated head without its face (the throat is the Head's).
    keep = set(throat)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index == skin], context='FACES')
    shell = {v for f in bm.faces if f.material_index != gear for v in f.verts} \
        - {v for f in bm.faces if f.material_index == gear for v in f.verts}
    lo = Vector([min(v.co[i] for v in shell) for i in range(3)])
    hi = Vector([max(v.co[i] for v in shell) for i in range(3)])
    mid = (lo + hi) / 2
    for v in shell:
        v.co = mid + (v.co - mid) * HELMET_SCALE
    helmet_lining(bm, names)
    triangulate_mirrored(bm)
    del keep
    # The bare head: without hair (and the crown under it), and the hair, which replaces that crown.
    bald = bare_head_faces(False)
    bald_keys = {frozenset(key(c) for c in corners) for corners, _m in bald}
    hair = [(c, m) for c, m in bare_head_faces(True) if frozenset(key(x) for x in c) not in bald_keys]
    # What of the head the helmet hides.
    helmet = names.index('VEHICLE_PILOT_HELMET')
    bm.verts.index_update()
    shell_faces = [f for f in bm.faces if f.material_index == helmet]
    tree = BVHTree.FromPolygons([v.co.copy() for v in bm.verts], [[v.index for v in f.verts] for f in shell_faces])
    shell_verts = {v for f in shell_faces for v in f.verts}
    lo = Vector([min(v.co[i] for v in shell_verts) for i in range(3)])
    hi = Vector([max(v.co[i] for v in shell_verts) for i in range(3)])
    middle = (lo + hi) / 2

    def hidden(c):
        out = c - middle
        hit = tree.ray_cast(middle, out.normalized(), 1.0)[0]
        return hit is not None and (hit - middle).length > out.length
    scalp, face = [], list(head_faces)
    for corners, mat in bald:
        (scalp if all(hidden(c) for c in corners) else face).append((corners, mat))
    return {'Head': faces_bm(face), 'Scalp': faces_bm(scalp), 'Hair': faces_bm(hair), 'HeadGear': (bm, names)}


def helmet_lining(bm, names):
    """Pad the helmet inside: a lining from the shell in to the head, all round.

    The helmet is a single shell, wound outward, a few centimetres clear of the head (more over
    the crown); through the face opening and from below one looked into it, past the head. Each
    shell corner gets a lining corner on the head, along the line from the head's middle out to
    it (the head with its hair, the crown's shape under the helmet, though the hair itself is
    left out), the lining wound the other way round, facing the head; and where the shell ends
    (its rim, the face opening's edge) a band closes the gap from shell to lining."""
    helmet = names.index('VEHICLE_PILOT_HELMET')
    if 'VEHICLE_PLANE_INTERIOR' not in names:
        names.append('VEHICLE_PLANE_INTERIOR')
    pad = names.index('VEHICLE_PLANE_INTERIOR')
    faces = [f for f in bm.faces if f.material_index == helmet]
    corners, polys = [], []
    for c, _mat in bare_head_faces(True):
        polys.append(list(range(len(corners), len(corners) + len(c))))
        corners.extend(c)
    head = BVHTree.FromPolygons(corners, polys)
    lo = Vector([min(c[i] for c in corners) for i in range(3)])
    hi = Vector([max(c[i] for c in corners) for i in range(3)])
    middle = (lo + hi) / 2
    inner = {}
    for v in {v for f in faces for v in f.verts}:
        out = v.co - middle
        hit, _n, _i, _d = head.ray_cast(middle, out.normalized(), out.length)
        # A shell corner the head does not reach toward (none should be) keeps the lining at it.
        on = hit + out.normalized() * LINING_OFF_HEAD_M if hit else v.co.copy()
        inner[v] = bm.verts.new(on)
    for f in faces:
        lining = bm.faces.new([inner[v] for v in reversed(f.verts)])
        lining.material_index = pad
    shell = set(faces)
    for f in faces:
        for e in f.edges:
            if sum(1 for g in e.link_faces if g in shell) != 1:
                continue
            # The shell runs a -> b along this face; the band runs back along it, b -> a.
            loop = next(l for l in f.loops if l.edge == e)
            a, b = loop.vert, loop.link_loop_next.vert
            band = bm.faces.new([b, a, inner[a], inner[b]])
            band.material_index = pad


def triangulate_mirrored(bm):
    """Cut the faces into triangles, the left side's (-x) cut as the mirror of the right's.

    Left to the exporter, every quad is cut the same way round, so the two sides' facets do not
    mirror each other, and flat-shaded the two halves of the face catch the light differently.
    Faces on the centre line (their own mirror image) are cut as they come."""
    def key(co, sx=1):
        return (round(sx * co.x, 5) + 0.0, round(co.y, 5), round(co.z, 5))

    def face_key(f, sx=1):
        return frozenset(key(v.co, sx) for v in f.verts)
    right = {face_key(f): f for f in bm.faces if f.calc_center_median().x > 1e-6}
    left = [f for f in bm.faces if f.calc_center_median().x < -1e-6 and len(f.verts) > 3]
    twins = {f: right.get(face_key(f, -1)) for f in left}
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if f not in twins], quad_method='SHORT_EDGE',
                          ngon_method='BEAUTY')
    # The right side's triangles, by the face they came from: find them by its corners.
    tris = {}
    for t in bm.faces:
        if t.calc_center_median().x > 1e-6:
            tris.setdefault(frozenset(key(v.co) for v in t.verts), t)
    for f, twin_key in ((f, face_key(f, -1)) for f in left):
        corners = {key(v.co, -1): v for v in f.verts}
        cut = [k for k in tris if k <= twin_key]
        if not cut or twins[f] is None:
            continue
        mat, normal = f.material_index, f.normal.copy()
        bm.faces.remove(f)
        for k in cut:
            g = bm.faces.new([corners[c] for c in k])
            g.material_index = mat
            # Facing as the face it replaces (the eyes and brows are one-sided patches).
            g.normal_update()
            if g.normal.dot(normal) < 0:
                g.normal_flip()


def material(name):
    """The material of that name: a palette category's, or a plain colour's ('#rrggbb'), made on first use."""
    m = bpy.data.materials.get(name)
    if m is None:
        assert name.startswith('#'), name
        m = bpy.data.materials.new(name)
        srgb = [int(name[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        m.diffuse_color = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb] + [1.0]
    return m


# Faces meeting at up to this angle are shaded as one curve; sharper edges stay edges.
SMOOTH_CREASE_COS = math.cos(math.radians(50))
# How far each corner's normal goes over to its neighbours', and how often: evens out the small facets.
SMOOTH_EVEN, SMOOTH_ROUNDS = 0.25, 1


def smooth_skin(objects, flat):
    """Shade the bare head smooth: its corners' normals averaged over the faces round them.

    The objects share one frame and are shaded as one surface, so no seam shows between them.
    Faces of the materials in `flat` (the hair) keep their own normals."""
    def key(v):
        return tuple(round(c, 5) + 0.0 for c in v)
    around, beside = {}, {}
    for ob in objects:
        me = ob.data
        for p in me.polygons:
            if me.materials[p.material_index].name in flat:
                continue
            corners = [me.vertices[i].co for i in p.vertices]
            for i, v in enumerate(corners):
                a, b = corners[i - 1] - v, corners[(i + 1) % len(corners)] - v
                around.setdefault(key(v), []).append((p.normal.copy(), a.angle(b, 0.0)))
                beside.setdefault(key(v), set()).update((key(corners[i - 1]), key(corners[(i + 1) % len(corners)])))

    def mean(k, n):
        return sum((m * w for m, w in around[k] if m.dot(n) > SMOOTH_CREASE_COS), n * 1e-6).normalized()
    for ob in objects:
        me = ob.data
        normals = [None] * len(me.loops)
        for p in me.polygons:
            p.use_smooth = True
            for li in p.loop_indices:
                n = p.normal.copy()
                if me.materials[p.material_index].name not in flat:
                    k = key(me.vertices[me.loops[li].vertex_index].co)
                    n = mean(k, n)
                    for _ in range(SMOOTH_ROUNDS):
                        near = sum((mean(o, n) for o in sorted(beside[k])), Vector()) / len(beside[k])
                        n = n.lerp(near, SMOOTH_EVEN).normalized()
                normals[li] = n
        me.normals_split_custom_set(normals)


def build_parts(collection, xf, joints):
    """One object per bone, origin at its joint, its mesh at rest; returns parts, pivots and each part's Sit matrix.

    At rest every part sits at its pivot, unrotated: the Rest clip, the pose the Body is stored in.

    Head, gloves and boots are rigid: the seated mesh's own faces, moved
    from the seat to standing. The other bones carry only a marker, a
    millimetre triangle at the joint inside the suit, so the game can read
    every bone's pose from its part; the suit is the skinned Body.
    """
    pivots = {
        'Pelvis': joints['pelvis'], 'Torso': joints['waist'], 'Head': joints['neck'],
    }
    for s in ('L', 'R'):
        pivots['UpperArm' + s] = joints['shoulder_' + s]
        pivots['Forearm' + s] = joints['elbow_' + s]
        pivots['Thigh' + s] = joints['hip_' + s]
        pivots['Shin' + s] = joints['knee_' + s]
        pivots['Foot' + s] = joints['ankle_' + s]
    pieces = rigid_pieces()
    for s in ('L', 'R'):
        # The seated gloves are the stick and throttle grips: the walker has bare hands of its own
        # (walker_body.py), in the face's skin, kept here seated like the other pieces.
        rot, piv_s, piv_t = xf['Forearm' + s]
        to_seated = (tr(piv_t) @ rot.to_matrix().to_4x4() @ tr(-piv_s)).inverted()
        mat = HAND_MATERIAL
        pieces['Forearm' + s] = [([to_seated @ c for c in f], mat) for f in glove_faces(joints, s)]
    parts, seated_matrix = {}, {}
    for bone in BONES:
        rot, piv_s, piv_t = xf[bone]
        to_standing = tr(piv_t) @ rot.to_matrix().to_4x4() @ tr(-piv_s)
        bm = bmesh.new()
        faces = pieces.get(bone)
        if faces:
            names = sorted({m for _c, m in faces})
            for corners, mat in faces:
                f = bm.faces.new([bm.verts.new(c) for c in corners])
                f.material_index = names.index(mat)
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
            if bone.startswith('Foot'):
                # The boot is a closed box, but the seated model winds its heel and
                # toe caps inward: drawn one-sided (as palette colours are), the
                # pilot walking away showed an open box, its inside culled too.
                bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            # Seated -> standing, rigidly, then into the part's own frame.
            bm.transform(tr(-pivots[bone]) @ to_standing)
            if bone == 'Head':
                throat = stand_neck(bm, names)
                pieces_of_head = head_parts(bm, names, throat)
                bm, names = pieces_of_head['Head']
        else:
            names = [SUIT_MATERIAL]
            bm.faces.new([bm.verts.new(c) for c in ((0, 0, 0), (0.001, 0, 0), (0, 0.001, 0))])
        me = bpy.data.meshes.new(bone)
        bm.to_mesh(me)
        bm.free()
        for n in names:
            me.materials.append(material(n))
        me.validate()
        me.update()
        ob = bpy.data.objects.new(bone, me)
        ob.rotation_mode = 'QUATERNION'
        ob.location = pivots[bone]
        collection.objects.link(ob)
        parts[bone] = ob
        # The part's world matrix that puts it back where it sat: the skin's bind pose.
        seated_matrix[bone] = to_standing.inverted() @ tr(pivots[bone])
        ob['sit_matrix'] = [x for row in seated_matrix[bone] for x in row]
    # The Head's followers: its frame, its pivot, its Sit matrix.
    for name in HEAD_FOLLOWERS:
        fbm, fnames = pieces_of_head[name]
        me = bpy.data.meshes.new(name)
        fbm.to_mesh(me)
        fbm.free()
        for n in fnames:
            me.materials.append(material(n))
        me.validate()
        me.update()
        ob = bpy.data.objects.new(name, me)
        ob.rotation_mode = 'QUATERNION'
        ob.location = pivots['Head']
        collection.objects.link(ob)
        parts[name] = ob
        pivots[name] = pivots['Head']
        seated_matrix[name] = seated_matrix['Head']
        ob['sit_matrix'] = parts['Head']['sit_matrix']
    smooth_skin([parts['Head'], parts['Scalp']], {HAIR})
    return parts, pivots, seated_matrix


def smoothstep(x, r):
    t = min(1.0, max(0.0, (x + r) / (2 * r)))
    return t * t * (3 - 2 * t)


def skin_weights(co, role, j):
    """A suit vertex's bones and weights, from what it is (walker_body roles) and where it is at rest."""
    s = 'L' if co.x > 0 else 'R'
    if role == TORSO:
        t = smoothstep(j['waist'].z - co.z, 0.07)  # under the waist, the pelvis takes over
        return [('Torso', 1 - t), ('Pelvis', t)]
    if role == CROTCH_CENTRE:
        return [('Pelvis', 1.0)]
    if role == CROTCH_SIDE:
        return [('Pelvis', 0.5), ('Thigh' + s, 0.5)]
    if role in (ARMPIT, SHOULDER):
        return [('Torso', 0.5), ('UpperArm' + s, 0.5)]
    if role == SHOULDER_TOP:
        return [('Torso', 0.65), ('UpperArm' + s, 0.35)]
    if role == DELTOID:
        return [('Torso', 0.2), ('UpperArm' + s, 0.8)]
    if role == ARM:
        el = j['elbow_' + s]
        bend = ((el - j['shoulder_' + s]).normalized() + (j['hand_' + s] - el).normalized()).normalized()
        t = smoothstep((co - el).dot(bend), 0.045)
        return [('UpperArm' + s, 1 - t), ('Forearm' + s, t)]
    if role == LEG:
        knee = smoothstep(j['knee_' + s].z - co.z, 0.06)
        # The trouser cuff sits on the boot and follows it.
        ankle = smoothstep(j['ankle_' + s].z + 0.06 - co.z, 0.03)
        return [('Thigh' + s, 1 - knee), ('Shin' + s, knee * (1 - ankle)), ('Foot' + s, knee * ankle)]
    raise ValueError(role)


def build_body(collection, joints, parts, pivots):
    """The suit (walker_body.py) as one skinned mesh at rest, with its bones and weights per vertex.

    Vertex attributes (exported as glTF custom attributes): _SKIN_BONES, up to
    three indices into BONES; _SKIN_WEIGHTS, their weights, summing to 1. A
    vertex near a joint follows both bones, so the suit bends there instead
    of breaking.
    """
    boot_top = max(v.co.z for v in parts['FootL'].data.vertices) + pivots['FootL'].z
    bm = build_suit(joints, boot_top)
    role = bm.verts.layers.int[ROLE_LAYER]
    triangulate_smooth(bm)
    bm.verts.index_update()
    packed = {}
    for v in bm.verts:
        skin = skin_weights(v.co, v[role], joints)
        ws = sorted((w for w in skin if w[1] > 1e-4), key=lambda w: -w[1])[:3]
        total = sum(w for _b, w in ws)
        packed[v.index] = [(BONES.index(b), w / total) for b, w in ws] + [(0, 0.0)] * (3 - len(ws))
    me = bpy.data.meshes.new('Body')
    bm.to_mesh(me)
    bm.free()
    me.attributes.remove(me.attributes[ROLE_LAYER])
    me.materials.append(bpy.data.materials[SUIT_MATERIAL])
    bones = me.attributes.new('_SKIN_BONES', 'FLOAT_VECTOR', 'POINT')
    weights = me.attributes.new('_SKIN_WEIGHTS', 'FLOAT_VECTOR', 'POINT')
    for i, ws in packed.items():
        bones.data[i].vector = [b for b, _w in ws]
        weights.data[i].vector = [w for _b, w in ws]
    for p in me.polygons:
        p.use_smooth = False  # flat-shaded, as the game draws it
    ob = bpy.data.objects.new('Body', me)
    collection.objects.link(ob)
    return ob


# ---- Poses ---------------------------------------------------------------------

def rx(deg):
    return Matrix.Rotation(math.radians(deg), 4, 'X')


def ry(deg):
    return Matrix.Rotation(math.radians(deg), 4, 'Y')


def rz(deg):
    return Matrix.Rotation(math.radians(deg), 4, 'Z')


def tr(v):
    return Matrix.Translation(v)


class Rig:
    """Forward kinematics over the standing skeleton: joint angles (degrees) -> each part's world matrix."""

    def __init__(self, joints, pivots, sole_points):
        self.j = joints
        self.pivots = pivots
        # Points on each boot's sole, foot-local, for keeping the feet on the ground.
        self.sole_points = sole_points

    def matrices(self, p):
        j, pv = self.j, self.pivots
        # lean > 0 tips the body forward (toward -Y); the head turns back up to keep looking ahead.
        root = tr(pv['Pelvis'] + Vector((0, 0, p['bob']))) @ rz(p['pelvis_yaw']) @ rx(p['lean'] * 0.4)
        torso = root @ tr(pv['Torso'] - pv['Pelvis']) @ rz(p['torso_yaw']) @ rx(p['lean'] * 0.6 - p['breath'])
        head = torso @ tr(pv['Head'] - pv['Torso']) @ rx(-p['lean'] * 0.8 + p['nod']) \
            @ rz(p['look'] - p['torso_yaw'] - p['pelvis_yaw'])
        m = {'Pelvis': root, 'Torso': torso, 'Head': head}
        for side, sx in (('L', 1), ('R', -1)):
            # abduct > 0: arm further out than at rest (abduct_L / abduct_R one arm alone); twist_L / twist_R
            # turn the upper arm about its own length, > 0 its front outward (the forearm's bend with it).
            upper = torso @ tr(pv['UpperArm' + side] - pv['Torso']) \
                @ rx(-p['shoulder_' + side]) @ ry(-sx * (p['abduct'] + p.get('abduct_' + side, 0.0))) \
                @ rz(sx * p.get('twist_' + side, 0.0))
            fore = upper @ tr(pv['Forearm' + side] - pv['UpperArm' + side]) @ rx(-p['elbow_' + side])
            # splay > 0: foot out from the middle; splay_L / splay_R one leg alone (a foot shifted standing).
            splay = p['splay'] + p.get('splay_' + side, 0.0)
            thigh = root @ tr(pv['Thigh' + side] - pv['Pelvis']) @ rx(-p['hip_' + side]) @ ry(-sx * splay)
            shin = thigh @ tr(pv['Shin' + side] - pv['Thigh' + side]) @ rx(p['knee_' + side])
            foot = shin @ tr(pv['Foot' + side] - pv['Shin' + side])  # the ankle stays as it stands
            m.update({'UpperArm' + side: upper, 'Forearm' + side: fore, 'Thigh' + side: thigh,
                      'Shin' + side: shin, 'Foot' + side: foot})
        return m

    def grounded(self, p):
        """Pose p with its lowest sole point on z = 0 (plus any lift, e.g. a run's flight)."""
        m = self.matrices(dict(p, bob=0.0))
        lowest = min((m['Foot' + s] @ q).z for s in ('L', 'R') for q in self.sole_points[s])
        return self.matrices(dict(p, bob=-lowest + p['bob']))


def gait(phase, hip_amp, knee_stance, knee_swing, shoulder_amp, elbow, elbow_swing, lean, twist, lift):
    def leg(ph):
        s = math.sin(2 * math.pi * ph)
        swing = max(0.0, math.cos(2 * math.pi * ph)) ** 1.5
        return hip_amp * s, knee_stance + knee_swing * swing
    hip_l, knee_l = leg(phase)
    hip_r, knee_r = leg(phase + 0.5)
    arm = shoulder_amp * math.sin(2 * math.pi * phase)
    return {
        'hip_L': hip_l, 'knee_L': knee_l, 'hip_R': hip_r, 'knee_R': knee_r,
        # Arms swing against the leg on their side.
        'shoulder_L': -arm, 'shoulder_R': arm,
        'elbow_L': elbow + elbow_swing * max(0.0, -math.sin(2 * math.pi * phase)),
        'elbow_R': elbow + elbow_swing * max(0.0, math.sin(2 * math.pi * phase)),
        'abduct': 7.0 - ARM_REST_OUT_DEG, 'splay': 2.5,
        'pelvis_yaw': twist * math.sin(2 * math.pi * phase),
        'torso_yaw': -1.6 * twist * math.sin(2 * math.pi * phase),
        'lean': lean, 'breath': 0.0, 'nod': 0.0, 'look': 0.0,
        # A run is airborne between steps: twice per cycle, in mid-swing.
        'bob': lift * max(0.0, math.cos(4 * math.pi * phase)) ** 2,
    }


# Standing, the feet now and then set down a little elsewhere: (leg, start, end as shares of the Idle
# cycle, how far out (splay, degrees) and forward (hip, degrees) the foot is set from where it was).
# The foot lifts a little on the way (the knee bends) and the other stays put.
IDLE_FOOT_SHIFTS = (
    ('R', 0.14, 0.22, 1.5, 0.0),   # right foot a little out (2 cm)
    ('L', 0.40, 0.48, 0.0, 3.0),   # left foot a little forward
    ('R', 0.62, 0.70, -1.5, 0.0),  # right foot back in
    ('L', 0.86, 0.94, 0.0, -3.0),  # left foot back
)


def idle(phase):
    """Standing at ease: breathing (4 breaths a cycle), a look round, and the feet shifted now and then."""
    b = math.sin(2 * math.pi * 4 * phase)
    legs = {'L': [0.0, 0.0, 0.0], 'R': [0.0, 0.0, 0.0]}  # splay, hip, knee lift
    for side, start, end, out, fwd in IDLE_FOOT_SHIFTS:
        t = min(max((phase - start) / (end - start), 0.0), 1.0)
        moved = t * t * (3 - 2 * t)
        legs[side][0] += out * moved
        legs[side][1] += fwd * moved
        legs[side][2] += 14.0 * math.sin(math.pi * t) ** 2
    return {
        'hip_L': legs['L'][1] + 0.5 * legs['L'][2], 'knee_L': 3.0 + legs['L'][2],
        'hip_R': legs['R'][1] + 0.5 * legs['R'][2], 'knee_R': 3.0 + legs['R'][2],
        'splay_L': legs['L'][0], 'splay_R': legs['R'][0],
        'shoulder_L': 3.0 + 1.0 * b, 'shoulder_R': 3.0 + 1.0 * b,
        # The legs not splayed: standing, the boots as far apart as in the rest pose.
        'elbow_L': 12.0, 'elbow_R': 12.0, 'abduct': 8.0 - ARM_REST_OUT_DEG + 0.5 * b, 'splay': 0.0,
        'pelvis_yaw': 0.0, 'torso_yaw': 0.0, 'lean': 0.0,
        'breath': 1.2 * b, 'nod': -0.8 * b,
        # A slow look to the left and back, twice a cycle.
        'look': 10.0 * math.sin(2 * math.pi * phase) ** 4,
        'bob': 0.0,
    }


# The ready room's chair back leans back about 20 degrees (tools/build_kuz_ready_room.py CHAIR_BACK_LEAN_M):
# seated, the back leans into it, this far (degrees, the pelvis and the chest together; the suit's
# back, rounding from the hips up, comes out at about the chair's slope).
CHAIR_LEAN_BACK_DEG = 24.0


def chair_base():
    """Sitting back in the chair, the pose the seated poses keep the hips of: the back leant into the
    chair's, the thighs on the seat, the shins straight down to the boots on the floor."""
    lean = -CHAIR_LEAN_BACK_DEG
    # The pelvis tips back with the lean (the rig gives it 0.4 of it), which would lift the thighs off
    # the seat: the hips bend that much less, as for the 6 degrees the pose sat up with before.
    hip = 80.0 + 0.4 * (lean + 6.0)
    return {
        'hip_L': hip, 'knee_L': 80.0, 'hip_R': hip, 'knee_R': 80.0,
        'shoulder_L': 24.0, 'shoulder_R': 24.0, 'elbow_L': 40.0, 'elbow_R': 40.0,
        'abduct': 4.0 - ARM_REST_OUT_DEG, 'splay': 5.0,
        'pelvis_yaw': 0.0, 'torso_yaw': 0.0, 'lean': lean,
        # The rig turns the head back up by 0.8 of the lean; a little more, to look at the board.
        'breath': 0.0, 'nod': 4.0, 'look': 0.0, 'bob': 0.0,
    }


# The ready room chair, in this frame (the hips over the origin, -Y forward): its middle this far ahead
# of the hips (src/script/scene/entities/pilotSeats.ts SEAT_HIPS_BACK_M), its armrests' middles out
# to the sides, from 0.2 m ahead of the chair's middle to 0.2 m behind it, their tops this high (m).
CHAIR_AHEAD_M = 0.1
ARMREST_X = 0.33
ARMREST_TOP_Z = 0.72
# A forearm laid on an armrest: the elbow's joint this far above the armrest's top (the sleeve's half
# thickness), near the armrest's back end; the hand at its front end, the wrist just over it.
ARMREST_ELBOW = Vector((ARMREST_X + 0.005, 0.045, ARMREST_TOP_Z + 0.052))
ARMREST_HAND = Vector((ARMREST_X + 0.005, -0.31, ARMREST_TOP_Z + 0.05))
# A hand resting on the thigh: this far along it from the hip to the knee, this far above its line
# (the suit's thigh and the glove's half thickness), and this far in toward the middle; the elbow
# hanging by the side, below the armrest's top and inside it.
THIGH_HAND_ALONG = 0.52
THIGH_HAND_UP_M = 0.135
THIGH_HAND_IN_M = 0.01
SIDE_ELBOW = Vector((0.225, 0.11, 0.70))
# Hands folded in the lap, the elbows on the armrests.
LAP_HAND = Vector((0.04, -0.17, 0.69))

# Each seated pose: per side, where the arm rests ('thigh', 'armrest' or 'lap') and the leg, its knee
# bent this far (degrees; 80 the shin straight down, less the foot further out) and turned out this
# far, the foot set on the floor. One after another, each held CHAIR_HOLD_S, then CHAIR_MOVE_S to the
# next; after the last, the first again.
CHAIR_POSES = (
    {'L': ('thigh', 70.0, 9.0), 'R': ('thigh', 70.0, 9.0)},          # hands on the thighs
    {'L': ('armrest', 50.0, 11.0), 'R': ('armrest', 50.0, 11.0)},    # arms on the rests, legs out
    {'L': ('armrest', 95.0, 6.0), 'R': ('thigh', 45.0, 12.0)},       # one arm on its rest, one leg out
    {'L': ('lap', 60.0, 7.0), 'R': ('lap', 60.0, 7.0)},              # hands folded in the lap
    {'L': ('thigh', 45.0, 12.0), 'R': ('armrest', 95.0, 6.0)},       # the other way round
)
CHAIR_HOLD_S = 9.0
CHAIR_MOVE_S = 3.0
# Moving an arm or a leg from one pose to the next: the elbow and hand lift this far, and the foot
# this far off the floor (m), at the middle of the move.
CHAIR_ARM_LIFT_M = 0.03
CHAIR_FOOT_LIFT_M = 0.04
# A leg moves alone when its knee bends or opens more than this (degrees) and the other's no more.
CHAIR_LIFT_KNEE_DEG = 15.0
# Breaths and looks round in a cycle (whole numbers, so it loops).
CHAIR_BREATHS = 15


def hand_point(parts):
    """The middle of the glove, in the forearm's frame: the forearm part's vertices near its far end."""
    vs = [v.co.copy() for v in parts['ForearmL'].data.vertices]
    reach = max(v.length for v in vs)
    hand = [v for v in vs if v.length > 0.85 * reach]
    return sum(hand, Vector()) / len(hand)


class ChairSolver:
    """The seated poses' joint angles from where the hands, elbows and feet go."""

    def __init__(self, rig, parts):
        self.rig = rig
        self.hand = hand_point(parts)
        base = chair_base()
        # The hips stay where the base pose sits them, whatever the legs do.
        self.bob = rig.grounded(base)['Pelvis'].translation.z - rig.pivots['Pelvis'].z
        self.base = base

    def matrices(self, p):
        return self.rig.matrices(dict(p, bob=self.bob))

    def sole(self, p, s):
        m = self.matrices(p)
        return min((m['Foot' + s] @ q).z for q in self.rig.sole_points[s])

    def set_leg(self, p, s, knee, splay, hip_guess, lift=0.0):
        """The leg's knee and turn out set, its hip found so the boot's sole is `lift` off the floor."""
        p['knee_' + s] = knee
        p['splay_' + s] = splay - p['splay']
        best = None
        for i in range(-60, 61):
            h = hip_guess + i * 0.25
            if not 60.0 <= h <= 90.0:
                continue
            p['hip_' + s] = h
            d = abs(self.sole(p, s) - lift)
            if best is None or d < best[1]:
                best = (h, d)
        p['hip_' + s] = best[0]

    def arm_points(self, p, s):
        m = self.matrices(p)
        return m['Forearm' + s].translation.copy(), m['Forearm' + s] @ self.hand

    def set_arm(self, p, s, hand, elbow, elbow_weight, step=8.0, elbow_fore=1.0):
        """Shoulder, out, twist and elbow for the hand at `hand` and the elbow near `elbow`, from p's
        angles, searched in steps from `step` degrees down; the elbow's forward place weighed
        `elbow_fore` as much as its height and side."""
        keys = ['shoulder_' + s, 'abduct_' + s, 'elbow_' + s, 'twist_' + s]
        for k in keys:
            p.setdefault(k, 0.0)

        def err(q):
            e, h = self.arm_points(q, s)
            d = e - elbow
            return (h - hand).length_squared + elbow_weight * (d.x * d.x + d.z * d.z + elbow_fore * d.y * d.y)
        cur = err(p)
        while step > 0.05:
            moved = False
            for k in keys:
                for d in (step, -step):
                    q = dict(p)
                    q[k] += d
                    if k == keys[2] and not 0.0 <= q[k] <= 140.0 or k == keys[3] and abs(q[k]) > 70.0:
                        continue
                    e = err(q)
                    if e < cur:
                        p.update(q)
                        cur, moved = e, True
            if not moved:
                step /= 2

    def pose(self, spec):
        p = dict(self.base)
        for s, sx in (('L', 1), ('R', -1)):
            _, knee, splay = spec[s]
            self.set_leg(p, s, knee, splay, p['hip_' + s])
        for s, sx in (('L', 1), ('R', -1)):
            arm = spec[s][0]
            mirror = Vector((sx, 1, 1))
            if arm == 'armrest':
                self.set_arm(p, s, ARMREST_HAND * mirror, ARMREST_ELBOW * mirror, 1.0)
            elif arm == 'lap':
                self.set_arm(p, s, LAP_HAND * mirror, ARMREST_ELBOW * mirror, 0.3)
            else:
                m = self.matrices(p)
                hip, knee = m['Thigh' + s].translation, m['Shin' + s].translation
                on = hip.lerp(knee, THIGH_HAND_ALONG) + Vector((-sx * THIGH_HAND_IN_M, 0, THIGH_HAND_UP_M))
                self.set_arm(p, s, on, SIDE_ELBOW * mirror, 0.3)
            e, h = self.arm_points(p, s)
            print('chair pose', s, arm, 'elbow', [round(c, 3) for c in e], 'hand', [round(c, 3) for c in h],
                  'hip', p['hip_' + s], 'knee', p['knee_' + s])
        return p

    def cycle(self):
        """pose(phase) over CHAIR_POSES, held and moved between, breathing and now and then a look round."""
        poses = [self.pose(spec) for spec in CHAIR_POSES]
        n = len(poses)
        # Where each pose puts each elbow and hand: a moving arm is led from one to the other.
        points = [{s: self.arm_points(q, s) for s in 'LR'} for q in poses]
        per = CHAIR_HOLD_S + CHAIR_MOVE_S
        angles = [k for k in poses[0] if k not in ('bob', 'breath', 'nod', 'look')]

        def pose(phase):
            t = (phase % 1.0) * n * per
            i = int(t // per) % n
            a, b = poses[i], poses[(i + 1) % n]
            u = max(0.0, (t - i * per - CHAIR_HOLD_S) / CHAIR_MOVE_S)
            u = u * u * (3 - 2 * u)
            bump = math.sin(math.pi * u)
            p = {k: a.get(k, 0.0) + (b.get(k, 0.0) - a.get(k, 0.0)) * u for k in set(a) | set(b)}
            for s, sx in (('L', 1), ('R', -1)):
                if 0.0 < u < 1.0 and CHAIR_POSES[i][s][0] != CHAIR_POSES[(i + 1) % n][s][0]:
                    # Onto an armrest the elbow rises first, then goes out over it; off one it comes in
                    # first, then down: never down through the armrest's edge. The hand goes with it.
                    targets = []
                    for k in (0, 1):
                        pa, pb = points[i][s][k], points[(i + 1) % n][s][k]
                        rising = pb.z > pa.z
                        across = u * u if rising else 1 - (1 - u) ** 2
                        up = 1 - (1 - u) ** 2 if rising else u * u
                        targets.append(Vector((pa.x + (pb.x - pa.x) * across, pa.y + (pb.y - pa.y) * across,
                                               pa.z + (pb.z - pa.z) * up + CHAIR_ARM_LIFT_M * bump)))
                    # Lifted, the elbow comes forward: where along it goes, it finds.
                    self.set_arm(p, s, targets[1], targets[0], 6.0, elbow_fore=0.02)
                if abs(a['knee_' + s] - b['knee_' + s]) > 1.0:
                    # A leg moved alone is lifted and set down; both moved, the boots slide on the floor.
                    other = 'R' if s == 'L' else 'L'
                    alone = abs(a['knee_' + s] - b['knee_' + s]) > CHAIR_LIFT_KNEE_DEG >= abs(a['knee_' + other] - b['knee_' + other])
                    self.set_leg(p, s, p['knee_' + s], p['splay'] + p['splay_' + s], p['hip_' + s],
                                 CHAIR_FOOT_LIFT_M * bump * alone)
            br = math.sin(2 * math.pi * CHAIR_BREATHS * phase)
            p['breath'] = br
            p['shoulder_L'] += 0.6 * br
            p['shoulder_R'] += 0.6 * br
            p['nod'] = self.base['nod'] - 0.6 * br
            # A look to the left a third of the way round, to the right near the end.
            p['look'] = -14.0 * math.sin(math.pi * min(1.0, max(0.0, (phase - 0.30) * 12))) ** 4 \
                + 12.0 * math.sin(math.pi * min(1.0, max(0.0, (phase - 0.76) * 12))) ** 4
            return self.matrices(p)
        return pose


CLIPS = {
    # name: (frames per cycle, pose(phase))
    'Idle': (288, idle),
    # The seated poses, CHAIR_POSES one after another (chair_cycle, in key_clips), keyed every CHAIR_KEY_STEP frames.
    'Chair': (int(len(CHAIR_POSES) * (CHAIR_HOLD_S + CHAIR_MOVE_S) * FPS), None),
    'Walk': (26, lambda ph: gait(ph, hip_amp=24, knee_stance=6, knee_swing=55, shoulder_amp=20,
                                 elbow=14, elbow_swing=14, lean=3, twist=5, lift=0.0)),
    'Run': (17, lambda ph: gait(ph, hip_amp=38, knee_stance=18, knee_swing=90, shoulder_amp=34,
                                elbow=78, elbow_swing=10, lean=10, twist=8, lift=0.05)),
    'Sit': (1, None),  # still poses: see key_clips
    'Rest': (1, None),
}


# Sit: the figure as the seated pilot, in assets/pilot.glb's frame (origin at
# the eye point), so drawn where that model is drawn its head, gloves and boots match it.
SIT_CLIP = 'Sit'
# Rest: every part at its pivot, unrotated; the Body is stored in this pose (the skin's bind pose).
REST_CLIP = 'Rest'
CHAIR_CLIP = 'Chair'
# The Chair clip moves slowly: a key every this many frames (6 a second), the game going straight
# from one to the next.
CHAIR_KEY_STEP = 4


def key_clips(parts, rig, seated_matrix, pivots):
    scene = bpy.context.scene
    scene.render.fps = FPS
    # Straight from key to key, as the game plays them (the Chair clip, keyed every few frames, too).
    bpy.context.preferences.edit.keyframe_new_interpolation_type = 'LINEAR'
    rest = {name: tr(pivots[name]) for name in parts}
    for ob in parts.values():
        ob.animation_data_create()
    for clip, (frames, pose) in CLIPS.items():
        actions = {}
        for name, ob in parts.items():
            act = bpy.data.actions.new(f'{name}_{clip}')
            act.use_fake_user = True
            ob.animation_data.action = act
            actions[name] = act
        seated = ChairSolver(rig, parts).cycle() if clip == CHAIR_CLIP else None
        step = CHAIR_KEY_STEP if clip == CHAIR_CLIP else 1
        for f in range(0, frames + 1, step):  # last frame repeats the first: a seamless loop
            m = (seated_matrix if clip == SIT_CLIP else rest if clip == REST_CLIP
                 else seated(f / frames) if seated else rig.grounded(pose(f / frames)))
            for name, ob in parts.items():
                # The Head's followers move as it does.
                loc, rot, _ = (m[name] if name in m else m['Head']).decompose()
                ob.location = loc
                ob.rotation_quaternion = rot
                ob.keyframe_insert('location', frame=f)
                ob.keyframe_insert('rotation_quaternion', frame=f)
        for name, ob in parts.items():
            ob.animation_data.action = None
            track = ob.animation_data.nla_tracks.new()
            track.name = clip
            strip = track.strips.new(clip, 0, actions[name])
            strip.name = clip
    # Shown in Blender as the Body is stored: the rest pose.
    for name, ob in parts.items():
        loc, rot, _ = rest[name].decompose()
        ob.location = loc
        ob.rotation_quaternion = rot
    scene.frame_start, scene.frame_end = 0, max(f for f, _ in CLIPS.values())


def sole_points(parts):
    """Each foot part's lowest vertices (its boot sole, every corner), foot-local."""
    pts = {}
    for s in ('L', 'R'):
        vs = [v.co.copy() for v in parts['Foot' + s].data.vertices]
        low = min(v.z for v in vs)
        sole = [v for v in vs if v.z < low + 0.02]
        pts[s] = sole
    return pts


def main():
    joints, bones, xf = standing_skeleton()
    coll = bpy.data.collections.new('PilotStanding')
    bpy.context.scene.collection.children.link(coll)
    parts, pivots, seated_matrix = build_parts(coll, xf, joints)
    body = build_body(coll, joints, parts, pivots)
    for name in RIGID_OBJECTS + ('Suit', 'EjectionSeat'):
        bpy.data.objects.remove(bpy.data.objects[name])
    rig = Rig(joints, pivots, sole_points(parts))
    key_clips(parts, rig, seated_matrix, pivots)
    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND, copy=False)
    tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in list(parts.values()) + [body])
    print('built', OUT_BLEND, 'parts', len(parts), 'body vertices', len(body.data.vertices), 'body triangles', len(body.data.polygons), 'triangles', tris,
          'hip', round(joints['hip_c'].z, 3), 'neck', round(joints['neck'].z, 3))


main()
