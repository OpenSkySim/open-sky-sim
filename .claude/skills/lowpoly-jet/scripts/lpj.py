"""lpj: Blender-side helpers for building an accurate low-poly jet from calibrated drawings.

Load it in the running Blender (Blender MCP connector `execute_blender_code`, or the Text Editor):

    import sys, importlib
    sys.path.insert(0, r'<repo>/.claude/skills/lowpoly-jet/scripts')
    import lpj; importlib.reload(lpj)

Frame (the sim's body frame through lpa.geometry.to_bl, so lpa's export_pack works unchanged):
    Blender -Y = forward (nose), +X = left wing, +Z = up, metres.
    Station s = metres aft of the nose tip; lpj.Y(s) gives the Blender y (nose at y = -L/2,
    origin at mid-length on the drawing's datum line). Set the length first: lpj.set_length(L).

Collections it writes (the names lpa/export.py reads):
    Body      static hull, wings, nacelles, canopy glass ... -> <id>.glb
    Surfaces  hinge-pivoted moving parts (lpa_* props)       -> <id>_<role>.glb each
    Gear      legs, wheels, gear doors, one action each      -> <id>_gear.glb (animated)
    Shadow    ground footprint                               -> <id>_shadow.glb
    <ID>_refs      reference image empties (never exported)
    <ID>_outlines  traced outline curves (never exported)
    <ID>_check     slice / overlay helpers (never exported)
"""
from __future__ import annotations

import json
import math
import os
import sys

import bmesh  # type: ignore
import bpy  # type: ignore
from mathutils import Matrix, Quaternion, Vector  # type: ignore
from mathutils.bvhtree import BVHTree  # type: ignore

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
LPA_DIR = os.path.join(REPO, 'blender', 'lowpoly_aircraft')

GEAR_FRAMES = (1, 30)          # frame 1 = gear up, frame 30 = gear down (the sim's clip runs 0..1 = up..down)
GEAR_MID = 0.5 * (GEAR_FRAMES[0] + GEAR_FRAMES[1])

# Defaults from lpa/build.py SURFACE_TYPES: control, (sign left, sign right), max deflection deg.
SURFACE_TYPES = {
    'aileron':    ('roll', (-1.0, 1.0), 20.0),
    'flap':       ('flaps', (-1.0, -1.0), 35.0),
    'elevator':   ('pitch', (1.0, 1.0), 25.0),
    'stabilator': ('pitch', (1.0, 1.0), 20.0),
    'rudder':     ('yaw', (1.0, 1.0), 25.0),
    'spoiler':    ('airbrake', (1.0, 1.0), 45.0),
    'airbrake':   ('airbrake', (1.0, 1.0), 45.0),
    'slat':       ('slats', (1.0, 1.0), 15.0),
    'louvre':     ('louvres', (1.0, 1.0), 36.0),   # auxiliary intake doors; the sim leaves an unknown channel shut
    'canard':     ('pitch', (-1.0, -1.0), 20.0),
    'canopy':     ('doors', (1.0, 1.0), 40.0),  # canopies and doors share one channel (Shift+C in the sim)
    'door':       ('doors', (1.0, 1.0), 90.0),  # cabin, crew or cargo door
}

_STATE = {'L': None, 'y_nose': None, 'id': 'JET'}


# ------------------------------------------------------------------ frame
def set_length(length_m: float, aircraft_id: str | None = None, y_nose: float | None = None) -> None:
    """Fix the frame: overall length (nose tip to tail), optional id for collection names."""
    _STATE['L'] = float(length_m)
    _STATE['y_nose'] = -0.5 * float(length_m) if y_nose is None else float(y_nose)
    if aircraft_id:
        _STATE['id'] = aircraft_id


def Y(s: float) -> float:
    """Blender y of station s (metres aft of the nose tip)."""
    if _STATE['y_nose'] is None:
        raise RuntimeError('call lpj.set_length(L) first')
    return _STATE['y_nose'] + float(s)


def S(y: float) -> float:
    return float(y) - _STATE['y_nose']


def to_body(v) -> list[float]:
    """Blender vector -> sim body frame (x left, y up, z forward); lpa.geometry.from_bl."""
    return [round(float(v[0]), 5), round(float(v[2]), 5), round(float(-v[1]), 5)]


def coll(name: str, parent=None) -> bpy.types.Collection:
    c = bpy.data.collections.get(name)
    if c is None:
        c = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(c)
    return c


def put(obj, collection: str):
    """Move obj into exactly one collection."""
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    coll(collection).objects.link(obj)
    return obj


def clear(collection: str) -> None:
    """Delete every object in a collection (the build's own output only)."""
    c = bpy.data.collections.get(collection)
    if not c:
        return
    for o in list(c.objects):
        data = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        if data is not None and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Curve):
                bpy.data.curves.remove(data)


def material(name: str) -> bpy.types.Material:
    """A material the sim reads: a PaletteCategory (VEHICLE_PLANE_GREY, GLASS, ...) or '#rrggbb'."""
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        rgba = (0.55, 0.57, 0.6, 1.0)
        if name.startswith('#') and len(name) == 7:
            rgba = tuple(int(name[i:i + 2], 16) / 255 for i in (1, 3, 5)) + (1.0,)
        elif name == 'GLASS':
            rgba = (0.1, 0.12, 0.15, 1.0)
        elif name == 'VEHICLE_PLANE_ENGINE':
            rgba = (0.12, 0.12, 0.12, 1.0)
        m.diffuse_color = rgba
    return m


# ------------------------------------------------------------------ reference images
_AXIS = {'+X': (1, 0, 0), '-X': (-1, 0, 0), '+Y': (0, 1, 0), '-Y': (0, -1, 0), '+Z': (0, 0, 1), '-Z': (0, 0, -1)}
# (image right, image up) in Blender for the usual drawing layouts
VIEW_AXES = {
    'side':  ('+Y', '+Z'),   # seen from the left (+X), nose to the image's left
    'top':   ('-X', '-Y'),   # seen from above, nose up
    'front': ('+X', '+Z'),   # seen from ahead: the left wing (+X) on the image's right
    'rear':  ('-X', '+Z'),   # seen from behind (sections are often drawn so)
    'bottom': ('+X', '-Y'),  # seen from below, nose up
}


def scale_from(p0_px, p1_px, metres: float, along: str | None = None) -> float:
    """m/px from two pixels a known distance apart (nose tip and tail, wing tips ...).
    along='u' or 'v' measures only that image direction: a nose tip and a tail that sit at
    different heights are still 'length' apart horizontally."""
    if along in ('u', 'v'):
        i = 0 if along == 'u' else 1
        return float(metres) / abs(float(p1_px[i]) - float(p0_px[i]))
    return float(metres) / math.dist(p0_px, p1_px)


def add_reference(name: str, path: str, view: str, m_per_px: float, anchor_px, anchor,
                  axes=None, opacity: float = 0.5, front: bool = False) -> bpy.types.Object:
    """Image empty placed so that pixel anchor_px sits on the Blender point anchor and every
    pixel is m_per_px metres. view: side/top/front/rear/bottom (or give axes=('+Y','+Z')).
    For a cross-section drawing at station s use view='front' (or 'rear') and
    anchor=(0, Y(s), z_datum) with anchor_px on its centreline and datum.
    The calibration is stored on the empty (lpj_cal), for px_to_world and overlay renders."""
    img = bpy.data.images.load(os.path.abspath(path), check_existing=True)
    w, h = img.size
    r, u = (Vector(_AXIS[a]) for a in (axes or VIEW_AXES[view]))
    n = r.cross(u)
    k = float(m_per_px)
    u0, v0 = (float(c) for c in anchor_px)
    loc = Vector(anchor) - r * (u0 * k) - u * ((h - v0) * k)
    ob = bpy.data.objects.get(name)
    if ob is None:
        ob = bpy.data.objects.new(name, None)
    put(ob, f"{_STATE['id']}_refs")
    ob.empty_display_type = 'IMAGE'
    ob.data = img
    ob.empty_display_size = max(w, h) * k
    ob.empty_image_offset = (0.0, 0.0)
    ob.matrix_world = Matrix((
        (r.x, u.x, n.x, loc.x),
        (r.y, u.y, n.y, loc.y),
        (r.z, u.z, n.z, loc.z),
        (0, 0, 0, 1)))
    ob.use_empty_image_alpha = True
    ob.color[3] = opacity
    ob.empty_image_depth = 'FRONT' if front else 'BACK'
    ob.show_empty_image_only_axis_aligned = view in VIEW_AXES
    ob.hide_select = True
    ob['lpj_cal'] = json.dumps({'file': os.path.abspath(path), 'view': view, 'k': k, 'w': w, 'h': h,
                                'r': list(r), 'u': list(u), 'origin': list(loc)})
    return ob


def calibration(ref_name: str) -> dict:
    return json.loads(bpy.data.objects[ref_name]['lpj_cal'])


def px_to_world(ref_name: str, pts_px) -> list[Vector]:
    """Image pixels (u right, v down) of a calibrated reference -> Blender points on its plane."""
    c = calibration(ref_name)
    o, r, u, k, h = Vector(c['origin']), Vector(c['r']), Vector(c['u']), c['k'], c['h']
    return [o + r * (float(p[0]) * k) + u * ((h - float(p[1])) * k) for p in pts_px]


def world_to_px(ref_name: str, pts) -> list[tuple[float, float]]:
    c = calibration(ref_name)
    o, r, u, k, h = Vector(c['origin']), Vector(c['r']), Vector(c['u']), c['k'], c['h']
    return [((Vector(p) - o).dot(r) / k, h - (Vector(p) - o).dot(u) / k) for p in pts]


# ------------------------------------------------------------------ outlines (traced curves)
def add_outline(name: str, pts, closed: bool = False, collection: str | None = None) -> bpy.types.Object:
    """Poly curve through Blender points; replaces an existing curve of that name.
    Name it <View>_<Part>[_L] (Side_Fuselage, Top_Wing_L, Sec_C ...): the build reads it back."""
    old = bpy.data.objects.get(name)
    if old is not None:
        data = old.data
        bpy.data.objects.remove(old, do_unlink=True)
        if data is not None and data.users == 0:
            bpy.data.curves.remove(data)
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    sp = cu.splines.new('POLY')
    sp.points.add(len(pts) - 1)
    for p, v in zip(sp.points, pts):
        p.co = (float(v[0]), float(v[1]), float(v[2]), 1.0)
    sp.use_cyclic_u = closed
    ob = bpy.data.objects.new(name, cu)
    ob.color = (1.0, 0.1, 0.1, 1.0)
    ob.show_in_front = True
    put(ob, collection or f"{_STATE['id']}_outlines")
    return ob


def outline_from_px(name: str, ref_name: str, pts_px, closed: bool = False) -> bpy.types.Object:
    return add_outline(name, px_to_world(ref_name, pts_px), closed)


def outline(name: str) -> list[Vector]:
    """World points of a traced curve (first spline), as edited by hand in Blender."""
    o = bpy.data.objects[name]
    mw = o.matrix_world
    sp = o.data.splines[0]
    pts = sp.points if sp.type == 'POLY' else sp.bezier_points
    return [mw @ (p.co.xyz if sp.type == 'POLY' else p.co) for p in pts]


_IDX = {'x': 0, 'y': 1, 'z': 2}


def chains(pts, along: str = 'y', value: str = 'z'):
    """Split a closed outline at its two extremes along an axis into (upper, lower) chains of
    (along, value) sorted by along. Side_Fuselage -> top and bottom lines; Top_Fuselage with
    value='x' -> left edge (upper) and right edge (lower)."""
    a, b = _IDX[along], _IDX[value]
    i0 = min(range(len(pts)), key=lambda i: pts[i][a])
    p = list(pts[i0:]) + list(pts[:i0])
    i1 = max(range(len(p)), key=lambda i: p[i][a])
    c1, c2 = p[:i1 + 1], p[i1:] + p[:1]
    c1 = sorted((float(v[a]), float(v[b])) for v in c1)
    c2 = sorted((float(v[a]), float(v[b])) for v in c2)
    m1 = sum(v for _, v in c1) / len(c1)
    m2 = sum(v for _, v in c2) / len(c2)
    return (c1, c2) if m1 >= m2 else (c2, c1)


def interp(chain, t: float) -> float:
    """Linear interpolation in a sorted (t, value) chain, clamped at its ends."""
    if t <= chain[0][0]:
        return chain[0][1]
    for (ta, va), (tb, vb) in zip(chain, chain[1:]):
        if ta <= t <= tb:
            return va if tb == ta else va + (vb - va) * (t - ta) / (tb - ta)
    return chain[-1][1]


def resample(pts, n: int) -> list[Vector]:
    """n points evenly spaced by arc length along an open polyline."""
    pts = [Vector(p) for p in pts]
    d = [0.0]
    for a, b in zip(pts, pts[1:]):
        d.append(d[-1] + (b - a).length)
    out, j = [], 0
    for i in range(n):
        t = d[-1] * i / (n - 1)
        while j < len(d) - 2 and d[j + 1] < t:
            j += 1
        f = 0.0 if d[j + 1] == d[j] else (t - d[j]) / (d[j + 1] - d[j])
        out.append(pts[j].lerp(pts[j + 1], min(max(f, 0.0), 1.0)))
    return out


# ------------------------------------------------------------------ stations and cross-sections
def auto_stations(s0: float, s1: float, funcs, tol: float = 0.02, forced=(), samples: int = 400) -> list[float]:
    """Fewest stations between s0 and s1 such that straight lines between them stay within tol
    metres of every profile in funcs (callables s -> metres: top, bottom, half width ...).
    forced: stations that must exist (section drawings, canopy ends, intake lip, nozzle)."""
    grid = [s0 + (s1 - s0) * i / samples for i in range(samples + 1)]
    vals = [[f(s) for s in grid] for f in funcs]
    keep = sorted({0, samples} | {min(range(len(grid)), key=lambda i: abs(grid[i] - fs)) for fs in forced})
    while True:
        worst, wi = 0.0, None
        for a, b in zip(keep, keep[1:]):
            for i in range(a + 1, b):
                t = (grid[i] - grid[a]) / (grid[b] - grid[a])
                for v in vals:
                    e = abs(v[a] + (v[b] - v[a]) * t - v[i])
                    if e > worst:
                        worst, wi = e, i
        if worst <= tol or wi is None:
            return [grid[i] for i in keep]
        keep = sorted(keep + [wi])


def half_shape(pts, n: int) -> list[tuple[float, float]]:
    """A traced half cross-section (open curve, top centreline -> bottom centreline, on either
    side) -> n points normalised to its box: (x/width, (z - bottom)/(top - bottom)), x >= 0."""
    pts = resample(pts, n)
    if pts[0].z < pts[-1].z:
        pts.reverse()
    xs = [abs(p.x) for p in pts]
    zs = [p.z for p in pts]
    w = max(xs) or 1.0
    z0, z1 = min(zs), max(zs)
    return [(x / w, (z - z0) / ((z1 - z0) or 1.0)) for x, z in zip(xs, zs)]


def blend_shapes(shapes, s: float) -> list[tuple[float, float]]:
    """Normalised half shape at station s, blended linearly between the two nearest drawn ones.
    shapes: [(s_i, half_shape), ...] all with the same point count."""
    shapes = sorted(shapes, key=lambda t: t[0])
    if s <= shapes[0][0]:
        return shapes[0][1]
    for (sa, a), (sb, b) in zip(shapes, shapes[1:]):
        if sa <= s <= sb:
            f = (s - sa) / (sb - sa)
            return [(pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f) for pa, pb in zip(a, b)]
    return shapes[-1][1]


def ring(s: float, shape, half_width: float, z_bot: float, z_top: float, x0: float = 0.0) -> list[Vector]:
    """Full closed ring at station s: the half shape scaled to the top-view half width and the
    side-view bottom/top, mirrored (top centre, +X side down, bottom centre, -X side up).
    Point count 2n-2. A zero-size ring collapses to the nose/tail point in loft()."""
    y = Y(s)
    half = [Vector((x0 + nx * half_width, y, z_bot + nz * (z_top - z_bot))) for nx, nz in shape]
    other = [Vector((2 * x0 - p.x, p.y, p.z)) for p in reversed(half[1:-1])]
    return half + other


def body_rings(stations, shapes, top, bottom, half_width) -> list[list[Vector]]:
    """Rings for every station from the three views and the drawn sections.
    top/bottom/half_width: callables s -> metres (e.g. lambda s: interp(top_chain, Y(s)))."""
    return [ring(s, blend_shapes(shapes, s), max(half_width(s), 0.0), bottom(s), top(s)) for s in stations]


def loft(name: str, rings, mat: str = 'VEHICLE_PLANE_GREY', collection: str = 'Body',
         cap_start: bool = True, cap_end: bool = True, smooth_deg: float | None = None) -> bpy.types.Object:
    """Closed skin through equal-length rings (quads), a fan to a ring that collapsed to a
    point (nose tip, tail cone), ngon caps on the open ends. Replaces an object of that name."""
    bm = bmesh.new()
    vrings = []
    for r in rings:
        spread = max((p - r[0]).length for p in r)
        if spread < 1e-4:
            vrings.append([bm.verts.new(sum(r, Vector()) / len(r))])
        else:
            vrings.append([bm.verts.new(p) for p in r])
    for a, b in zip(vrings, vrings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        if len(a) == 1:
            for i in range(len(b)):
                bm.faces.new((a[0], b[i], b[(i + 1) % len(b)]))
        elif len(b) == 1:
            for i in range(len(a)):
                bm.faces.new((a[i], b[0], a[(i + 1) % len(a)]))
        else:
            for i in range(len(a)):
                j = (i + 1) % len(a)
                bm.faces.new((a[i], b[i], b[j], a[j]))
    if cap_start and len(vrings[0]) > 2:
        bm.faces.new(list(reversed(vrings[0])))
    if cap_end and len(vrings[-1]) > 2:
        bm.faces.new(vrings[-1])
    return mesh_object(name, bm, mat, collection, smooth_deg)


def mesh_object(name: str, bm, mat, collection: str, smooth_deg: float | None = None) -> bpy.types.Object:
    """bmesh -> object (replacing one of that name). mat: a material name, or a list of names
    indexed by the faces' material_index (outer skin 0, duct interior 1 ...)."""
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    old = bpy.data.objects.get(name)
    if old is not None:
        data = old.data
        bpy.data.objects.remove(old, do_unlink=True)
        if data is not None and data.users == 0:
            bpy.data.meshes.remove(data)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in ([mat] if isinstance(mat, str) else mat):
        me.materials.append(material(m))
    if smooth_deg is not None:
        for p in me.polygons:
            p.use_smooth = True
        me.set_sharp_from_angle(angle=math.radians(smooth_deg))
    ob = bpy.data.objects.new(name, me)
    put(ob, collection)
    return ob


def mirror_object(src, name: str | None = None, collection: str | None = None) -> bpy.types.Object:
    """A copy mirrored across the symmetry plane (x -> -x), normals and materials kept; _L -> _R."""
    name = name or (src.name[:-2] + '_R' if src.name.endswith('_L') else src.name + '_R')
    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.transform(src.matrix_world)
    bmesh.ops.scale(bm, vec=(-1.0, 1.0, 1.0), verts=bm.verts)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    mat = [m.name for m in src.data.materials] or ['VEHICLE_PLANE_GREY']
    ob = mesh_object(name, bm, mat, collection or src.users_collection[0].name)
    for f_src, f_dst in zip(src.data.polygons, ob.data.polygons):
        f_dst.use_smooth = f_src.use_smooth
    for key in ('lpj_nacelle',):
        if key in src:
            ob[key] = json.dumps(_mirror_meta(json.loads(src[key])))
    return ob


def _mirror_meta(meta):
    if isinstance(meta, dict):
        out = {}
        for k, v in meta.items():
            if k in ('centre', 'apex'):
                out[k] = [-v[0], v[1], v[2]]
            elif k == 'probe':
                out[k] = [[-p[0], p[1]] for p in v]
            else:
                out[k] = _mirror_meta(v)
        return out
    return meta


# ------------------------------------------------------------------ wings, tails, fins
def _half_thickness(x: float, tc: float) -> float:
    """NACA 4-digit half thickness (closed trailing edge), chord 1."""
    return 5 * tc * (0.2969 * math.sqrt(x) - 0.1260 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4)


def panel(name: str, root, tip, tc: float = 0.05, tc_tip: float | None = None,
          chord=(0.0, 1.0), cuts=(0.0, 0.12, 0.35, 0.65, 1.0), up=(0, 0, 1),
          mat: str = 'VEHICLE_PLANE_GREY', collection: str = 'Body') -> bpy.types.Object:
    """Airfoil slab between a root and a tip chord. root, tip = (leading edge, trailing edge)
    Blender points (dihedral and sweep come from where they are). chord=(a, b) keeps only that
    chord fraction: the fixed wing (0, hinge) and its aileron (hinge, 1) share the hinge face
    exactly. cuts: chord fractions of the low-poly section (fewer = fewer faces).
    up: the side the thickness grows to ((0,0,1) wings and tails, (1,0,0) a fin).
    A hinge line rarely sits at one chord fraction: give chord per end, ((a_root, a_tip),
    (b_root, b_tip)), e.g. the aileron ((0.71, 0.69), (1, 1)) and its wing ((0, 0), (0.71, 0.69))."""
    (ar, at), (br, bt) = ((c, c) if isinstance(c, (int, float)) else tuple(c) for c in chord)
    if (ar == 0) != (at == 0) or (br == 1) != (bt == 1):
        raise ValueError(f'{name}: chord must start at 0 / end at 1 at both ends or at neither')
    fr_root = sorted({ar, br} | {c for c in cuts if ar < c < br})
    fr_tip = [at + (f - ar) / (br - ar) * (bt - at) for f in fr_root]
    tc_tip = tc if tc_tip is None else tc_tip
    bm = bmesh.new()
    secs = []
    for (le, te), t, fr in ((root, tc, fr_root), (tip, tc_tip, fr_tip)):
        le, te = Vector(le), Vector(te)
        span = Vector(tip[0]) - Vector(root[0])
        c = te - le
        nrm = c.cross(span).normalized()
        if nrm.dot(Vector(up)) < 0:
            nrm = -nrm
        ln = c.length
        upper = [le + c * f + nrm * (_half_thickness(f, t) * ln) for f in fr]
        lower = list(reversed([le + c * f - nrm * (_half_thickness(f, t) * ln) for f in fr]))
        # ring: upper skin front -> back, lower skin back -> front; the zero-thickness leading
        # and trailing edges keep one vertex each
        if fr[-1] == 1.0:
            lower = lower[1:]
        if fr[0] == 0.0:
            lower = lower[:-1]
        secs.append([bm.verts.new(p) for p in upper + lower])
    r, t = secs
    for i in range(len(r)):
        j = (i + 1) % len(r)
        bm.faces.new((r[i], r[j], t[j], t[i]))
    bm.faces.new(list(reversed(r)))
    bm.faces.new(t)
    return mesh_object(name, bm, mat, collection)


# ------------------------------------------------------------------ engine nacelles, intakes, nozzles
def shape_ring(w: float, h: float, radii=(1.0, 1.0, 1.0, 1.0), n: int = 16) -> list[tuple[float, float]]:
    """Closed (x, z) ring of a rounded rectangle w x h about (0, 0): n points (a multiple of 4),
    starting at the top centre and running +X side down, bottom, -X side up. Each quarter
    always holds n/4 points, so the top, side and bottom vertices of every ring line up
    station to station and a loft between different shapes never twists.
    radii: corner radius as a fraction of the half size, in ring order (top/+X, bottom/+X,
    bottom/-X, top/-X): 1 round (w == h: a circle; w != h: a racetrack / ellipse-like oval),
    0 square. A D-shaped intake flat against the fuselage: 0 on the two fuselage-side corners."""
    if n % 4:
        raise ValueError('shape_ring: n must be a multiple of 4')
    hw, hh = 0.5 * w, 0.5 * h
    m = n // 4

    def quarter(rf):
        r = max(0.0, min(1.0, rf)) * min(hw, hh)
        pts = [(0.0, hh), (hw - r, hh)]
        for i in range(1, 12):
            a = math.pi / 2 * (1 - i / 12)
            pts.append((hw - r + r * math.cos(a), hh - r + r * math.sin(a)))
        pts += [(hw, hh - r), (hw, 0.0)]
        return [Vector((x, 0.0, z)) for x, z in pts]

    out = []
    for q, (sx, sz, rev) in enumerate(((1, 1, False), (1, -1, True), (-1, -1, False), (-1, 1, True))):
        pts = [Vector((p.x * sx, 0.0, p.z * sz)) for p in quarter(radii[q])]
        if rev:
            pts.reverse()
        out += [(p.x, p.z) for p in resample(pts, m + 1)[:-1]]
    return out


def _ring_pts(st: dict, n: int) -> list[tuple[float, float]]:
    """A nacelle station's outer ring as n absolute (x, z) points in shape_ring order: measured
    'pts' as given, or the rounded rectangle cx, cz, w, h, radii."""
    if 'pts' in st:
        pts = [(float(p[0]), float(p[1])) for p in st['pts']]
        if len(pts) != n:
            raise ValueError(f"nacelle station s={st['s']}: {len(pts)} points, n is {n}")
        return pts
    shp = shape_ring(st['w'], st['h'], st.get('radii', (1, 1, 1, 1)), n)
    return [(st['cx'] + x, st['cz'] + z) for x, z in shp]


def _centroid(pts) -> tuple[float, float]:
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def _bbox(pts) -> tuple[float, float, float, float]:
    xs, zs = [p[0] for p in pts], [p[1] for p in pts]
    return min(xs), max(xs), min(zs), max(zs)


def _area(pts) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))) / 2


def _inset(pts, t: float) -> list[tuple[float, float]]:
    """The ring moved inward by t (a lip of wall thickness t); rings run clockwise in (x, z)."""
    m = len(pts)
    out = []
    for i in range(m):
        p, a, b = Vector((*pts[i], 0)), Vector((*pts[i - 1], 0)), Vector((*pts[(i + 1) % m], 0))
        nrm = Vector((0, 0, 0))
        for e in (p - a, b - p):
            if e.length > 1e-9:
                nrm += Vector((e.y, -e.x, 0)).normalized()          # inward normal of a clockwise edge
        if nrm.length < 1e-9:
            c = _centroid(pts)
            nrm = Vector((c[0] - p.x, c[1] - p.y, 0))
        nrm.normalize()
        out.append((p.x + nrm.x * t, p.y + nrm.y * t))
    return out


def _pts_at(res, s: float) -> list[tuple[float, float]]:
    """Outer ring at s, blended point by point between the resolved stations."""
    if s <= res[0]['s']:
        return list(res[0]['pts'])
    if s >= res[-1]['s']:
        return list(res[-1]['pts'])
    a, b = next((p, q) for p, q in zip(res, res[1:]) if p['s'] <= s <= q['s'])
    f = (s - a['s']) / max(b['s'] - a['s'], 1e-9)
    return [(pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f) for pa, pb in zip(a['pts'], b['pts'])]


def _station_at(stations, s: float) -> dict:
    """Linear blend of rounded-rectangle nacelle stations (cx, cz, w, h, radii) at s."""
    st = sorted(stations, key=lambda d: d['s'])
    if s <= st[0]['s']:
        a = b = st[0]
        f = 0.0
    elif s >= st[-1]['s']:
        a = b = st[-1]
        f = 0.0
    else:
        a, b = next((p, q) for p, q in zip(st, st[1:]) if p['s'] <= s <= q['s'])
        f = (s - a['s']) / (b['s'] - a['s'])
    ra, rb = a.get('radii', (1, 1, 1, 1)), b.get('radii', (1, 1, 1, 1))
    return {'s': s, **{k: a[k] + (b[k] - a[k]) * f for k in ('cx', 'cz', 'w', 'h')},
            'radii': tuple(x + (y - x) * f for x, y in zip(ra, rb))}


def nacelle(name: str, stations, n: int = 16, intake: dict | None = None, nozzle: dict | None = None,
            mat: str = 'VEHICLE_PLANE_GREY', dark: str = 'VEHICLE_PLANE_ENGINE',
            collection: str = 'Body') -> bpy.types.Object:
    """One closed engine nacelle (or intake trunk, or exhaust fairing), intake lip to nozzle exit.

    stations: [{'s', ...}, ...] of the OUTER skin, front to back; the first is the intake lip,
        the last the nozzle exit. Each station is either
          measured  'pts': n absolute (x, z) points in shape_ring order (measure_nacelle gives
                    them from a reference mesh, 1:1), or
          drawn     'cx', 'cz' (centre), 'w', 'h' (outer size), 'radii' (shape_ring corners);
        and may carry 'mat': the skin material from this station to the next (a metal nozzle).
        Points blend station to station by index, so a racetrack intake can turn round.
    intake: None closes the front with skin; else an open intake:
        lip       wall thickness at the lip, m (default 4 % of the smaller size)
        inner     measured opening: n (x, z) points of the duct wall at the lip (instead of lip)
        lip_s     measured lip line: n stations, one per ring point (instead of the rakes)
        duct      measured duct sections [{'s', 'pts'}] behind the lip (the ramp, the bend)
        depth     how far the dark duct runs in before the engine face, m (default 1.5 x h),
                  from the most aft lip point
        face      engine face size as a fraction of the duct (default 0.85)
        round     the engine face is round (default True)
        rake_side lip slant in the side view, deg, + = upper lip further forward (default 0)
        rake_top  lip slant in the top view, deg, + = outboard lip further aft (default 0)
        spinner   nose-bullet length on the engine face as a fraction of its size (default 0.3)
    nozzle: None closes the back with skin; else an open exhaust: lip, depth (default 0.8 x h),
        face (0.8), cone (0.4: tail-cone length as a fraction of the face), and inner / duct as
        for the intake.
    The whole part is one closed, watertight solid: outer skin, lip annuli, dark ducts and faces.
    n: points per ring (multiple of 4); 12-16 for a drawn nacelle, 20-24 for a measured one.
    Check with nacelle_check(obj); against a reference mesh with nacelle_compare."""
    st = sorted(stations, key=lambda d: d['s'])
    res = [{'s': d['s'], 'pts': _ring_pts(d, n), 'mat': d.get('mat', mat)} for d in st]
    mats = [mat, dark]
    bm = bmesh.new()
    meta = {}

    def mat_index(name_):
        if name_ not in mats:
            mats.append(name_)
        return mats.index(name_)

    def vring(pts):
        return [bm.verts.new(p) for p in pts]

    def quads(a, b, mi):
        for i in range(len(a)):
            j = (i + 1) % len(a)
            f = bm.faces.new((a[i], b[i], b[j], a[j]))
            f.material_index = mi

    def cap(rng, apex, mi):
        if apex is None:
            f = bm.faces.new(rng)
            f.material_index = mi
            return
        c = bm.verts.new(apex)
        for i in range(len(rng)):
            f = bm.faces.new((rng[i], rng[(i + 1) % len(rng)], c))
            f.material_index = mi

    sgn = 1.0 if _centroid(res[0]['pts'])[0] >= 0 else -1.0

    def lip_y(spec, pts, s_):
        """Blender y of every ring point of a lip: measured lip_s, or the side / top rakes."""
        if spec and spec.get('lip_s'):
            if len(spec['lip_s']) != n:
                raise ValueError(f'{name}: lip_s needs {n} stations')
            return [Y(v) for v in spec['lip_s']]
        rs = math.radians((spec or {}).get('rake_side', 0.0))
        rt = math.radians((spec or {}).get('rake_top', 0.0))
        x0, x1, z0, z1 = _bbox(pts)
        cx, cz = 0.5 * (x0 + x1), 0.5 * (z0 + z1)
        return [Y(s_) - math.tan(rs) * (z - cz) + math.tan(rt) * (x - cx) * sgn for x, z in pts]

    # outer skin
    outer = []
    for k, r in enumerate(res):
        ys = lip_y(intake, r['pts'], r['s']) if (k == 0 and intake is not None) else [Y(r['s'])] * n
        outer.append(vring([Vector((x, y, z)) for (x, z), y in zip(r['pts'], ys)]))
    for k in range(len(outer) - 1):
        quads(outer[k], outer[k + 1], mat_index(res[k]['mat']))

    def duct(spec: dict, front: bool) -> None:
        end = res[0] if front else res[-1]
        pts = end['pts']
        x0, x1, z0, z1 = _bbox(pts)
        size = min(x1 - x0, z1 - z0)
        direction = 1.0 if front else -1.0                     # into the part: aft from the intake
        if spec.get('inner'):
            inner0 = [(float(p[0]), float(p[1])) for p in spec['inner']]
            if len(inner0) != n:
                raise ValueError(f'{name}: inner needs {n} points')
        else:
            inner0 = _inset(pts, spec.get('lip', (0.04 if front else 0.03) * size))
        lip_t = sorted(math.dist(a, b) for a, b in zip(pts, inner0))[n // 2]       # median wall
        ys0 = lip_y(spec, pts, end['s']) if front else [Y(end['s'])] * n
        rings = [vring([Vector((x, y, z)) for (x, z), y in zip(inner0, ys0)])]
        s_mouth = (max if front else min)(S(y) for y in ys0)
        last_pts, last_s = inner0, s_mouth
        for d in sorted(spec.get('duct', []), key=lambda d_: d_['s'] * direction):
            dp = [(float(p[0]), float(p[1])) for p in d['pts']]
            rings.append(vring([Vector((x, Y(d['s']), z)) for x, z in dp]))
            last_pts, last_s = dp, d['s']
        hi = _bbox(inner0)
        depth = spec.get('depth', (1.5 if front else 0.8) * (hi[3] - hi[2]))
        s_face = s_mouth + direction * depth
        if (s_face - last_s) * direction < 0.1:
            s_face = last_s + direction * 0.1
        face = spec.get('face', 0.85 if front else 0.8)
        c_last = _centroid(last_pts)
        c_face = _centroid(_pts_at(res, s_face))
        r_last = math.sqrt(_area(last_pts) / math.pi)
        for f in (0.35, 1.0):
            g = f * (1 - face)
            cen = (c_last[0] + (c_face[0] - c_last[0]) * f, c_last[1] + (c_face[1] - c_last[1]) * f)
            ring = []
            for p in last_pts:
                rx, rz = (p[0] - c_last[0]) * (1 - g), (p[1] - c_last[1]) * (1 - g)
                if spec.get('round', True):
                    a = math.atan2(p[1] - c_last[1], p[0] - c_last[0])
                    cxr, czr = math.cos(a) * r_last * (1 - g), math.sin(a) * r_last * (1 - g)
                    rx, rz = rx + (cxr - rx) * f, rz + (czr - rz) * f
                ring.append(Vector((cen[0] + rx, Y(last_s + (s_face - last_s) * f), cen[1] + rz)))
            rings.append(vring(ring))
        cone = spec.get('spinner', 0.3) if front else spec.get('cone', 0.4)
        apex = None
        if cone > 0:
            apex = Vector((c_face[0], Y(s_face) - direction * cone * 2 * r_last * face, c_face[1]))
        lip_ring = outer[0] if front else outer[-1]
        quads(lip_ring, rings[0], 0 if front else mat_index(res[-2]['mat'] if len(res) > 1 else mat))
        for a, b in zip(rings, rings[1:]):
            quads(a, b, 1)
        cap(rings[-1], apex, 1)
        ci = _centroid(inner0)
        probe = [[ci[0] + 0.6 * (inner0[i][0] - ci[0]), ci[1] + 0.6 * (inner0[i][1] - ci[1])]
                 for i in range(0, n, max(1, n // 8))][:8]
        meta['intake' if front else 'nozzle'] = {
            'centre': [ci[0], sum(ys0) / n, ci[1]], 'w': hi[1] - hi[0], 'h': hi[3] - hi[2],
            'depth': depth, 'lip': lip_t, 'dir': [0.0, direction, 0.0], 'probe': probe,
            'measured': bool(spec.get('inner'))}

    if intake is not None:
        duct(intake, True)
    else:
        cap(outer[0], None, 0)
    if nozzle is not None:
        duct(nozzle, False)
    else:
        cap(outer[-1], None, mat_index(res[-2]['mat']) if len(res) > 1 else 0)
    ob = mesh_object(name, bm, mats, collection)
    ob['lpj_nacelle'] = json.dumps(meta)
    return ob


def _bvh(obj):
    """World-space BVH of a mesh object and its faces' material names."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bm.faces.ensure_lookup_table()
    names = [obj.data.materials[f.material_index].name if obj.data.materials else '' for f in bm.faces]
    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree, names, nonmanifold


def nacelle_check(obj, dark: str = 'VEHICLE_PLANE_ENGINE', others=('Body',)) -> dict:
    """Does the nacelle look real from intake to nozzle? Returns {'ok', 'problems', ...}:
      - watertight: no open edges (no see-through seams);
      - looking into the intake / nozzle along the axis, rays over the inner 70 % of the
        opening must hit the dark duct, never the sky (see-through) nor bare skin (a blocked
        or capped opening), and nothing else of the aircraft may sit in front of it
        (a fuselage or wing loft swallowing the lip);
      - visible depth: how far the eye sees in before the engine face (>= 0.5 x the opening's
        height reads as an open intake);
      - lip wall: > 0 and < 15 % of the opening (a knife edge or a solid ring both look wrong);
        a measured lip ('inner' given) only needs > 0: nacelle_compare checks it 1:1;
      - every duct vertex inside the outer skin (a duct that pokes through shows dark patches)."""
    meta = json.loads(obj.get('lpj_nacelle', '{}'))
    tree, names, nonmanifold = _bvh(obj)
    blockers = []
    for cn in others:
        c = bpy.data.collections.get(cn)
        for o in (c.objects if c else []):
            if o is not obj and o.type == 'MESH':
                blockers.append((o.name, _bvh(o)[0]))
    problems = []
    if nonmanifold:
        problems.append(f'{nonmanifold} open edges: the part is not watertight')
    report = {'name': obj.name, 'open_edges': nonmanifold}
    for end, m in meta.items():
        c, d = Vector(m['centre']), Vector(m['dir'])
        hits = {'dark': 0, 'sky': 0, 'skin': 0, 'blocked': 0}
        depths = []
        if m.get('probe'):            # 60 % of the way out to the opening's own outline
            spots = [(0.0, 0.0)] + [(p[0] - c.x, p[1] - c.z) for p in m['probe']]
        else:
            spots = [(gx * m['w'], gz * m['h']) for gx in (-0.35, 0.0, 0.35) for gz in (-0.35, 0.0, 0.35)]
        for gx, gz in spots:
            o = c + Vector((gx, 0.0, gz)) - d * 3.0
            loc, _, idx, dist = tree.ray_cast(o, d, 50.0)
            blocked = None
            for bn, bt in blockers:
                bl = bt.ray_cast(o, d, 50.0)
                if bl[0] is not None and (loc is None or bl[3] < dist - 1e-3):
                    blocked = bn
            if blocked:
                hits['blocked'] += 1
                problems.append(f'{end}: {blocked} sits in front of the opening')
            elif loc is None:
                hits['sky'] += 1
            elif names[idx] == dark:
                hits['dark'] += 1
                if gx == 0.0 and gz == 0.0:
                    depths.append(dist - 3.0)
            else:
                hits['skin'] += 1
        if hits['sky']:
            problems.append(f'{end}: {hits["sky"]} of 9 rays see straight through')
        if hits['skin']:
            problems.append(f'{end}: {hits["skin"]} of 9 rays hit bare skin (opening blocked or capped)')
        vis = depths[0] if depths else 0.0
        if vis < 0.5 * m['h']:
            problems.append(f'{end}: only {vis:.2f} m visible depth, under half the opening height ({m["h"]:.2f} m)')
        # a measured lip is what the reference has (a lip blended into a LERX can be thick)
        if not (0 < m['lip'] and (m.get('measured') or m['lip'] < 0.15 * min(m['w'], m['h']) + 1e-9)):
            problems.append(f'{end}: lip {m["lip"]:.3f} m against a {min(m["w"], m["h"]):.2f} m opening')
        report[end] = {'rays': hits, 'visible_depth_m': round(vis, 3), 'lip_m': round(m['lip'], 3)}
    # duct inside the skin: a ray from each dark vertex out sideways must cross skin first
    me = obj.data
    dark_idx = [i for i, mt in enumerate(me.materials) if mt.name == dark]
    xs = [(obj.matrix_world @ v.co).x for v in me.vertices]
    axis = math.copysign(abs(meta.get('intake', meta.get('nozzle', {'centre': [0, 0, 0]}))['centre'][0]), sum(xs))

    def painted(p):               # a dark face that looks out sideways is paint on the skin, not duct
        x = (obj.matrix_world @ p.center).x - axis
        return (obj.matrix_world.to_3x3() @ p.normal).normalized().x * x > 0.7 * abs(x)
    dark_verts = {v for p in me.polygons if p.material_index in dark_idx and not painted(p) for v in p.vertices}
    skin_verts = {v for p in me.polygons if p.material_index not in dark_idx for v in p.vertices}
    poking = 0
    mw = obj.matrix_world
    for vi in dark_verts - skin_verts:
        p = mw @ me.vertices[vi].co
        outward = Vector((p.x - meta.get('intake', meta.get('nozzle', {'centre': [0, 0, 0]}))['centre'][0], 0.0, 0.0))
        for dvec in (Vector((0, 0, 1)), Vector((0, 0, -1)), outward.normalized() if outward.length > 1e-6 else Vector((1, 0, 0))):
            loc, _, idx, _ = tree.ray_cast(p + dvec * 1e-3, dvec, 50.0)
            if loc is None:
                poking += 1
                break
    if poking:
        problems.append(f'{poking} duct vertices lie outside the outer skin')
    report['duct_outside'] = poking
    report['problems'] = sorted(set(problems))
    report['ok'] = not problems
    return report


# ------------------------------------------------------------------ measuring a reference mesh 1:1
_CUT_CACHE: dict = {}


def _world_bm(o):
    key = (o.name, tuple(round(v, 6) for row in o.matrix_world for v in row), len(o.data.vertices))
    bm = _CUT_CACHE.get(key)
    if bm is None:
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.transform(o.matrix_world)
        _CUT_CACHE[key] = bm
    return bm


def section_segments(objs, s: float) -> list:
    """The cut of meshes (reference or model) by the plane at station s: [((x0, z0), (x1, z1))]."""
    y = Y(s)
    segs = []
    for o in objs:
        if o.type != 'MESH':
            continue
        src = _world_bm(o)
        vs = [v.co.y for v in src.verts]
        if not vs or min(vs) > y or max(vs) < y:
            continue
        bm = src.copy()
        out = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
                                     plane_co=(0.0, y, 0.0), plane_no=(0.0, 1.0, 0.0))
        for e in out['geom_cut']:
            if isinstance(e, bmesh.types.BMEdge):
                a, b = e.verts
                segs.append(((a.co.x, a.co.z), (b.co.x, b.co.z)))
        bm.free()
    return segs


def _ray_angles(n: int) -> list[tuple[float, float]]:
    """Ray directions in shape_ring order: top, then the +X side down, bottom, -X side up."""
    return [(math.cos(math.radians(90.0 - 360.0 * i / n)), math.sin(math.radians(90.0 - 360.0 * i / n)))
            for i in range(n)]


def section_rays(segs, centre, n: int, box=None) -> list[tuple]:
    """Per ray from centre (shape_ring order): (nearest crossing, farthest crossing, box exit),
    distances in m; crossings outside box (x0, x1, z0, z1) are ignored."""
    cx, cz = centre
    out = []
    for dx, dz in _ray_angles(n):
        ts = []
        for (x0, z0), (x1, z1) in segs:
            ex, ez = x1 - x0, z1 - z0
            det = ex * dz - dx * ez
            if abs(det) < 1e-12:
                continue
            wx, wz = x0 - cx, z0 - cz
            t = (ex * wz - ez * wx) / det
            u = (dx * wz - dz * wx) / det
            if t > 1e-6 and -1e-9 <= u <= 1 + 1e-9:
                px, pz = cx + t * dx, cz + t * dz
                if box is None or (box[0] - 1e-9 <= px <= box[1] + 1e-9 and box[2] - 1e-9 <= pz <= box[3] + 1e-9):
                    ts.append(t)
        t_box = math.inf
        if box is not None:
            for d, c, lo, hi in ((dx, cx, box[0], box[1]), (dz, cz, box[2], box[3])):
                if d > 1e-12:
                    t_box = min(t_box, (hi - c) / d)
                elif d < -1e-12:
                    t_box = min(t_box, (lo - c) / d)
        out.append((min(ts) if ts else None, max(ts) if ts else None, t_box))
    return out


def ref_section(objs, s: float, centre, n: int = 16, box=None, which: str = 'outer') -> list[tuple[float, float]]:
    """A reference part's contour at station s as n (x, z) points in shape_ring order, ready for
    a nacelle station's 'pts': rays from centre (inside the part); 'outer' takes the farthest
    crossing (the skin), 'inner' the nearest (a duct wall). Clip with box (x0, x1, z0, z1) to
    the part: where it runs into the fuselage or wing, rays end on the box edge (hidden there)."""
    rays = section_rays(section_segments(objs, s), centre, n, box)
    pts = []
    for (dx, dz), (near, far, t_box) in zip(_ray_angles(n), rays):
        t = (far if which == 'outer' else near)
        if t is None:
            t = t_box if t_box < math.inf else 0.0
        pts.append((centre[0] + dx * t, centre[1] + dz * t))
    return pts


def _bvh_of(objs):
    bm = bmesh.new()
    for o in objs:
        if o.type == 'MESH':
            me = bpy.data.meshes.new('_lpj_tmp')
            tmp = _world_bm(o).copy()
            tmp.to_mesh(me)
            tmp.free()
            bm.from_mesh(me)
            bpy.data.meshes.remove(me)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree


def lip_line(objs, pts, s_from: float, s_range) -> list:
    """Station of the first surface met looking aft (+Y) from s_from at each (x, z): where a
    lip face sits. None where it falls outside s_range (lo, hi)."""
    tree = _bvh_of(objs)
    out = []
    for x, z in pts:
        loc = tree.ray_cast(Vector((x, Y(s_from), z)), Vector((0, 1, 0)), 100.0)[0]
        s_hit = S(loc.y) if loc is not None else None
        out.append(s_hit if s_hit is not None and s_range[0] <= s_hit <= s_range[1] else None)
    return out


def _fill_ring(vals):
    """Fill Nones in a closed ring of numbers from the nearest known neighbours either way."""
    m = len(vals)
    known = [i for i, v in enumerate(vals) if v is not None]
    if not known:
        raise ValueError('no value measured on the ring')
    out = list(vals)
    for i, v in enumerate(vals):
        if v is None:
            back = min(known, key=lambda k: (i - k) % m)
            fwd = min(known, key=lambda k: (k - i) % m)
            db, df = (i - back) % m, (fwd - i) % m
            out[i] = vals[back] + (vals[fwd] - vals[back]) * db / max(db + df, 1)
    return out


def _material_lum(m) -> float:
    """Brightness 0..1 of a material: its '#rrggbb' name, else its viewport colour."""
    if m is None:
        return 1.0
    base = m.name.split('.')[0]
    if len(base) == 7 and base.startswith('#'):
        try:
            r, g, b = (int(base[i:i + 2], 16) / 255 for i in (1, 3, 5))
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        except ValueError:
            pass
    if base == 'VEHICLE_PLANE_ENGINE':
        return 0.1
    r, g, b = m.diffuse_color[:3]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _bvh_lum(objs):
    """World BVH of meshes plus each face's material brightness."""
    bm = bmesh.new()
    lum = []
    for o in objs:
        if o.type != 'MESH':
            continue
        me = o.data
        mats = [_material_lum(sl.material) for sl in o.material_slots] or [1.0]
        lum += [mats[min(p.material_index, len(mats) - 1)] for p in me.polygons]
        tmp = bpy.data.meshes.new('_lpj_tmp')
        w = _world_bm(o).copy()
        w.to_mesh(tmp)
        w.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree, lum


def ref_opening(objs, centre, n: int, s_from: float, s_open: float, reach: float = 3.0,
                tol: float = 0.005, dark_lum: float = 0.2) -> list[tuple[float, float]]:
    """The opening of an intake (or nozzle, looking forward with s_open < s_from) as the eye sees
    it from straight ahead: n (x, z) points in shape_ring order, along rays from centre (a point
    in the opening). A spot is open when a ray along the axis from s_from meets nothing before
    s_open, or meets a dark face (brightness < dark_lum: a duct, an engine face, the black cap
    a game model puts a little behind its lip); each ray walks out to the last open spot."""
    tree, lum = _bvh_lum(objs)
    fwd = 1.0 if s_open > s_from else -1.0
    span = abs(s_open - s_from)

    def is_open(x, z):
        hit = tree.ray_cast(Vector((x, Y(s_from), z)), Vector((0, fwd, 0)), span)
        return hit[0] is None or lum[hit[2]] < dark_lum

    if not is_open(*centre):
        raise ValueError(f'ref_opening: centre {centre} is not in the opening')
    pts = []
    for dx, dz in _ray_angles(n):
        t, step = 0.0, 0.02
        while t < reach and is_open(centre[0] + dx * (t + step), centre[1] + dz * (t + step)):
            t += step
        lo, hi = t, t + step
        while hi - lo > tol:
            mid = 0.5 * (lo + hi)
            if is_open(centre[0] + dx * mid, centre[1] + dz * mid):
                lo = mid
            else:
                hi = mid
        pts.append((centre[0] + dx * lo, centre[1] + dz * lo))
    return pts


def _fit_plane(samples):
    """Least-squares s = a + b x + c z through [(x, z, s)], one outlier pass (> 0.15 m)."""
    def solve(pts):
        import numpy as np  # Blender ships numpy
        A = np.array([[1.0, x, z] for x, z, _ in pts])
        coef, *_ = np.linalg.lstsq(A, np.array([v for _, _, v in pts]), rcond=None)
        return [float(c) for c in coef]
    coef = solve(samples)
    keep = [p for p in samples if abs(coef[0] + coef[1] * p[0] + coef[2] * p[1] - p[2]) < 0.15]
    return solve(keep) if len(keep) >= 3 else coef


def _wall_out(segs, p, centre, box, max_wall: float) -> tuple[float, float]:
    """From a point p on a duct wall, straight out (away from centre) through the wall: the
    wall's outer face; no more than max_wall out, and never past the clip box."""
    dx, dz = p[0] - centre[0], p[1] - centre[1]
    d = math.hypot(dx, dz) or 1.0
    dx, dz = dx / d, dz / d
    sx, sz = p[0] - dx * 0.03, p[1] - dz * 0.03
    ts = []
    for (x0, z0), (x1, z1) in segs:
        ex, ez = x1 - x0, z1 - z0
        det = ex * dz - dx * ez
        if abs(det) < 1e-12:
            continue
        wx, wz = x0 - sx, z0 - sz
        t = (ex * wz - ez * wx) / det
        u = (dx * wz - dz * wx) / det
        if t > 1e-6 and -1e-9 <= u <= 1 + 1e-9:
            ts.append(t)
    ts.sort()
    t_in = ts[0] if ts else 0.03
    t_out = ts[1] if len(ts) > 1 and ts[1] - t_in <= max_wall else t_in + max_wall
    for dd, c, lo, hi in ((dx, sx, box[0], box[1]), (dz, sz, box[2], box[3])):
        if dd > 1e-12:
            t_out = min(t_out, (hi - c) / dd)
        elif dd < -1e-12:
            t_out = min(t_out, (lo - c) / dd)
    t_out = max(t_out, t_in + 0.01)
    return (sx + dx * t_out, sz + dz * t_out)


def measure_nacelle(ref_objs, n: int, lip_range, stations, centre_at, box_at, open_centre=None,
                    open_to: float | None = None, lip: str = 'plane',
                    max_wall: float = 0.3) -> tuple[list, dict]:
    """Measure an intake and nacelle 1:1 from reference meshes (another model, a scan, an imported
    kit) for nacelle(): returns (stations, intake): measured {'s', 'pts'} outer rings, the first
    one the lip, and the intake's measured 'inner' opening, 'lip_s' lip line and 'lip_plane'.
      lip_range     (s0, s1): the lip lies between these stations (the rake's span)
      stations      stations aft of the lip to take the outer skin at
      centre_at(s)  a point (x, z) inside the part at s: the section rays start there
      box_at(s)     (x0, x1, z0, z1) around the part at s: keeps the fuselage, wing, pylons
                    and gear bays out; rays that leave it end on its edge (hidden there)
      open_centre   a point (x, z) in the opening seen from ahead (default centre_at(s1))
      open_to       how deep a look into the duct must reach to count as open (default s1 + 1;
                    a dark face counts as open wherever it is)
      lip           'plane': a flat raked lip fitted through the measured lip face (fighter
                    intakes: one clean edge); 'free': every ring point at its own measured
                    station (a curved lip, e.g. a scarfed pitot intake; needs a clean mesh)
      max_wall      the thickest the lip wall may be, m: where the wall runs on into a LERX or
                    the fuselage, the lip ring stops this far out (or at the clip box)
    The opening is what the eye sees from ahead (ref_opening), so the reference's internal
    ramps, spars and blanking caps do not distort it; the duct behind it is generated.
    Plot section_segments at a few stations first to choose box and centre."""
    s0, s1 = lip_range
    oc = open_centre or centre_at(s1)
    opening = ref_opening(ref_objs, oc, n, s0 - 3.0, open_to if open_to is not None else s1 + 1.0)
    push = []
    for (x, z) in opening:                         # just outside the opening: the lip face
        dx, dz = x - oc[0], z - oc[1]
        d = math.hypot(dx, dz) or 1.0
        push.append((x + dx / d * 0.02, z + dz / d * 0.02))
    raw = lip_line(ref_objs, push, s0 - 3.0, (s0 - 0.05, s1 + 0.05))
    samples = [(x, z, v) for (x, z), v in zip(push, raw) if v is not None]
    if len(samples) < 3:
        raise ValueError('measure_nacelle: the lip face was not found; check lip_range and open_centre')
    if lip == 'plane':
        a, b, c = _fit_plane(samples)
        lip_s = [a + b * x + c * z for x, z in opening]
        plane = {'s0': round(a, 4), 'per_x': round(b, 4), 'per_z': round(c, 4),
                 'rake_side_deg': round(math.degrees(math.atan(-c)), 1),
                 'rake_top_deg': round(math.degrees(math.atan(b)), 1),
                 'rms': round(math.sqrt(sum((a + b * x + c * z - v) ** 2 for x, z, v in samples) / len(samples)), 3)}
    else:
        lip_s = _fill_ring(raw)
        plane = None
    # the outer skin at the lip: from each opening point straight out through the wall, in the
    # section just behind its own lip station (a raked lip meets a different section at the
    # top than at the bottom); the wall's outer face, or the clip box where it runs into
    # the fuselage or a LERX
    lip_outer = []
    for (x, z), ls in zip(opening, lip_s):
        t = ls + 0.03
        lip_outer.append(_wall_out(section_segments(ref_objs, t), (x, z), oc, box_at(t), max_wall))
    first = {'s': max(lip_s), 'pts': lip_outer}
    rings = [first] + [{'s': s, 'pts': ref_section(ref_objs, s, centre_at(s), n, box_at(s), 'outer')}
                       for s in stations if s > max(lip_s) + 0.05]
    _CUT_CACHE.clear()
    return rings, {'lip_s': [round(v, 4) for v in lip_s], 'inner': opening, 'lip_plane': plane}


def nacelle_compare(obj, ref_objs, stations, centre_at, box_at, rays: int = 64, tol: float = 0.05,
                    open_centre=None, lip_range=None, duct_to: float | None = None) -> dict:
    """1:1 check of a nacelle against the reference it was measured from:
      stations     the outer skin (farthest crossing) of model and reference along the same rays
                   from centre_at(s), inside box_at(s); and the duct wall (nearest crossing)
                   where s < duct_to (the reference's duct ends there: a cap, a blanked face)
      open_centre, lip_range
                   the opening seen from ahead (ref_opening of both, same rays: how far its
                   outline is off) and the lip line along its rim (lip_line: which station
                   the lip edge stands at)
    ok when the outer median, opening mean and lip median are all within tol (medians: a
    reference carries pylons, bay walls and antennas a clip box cannot always keep out; read
    the means and maxima, and plot section_segments where they are high). Station rows that cut
    through the raked lip compare a part-built ring; read them with the lip numbers.
    Run it on the mesh of one side; the other is its mirror."""
    report = {'stations': {}}
    worst = []
    for s in stations:
        c, box = centre_at(s), box_at(s)
        m = section_rays(section_segments([obj], s), c, rays, box)
        r = section_rays(section_segments(ref_objs, s), c, rays, box)
        d_out, d_in = [], []
        for (mn, mf, mb), (rn, rf, rb) in zip(m, r):
            d_out.append(abs((mf if mf is not None else mb) - (rf if rf is not None else rb)))
            if mn is not None and rn is not None and duct_to is not None and s < duct_to:
                d_in.append(abs(mn - rn))
        med = sorted(d_out)[len(d_out) // 2]
        row = {'outer_median': round(med, 3), 'outer_mean': round(sum(d_out) / len(d_out), 3),
               'outer_max': round(max(d_out), 3)}
        if d_in:
            row['duct_mean'] = round(sum(d_in) / len(d_in), 3)
        report['stations'][round(s, 3)] = row
        worst.append(med)
    if open_centre is not None and lip_range is not None:
        s0, s1 = lip_range
        n = 32
        a = ref_opening([obj], open_centre, n, s0 - 3.0, s1 + 1.0)
        b = ref_opening(ref_objs, open_centre, n, s0 - 3.0, s1 + 1.0)
        d_open = [math.dist(p, q) for p, q in zip(a, b)]
        rim = []
        for (x, z) in b:
            dx, dz = x - open_centre[0], z - open_centre[1]
            d = math.hypot(dx, dz) or 1.0
            rim.append((x + dx / d * 0.02, z + dz / d * 0.02))
        lm = lip_line([obj], rim, s0 - 3.0, (s0 - 0.3, s1 + 0.3))
        lr = lip_line(ref_objs, rim, s0 - 3.0, (s0 - 0.3, s1 + 0.3))
        d_lip = sorted(abs(p - q) for p, q in zip(lm, lr) if p is not None and q is not None)
        report['opening'] = {'mean': round(sum(d_open) / n, 3), 'max': round(max(d_open), 3)}
        if d_lip:
            report['lip'] = {'mean': round(sum(d_lip) / len(d_lip), 3),
                             'median': round(d_lip[len(d_lip) // 2], 3), 'max': round(d_lip[-1], 3),
                             'points': len(d_lip)}
            worst.append(report['lip']['median'])
        worst.append(report['opening']['mean'])
    report['ok'] = max(worst) <= tol
    _CUT_CACHE.clear()
    return report


# ------------------------------------------------------------------ simple solids
def _frame_for(axis) -> tuple[Vector, Vector, Vector]:
    ax = Vector(axis).normalized()
    ref = Vector((0, 0, 1)) if abs(ax.z) < 0.9 else Vector((1, 0, 0))
    e1 = ax.cross(ref).normalized()
    return ax, e1, ax.cross(e1)


def tube(name: str, a, b, r0: float, r1: float | None = None, sides: int = 6, mat: str = '#5a5a5a',
         collection: str = 'Gear') -> bpy.types.Object:
    """Closed n-sided tube from a to b: gear struts, drag braces, probes, pitot booms."""
    a, b = Vector(a), Vector(b)
    _, e1, e2 = _frame_for(b - a)
    r1 = r0 if r1 is None else r1
    rings = [[p + (e1 * math.cos(2 * math.pi * i / sides) + e2 * math.sin(2 * math.pi * i / sides)) * r
              for i in range(sides)] for p, r in ((a, r0), (b, r1))]
    return loft(name, rings, mat, collection)


def wheel(name: str, centre, radius: float, width: float, axle=(1, 0, 0), sides: int = 10,
          mat: str = '#1e1e1e', collection: str = 'Gear') -> bpy.types.Object:
    """Low-poly tyre: an n-sided disc of the given width about the axle direction."""
    c = Vector(centre)
    ax, e1, e2 = _frame_for(axle)
    rings = [[c + ax * (k * width / 2) + (e1 * math.cos(2 * math.pi * i / sides) + e2 * math.sin(2 * math.pi * i / sides)) * radius
              for i in range(sides)] for k in (-1, 1)]
    return loft(name, rings, mat, collection)


def plate(name: str, corners, thickness: float = 0.02, normal=None, mat: str = 'VEHICLE_PLANE_GREY',
          collection: str = 'Gear') -> bpy.types.Object:
    """A thin slab through a planar outline (gear door, airbrake, hatch), grown to the side
    away from `normal` (default: the outline's own normal), so its outer face sits on the skin."""
    pts = [Vector(p) for p in corners]
    nrm = Vector(normal).normalized() if normal else (pts[1] - pts[0]).cross(pts[2] - pts[0]).normalized()
    bm = bmesh.new()
    outer = [bm.verts.new(p) for p in pts]
    inner = [bm.verts.new(p - nrm * thickness) for p in pts]
    bm.faces.new(outer)
    bm.faces.new(list(reversed(inner)))
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        bm.faces.new((outer[j], outer[i], inner[i], inner[j]))
    return mesh_object(name, bm, mat, collection)


# ------------------------------------------------------------------ moving parts
def set_pivot(obj, pivot) -> None:
    """Origin to a Blender point, mesh left where it is (applies rotation/scale first)."""
    mw = obj.matrix_world.copy()
    obj.data.transform(mw)
    obj.matrix_world = Matrix.Identity(4)
    pv = Vector(pivot)
    obj.data.transform(Matrix.Translation(-pv))
    obj.location = pv


def hinge_axis(a, b) -> Vector:
    """Unit hinge axis from a to b, turned the way lpa expects: wing/tail hinges towards +X
    (left), fin hinges towards +Z (up), fore-aft hinges (side-opening canopy) towards -Y (nose)."""
    d = (Vector(b) - Vector(a)).normalized()
    big = max(range(3), key=lambda i: abs(d[i]))
    want = {0: d.x > 0, 1: d.y < 0, 2: d.z > 0}[big]
    return d if want else -d


def make_surface(obj, hinge_a, hinge_b, role: str, kind: str | None = None, side: str = '',
                 control: str | None = None, sign: float | None = None, range_deg: float | None = None):
    """Turn a part into a sim control surface: origin on the hinge line (at the projection of
    its centre), moved to 'Surfaces', lpa_* props in the body frame. kind (aileron, flap,
    elevator, stabilator, rudder, airbrake, slat, canard, canopy, door) fills control/sign/range;
    side 'L' or 'R' picks the left/right sign. Check the sign with preview(obj, 1.0)."""
    ctl, signs, rng = SURFACE_TYPES.get(kind or '', ('pitch', (1.0, 1.0), 25.0))
    control = control or ctl
    sign = sign if sign is not None else signs[1 if side == 'R' else 0]
    range_deg = range_deg if range_deg is not None else rng
    axis = hinge_axis(hinge_a, hinge_b)
    mw = obj.matrix_world
    verts = [mw @ v.co for v in obj.data.vertices]
    c = sum(verts, Vector()) / len(verts)
    a = Vector(hinge_a)
    pivot = a + axis * (c - a).dot(axis)
    set_pivot(obj, pivot)
    obj.name = role
    put(obj, 'Surfaces')
    obj['lpa_role'] = role
    obj['lpa_control'] = control
    obj['lpa_sign'] = float(sign)
    obj['lpa_range_deg'] = float(range_deg)
    obj['lpa_axis'] = to_body(axis)
    return obj


def preview(obj, value: float = 1.0) -> None:
    """Pose a surface as the sim would at control value (-1..1): angle = value*sign*range about
    its axis (right-handed). preview(obj, 0) puts it back. Never export a posed surface."""
    ax = obj['lpa_axis']
    axis = Vector((ax[0], -ax[2], ax[1]))                   # body -> Blender (lpa.geometry.to_bl)
    obj.rotation_mode = 'QUATERNION'
    curve = obj.get('lpa_curve')                            # share of the full travel at evenly spaced control values
    if curve is not None:
        x = min(abs(value), 1.0) * (len(curve) - 1)
        i = min(int(x), len(curve) - 2)
        value = math.copysign(curve[i] + (curve[i + 1] - curve[i]) * (x - i), value)
    slide = obj.get('lpa_slide')
    if slide is not None:                                   # a sliding part moves by slide * value instead of turning
        obj.location += Vector((slide[0], -slide[2], slide[1])) * (value - obj.get('_slid', 0.0))
        obj['_slid'] = value
        return
    obj.rotation_quaternion = Quaternion(axis, value * obj['lpa_sign'] * math.radians(obj['lpa_range_deg']))


def _key(obj, frame: float, q: Quaternion) -> None:
    obj.rotation_quaternion = q
    obj.keyframe_insert('location', frame=frame)
    obj.keyframe_insert('rotation_quaternion', frame=frame)


def gear_part(obj, pivot, keys, name: str | None = None) -> bpy.types.Object:
    """Animated gear piece: origin on pivot, into 'Gear', keyed with [(frame, Quaternion)]
    (rotation from the modelled pose, about the pivot). One material per piece: the sim wants a
    top-level single-primitive mesh per clip, so tyre and hub are two pieces with the same keys."""
    if name:
        obj.name = name
    set_pivot(obj, pivot)
    put(obj, 'Gear')
    obj.rotation_mode = 'QUATERNION'
    if obj.animation_data and obj.animation_data.action:
        obj.animation_data.action = None
    for frame, q in keys:
        _key(obj, frame, q)
    obj.animation_data.action.name = f'{obj.name}Action'
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = GEAR_FRAMES
    return obj


def leg_keys(axis, retract_deg: float, twist=None, steps: int = 4) -> list:
    """Keys for a leg modelled DOWN: folded by retract_deg about axis (right-handed, Blender)
    over frames 1..mid, extending over mid..30 while the doors are already open. twist=(axis2,
    deg) turns a wheel about its own strut while folding (MiG-29 / Su-25 mains), keyed in steps."""
    axis = Vector(axis).normalized()
    out = [(GEAR_FRAMES[0], None)]
    n = steps if twist else 1
    for k in range(n + 1):
        t = k / n                                     # 0 folded, 1 down
        q = Quaternion(axis, math.radians(retract_deg) * (1 - t))
        if twist:
            q = q @ Quaternion(Vector(twist[0]).normalized(), math.radians(twist[1]) * (1 - t))
        frame = GEAR_MID + t * (GEAR_FRAMES[1] - GEAR_MID)
        if k == 0:
            out[0] = (GEAR_FRAMES[0], q)
        out.append((frame, q))
    return out


def door_keys(axis, open_deg: float, recloses: bool = False) -> list:
    """Keys for a door modelled CLOSED (flush in the skin): opens over frames 1..mid while the
    leg waits, stays open while it comes down; recloses=True shuts it again at the end
    (nose-bay front doors, doors that only clear the wheel's passage)."""
    q_open = Quaternion(Vector(axis).normalized(), math.radians(open_deg))
    keys = [(GEAR_FRAMES[0], Quaternion()), (GEAR_MID, q_open)]
    if recloses:
        keys += [(GEAR_FRAMES[1] - 3, q_open), (GEAR_FRAMES[1], Quaternion())]
    else:
        keys += [(GEAR_FRAMES[1], q_open)]
    return keys


def strut_part(obj, leg: str, stroke: float, travel, pin=None, axis=None, angles=None) -> bpy.types.Object:
    """This gear piece moves when its shock strut is pressed together: by travel (Blender, m) at the full stroke (m);
    a scissor link also turns about its pin and axis by angles (rad at even steps of the stroke). Gear down pose.
    leg: 'nose', 'left' or 'right'; the sim presses each by its own load."""
    d = {'leg': leg, 'stroke': round(stroke, 4), 'travel': to_body(travel)}
    if angles is not None:
        d.update(pin=to_body(pin), axis=to_body(Vector(axis).normalized()), angles=[round(float(a), 5) for a in angles])
    obj['lpa_strut'] = json.dumps(d)
    return obj


def strut_pose(value: float, legs=('nose', 'left', 'right')) -> None:
    """Show the struts pressed by value (0..1) with the gear down; gear_pose() puts them back."""
    gear_pose(1.0)
    bl = lambda v: Vector((v[0], -v[2], v[1]))
    for o in coll('Gear').objects:
        d = json.loads(o.get('lpa_strut') or '{}')
        if d.get('leg') not in legs:
            continue
        q = Quaternion()
        if 'angles' in d:
            a, x = d['angles'], value * (len(d['angles']) - 1)
            i = min(int(x), len(a) - 2)
            q = Quaternion(bl(d['axis']), a[i] + (a[i + 1] - a[i]) * (x - i))
            o.location = bl(d['pin']) + q @ (o.location - bl(d['pin']))
        o.location += bl(d['travel']) * value
        o.rotation_quaternion = q @ o.rotation_quaternion


def gear_pose(t: float) -> None:
    """Scrub the gear: 0 = up (frame 1), 1 = down (frame 30)."""
    bpy.context.scene.frame_set(int(round(GEAR_FRAMES[0] + t * (GEAR_FRAMES[1] - GEAR_FRAMES[0]))))


# ------------------------------------------------------------------ checks
def slice_at(s: float, collections=('Body',), name: str | None = None) -> bpy.types.Object:
    """The model's cross-section at station s as an edge mesh in '<ID>_check', to lay over the
    section drawing placed at the same station. Returns the object (its verts are the cut)."""
    y = Y(s)
    bm_all = bmesh.new()
    dg = bpy.context.evaluated_depsgraph_get()
    for cn in collections:
        c = bpy.data.collections.get(cn)
        for o in (c.objects if c else []):
            if o.type != 'MESH':
                continue
            ev = o.evaluated_get(dg)
            me = ev.to_mesh()
            bm = bmesh.new()
            bm.from_mesh(me)
            bm.transform(ev.matrix_world)
            ev.to_mesh_clear()
            res = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
                                         plane_co=(0, y, 0), plane_no=(0, 1, 0))
            cut = [e for e in res['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
            vmap = {}
            for e in cut:
                vs = []
                for v in e.verts:
                    if v not in vmap:
                        vmap[v] = bm_all.verts.new(v.co)
                    vs.append(vmap[v])
                try:
                    bm_all.edges.new(vs)
                except ValueError:
                    pass
            bm.free()
    name = name or f'Slice_{s:.2f}'
    old = bpy.data.objects.get(name)
    if old is not None:
        bpy.data.objects.remove(old, do_unlink=True)
    me = bpy.data.meshes.new(name)
    bm_all.to_mesh(me)
    bm_all.free()
    ob = bpy.data.objects.new(name, me)
    ob.show_in_front = True
    put(ob, f"{_STATE['id']}_check")
    return ob


def render_view(ref_name: str, path: str, collections=('Body', 'Surfaces', 'Gear')) -> str:
    """Orthographic render of the model framed exactly like a calibrated reference image (same
    pixel grid), transparent background, flat silhouette: lay it over the drawing with
    `ink.py overlay`. Only the given collections render; settings are restored afterwards."""
    c = calibration(ref_name)
    r, u = Vector(c['r']), Vector(c['u'])
    n = r.cross(u)
    k, w, h = c['k'], c['w'], c['h']
    centre = Vector(c['origin']) + r * (w * k / 2) + u * (h * k / 2)
    sc = bpy.context.scene
    cam_data = bpy.data.cameras.new('_lpj_cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = max(w, h) * k
    cam_data.clip_start, cam_data.clip_end = 0.01, 2000.0
    cam = bpy.data.objects.new('_lpj_cam', cam_data)
    sc.collection.objects.link(cam)
    loc = centre + n * 500.0
    cam.matrix_world = Matrix(((r.x, u.x, n.x, loc.x), (r.y, u.y, n.y, loc.y), (r.z, u.z, n.z, loc.z), (0, 0, 0, 1)))
    keep = set(collections)
    saved = {
        'camera': sc.camera, 'engine': sc.render.engine, 'x': sc.render.resolution_x, 'y': sc.render.resolution_y,
        'pct': sc.render.resolution_percentage, 'film': sc.render.film_transparent, 'path': sc.render.filepath,
        'light': sc.display.shading.light, 'color': sc.display.shading.color_type,
    }
    hidden = []
    for o in sc.objects:
        if o is cam or o.hide_render:
            continue
        if not any(cl.name in keep for cl in o.users_collection):
            o.hide_render = True
            hidden.append(o)
    try:
        sc.camera = cam
        sc.render.engine = 'BLENDER_WORKBENCH'
        sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = w, h, 100
        sc.render.film_transparent = True
        sc.display.shading.light = 'FLAT'
        sc.display.shading.color_type = 'SINGLE'
        sc.display.shading.single_color = (0.9, 0.1, 0.1)
        sc.render.filepath = os.path.abspath(path)
        bpy.ops.render.render(write_still=True)
    finally:
        for o in hidden:
            o.hide_render = False
        sc.camera = saved['camera']
        sc.render.engine = saved['engine']
        sc.render.resolution_x, sc.render.resolution_y = saved['x'], saved['y']
        sc.render.resolution_percentage = saved['pct']
        sc.render.film_transparent = saved['film']
        sc.render.filepath = saved['path']
        sc.display.shading.light = saved['light']
        sc.display.shading.color_type = saved['color']
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
    return os.path.abspath(path)


def render_closeup(path: str, target, direction, distance: float = 6.0, lens: float = 50.0,
                   size: tuple[int, int] = (1200, 800)) -> str:
    """Perspective close-up with material colours (intake from 3/4 front, nozzle from 3/4 rear),
    to show the user what the duct, lip and nozzle look like. direction: from target to camera."""
    sc = bpy.context.scene
    t = Vector(target)
    d = Vector(direction).normalized()
    cam_data = bpy.data.cameras.new('_lpj_close')
    cam_data.lens = lens
    cam = bpy.data.objects.new('_lpj_close', cam_data)
    sc.collection.objects.link(cam)
    cam.location = t + d * distance
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    saved = (sc.camera, sc.render.engine, sc.render.resolution_x, sc.render.resolution_y,
             sc.render.resolution_percentage, sc.render.filepath, sc.display.shading.light,
             sc.display.shading.color_type)
    try:
        sc.camera = cam
        sc.render.engine = 'BLENDER_WORKBENCH'
        sc.render.resolution_x, sc.render.resolution_y = size
        sc.render.resolution_percentage = 100
        sc.display.shading.light = 'STUDIO'
        sc.display.shading.color_type = 'MATERIAL'
        sc.render.filepath = os.path.abspath(path)
        bpy.ops.render.render(write_still=True)
    finally:
        (sc.camera, sc.render.engine, sc.render.resolution_x, sc.render.resolution_y,
         sc.render.resolution_percentage, sc.render.filepath, sc.display.shading.light,
         sc.display.shading.color_type) = saved
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
    return os.path.abspath(path)


def stats() -> dict:
    """Triangles per export collection and the moving parts' setup, for the budget check."""
    out = {}
    dg = bpy.context.evaluated_depsgraph_get()
    for cn in ('Body', 'Surfaces', 'Gear', 'Shadow'):
        c = bpy.data.collections.get(cn)
        n = 0
        for o in (c.objects if c else []):
            if o.type == 'MESH':
                me = o.evaluated_get(dg).to_mesh()
                me.calc_loop_triangles()
                n += len(me.loop_triangles)
                o.evaluated_get(dg).to_mesh_clear()
        out[cn] = n
    s = bpy.data.collections.get('Surfaces')
    out['surfaces'] = [{'role': o.get('lpa_role'), 'control': o.get('lpa_control'), 'sign': o.get('lpa_sign'),
                        'range_deg': o.get('lpa_range_deg'), 'axis': list(o.get('lpa_axis', []))}
                       for o in (s.objects if s else [])]
    g = bpy.data.collections.get('Gear')
    out['gear_actions'] = [(o.name, o.animation_data.action.name if o.animation_data and o.animation_data.action else None,
                            len(o.data.materials)) for o in (g.objects if g else [])]
    return out


# ------------------------------------------------------------------ export
def finish(aircraft_id: str, name: str, cockpit, pilot_seats=None, description: str | None = None,
           rest_height: float | None = None, gear_sag: float | None = None, pilot_recline: float | None = None) -> None:
    """Scene properties lpa's export reads (body frame), wing-tip FX points from the widest Body
    vertices, and a ground shadow from the Body footprint. cockpit: Blender point of the eye.
    rest_height: metres from z = 0 down to the tyres' lowest point; without it the sim stands the model on 2.0 m legs.
    gear_sag: metres the shock struts sink under the parked aircraft (strut_part); stiff legs without it.
    pilot_recline: degrees the ejection seats lean back; the sim leans its pilots about their eye points."""
    sc = bpy.context.scene
    sc['lpa_id'] = aircraft_id
    sc['lpa_name'] = name
    sc['lpa_cockpit'] = to_body(cockpit)
    if description:
        sc['lpa_description'] = description
    if rest_height:
        sc['lpa_rest_height'] = rest_height
    if gear_sag:
        sc['lpa_gear_sag'] = gear_sag
    if pilot_seats:
        sc['lpa_pilot_seats'] = json.dumps([to_body(p) for p in pilot_seats])
    if pilot_recline:
        sc['lpa_pilot_recline'] = pilot_recline
    verts = [o.matrix_world @ v.co for o in coll('Body').objects if o.type == 'MESH' for v in o.data.vertices]
    left = max(verts, key=lambda v: v.x)
    sc['lpa_wingtips'] = [to_body(left), to_body(Vector((-left.x, left.y, left.z)))]
    if LPA_DIR not in sys.path:
        sys.path.insert(0, LPA_DIR)
    from lpa import parts  # noqa: E402
    clear('Shadow')
    parts.shadow_from_mesh([o for cn in ('Body', 'Surfaces') for o in coll(cn).objects if o.type == 'MESH'], '0_Shadow')


def export(out_dir: str, pack: bool = True) -> dict:
    """lpa/export.py export_pack: <id>.glb, _gear.glb, one glb per surface, manifest.json, .aircraft.pack.
    Run check_pack.py on the pack afterwards."""
    if LPA_DIR not in sys.path:
        sys.path.insert(0, LPA_DIR)
    gear_pose(1.0)
    for o in coll('Surfaces').objects:
        preview(o, 0.0)
    from lpa.export import export_pack  # noqa: E402
    return export_pack(os.path.abspath(out_dir), pack=pack)
