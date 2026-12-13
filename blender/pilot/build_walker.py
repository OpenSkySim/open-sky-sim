"""Build the standing, walking pilot (blender/pilot/pilot_walk.blend) from pilot.blend.

Run from the repository root, then export with export_pilot_walk.py:

    blender -b blender/pilot/pilot.blend -P blender/pilot/build_walker.py
    blender -b blender/pilot/pilot_walk.blend -P blender/pilot/export_pilot_walk.py

The walking pilot IS the seated pilot: this script takes the seated figure's
own meshes (Suit, Helmet, Face, MaskHose, PaddingGlovesBoots; not the seat)
with new arms (walker_arms.py: slimmer, equally long, grown out of the suit's
shoulder) and stands it up. pilot.blend is left as it is; the result is saved
as pilot_walk.blend. Re-running replaces pilot_walk.blend, so an edit to the
seated pilot carries over to the walking one.

1. Skeleton: the seated figure's joints (SEATED_JOINTS, measured off the
   mesh) give each bone its seated position and length, and a standing pose
   with the same bone lengths.
2. Parts: one per bone (BONES), the parts the game animates, each with its
   origin at its joint. Head, gloves and boots are rigid, the seated mesh
   moved to standing; the other parts carry only a hidden marker.
3. Body: the suit is one continuous mesh, kept seated, its trouser legs
   joined to the torso at the hips, with rings added along the legs. Each
   vertex follows up to three bones by weight, blended across each joint,
   and the game bends it to the parts' pose every frame
   (src/script/scene/entities/pilotBody.ts), so no joint shows. It stays
   flat-shaded.
4. The Sit clip puts the parts back where they sat: the body's bind pose, so
   sitting it is the seated pilot (with the walker's arms and hips).

Frame: origin on the ground between the feet, -Y forward, +Z up, metres
(the glTF exporter turns that into the game's +Z forward, +Y up).

The game flattens every node's transform when it loads a model (models.ts)
and plays a clip per mesh, by node name (render/helpers.ts). So the parts are
NOT parented: the forward kinematics below poses the jointed figure in
Python, and each part is keyed with its resulting world transform. Each clip
(Idle, Walk, Run, Sit) is an NLA track of the same name on every part, which the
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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from walker_arms import ARM_LAYER, remodel_arms  # noqa: E402

FPS = 24
OUT_BLEND = os.path.join(os.getcwd(), 'blender', 'pilot', 'pilot_walk.blend')

# Moved rigidly with a bone (head, gloves, boots); the Suit becomes the skinned Body.
RIGID_OBJECTS = ('Helmet', 'Face', 'MaskHose', 'PaddingGlovesBoots')
HEAD_OBJECTS = {'Helmet', 'Face', 'MaskHose'}
SUIT_MATERIAL = 'VEHICLE_PILOT_SUIT'
# The skeleton's bones, in the order the Body's _SKIN_BONES index them:
# keep in step with PILOT_BONES in src/script/scene/entities/pilotBody.ts.
BONES = ('Pelvis', 'Torso', 'Head', 'UpperArmL', 'ForearmL', 'UpperArmR', 'ForearmR',
         'ThighL', 'ShinL', 'FootL', 'ThighR', 'ShinR', 'FootR')

# ---- 1. Skeleton -------------------------------------------------------------

# Joints of the seated figure (pilot.blend frame: origin at the eye point,
# -Y forward, +Z up, +X the pilot's left), measured off its mesh. The arm
# joints are where walker_arms.py hangs the arms, puts the elbow balls and the
# left glove: keep them the same as its JOINTS.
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
# Standing, the legs and arms hang straight; the hips stay this far apart (m).
STAND_HIP_X = 0.10
# The seated trousers are bulky: the thighs are narrowed side to side, to this at the hip, back to full at the knee.
THIGH_WIDTH_AT_HIP = 0.95
# The suit's waist is widened side to side: by this at the hem, fading out this far up the spine (m).
WAIST_WIDEN = 1.15
WAIST_WIDEN_UP_M = 0.35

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
        'neck': Vector((0, 0, hip_z + spine_len)),
    }
    # The torso stands upright: rotate the seated spine onto +Z about the hips.
    spine_seated = (j['neck'] - j['hip_c']).normalized()
    r_torso = spine_seated.rotation_difference(Vector((0, 0, 1)))
    for s, sx in (('L', 1), ('R', -1)):
        # The shoulders stay where they are on the torso; the arms hang from them.
        sh = st['hip_c'] + r_torso @ (j['shoulder_' + s] - j['hip_c'])
        st['shoulder_' + s] = sh
        st['elbow_' + s] = sh - Vector((0, 0, L('shoulder_' + s, 'elbow_' + s)))
        st['hand_' + s] = st['elbow_' + s] - Vector((0, 0, L('elbow_' + s, 'hand_' + s)))
        st['hip_' + s] = Vector((sx * STAND_HIP_X, 0, hip_z))
        st['knee_' + s] = Vector((sx * STAND_HIP_X, 0, knee_z))
        st['ankle_' + s] = Vector((sx * STAND_HIP_X, 0, ankle_up))

    down = Vector((0, 0, -1))
    xf = {}  # bone -> (rotation, seated pivot, standing pivot)
    xf['Pelvis'] = (r_torso, j['hip_c'], st['hip_c'])
    xf['Torso'] = (r_torso, j['hip_c'], st['hip_c'])
    # The head was upright in the seat and stays so.
    xf['Head'] = (Quaternion(), j['neck'], st['neck'])
    for s in ('L', 'R'):
        def limb(a, b):
            return (j[b] - j[a]).normalized().rotation_difference(down), j[a], st[a]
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


def build_parts(collection, xf, joints):
    """One object per bone, origin at its joint, its mesh standing; returns parts, pivots and each part's Sit matrix.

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
            # Seated -> standing, rigidly, then into the part's own frame.
            bm.transform(tr(-pivots[bone]) @ to_standing)
        else:
            names = [SUIT_MATERIAL]
            bm.faces.new([bm.verts.new(c) for c in ((0, 0, 0), (0.001, 0, 0), (0, 0.001, 0))])
        me = bpy.data.meshes.new(bone)
        bm.to_mesh(me)
        bm.free()
        for n in names:
            me.materials.append(bpy.data.materials[n])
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
    return parts, pivots, seated_matrix


def smoothstep(x, r):
    t = min(1.0, max(0.0, (x + r) / (2 * r)))
    return t * t * (3 - 2 * t)


def skin_chains():
    """The suit's shells: kind -> (bones top first, the blend between each two: (point, normal to the lower bone, half width m))."""
    j = SEATED_JOINTS
    _bones, waist = seated_bones()
    down = (j['hip_c'] - j['neck']).normalized()

    def d(a, b):
        return (j[b] - j[a]).normalized()
    chains = {'torso': (('Torso', 'Pelvis'), ((waist, down, 0.07),))}
    for s in ('L', 'R'):
        upper, fore = d('shoulder_' + s, 'elbow_' + s), d('elbow_' + s, 'hand_' + s)
        thigh, shin = d('hip_' + s, 'knee_' + s), d('knee_' + s, 'ankle_' + s)
        chains['arm' + s] = (('Torso', 'UpperArm' + s, 'Forearm' + s), (
            # Centred a little under the shoulder joint: the suit's shoulder stays on the torso.
            (j['shoulder_' + s] + upper * 0.02, upper, 0.08),
            (j['elbow_' + s], (upper + fore).normalized(), 0.045)))
        chains['leg' + s] = (('Pelvis', 'Thigh' + s, 'Shin' + s, 'Foot' + s), (
            (j['hip_' + s], (down + thigh).normalized(), 0.07),
            (j['knee_' + s], (thigh + shin).normalized(), 0.06),
            # The trouser cuff sits on the boot and follows it.
            (j['ankle_' + s] - shin * 0.05, shin, 0.03)))
    return chains


def shell_kind(c):
    s = 'L' if c.x > 0 else 'R'
    if abs(c.x) < 0.06:
        return 'torso'
    return ('arm' if c.z > -0.55 else 'leg') + s


def chain_weights(co, chain):
    """Weights of the chain's bones at co: each blend hands over smoothly from the bone above to the one below."""
    bones, blends = chain
    out, carry = [], 1.0
    for bone, (p, n, r) in zip(bones, blends):
        t = smoothstep((co - p).dot(n), r)
        out.append((bone, carry * (1 - t)))
        carry *= t
    out.append((bones[-1], carry))
    return out


def slim_thighs(bm):
    """Narrow each trouser leg side to side toward the hip, so the hips are no wider than the suit's waist."""
    j = SEATED_JOINTS
    shells = shell_of(bm)
    for v in bm.verts:
        kind = shell_kind(centre_of(shells[v]))
        if not kind.startswith('leg'):
            continue
        hip, knee = j['hip_' + kind[-1]], j['knee_' + kind[-1]]
        t = min(1.0, max(0.0, (v.co - hip).dot(knee - hip) / (knee - hip).length_squared))
        axis_x = hip.x + (knee.x - hip.x) * t
        v.co.x = axis_x + (v.co.x - axis_x) * (THIGH_WIDTH_AT_HIP + (1 - THIGH_WIDTH_AT_HIP) * t)


def widen_waist(bm):
    """Widen the torso side to side at the hem, fading out up the chest, for a fuller waist and hips."""
    j = SEATED_JOINTS
    spine = (j['neck'] - j['hip_c']).normalized()
    shells = shell_of(bm)
    hem = min((v.co - j['hip_c']).dot(spine) for v in bm.verts if shell_kind(centre_of(shells[v])) == 'torso')
    for v in bm.verts:
        if shell_kind(centre_of(shells[v])) != 'torso':
            continue
        t = min(1.0, max(0.0, ((v.co - j['hip_c']).dot(spine) - hem) / WAIST_WIDEN_UP_M))
        v.co.x *= WAIST_WIDEN + (1 - WAIST_WIDEN) * t * t * (3 - 2 * t)


def add_leg_rings(bm):
    """Rings along thigh and shin (the seated trousers have them only at hip, knee and ankle), so they bend smoothly."""
    shells = shell_of(bm)
    legs = [f for f in bm.faces if shell_kind(centre_of(shells[f.verts[0]])).startswith('leg')]
    bmesh.ops.join_triangles(bm, faces=legs, angle_face_threshold=math.radians(30),
                             angle_shape_threshold=math.radians(180))
    j = SEATED_JOINTS
    axes = [(j['knee_L'] - j['hip_L']).normalized(), (j['ankle_L'] - j['knee_L']).normalized()]
    axes += [Vector((-a.x, a.y, a.z)) for a in axes]
    shells = shell_of(bm)
    long_edges = [e for e in bm.edges
                  if shell_kind(centre_of(shells[e.verts[0]])).startswith('leg') and e.calc_length() > 0.2
                  and max(abs((e.verts[1].co - e.verts[0].co).normalized().dot(a)) for a in axes) > 0.8]
    bmesh.ops.subdivide_edges(bm, edges=long_edges, cuts=3, use_grid_fill=True)


def boundary_loops(edges):
    """Closed loops of the given boundary edges, each as an ordered list of vertices."""
    left, loops = set(edges), []
    while left:
        e = left.pop()
        loop = [e.verts[0], e.verts[1]]
        while True:
            nxt = next((f for f in left if loop[-1] in f.verts), None)
            if nxt is None:
                break
            left.discard(nxt)
            w = nxt.other_vert(loop[-1])
            if w is loop[0]:
                break
            loop.append(w)
        loops.append(loop)
    return loops


HIP_RINGS_OFF = 2


def join_legs_to_torso(bm, skin, xf, joints):
    """Close the suit at the hips: each trouser leg, its seated seat end cut away, joins the torso's hem.

    Seated, the torso and the trousers are separate shells: the hem would
    show as an edge once standing. Each leg's hip ring is bridged to its half
    of the hem and a crotch vertex between the legs. The pairing is made
    where it matters, standing: every ring vertex taken there rigidly by its
    bone, and the rings matched round the leg's axis.
    """
    j = SEATED_JOINTS
    shells = shell_of(bm)
    kind = {v: shell_kind(centre_of(shells[v])) for v in bm.verts}
    loops = boundary_loops([e for e in bm.edges if e.is_boundary])

    def standing(v, bone):
        rot, piv_s, piv_t = xf[bone]
        return piv_t + rot @ (v - piv_s)
    hem = next(lp for lp in loops if kind[lp[0]] == 'torso')
    leg_rings = {}
    for s, sx in (('L', 1), ('R', -1)):
        # The seat end of the trousers (the leg's open end nearest the hip) and the oblique,
        # seat-wide hip ring under it come off: the hem is bridged to the first ring down the thigh.
        def nearest_hip(loops):
            return min((lp for lp in loops if kind[lp[0]] == 'leg' + s),
                       key=lambda lp: (centre_of(lp) - j['hip_' + s]).length)
        top = nearest_hip(loops)
        for _ in range(HIP_RINGS_OFF):
            bmesh.ops.delete(bm, geom=top, context='VERTS')
            top = nearest_hip(boundary_loops([e for e in bm.edges if e.is_boundary]))
        leg_rings[s] = [(v, standing(v.co, 'Thigh' + s)) for v in top]
    # The crotch: between the two hip rings, standing, a little below their centres; it follows the pelvis.
    mid = sum((p for s in 'LR' for _v, p in leg_rings[s]), Vector()) / sum(len(r) for r in leg_rings.values())
    crotch_st = Vector((0, mid.y, mid.z - 0.03))
    rot, piv_s, piv_t = xf['Pelvis']
    crotch = bm.verts.new(piv_s + rot.inverted() @ (crotch_st - piv_t))
    skin[crotch] = [('Pelvis', 1.0)]
    front = min(hem, key=lambda v: v.co.y)
    back = max(hem, key=lambda v: v.co.y)
    for s, sx in (('L', 1), ('R', -1)):
        upper = [(v, standing(v.co, 'Pelvis')) for v in hem if v.co.x * sx > -1e-6] + [(crotch, crotch_st)]
        ring = leg_rings[s]
        axis = sum((p for _v, p in ring), Vector()) / len(ring)

        def around(items):
            return sorted(items, key=lambda it: math.atan2(it[1].y - axis.y, it[1].x - axis.x))
        u, r = around(upper), around(ring)
        n = len(u)
        assert n == len(r), (s, n, len(r))
        shift = min(range(n), key=lambda k: sum((u[i][1] - r[(i + k) % n][1]).length_squared for i in range(n)))
        for i in range(n):
            a, b = u[i][0], u[(i + 1) % n][0]
            c, d = r[(i + 1 + shift) % n][0], r[(i + shift) % n][0]
            bm.faces.new((a, b, c, d))
    assert front.co.x == 0 or abs(front.co.x) < 1e-4 and abs(back.co.x) < 1e-4
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def build_body(collection, xf, joints):
    """The suit as one skinned mesh, seated (the Sit frame), with its bones and weights per vertex.

    Vertex attributes (exported as glTF custom attributes): _SKIN_BONES, up to
    three indices into BONES; _SKIN_WEIGHTS, their weights, summing to 1. A
    vertex near a joint follows both bones, so the suit bends there instead
    of breaking.
    """
    src = bpy.data.objects['Suit']
    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.transform(src.matrix_world)
    slim_thighs(bm)
    widen_waist(bm)
    add_leg_rings(bm)
    chains = skin_chains()
    shells = shell_of(bm)
    arm = bm.verts.layers.int.get(ARM_LAYER)

    def kind(v):
        # The arms and the sleeves' shoulder pieces they grow from, tagged by walker_arms.py.
        if arm is not None and v[arm]:
            return 'arm' + ('L' if v[arm] > 0 else 'R')
        return shell_kind(centre_of(shells[v]))
    skin = {v: chain_weights(v.co, chains[kind(v)]) for v in bm.verts}
    join_legs_to_torso(bm, skin, xf, joints)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.index_update()
    packed = {}
    for v in bm.verts:
        ws = sorted((w for w in skin[v] if w[1] > 1e-4), key=lambda w: -w[1])[:3]
        total = sum(w for _b, w in ws)
        packed[v.index] = [(BONES.index(b), w / total) for b, w in ws] + [(0, 0.0)] * (3 - len(ws))
    me = bpy.data.meshes.new('Body')
    bm.to_mesh(me)
    bm.free()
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
            upper = torso @ tr(pv['UpperArm' + side] - pv['Torso']) \
                @ rx(-p['shoulder_' + side]) @ ry(-sx * p['abduct'])  # abduct > 0: arm out from the side
            fore = upper @ tr(pv['Forearm' + side] - pv['UpperArm' + side]) @ rx(-p['elbow_' + side])
            thigh = root @ tr(pv['Thigh' + side] - pv['Pelvis']) @ rx(-p['hip_' + side]) @ ry(-sx * p['splay'])  # splay > 0: foot out from the middle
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
        'abduct': 7.0, 'splay': 2.5,
        'pelvis_yaw': twist * math.sin(2 * math.pi * phase),
        'torso_yaw': -1.6 * twist * math.sin(2 * math.pi * phase),
        'lean': lean, 'breath': 0.0, 'nod': 0.0, 'look': 0.0,
        # A run is airborne between steps: twice per cycle, in mid-swing.
        'bob': lift * max(0.0, math.cos(4 * math.pi * phase)) ** 2,
    }


def idle(phase):
    b = math.sin(2 * math.pi * phase)
    return {
        'hip_L': 0.0, 'knee_L': 3.0, 'hip_R': 0.0, 'knee_R': 3.0,
        'shoulder_L': 3.0 + 1.0 * b, 'shoulder_R': 3.0 + 1.0 * b,
        'elbow_L': 12.0, 'elbow_R': 12.0, 'abduct': 8.0 + 0.5 * b, 'splay': 5.0,
        'pelvis_yaw': 0.0, 'torso_yaw': 0.0, 'lean': 0.0,
        'breath': 1.2 * b, 'nod': -0.8 * b,
        # A slow look to the left and back, once per cycle.
        'look': 10.0 * math.sin(math.pi * phase) ** 4,
        'bob': 0.0,
    }


CLIPS = {
    # name: (frames per cycle, pose(phase))
    'Idle': (72, idle),
    'Walk': (26, lambda ph: gait(ph, hip_amp=24, knee_stance=6, knee_swing=55, shoulder_amp=20,
                                 elbow=14, elbow_swing=14, lean=3, twist=5, lift=0.0)),
    'Run': (17, lambda ph: gait(ph, hip_amp=38, knee_stance=18, knee_swing=90, shoulder_amp=34,
                                elbow=78, elbow_swing=10, lean=10, twist=8, lift=0.05)),
    'Sit': (1, None),  # a still pose: see key_clips
}


# Sit: the figure as the seated pilot, in assets/pilot.glb's frame (origin at
# the eye point), so drawn where that model is drawn it matches it, all but the arms.
SIT_CLIP = 'Sit'


def key_clips(parts, rig, seated_matrix):
    scene = bpy.context.scene
    scene.render.fps = FPS
    for ob in parts.values():
        ob.animation_data_create()
    for clip, (frames, pose) in CLIPS.items():
        actions = {}
        for name, ob in parts.items():
            act = bpy.data.actions.new(f'{name}_{clip}')
            act.use_fake_user = True
            ob.animation_data.action = act
            actions[name] = act
        for f in range(frames + 1):  # last frame repeats the first: a seamless loop
            m = seated_matrix if clip == SIT_CLIP else rig.grounded(pose(f / frames))
            for name, ob in parts.items():
                loc, rot, _ = m[name].decompose()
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
    # Rest pose (what the game draws before any clip is posed): Idle, frame 0.
    m = rig.grounded(idle(0.0))
    for name, ob in parts.items():
        loc, rot, _ = m[name].decompose()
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
    remodel_arms()  # on this copy of pilot.blend only: it is saved as pilot_walk.blend
    joints, bones, xf = standing_skeleton()
    coll = bpy.data.collections.new('PilotStanding')
    bpy.context.scene.collection.children.link(coll)
    parts, pivots, seated_matrix = build_parts(coll, xf, joints)
    body = build_body(coll, xf, joints)
    for name in RIGID_OBJECTS + ('Suit', 'EjectionSeat'):
        bpy.data.objects.remove(bpy.data.objects[name])
    rig = Rig(joints, pivots, sole_points(parts))
    key_clips(parts, rig, seated_matrix)
    bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND, copy=False)
    tris = sum(sum(len(p.vertices) - 2 for p in ob.data.polygons) for ob in list(parts.values()) + [body])
    print('built', OUT_BLEND, 'parts', len(parts), 'body vertices', len(body.data.vertices), 'triangles', tris,
          'hip', round(joints['hip_c'].z, 3), 'neck', round(joints['neck'].z, 3))


main()
