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
    'canard':     ('pitch', (-1.0, -1.0), 20.0),
    'canopy':     ('fold', (1.0, 1.0), 40.0),   # the sim has no canopy channel; 'fold' opens it when parked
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
        return {k: ([-v[0], v[1], v[2]] if k in ('centre', 'apex') else _mirror_meta(v)) for k, v in meta.items()}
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


def _station_at(stations, s: float) -> dict:
    """Linear blend of the nacelle stations (cx, cz, w, h, radii) at s."""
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


def _place(st: dict, shape, dy=None) -> list[Vector]:
    y = Y(st['s'])
    return [Vector((st['cx'] + x, y + (dy(x, z) if dy else 0.0), st['cz'] + z)) for x, z in shape]


def nacelle(name: str, stations, n: int = 16, intake: dict | None = None, nozzle: dict | None = None,
            mat: str = 'VEHICLE_PLANE_GREY', dark: str = 'VEHICLE_PLANE_ENGINE',
            collection: str = 'Body') -> bpy.types.Object:
    """One closed engine nacelle (or intake trunk, or exhaust fairing), intake lip to nozzle exit.

    stations: [{'s', 'cx', 'cz', 'w', 'h', 'radii'?, 'mat'?}, ...] of the OUTER skin, front to
        back; the first is the intake lip, the last the nozzle exit. cx, cz: centre (Blender
        x, z), w, h: outer width and height, radii: shape_ring corners (blended between
        stations, so an intake racetrack can turn round at the compressor), 'mat': material
        of the skin from this station to the next (a metal nozzle section).
    intake: None closes the front with skin; else an open intake:
        lip       wall thickness at the lip, m (default 4 % of the smaller size)
        depth     how far the dark duct runs in before the engine face, m (default 1.5 x h)
        face      engine face size as a fraction of the lip opening (default 0.85)
        round     the engine face is round (default True)
        rake_side lip slant in the side view, deg, + = upper lip further forward (default 0)
        rake_top  lip slant in the top view, deg, + = outboard lip further aft (default 0)
        spinner   nose-bullet length on the engine face as a fraction of its size (default 0.3)
    nozzle: None closes the back with skin; else an open exhaust:
        lip       wall thickness at the exit, m (default 3 % of the smaller size)
        depth     how deep the dark nozzle runs in, m (default 0.8 x h)
        face      turbine / flame-holder face size as a fraction of the exit opening (default 0.8)
        cone      tail-cone length on that face as a fraction of its size (default 0.4)
    The whole part is one closed, watertight solid: outer skin, lip annuli, dark ducts and faces.
    n: points per ring (multiple of 4); 12-16 for a fighter nacelle, nozzle petals = n.
    Check with nacelle_check(obj)."""
    st = sorted(stations, key=lambda d: d['s'])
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

    sgn = 1.0 if st[0]['cx'] >= 0 else -1.0

    def lip_dy(spec):
        if not spec:
            return None
        rs, rt = math.radians(spec.get('rake_side', 0.0)), math.radians(spec.get('rake_top', 0.0))
        return lambda x, z: -math.tan(rs) * z + math.tan(rt) * x * sgn

    # outer skin
    outer = []
    for k, s_ in enumerate(st):
        shp = shape_ring(s_['w'], s_['h'], s_.get('radii', (1, 1, 1, 1)), n)
        outer.append(vring(_place(s_, shp, lip_dy(intake) if k == 0 else None)))
    for k in range(len(outer) - 1):
        quads(outer[k], outer[k + 1], mat_index(st[k].get('mat', mat)))

    def duct(end: dict, spec: dict, front: bool) -> None:
        size = min(end['w'], end['h'])
        t = spec.get('lip', (0.04 if front else 0.03) * size)
        depth = spec.get('depth', (1.5 if front else 0.8) * end['h'])
        face = spec.get('face', 0.85 if front else 0.8)
        direction = 1.0 if front else -1.0                     # into the part: aft from the intake
        rings, apex = [], None
        for f in (0.0, 0.35, 1.0):
            here = _station_at(st, end['s'] + direction * depth * f)
            ow, oh = max(end['w'] - 2 * t, 0.02), max(end['h'] - 2 * t, 0.02)
            if f == 0.0:
                w, h, radii = ow, oh, end.get('radii', (1, 1, 1, 1))
            else:
                g = f * (1 - face)
                w, h = ow * (1 - g), oh * (1 - g)
                if spec.get('round', True):
                    d = math.sqrt(w * h)
                    w, h = w + (d - w) * f, h + (d - h) * f
                    radii = tuple(r + (1 - r) * f for r in end.get('radii', (1, 1, 1, 1)))
                else:
                    radii = end.get('radii', (1, 1, 1, 1))
            spot = dict(here, w=w, h=h)
            rings.append(vring(_place(spot, shape_ring(w, h, radii, n), lip_dy(spec) if (front and f == 0.0) else None)))
        last = _station_at(st, end['s'] + direction * depth)
        cone = spec.get('spinner', 0.3) if front else spec.get('cone', 0.4)
        y_face = Y(last['s'])
        if cone > 0:
            fsize = math.sqrt(w * h)
            apex = Vector((last['cx'], y_face - direction * cone * fsize, last['cz']))
        lip_ring = outer[0] if front else outer[-1]
        quads(lip_ring, rings[0], 0 if front else mat_index(st[-2].get('mat', mat)))
        for a, b in zip(rings, rings[1:]):
            quads(a, b, 1)
        cap(rings[-1], apex, 1)
        meta['intake' if front else 'nozzle'] = {
            'centre': [end['cx'], Y(end['s']), end['cz']], 'w': end['w'] - 2 * t, 'h': end['h'] - 2 * t,
            'depth': depth, 'lip': t, 'dir': [0.0, direction, 0.0]}

    if intake is not None:
        duct(st[0], intake, True)
    else:
        cap(outer[0], None, 0)
    if nozzle is not None:
        duct(st[-1], nozzle, False)
    else:
        cap(outer[-1], None, mat_index(st[-2].get('mat', mat)) if len(st) > 1 else 0)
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
        for gx in (-0.35, 0.0, 0.35):
            for gz in (-0.35, 0.0, 0.35):
                o = c + Vector((gx * m['w'], 0.0, gz * m['h'])) - d * 3.0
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
        if not (0 < m['lip'] < 0.15 * min(m['w'], m['h']) + 1e-9):
            problems.append(f'{end}: lip {m["lip"]:.3f} m against a {min(m["w"], m["h"]):.2f} m opening')
        report[end] = {'rays': hits, 'visible_depth_m': round(vis, 3), 'lip_m': round(m['lip'], 3)}
    # duct inside the skin: a ray from each dark vertex out sideways must cross skin first
    me = obj.data
    dark_idx = [i for i, mt in enumerate(me.materials) if mt.name == dark]
    dark_verts = {v for p in me.polygons if p.material_index in dark_idx for v in p.vertices}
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
    elevator, stabilator, rudder, airbrake, slat, canard, canopy) fills control/sign/range;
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
def finish(aircraft_id: str, name: str, cockpit, pilot_seats=None, description: str | None = None) -> None:
    """Scene properties lpa's export reads (body frame), wing-tip FX points from the widest Body
    vertices, and a ground shadow from the Body footprint. cockpit: Blender point of the eye."""
    sc = bpy.context.scene
    sc['lpa_id'] = aircraft_id
    sc['lpa_name'] = name
    sc['lpa_cockpit'] = to_body(cockpit)
    if description:
        sc['lpa_description'] = description
    if pilot_seats:
        sc['lpa_pilot_seats'] = json.dumps([to_body(p) for p in pilot_seats])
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
