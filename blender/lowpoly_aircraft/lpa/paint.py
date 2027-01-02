"""Paint schemes: a camouflage pattern on the grey skin and flat decals (stars, numbers).

Spec keys (all optional):

    "camo": {"colors": ["#a9adb0", "#7d868d", "#c3c6c8"], "scale_m": 2.5, "seed": 3,
             "base": "VEHICLE_PLANE_GREY"}
        Every face of every mesh painted in *base* gets one of *colors*, picked from 3-D noise
        at the face centre (blotches about *scale_m* across). Mirrored left/right.

    "decals": [{"shape": "star" | "text", "side": "left" | "right" | "both",
                "at": [y, z] (body frame, metres), "size": m, "color": "#rrggbb",
                "border": "#rrggbb", "border_m": 0.04, "text": "21"}]
        Flat shapes laid on the body skin seen from the side: every vertex is projected along
        x onto the body and lifted 1 cm off it. A star is a red five-point star with an
        optional border; text uses block (seven-segment) digits, *size* = digit height.
"""
from __future__ import annotations

import functools
import math

import bmesh
import bpy
from mathutils import Vector, noise
from mathutils.bvhtree import BVHTree

from . import geometry as geo
from . import skins

# build_aircraft.py --number / --number-color: replaces 'text' / 'color' of every text decal.
TEXT_OVERRIDE: dict = {}

# Seven-segment layout on a unit digit 0.56 wide and 1 high: (x0, y0, x1, y1) per segment.
_W, _S = 0.56, 0.14
_SEG = {
    'a': (0, 1 - _S, _W, 1), 'g': (0, 0.5 - _S / 2, _W, 0.5 + _S / 2), 'd': (0, 0, _W, _S),
    'f': (0, 0.5, _S, 1), 'b': (_W - _S, 0.5, _W, 1), 'e': (0, 0, _S, 0.5), 'c': (_W - _S, 0, _W, 0.5),
}
_DIGITS = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd',
           '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg'}


def _star(r_out: float, r_in_ratio: float = 0.382):
    pts = []
    for k in range(10):
        r = r_out if k % 2 == 0 else r_out * r_in_ratio
        a = math.pi / 2 + k * math.pi / 5
        pts.append((r * math.cos(a), r * math.sin(a)))
    return pts


def _text_polys(text: str, h: float):
    """Rectangles (u, v) for block digits, centred on (0, 0); u runs along the reading direction."""
    adv = (_W + 0.22) * h
    total = adv * len(text) - 0.22 * h
    polys = []
    for i, ch in enumerate(text):
        x0 = -total / 2 + i * adv
        for s in _DIGITS.get(ch, ''):
            a, b, c, d = _SEG[s]
            polys.append([(x0 + a * h, b * h - h / 2), (x0 + c * h, b * h - h / 2),
                          (x0 + c * h, d * h - h / 2), (x0 + a * h, d * h - h / 2)])
    return polys


def apply_camo(objects, cfg: dict) -> None:
    colors = cfg['colors']
    base = cfg.get('base', 'VEHICLE_PLANE_GREY')
    scale = float(cfg.get('scale_m', 2.5))
    seed = Vector((float(cfg.get('seed', 3)) * 17.3, 5.1, 2.7))
    for obj in objects:
        mats = [m.name for m in obj.data.materials]
        if base not in mats:
            continue
        bi = mats.index(base)
        slots = []
        for c in colors:
            if c not in mats:
                obj.data.materials.append(geo.get_material(c))
                mats.append(c)
            slots.append(mats.index(c))
        mw = obj.matrix_world
        for p in obj.data.polygons:
            if p.material_index != bi:
                continue
            x, y, z = geo.from_bl(mw @ p.center)
            n = noise.noise(Vector((abs(x), y, z)) / scale + seed)  # |x|: same pattern both sides
            k = 0 if n < -0.12 else (1 if n < 0.18 else 2)
            p.material_index = slots[min(k, len(slots) - 1)]


def _project(bvh, y: float, z: float, sx: float):
    o = geo.to_bl((sx * 6.0, y, z))
    d = geo.to_bl((-sx, 0.0, 0.0)) - geo.to_bl((0.0, 0.0, 0.0))
    hit, nrm, _, _ = bvh.ray_cast(o, d)
    if hit is None:
        return None
    if nrm.dot(d) > 0:
        nrm = -nrm
    return hit + nrm * 0.01


def add_decals(hull: bpy.types.Object, decals: list, override: dict | None = None) -> None:
    """*override*: a skin's own side number / colour (wins over --number / --number-color)."""
    bvh = BVHTree.FromObject(hull, bpy.context.evaluated_depsgraph_get())
    me = hull.data
    bm = bmesh.new()
    bm.from_mesh(me)
    mats = [m.name for m in me.materials]

    def slot(color):
        if color not in mats:
            me.materials.append(geo.get_material(color))
            mats.append(color)
        return mats.index(color)

    for dec in decals:
        if dec['shape'] == 'text':
            dec = {**dec, **TEXT_OVERRIDE, **(override or {})}
        y0, z0 = dec['at']
        size = float(dec['size'])
        sides = {'left': [1.0], 'right': [-1.0], 'both': [1.0, -1.0]}[dec.get('side', 'both')]
        layers = []
        if dec['shape'] == 'star':
            if dec.get('border'):
                layers.append((dec['border'], [_star(size / 2 + float(dec.get('border_m', 0.04)))], 0.0))
            layers.append((dec['color'], [_star(size / 2)], 0.004))
        else:
            layers.append((dec['color'], _text_polys(str(dec['text']), size), 0.0))
        for sx in sides:
            # Seen from outside on the +x side, screen right is aft (-z); on the -x side it is +z.
            ur = -sx
            for color, polys, lift in layers:
                mi = slot(color)
                for poly in polys:
                    vs = []
                    for u, v in poly:
                        p = _project(bvh, y0 + v, z0 + ur * u, sx)
                        if p is None:
                            break
                        n_out = geo.to_bl((sx, 0, 0)) - geo.to_bl((0, 0, 0))
                        vs.append(bm.verts.new(p + n_out * lift))
                    else:
                        f = bm.faces.new(vs)
                        f.material_index = mi
                        f.normal_update()
                        if Vector(f.normal).dot(geo.to_bl((sx, 0, 0)) - geo.to_bl((0, 0, 0))) < 0:
                            f.normal_flip()
                        continue
                    for v in vs:
                        bm.verts.remove(v)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    bm.to_mesh(me)
    bm.free()


# ---------------------------------------------------------------------------------------------
# Painted pattern: outlines cut into the skin (paint.json)
#
# {"base": "#aeb2b4", "material": "VEHICLE_PLANE_GREY",
#  "regions": [{"view": "side" | "top" | "bottom" | "front" | "rear", "color": "#7f888f", "mirror": true,
#               "x_side": 1, "pts": [[z, h], ...]}]}
# A camera view ("dir:x,y,z", painted in the Hangar's 3-D view) is seen along the unit look
# direction (x, y, z) and paints the skin turned towards it where nothing lies in front; its
# [u, v] lie on the plane across it (_dir_basis); its mirror is the view mirrored across x = 0.
# Body frame (x left wing, y up, z nose), before the shift onto the wheels. A side outline is
# [z, y] seen along x and paints the skin facing sideways (both sides when mirrored, else +x);
# a top/bottom outline is [z, x] seen along y and paints the skin turned up/down (mirrored
# across x = 0 by default); a front/rear outline is [x, y] seen along z and paints the skin
# turned forward/aft (a nose, a radome, intakes; mirrored across x = 0). Every outline edge is cut into the faces it crosses, so the colour
# boundary follows the drawn shape, not the existing triangles. Later regions paint over
# earlier ones. A tactical number ("number", "layers") is painted from its layers (skins.flat_regions).

def load_pattern(spec: dict, spec_dir: str) -> dict | None:
    """The paint pattern: spec "paint" (a dict, or a file name; default paint.json next to the spec)."""
    import json
    import os
    p = spec.get('paint', 'paint.json')
    if isinstance(p, dict):
        return p
    path = os.path.join(spec_dir, p)
    if not os.path.exists(path):
        return None
    with open(path) as f:
        return json.load(f)


def _inside(pt, poly) -> bool:
    x, y = pt
    c = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def _view_of(n) -> str:
    """Which drawing view a face (body-frame normal n) is painted from."""
    a = [abs(c) for c in n[:3]]
    if a[2] > a[0] and a[2] > a[1]:
        return 'front' if n[2] > 0 else 'rear'
    return 'side' if a[0] >= a[1] else ('top' if n[1] > 0 else 'bottom')


def _is_dir(view) -> bool:
    return isinstance(view, str) and view.startswith('dir:')


@functools.lru_cache(maxsize=64)
def _dir_basis(view):
    """A camera view 'dir:x,y,z' (the Hangar's 3-D view brush): the unit look direction d (body
    frame) and the axes U, V of its drawing plane (the same basis as the Hangar's paintBasis)."""
    d = Vector(tuple(float(c) for c in view[4:].split(','))).normalized()
    a = Vector((0.0, 1.0, 0.0)) if abs(d.y) < 0.9 else Vector((0.0, 0.0, 1.0))
    u = a.cross(d).normalized()
    return d, u, d.cross(u)


def _dir_mirror(view) -> str:
    x, y, z = view[4:].split(',')
    return f'dir:{-float(x)},{y},{z}'


def _uv(p, view):
    """2-D drawing coordinates of a body-frame point: side [z, y], top/bottom [z, x], front/rear [x, y];
    a camera view: along its plane's axes."""
    if _is_dir(view):
        _, u, v = _dir_basis(view)
        return (p[0] * u.x + p[1] * u.y + p[2] * u.z, p[0] * v.x + p[1] * v.y + p[2] * v.z)
    if view in ('front', 'rear'):
        return (p[0], p[1])
    return (p[2], p[1]) if view == 'side' else (p[2], p[0])


def _variants(region):
    """(view, sign, pts) for a region and its mirror. sign: which x side a side view paints
    (+1/-1) or 0 for any; top/bottom mirrors flip the drawing's x."""
    view = region['view']
    pts = [tuple(map(float, p)) for p in region['pts']]
    mirror = region.get('mirror', True)
    if view == 'side':
        side = int(region.get('x_side', 1))   # one-sided: +1 the left-wing side, -1 the right
        return [('side', side, pts)] + ([('side', -side, pts)] if mirror else [])
    out = [(view, 0, pts)]
    if _is_dir(view):
        # The mirror of a camera view is the view mirrored across x = 0, its drawing's u negated.
        return out + ([(_dir_mirror(view), 0, [(-u, v) for u, v in pts])] if mirror else [])
    if mirror and view in ('front', 'rear'):
        out.append((view, 0, [(-x, y) for x, y in pts]))
    elif mirror:
        out.append((view, 0, [(z, -x) for z, x in pts]))
    return out


def occluder_tree(objs) -> BVHTree:
    """All the given meshes in one BVH tree, world frame (what can hide a face from a view)."""
    bm = bmesh.new()
    for o in objs:
        part = bmesh.new()
        part.from_mesh(o.data)
        part.transform(o.matrix_world)
        me = bpy.data.meshes.new('_occ')
        part.to_mesh(me)
        part.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree


def _hidden(tree: BVHTree | None, p: Vector, look: Vector) -> bool:
    """Something in front of point p, seen from the view looking back along *look*?"""
    if tree is None:
        return False
    hit = tree.ray_cast(p + look * 0.03, look, 200.0)
    return hit[0] is not None


def apply_pattern(hull: bpy.types.Object, cfg: dict, others=(), occluder: BVHTree | None = None) -> int:
    """Cut the paint.json outlines into *hull* and colour them; returns the painted face count.
    *others* (separate body meshes) only get the base colour. With *occluder* (every painted part,
    world frame; see occluder_tree) a face takes a view's shape only where nothing lies in front
    of it seen from that view (a nacelle under the wing keeps its colour under a top-view shape)."""
    base_mat = cfg.get('material', 'VEHICLE_PLANE_GREY')
    base = cfg.get('base', '#aeb2b4')
    for obj in list(others) + [hull]:
        mats = [m.name if m is not None else None for m in obj.data.materials]
        if base_mat in mats:
            obj.data.materials[mats.index(base_mat)] = geo.get_material(base)
    me = hull.data
    mats = [m.name for m in me.materials]

    def slot(color):
        if color not in mats:
            me.materials.append(geo.get_material(color))
            mats.append(color)
        return mats.index(color)

    paintable = {slot(base)}
    bm = bmesh.new()
    bm.from_mesh(me)
    mw = hull.matrix_world
    mwi = mw.inverted()
    mwi_n = mw.to_3x3().inverted().transposed()
    xax = geo.to_bl((1, 0, 0)) - geo.to_bl((0, 0, 0))
    yax = geo.to_bl((0, 1, 0)) - geo.to_bl((0, 0, 0))
    painted = 0
    for region in skins.flat_regions(cfg.get('regions', [])):
        ci = slot(region['color'])
        for view, sign, pts in _variants(region):
            if len(pts) < 3:
                continue

            dirb = _dir_basis(view) if _is_dir(view) else None

            def faces_here():
                out = []
                for f in bm.faces:
                    if f.material_index not in paintable:
                        continue
                    f.normal_update()
                    n = geo.from_bl(mw.to_3x3() @ f.normal)
                    # Every face turned towards the view at all, so a shape across a
                    # rounded nose fills completely, not only the faces facing mostly sideways.
                    if dirb:
                        facing = -Vector(n).dot(dirb[0])
                    else:
                        facing = {'side': n[0] * sign, 'top': n[1], 'bottom': -n[1],
                                  'front': n[2], 'rear': -n[2]}[view]
                    if facing <= 0.02:
                        continue
                    out.append(f)
                return out

            # Cut every outline edge into the faces it crosses (plane through the edge, along
            # the view axis), limited to faces whose drawing bbox meets the edge's.
            for i in range(len(pts)):
                (a0, a1), (b0, b1) = pts[i], pts[(i + 1) % len(pts)]
                lo0, hi0 = min(a0, b0) - 0.02, max(a0, b0) + 0.02
                lo1, hi1 = min(a1, b1) - 0.02, max(a1, b1) + 0.02
                cand = []
                for f in faces_here():
                    uvs = [_uv(geo.from_bl(mw @ v.co), view) for v in f.verts]
                    if (max(u for u, _ in uvs) < lo0 or min(u for u, _ in uvs) > hi0
                            or max(v for _, v in uvs) < lo1 or min(v for _, v in uvs) > hi1):
                        continue
                    cand.append(f)
                if not cand:
                    continue
                if dirb:
                    d, du, dv = dirb
                    pa, pb = du * a0 + dv * a1, du * b0 + dv * b1
                    p0 = geo.to_bl(pa)
                    nrm = geo.to_bl((pb - pa).cross(d))
                elif view == 'side':
                    p0 = geo.to_bl((0.0, a1, a0))
                    e = geo.to_bl((0.0, b1, b0)) - p0
                    nrm = e.cross(xax)
                elif view in ('front', 'rear'):
                    p0 = geo.to_bl((a0, a1, 0.0))
                    e = geo.to_bl((b0, b1, 0.0)) - p0
                    nrm = e.cross(geo.to_bl((0, 0, 1)) - geo.to_bl((0, 0, 0)))
                else:
                    p0 = geo.to_bl((a1, 0.0, a0))
                    e = geo.to_bl((b1, 0.0, b0)) - p0
                    nrm = e.cross(yax)
                if nrm.length < 1e-9:
                    continue
                geom = list(cand) + list({ed for f in cand for ed in f.edges}) + list({v for f in cand for v in f.verts})
                # The mesh is cut in its own frame (a surface or door sits at its hinge, not the origin).
                bmesh.ops.bisect_plane(bm, geom=geom, plane_co=mwi @ p0,
                                       plane_no=(mwi_n @ nrm).normalized(), dist=1e-4)
            toward = tuple(-dirb[0]) if dirb else {
                'side': (sign, 0.0, 0.0), 'top': (0.0, 1.0, 0.0), 'bottom': (0.0, -1.0, 0.0),
                'front': (0.0, 0.0, 1.0), 'rear': (0.0, 0.0, -1.0)}[view]
            look = (geo.to_bl(toward) - geo.to_bl((0.0, 0.0, 0.0))).normalized()
            for f in faces_here():
                c = f.calc_center_median()
                if _inside(_uv(geo.from_bl(mw @ c), view), pts) and not _hidden(occluder, mw @ c, look):
                    f.material_index = ci
                    painted += 1
            paintable.add(ci)
    # Each outline edge cuts its plane right across every face it touches, so most of the new
    # edges split a flat facet into pieces of the same colour. Merge those pieces back (same
    # material, within 0.5 deg) so the paint costs only the edges that bound a colour.
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(0.5), use_dissolve_boundaries=False,
                             verts=list(bm.verts), edges=list(bm.edges), delimit={'MATERIAL'})
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    bm.to_mesh(me)
    bm.free()
    return painted


def add_lining(hull: bpy.types.Object, cfg) -> int:
    """Inside skin: every hull face again, turned inwards, in a dark interior colour.

    The game (and the Hangar) cull back faces, so without it a look through a window, an
    intake or any opening shows straight through the far wall to the outside. The lining
    faces only show from inside; from outside they are back faces and culled. Separate
    vertices, so the outer skin's normals stay as they are. Returns the faces added.
    """
    cfg = cfg if isinstance(cfg, dict) else {'color': cfg if isinstance(cfg, str) else '#1d2024'}
    me = hull.data
    mats = [m.name for m in me.materials]
    color = cfg.get('color', '#1d2024')
    if color not in mats:
        me.materials.append(geo.get_material(color))
        mats.append(color)
    mi = mats.index(color)
    bm = bmesh.new()
    bm.from_mesh(me)
    src = list(bm.faces)
    added = 0
    for f in src:
        vs = [bm.verts.new(v.co) for v in reversed(f.verts)]
        nf = bm.faces.new(vs)
        nf.material_index = mi
        nf.smooth = False
        added += 1
    bm.to_mesh(me)
    bm.free()
    me.update()
    return added
