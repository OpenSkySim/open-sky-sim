"""Su-33 v4: cut the finished model down to a triangle budget. Run after build() and the checks that need solids.

1. Faces nobody can see in any pose (gear up / moving / down, surfaces either way, canopy, airbrake and louvres open)
   are removed.
2. Edges are collapsed over the whole aircraft at once, cheapest first (quadric error, weighted by area), until the
   budget is met. Borders of holes and of materials are held; mirrored parts stay mirrored.
"""
import heapq
import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

COLLS = ('Body', 'Surfaces', 'Gear')                          # not 'Hook': it is authored about its hinge, inside the fuselage
# How much an error counts: what the eye goes to first, against what sits deep in a bay.
WEIGHT = {'Nacelle': 3, 'canopy': 6, 'Windscreen': 150, 'CanopyFairing': 2, 'Fuselage': 2.5, 'IRST': 200, 'Refuel': 120, 'Probe_': 12, 'louvre': 40, 'MainWheel': 8, 'NoseWheel': 40,
          'MainHub': 6, 'NoseHub': 10, 'brakeBarrel': .5, 'brakeRod': .5, 'Tailhook': 2, 'MainRod': 25, 'NoseRod': 25, 'MainCylinder': 12, 'NoseCylinder': 12, 'NoseStrut': 4, 'MainStrut': 3, 'MainPiston': 4, 'NoseLink': 4, 'MainLink': 4,
          'NoseSlotDoor': 10, 'NoseDoor': 12, 'StrutDoor': 2, 'WheelDoor': 2}
HULL = 'Fuselage'                                               # made as one half and mirrored
LENGTHWISE = (HULL, 'Nacelle_L', 'Nacelle_R')                   # these keep their lines from nose to tail
SPANWISE = ('Wing_', 'wingFold', 'slat', 'flap', 'aileron', 'canard', 'elevator', 'stabFold', 'Fin_', 'rudder', 'Ventral')  # these from root to tip
BORDER = 6.0                                                    # hold of a hole's or a material's border
SEAM = 25.0                                                     # more of it round the canopy, where parts meet edge to edge
# Legs, thin rods, jacks, links and small boxes: the cheapest of all to collapse, and nothing but a ribbon afterwards. Built
# lean instead and left as they are; they come on top of the budget.
SOLID = ('brakeBarrel', 'brakeRod', 'canopyStrut', 'StrutHousing', 'MainCylinder', 'NoseCylinder', 'MainRod', 'NoseRod',
         'MainPiston', 'NosePiston', 'MainLink', 'NoseLink', 'MainFoot', 'MainStrut', 'NoseStrut', 'HUD', 'PanelTop')


def rays(n=128):
    k = np.arange(n) + .5
    z, a = 1 - 2 * k / n, np.pi * (1 + 5 ** .5) * k
    r = np.sqrt(1 - z * z)
    return [Vector(v) for v in zip(r * np.cos(a), r * np.sin(a), z)]


def parts():
    return [o for c in COLLS for o in bpy.data.collections[c].objects if o.type == 'MESH']


def poses(lpj):
    S = list(bpy.data.collections['Surfaces'].objects)
    for gear, v in ((0, 0), (1, 0), (.35, 0), (.6, 0), (0, 1), (1, -1), (1, .5)):
        lpj.gear_pose(float(gear))
        for o in S:
            lpj.preview(o, abs(v) if o['lpa_control'] not in ('pitch', 'roll', 'yaw') else v)
        bpy.context.view_layer.update()
        yield gear, v
    for o in S:
        lpj.preview(o, 0.0)
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()


def hidden(lpj):
    """{object name: indices of the polygons no ray from outside reaches}."""
    dirs, left = rays(), {o.name: set(range(len(o.data.polygons))) for o in parts()}
    for _ in poses(lpj):
        V, F = [], []
        for o in parts():
            n, glass = len(V), [m.name == 'GLASS' for m in o.data.materials]
            V += [o.matrix_world @ v.co for v in o.data.vertices]
            F += [[n + i for i in p.vertices] for p in o.data.polygons if not glass[p.material_index]]
        tree = BVHTree.FromPolygons(V, F)
        for o in parts():
            rot = o.matrix_world.to_3x3()
            for i in list(left[o.name]):
                p = o.data.polygons[i]
                n = (rot @ p.normal).normalized()
                c = [o.matrix_world @ o.data.vertices[k].co for k in p.vertices]
                m = sum(c, Vector()) / len(c)
                pts = [m] + [m.lerp(q, f) for q in c for f in (.45, .9)]
                if any(d.dot(n) > .08 and tree.ray_cast(q + n * .002, d, 60)[0] is None for d in dirs for q in pts):
                    left[o.name].discard(i)
    return left


def mirrored(a, b):
    """b's mesh is a's across x = 0, in local coordinates."""
    if len(a.data.vertices) != len(b.data.vertices):
        return False
    A = {(round(-v.co.x, 3), round(v.co.y, 3), round(v.co.z, 3)) for v in a.data.vertices}
    B = [(v.co.x, v.co.y, v.co.z) for v in b.data.vertices]
    K = np.array(sorted(A))
    return all(np.abs(K - np.array(q)).max(1).min() < .003 for q in B)


def twin(name):
    for l, r in (('Left', 'Right'), ('_L', '_R')):
        if name.endswith(l):
            return name[:-len(l)] + r
    return name[:-1] + 'R' if name.endswith('L') and name[:4] in ('Main', 'Nose', 'Whee', 'Stru') else None


def spot(p):
    return tuple(round(c, 4) + 0.0 for c in p)


def shells(me):
    """The mesh's separate pieces, as lists of vertex numbers."""
    top = list(range(len(me.vertices)))

    def root(i):
        while top[i] != i:
            top[i] = top[top[i]]
            i = top[i]
        return i
    for e in me.edges:
        top[root(e.vertices[0])] = root(e.vertices[1])
    out = {}
    for i in top:
        out.setdefault(root(i), [])
    for i in range(len(top)):
        out[root(i)].append(i)
    return out.values()


def long_lines(ob):
    """The edges that run nose to tail, or on a wing or fin from root to tip, before anything is
    triangulated: pairs of end points. A rail joined to a wing keeps nose to tail, a rounded fairing is free."""
    V, out, span, free = [v.co for v in ob.data.vertices], set(), set(), set()
    if ob.name.startswith(SPANWISE):
        for vs in shells(ob.data):
            x, y, z = (max(V[i][k] for i in vs) - min(V[i][k] for i in vs) for k in range(3))
            if min(x, z) < .3 * max(x, z):
                span.update(vs)
            elif y < 6 * max(x, z):
                free.update(vs)
    for e in ob.data.edges:
        a, b = (V[i] for i in e.vertices)
        along = abs(b.y - a.y)
        d = (b - a).length
        if (d * d - along * along > .02 * d * d and d > .15) if e.vertices[0] in span else along > .6 * d or e.vertices[0] in free:
            out.add(frozenset((spot(a), spot(b))))
    return out


def both_sides(ob, drop):
    """Of the unseen faces, those whose mirror image cannot be seen either."""
    me = ob.data
    tree = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
    C = {i: me.polygons[i].center for i in drop}
    return {i for i, c in C.items() if tree.find_nearest(Vector((-c.x, c.y, c.z)))[2] in drop}


class Mesh:
    """One part, as triangles that can be collapsed."""

    def __init__(self, ob, drop, half, lines=None):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.faces[i] for i in drop], context='FACES')
        if half:
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0), plane_no=(1, 0, 0),
                                   clear_inner=True, dist=1e-4)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.verts.index_update()
        keep = bm.verts.layers.int.get('keep')                   # marked by the build: never moved
        self.pinned = {v.index for v in bm.verts if keep and v[keep]}
        self.ob, self.half = ob, half
        self.w = next((w for k, w in WEIGHT.items() if ob.name.startswith(k)), 1.0)
        self.count = 2 if half else 1
        self.P = [np.array(v.co, float) for v in bm.verts]
        self.F = {i: tuple(v.index for v in f.verts) for i, f in enumerate(bm.faces)}
        self.mat = {i: f.material_index for i, f in enumerate(bm.faces)}
        self.of = [set() for _ in self.P]
        self.line = None                                         # neighbours along the lengthwise lines
        if lines is not None:
            at = {spot(p): i for i, p in enumerate(self.P)}
            self.line = [set() for _ in self.P]
            for a, b in ((at.get(p) for p in e) for e in lines if len(e) == 2):
                if a is not None and b is not None:
                    self.line[a].add(b)
                    self.line[b].add(a)
        self.Q = [np.zeros((4, 4)) for _ in self.P]
        self.stamp = [0] * len(self.P)
        self.held = set()
        for i, f in self.F.items():
            for v in f:
                self.of[v].add(i)
        edges = {}
        for i, f in self.F.items():
            n, area = self.normal(f)
            if area < 1e-12:
                continue
            self.add(f, n, self.P[f[0]], area)
            for a, b in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0])):
                edges.setdefault((min(a, b), max(a, b)), []).append((i, n))
        for (a, b), fs in edges.items():
            if len(fs) == 2 and self.mat[fs[0][0]] == self.mat[fs[1][0]]:
                continue
            e = self.P[b] - self.P[a]
            l2 = float(e @ e)
            c = ob.matrix_world @ Vector((self.P[a] + self.P[b]) / 2)
            seam = SEAM if c.z > .95 and -6.0 < c.y < -3.0 and abs(c.x) < .75 else 1
            mid = half and abs(self.P[a][0]) < 1e-4 and abs(self.P[b][0]) < 1e-4
            for _, n in fs:
                m = np.array((1., 0, 0)) if mid else np.cross(e, n)
                self.add((a, b), m / (np.linalg.norm(m) or 1), self.P[a], l2 * (1000 if mid else BORDER * seam))
        bm.free()

    def normal(self, f, move=None, to=None):
        a, b, c = (to if v in (move or ()) else self.P[v] for v in f)
        n = np.cross(b - a, c - a)
        l = np.linalg.norm(n)
        return (n / l if l > 1e-14 else n), l / 2

    def add(self, vs, n, p, w):
        q = np.append(n, -n @ p)
        K = np.outer(q, q) * w * self.w
        for v in vs:
            self.Q[v] += K

    def cost(self, a, b):
        Q = self.Q[a] + self.Q[b]
        A, best = Q[:3, :3], None
        if a in self.held or b in self.held:
            p = self.P[a if a in self.held else b]
            h = np.append(p, 1)
            return max(float(h @ Q @ h), 0), p
        cand = [self.P[a], self.P[b], (self.P[a] + self.P[b]) / 2][:2 if self.line else 3]
        if not self.line and np.linalg.cond(A) < 1e5:
            p = np.linalg.solve(A, -Q[:3, 3])
            if np.linalg.norm(p - cand[2]) < 1.5 * np.linalg.norm(self.P[a] - self.P[b]):
                cand.append(p)
        for p in cand:
            h = np.append(p, 1)
            c = max(float(h @ Q @ h), 0)
            if best is None or c < best[0] - 1e-15:
                best = (c, p)
        return best[0] + 1e-9 * float(np.sum((self.P[a] - self.P[b]) ** 2)), best[1]

    def ring(self, v):
        return {k for f in self.of[v] for k in self.F[f]} - {v}

    def fits(self, a, b, p):
        if a in self.held and b in self.held or self.line and b not in self.line[a]:
            return False
        both = self.of[a] & self.of[b]
        if not both or len(self.F) - len(both) < 2:
            return False
        if len(self.ring(a) & self.ring(b)) != len({k for f in both for k in self.F[f]} - {a, b}):
            return False
        there = {frozenset(self.F[f]) for f in self.of[a] - both}
        if any(frozenset(a if v == b else v for v in self.F[f]) in there for f in self.of[b] - both):
            return False                                         # two faces would fall together
        for f in (self.of[a] | self.of[b]) - both:
            n0, _ = self.normal(self.F[f])
            n1, ar = self.normal(self.F[f], (a, b), p)
            if ar < 1e-8 or n0 @ n1 < .5:
                return False
        return True

    def collapse(self, a, b, p):
        gone = self.of[a] & self.of[b]
        for f in gone:
            for v in self.F[f]:
                self.of[v].discard(f)
            del self.F[f]
        for f in list(self.of[b]):
            self.F[f] = tuple(a if v == b else v for v in self.F[f])
            self.of[a].add(f)
        self.of[b] = set()
        if self.line:
            for v in self.line[b] - {a}:
                self.line[v].discard(b)
                self.line[v].add(a)
                self.line[a].add(v)
            self.line[a].discard(b)
            self.line[b] = set()
        self.P[a], self.Q[a] = p, self.Q[a] + self.Q[b]
        if b in self.held:
            self.held.add(a)
        self.stamp[a] += 1
        self.stamp[b] += 1
        return len(gone) * self.count

    def write(self, ob, flip, smooth):
        bm = bmesh.new()
        used = sorted({v for f in self.F.values() for v in f})
        for sx in ((1, -1) if self.half else ((-1,) if flip else (1,))):
            V = {}
            for v in used:
                x, y, z = self.P[v]
                V[v] = bm.verts.new((sx * (0 if self.half and abs(x) < 2e-3 else x), y, z))
            for i, f in self.F.items():
                g = bm.faces.new([V[v] for v in (f if sx > 0 else f[::-1])])
                g.material_index = self.mat[i]
                g.smooth = True
        if self.half:
            bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if v.co.x == 0], dist=1e-5)
        bm.to_mesh(ob.data)
        bm.free()
        ob.data.set_sharp_from_angle(angle=math.radians(smooth))
        ob.data.update()


def hold(M):
    """Keep the corners where windscreen, hood, fairing, airbrake and hull meet: a gap shows at once there."""
    from mathutils.kdtree import KDTree
    seam = [m for m in M if m.ob.name in ('canopy', 'Windscreen', 'CanopyFairing', 'speedbrake', 'Fuselage', 'IRST_Fairing')]
    W = {id(m): [m.ob.matrix_world @ Vector(p) for p in m.P] for m in seam}
    for m in seam:
        pts = [p for o in seam if o is not m for p in W[id(o)]]
        k = KDTree(len(pts))
        for i, p in enumerate(pts):
            k.insert(p, i)
        k.balance()
        for i, p in enumerate(W[id(m)]):
            if p.z > .95 and -6.75 < p.y < -3.0 and abs(p.x) < .75 and m.of[i] and k.find(p)[2] < .02:
                m.held.add(i)
    # The airbrake's rim and the edge of its well have no corners in common: hold what lies against the other's surface.
    lid, hull = (next(m for m in M if m.ob.name == n) for n in ('speedbrake', 'Fuselage'))
    for m, o in ((lid, hull), (hull, lid)):
        t = BVHTree.FromPolygons([(sx * p.x, p.y, p.z) for sx in ((1, -1) if o.half else (1,)) for p in W[id(o)]],
                                 [[v + k * len(o.P) for v in f] for k in ((0, 1) if o.half else (0,)) for f in o.F.values()])
        for i, p in enumerate(W[id(m)]):
            if p.z > .9 and -1.2 < p.y < 2.1 and m.of[i] and t.find_nearest(p, .03)[0] is not None:
                m.held.add(i)
    for m in M:                                                  # the hood's skirt behind the bar: without its
        if m.ob.name == 'canopy':                                # middle points a long face cuts inside the hull's edge
            m.held.update(i for i, p in enumerate(m.ob.matrix_world @ Vector(q) for q in m.P)
                          if m.of[i] and -10.92 + 6.9 < p.y < -10.92 + 7.0 and p.z < 1.45)
    for m in M:                                                  # frame bars, and door edges with their openings
        m.held.update(i for i in m.pinned if m.of[i])
    for m in M:                                                  # the ends of the joint between a stabilator and its root fairing
        if m.ob.name.startswith('elevator'):
            m.held.update(i for i, p in enumerate(m.ob.matrix_world @ Vector(q) for q in m.P)
                          if m.of[i] and (p.y > 9.7 and (abs(p.x) > 2.28 or abs(p.x) < 2.165) or 2.28 < abs(p.x) < 2.29))


def tris(obs):
    return sum(len(p.vertices) - 2 for o in obs for p in o.data.polygons)


def triangulate(obs):
    for o in obs:                                               # a cut leaves many-sided faces whose middle may lie outside them
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()


def strips(o, drop):
    """Bay ribs and pipes: of each bar only its broadest face that shows is kept."""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bm.faces.ensure_lookup_table()
    todo, out = set(range(len(bm.faces))), set(range(len(bm.faces)))
    while todo:
        bar, grow = set(), [todo.pop()]
        while grow:
            f = grow.pop()
            bar.add(f)
            for g in {g.index for v in bm.faces[f].verts for g in v.link_faces} & todo:
                todo.discard(g)
                grow.append(g)
        seen = [f for f in bar if f not in drop]
        if seen:
            side = {f: [g for g in bar if bm.faces[g].normal.dot(bm.faces[f].normal) > .99] for f in seen}
            out -= set(max(side.values(), key=lambda fs: sum(bm.faces[g].calc_area() for g in fs)))
    bm.free()
    return out


def thicken(lpj, ob, t, smooth):
    """A door thinned as bare skin gets its inner side, t inwards, and the rim between the two."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.normal_update()
    todo, pieces = set(bm.faces), []
    while todo:
        piece, grow = [], [todo.pop()]
        while grow:
            f = grow.pop()
            piece.append(f)
            for g in {g for v in f.verts for g in v.link_faces} & todo:
                todo.discard(g)
                grow.append(g)
        pieces.append(piece)
    skin = max(pieces, key=lambda fs: sum(f.calc_area() for f in fs))    # the frames inside it are small
    inward = -sum((f.normal * f.calc_area() for f in skin), Vector()).normalized() * t
    border = [(l.vert, l.link_loop_next.vert) for f in skin for l in f.loops if len(l.edge.link_faces) == 1]
    V = {v: bm.verts.new(v.co + inward) for v in {v for f in skin for v in f.verts}}
    new = [bm.faces.new([V[v] for v in reversed(f.verts)]) for f in skin]
    new += [bm.faces.new((b, a, V[a], V[b])) for a, b in border]
    red = next((i for i, m in enumerate(ob.data.materials) if m.name == DOOR_IN), None)
    if red is None:
        ob.data.materials.append(bpy.data.materials.get(DOOR_IN) or lpj.material(DOOR_IN))
        red = len(ob.data.materials) - 1
    for f in new[:len(skin)]:                                    # the inner side; the rim stays the skin's
        f.material_index = red
    for f in new:
        f.smooth = True
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.set_sharp_from_angle(angle=math.radians(smooth))
    ob.data.update()


DOOR_IN = '#6e2320'             # build_su33_v4.py's colour for the gear doors' inner side


def line_doors(lpj):
    """The doors' red inner sides become pieces of their own that swing with them: the sim wants one colour per
    gear piece. Named without 'door', so that neither the liveries nor the Hangar's paint goes over them."""
    sc = bpy.context.scene
    now = sc.frame_current
    for o in [o for o in bpy.data.collections['Gear'].objects if 'Door' in o.name]:
        red = next((i for i, m in enumerate(o.data.materials) if m.name == DOOR_IN), None)
        if red is None:
            continue
        keys = []
        for f in range(sc.frame_start, sc.frame_end + 1):
            sc.frame_set(f)
            keys.append((f, o.rotation_quaternion.copy()))
        at = o.location.copy()
        bm = bmesh.new()
        bm.from_mesh(o.data)
        lining = bm.copy()
        bmesh.ops.delete(lining, geom=[f for f in lining.faces if f.material_index != red], context='FACES')
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index == red], context='FACES')
        for v in lining.verts:                                   # as modelled: shut, in the airframe's frame
            v.co += at
        for f in lining.faces:
            f.material_index = 0
        bm.to_mesh(o.data)
        bm.free()
        o.data.materials.pop(index=red)
        me = bpy.data.meshes.new(o.name.replace('Door', 'Lining'))   # not mesh_object: it would turn the normals
        lining.to_mesh(me)                                       # of an open sheet as it likes
        lining.free()
        me.materials.append(bpy.data.materials[DOOR_IN])
        me.set_sharp_from_angle(angle=math.radians(40))
        ob = bpy.data.objects.new(me.name, me)
        bpy.data.collections['Gear'].objects.link(ob)
        lpj.gear_part(ob, tuple(at), keys)
    sc.frame_set(now)


# The bare metal of the rear engine bays: from BAY_S aft on top and underneath, from SIDE_S on the flanks.
BAY_METAL, BAY_S, SIDE_S = '#6d7278', 16.5, 18.5


def paint_engine_bays(lpj):
    """Colours the nacelles' rear skin metal grey. Done after the reduction, which would melt the edge away."""
    m = lpj.material(BAY_METAL)
    for ob in [o for o in bpy.data.objects if o.type == 'MESH' and o.name.startswith('Nacelle_')]:
        inv = ob.matrix_world.inverted()
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        for station in (BAY_S, SIDE_S):
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
                                   plane_co=inv @ Vector((0, lpj.Y(station), 0)),
                                   plane_no=ob.matrix_world.to_3x3().transposed() @ Vector((0, 1, 0)))
        if m.name not in ob.data.materials:
            ob.data.materials.append(m)
        slot = ob.data.materials.find(m.name)
        skin = {i for i, x in enumerate(ob.data.materials) if x.name in ('VEHICLE_PLANE_GREY', '#8a8784')}
        bm.normal_update()
        turn = ob.matrix_world.to_3x3()
        for f in bm.faces:
            if f.material_index not in skin:
                continue
            c = ob.matrix_world @ f.calc_center_median()
            n = turn @ f.normal
            if c.y - lpj.Y(0) > (SIDE_S if abs(n.x) > abs(n.z) else BAY_S):
                f.material_index = slot
        bm.to_mesh(ob.data)
        bm.free()


def slim(lpj, budget, smooth=40):
    obs = parts()
    lines = {o.name: long_lines(o) for o in obs if o.name in LENGTHWISE or o.name.startswith(SPANWISE)}
    triangulate(obs)
    before, drop = tris(obs), hidden(lpj)
    for o in obs:
        if o.name.startswith('BayRibs'):
            drop[o.name] = strips(o, drop[o.name])
    drop[HULL] = both_sides(bpy.data.objects[HULL], drop[HULL])
    solid = [o for o in obs if o.name == 'Probe' or o.name.startswith(SOLID)]
    for o in solid:
        drop[o.name] = set()                                    # whole: an open tube is a ribbon again from some side
        o.data.set_sharp_from_angle(angle=math.radians(smooth))
    seen = before - sum(len(o.data.polygons[i].vertices) - 2 for o in obs for i in drop[o.name])
    M, right = [], {}
    for o in obs:
        t = bpy.data.objects.get(twin(o.name) or '')
        if t and mirrored(o, t):
            right[t.name] = o.name
    for o in obs:
        if o.name in right or o in solid:
            continue
        m = Mesh(o, drop[o.name], o.name == HULL or mirrored(o, o), lines.get(o.name))
        if o.name in right.values():
            m.count = 2
        if o.get('thick'):
            m.count *= 2                                         # its inner side comes after
        if m.F:
            M.append(m)
        else:
            raise RuntimeError(o.name + ': nothing of it can be seen')
    hold(M)
    heap, n = [], 0

    def push(k, a, b):
        c, p = M[k].cost(a, b)
        heapq.heappush(heap, (c, k, a, b, M[k].stamp[a], M[k].stamp[b], tuple(p)))
    for k, m in enumerate(M):
        n += len(m.F) * m.count
        if m.ob.name.startswith('BayRibs'):
            continue
        for a, b in {(min(x, y), max(x, y)) for f in m.F.values() for x, y in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0]))}:
            push(k, a, b)
    worst = 0
    while n > budget and heap:
        c, k, a, b, sa, sb, p = heapq.heappop(heap)
        m = M[k]
        if (sa, sb) != (m.stamp[a], m.stamp[b]) or not m.fits(a, b, np.array(p)):
            continue
        n -= m.collapse(a, b, np.array(p))
        worst = c
        for v in m.ring(a):
            push(k, min(a, v), max(a, v))
    pairs = {l: r for r, l in right.items()}
    for m in M:
        m.write(m.ob, False, smooth)
        if m.ob.name in pairs:
            m.write(bpy.data.objects[pairs[m.ob.name]], True, smooth)
    for o in obs:
        if o.get('thick'):
            thicken(lpj, o, o['thick'], smooth)
            del o['thick']
    line_doors(lpj)
    paint_engine_bays(lpj)
    bpy.context.view_layer.update()
    return {'before': before, 'seen': seen, 'after': tris(parts()), 'cost': worst, 'halves': [m.ob.name for m in M if m.half],
            'pairs': len(pairs), 'parts': sorted(((tris([m.ob]), m.ob.name) for m in M), reverse=True)}


def seen_from(ways=26, step=.06):
    """What rays from all around meet (gear down, everything shut): [(distance, part, facing)], for holes()."""
    out, V, F, who = [], [], [], []
    for o in parts():
        n = len(V)
        V += [o.matrix_world @ v.co for v in o.data.vertices]
        for p in o.data.polygons:
            F.append([n + i for i in p.vertices])
            who.append((o.name, o.data.materials[p.material_index].name))
    tree, mid = BVHTree.FromPolygons(V, F), Vector((0, 0, .5))
    for d in rays(ways):
        u = d.orthogonal().normalized()
        w = d.cross(u)
        for i in range(int(-11.5 / step), int(11.5 / step)):
            for j in range(int(-11.5 / step), int(11.5 / step)):
                q = mid + u * i * step + w * j * step + d * 30
                h, n, f, t = tree.ray_cast(q, -d, 60)
                out.append(None if h is None else (t, who[f], n.dot(d) > 0, tuple(h)))
    return out


def holes(a, b, deep=.08):
    """Rays that go in where the full model `a` was shut, or meet the back of a face: [n, of, examples by part]."""
    bad, n, ex = 0, 0, {}
    for p, q in zip(a, b):
        if p is None or not p[2]:
            continue
        n += 1
        if q is None:
            continue
        if not q[2] or q[0] - p[0] > deep:
            bad += 1
            e = ex.setdefault(p[1][0], [0, []])
            e[0] += 1
            if len(e[1]) < 4:
                e[1].append((q[1][0], bool(q[2]), round(q[0] - p[0], 2), [round(c, 2) for c in p[3]]))
    return [bad, n, dict(sorted(ex.items(), key=lambda k: -k[1][0])[:12])]
