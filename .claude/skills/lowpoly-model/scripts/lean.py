"""Geometry helpers for building at the target triangle count, on top of lowpoly-jet's lpj.

A build script does `import lpj, lean` (both folders on sys.path), calls lpj.set_length(), and then makes every part
from hand-placed points. Because a neighbouring part can be made of the very same points (a door from the hull's own
rows, a frame from the glass's own edge), seams cannot open. demo_lean.py uses every function here.
"""
import itertools
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'lowpoly-jet', 'scripts'))
import lpj  # noqa: E402

_PART = itertools.count()
lerp = lambda a, b, t: a + (b - a) * t


def P3(x: float, s: float, z: float) -> Vector:
    """Point from half width x (+ left), station s (metres aft of the nose) and height z."""
    return Vector((x, lpj.Y(s), z))


def flip(p) -> Vector:
    return Vector((-p[0], p[1], p[2]))


def skin(name, rings, mats, coll='Body', caps=(True, True), closed=True, smooth=32.0):
    """Loft of rings of equal length. Lines through the same index of every ring become the polygons' long edges, so run
    the rings along the part (nose to tail on a hull, root to tip on a wing) and keep point j meaning the same feature.

    mats: a material name, or mats(i, j) for the face between rings i, i+1 and points j, j+1 (None leaves it open:
    cut a door or a bay that way). caps: end faces; 'strip' closes a thin bent outline as outer against inner half.
    smooth: auto-smooth angle in degrees, None for flat facets."""
    mat = mats if callable(mats) else lambda i, j: mats
    bm, names = bmesh.new(), []

    def face(verts, m):
        verts = [v for t, v in enumerate(verts) if all((v.co - w.co).length > 2e-5 for w in verts[:t])]
        if m is not None and len(verts) > 2:
            if m not in names:
                names.append(m)
            bm.faces.new(verts).material_index = names.index(m)

    V = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(V[0])
    for i, (a, b) in enumerate(zip(V, V[1:])):
        for j in range(n if closed else n - 1):
            face([a[j], b[j], b[(j + 1) % n], a[(j + 1) % n]], mat(i, j))
    for on, r, i in ((caps[0], V[0], 0), (caps[1], V[-1], len(V) - 2)):
        if on == 'strip':
            for j in range(n // 2 - 1):
                face([r[j], r[j + 1], r[n - 2 - j], r[n - 1 - j]], mat(i, 0))
        elif on:
            face(r, mat(i, 0))
    for v in [v for v in bm.verts if not v.link_faces]:
        bm.verts.remove(v)
    return lpj.mesh_object(name, bm, names, coll, smooth_deg=smooth)


def mirrored_hull(name, half_rings, mats, **kw):
    """A hull from one side only, so it is exactly symmetric. half_rings: points from the top centre line (x = 0) down the
    left side to the bottom centre line (x = 0). mats(i, j) counts j on the half; both sides get the same."""
    n = len(half_rings[0])
    rings = [list(r) + [flip(p) for p in reversed(r[1:-1])] for r in half_rings]
    mat = mats if callable(mats) else lambda i, j: mats
    return skin(name, rings, lambda i, j: mat(i, j if j < n - 1 else 2 * n - 3 - j), **kw)


def join(target, others):
    bpy.ops.object.select_all(action='DESELECT')
    for o in (*others, target):
        o.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
    return target


def rods(name, parts, mat, coll='Gear'):
    """One object from tubes ('t', [(point, radius), ...], sides) and flat bars ('l', a, b, across, width_a, width_b, thick).
    Six sides are enough for a jack or piston, eight for a leg, four for side arms and links."""
    out = []
    for part in parts:
        if part[0] == 't':
            pts = [Vector(q) for q, _ in part[1]]
            d = (pts[-1] - pts[0]).normalized()
            e1 = d.orthogonal().normalized()
            e2 = d.cross(e1)
            angles = [math.tau * i / part[2] for i in range(part[2])]
            rings = [[q + (e1 * math.cos(a) + e2 * math.sin(a)) * r for a in angles] for q, (_, r) in zip(pts, part[1])]
        else:
            _, a, b, across, wa, wb, thick = part
            a, b, u = Vector(a), Vector(b), Vector(across).normalized()
            v = (b - a).cross(u).normalized() * thick / 2
            rings = [[q - u * w / 2 - v, q + u * w / 2 - v, q + u * w / 2 + v, q - u * w / 2 + v] for q, w in ((a, wa), (b, wb))]
        out.append(skin(f'{name}~{next(_PART)}', rings, mat, coll, smooth=40.0))
    if len(out) > 1:
        join(out[0], out[1:])
    out[0].name = name
    return out[0]


def bar(name, path, mat, inward, width=.035, deep=.03, along=(0, 1, 0), coll='Body'):
    """A frame bar that reads equally wide from every angle: four flat faces with a rectangular section, its outer face in
    the surface it frames. path: points on that surface; inward(p): a point the bar's depth heads for; along: the
    direction the width is measured in. Build the glass edges at p -/+ along * width / 2 so they share the corners."""
    w = Vector(along).normalized() * width / 2
    rings = []
    for p in path:
        p = Vector(p)
        d = (Vector(inward(p)) - p).normalized() * deep
        rings.append([p - w, p + w, p + w + d, p - w + d])
    return skin(name, rings, mat, coll, smooth=None)


def surface_pair(ob, hinge_a, hinge_b, base, **kw):
    """ob (the left one) and its mirror as sim surfaces base + 'Left' / 'Right'. kw goes to lpj.make_surface (kind=...)."""
    right = lpj.mirror_object(ob, base + '~R')
    lpj.make_surface(ob, tuple(hinge_a), tuple(hinge_b), base + 'Left', side='L', **kw)
    lpj.make_surface(right, tuple(flip(hinge_a)), tuple(flip(hinge_b)), base + 'Right', side='R', **kw)
    return ob, right


def door(name, rows, mat, thick, hinge, axis, deg, inward, when=(0.0, 1.0)):
    """A gear door made of the hull's own points (rows of the faces left open there), so shut it leaves no crack.
    inward(p): a point the thickness heads for. hinge, axis: the hinge line; the sign of deg is chosen so it opens down.
    when: the share of the door-opening time this door moves in, to let one door clear another."""
    back = lambda p: p + (Vector(inward(p)) - p).normalized() * thick
    ob = skin(name, [list(r) + [back(p) for p in reversed(r)] for r in rows], mat, 'Gear', caps=('strip', 'strip'))
    hinge = Vector(hinge)
    c = sum((p for r in rows for p in r), Vector()) / sum(len(r) for r in rows) - hinge
    low = lambda a: (Matrix.Rotation(math.radians(a), 3, Vector(axis)) @ c).z
    (f0, shut), (f1, wide), *rest = lpj.door_keys(axis, deg if low(deg) < low(-deg) else -deg)
    a, b = when
    keys = [(f0, shut)] + ([(lerp(f0, f1, a), shut)] if a else []) + [(lerp(f0, f1, b), wide)] + ([(f1, wide)] if b < 1 else []) + rest
    lpj.gear_part(ob, tuple(hinge), keys)
    return ob
