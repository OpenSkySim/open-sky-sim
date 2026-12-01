"""Su-33 v2: the Su-33 OBJ import (data/Su-33_clean.blend) with a low-poly fuselage of long quads.

The main skin of the flying model (su33_body / 0_4_#bacdd8, 1570 triangles: fuselage, LERX,
nacelles, tail booms and fins) is rebuilt as one loft of long rectangular strips:

  * a few stations along the body (Y, nose at -Y), spaced wide where the shape is constant;
  * at every station, fixed columns across the span (spine, nacelle walls, LERX edge); each
    column's top and bottom come from vertical rays against the original skin;
  * station i's column j joins station i+1's column j, so each strip is one quad per bay.

The fins and the small loose parts of that object are kept as they were. Everything else in the
blend is untouched. Writes data/su33_v2.blend.

    blender -b data/Su-33_clean.blend --python blender/lowpoly_aircraft/examples/su33_v2/retopo_fuselage.py
"""
import math
import os

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

SRC = '0_4_#bacdd8'
OUT = os.path.join(os.path.dirname(bpy.data.filepath), 'su33_v2.blend')

# Stations (body Y, nose tip first): close at the nose, long bays along the constant parts.
STATIONS = [-7.19, -6.7, -5.6, -4.3, -2.9, -1.6, -0.5, 0.6, 2.4, 4.4, 6.8, 7.6, 8.7, 9.9]
# Columns across the half span (m from the centre line) for the full-width body: spine, inner
# spine shoulder, inner nacelle wall (two), nacelle top (two, for a round nose and spine),
# outer nacelle wall (two), then the LERX/boom edge (the flat LERX needs no column of its own).
COLS = [0.0, 0.2, 0.42, 0.52, 0.9, 1.4, 1.82, 1.95]
BOOM = 1.95        # aft of the wing the body is the nacelles/booms; outside them are fins
FIN_Y = 4.3        # from here aft, columns stop at the booms and top rays start below the fins
FIN_CLEAR_Z = 1.15


def main_component(bm):
    seen, best = set(), []
    for f in bm.faces:
        if f.index in seen:
            continue
        comp, st = [], [f]
        seen.add(f.index)
        while st:
            g = st.pop()
            comp.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h.index not in seen:
                        seen.add(h.index)
                        st.append(h)
        if len(comp) > len(best):
            best = comp
    return best


def half_width(edges, y):
    """Body half width at station y: the outermost point of the skin's cross-section there."""
    lim = 1.2 if y > 7.2 else 99.0      # aft of the booms: tail cone only, not the stabilator roots
    w = 0.05
    for a, b in edges:
        if (a.y - y) * (b.y - y) < 0:
            t = (y - a.y) / (b.y - a.y)
            x = abs(a.x + t * (b.x - a.x))
            if x < lim:
                w = max(w, x)
    if y >= FIN_Y:
        w = min(w, BOOM)
    return w


def columns(w):
    if w <= BOOM:
        xs = [c / BOOM * w for c in COLS if c <= BOOM] + [w, w]
    else:
        xs = [c for c in COLS] + [w]
        xs[-2] = min(xs[-2], w - 0.05)
    return xs[:len(COLS) + 1]


def ray_z(bvh, x, y, z0, down):
    d = Vector((0, 0, -1 if down else 1))
    hit = bvh.ray_cast(Vector((x, y, z0)), d, 20.0)
    return hit[0].z if hit[0] is not None else None


def main():
    ob = bpy.data.objects[SRC]
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.faces.ensure_lookup_table()
    comp = main_component(bm)
    comp_set = {f.index for f in comp}
    edges = list({(e.verts[0].co.copy().freeze(), e.verts[1].co.copy().freeze()) for f in comp for e in f.edges})

    # BVH of the main skin only (loose parts would block the rays).
    cb = bmesh.new()
    vmap = {}
    for f in comp:
        vs = []
        for v in f.verts:
            if v.index not in vmap:
                vmap[v.index] = cb.verts.new(v.co)
            vs.append(vmap[v.index])
        try:
            cb.faces.new(vs)
        except ValueError:
            pass
    bvh = BVHTree.FromBMesh(cb)

    rings = []   # per station: list of (x, z) half outline, top centre -> edge -> bottom centre
    widths = []
    for y in STATIONS:
        w = half_width(edges, y)
        widths.append(w)
        xs = columns(w)
        top, bot = [], []
        for x in xs:
            xr = max(min(x, w - 0.01), 0.0) if w > 0.02 else 0.0
            z0 = FIN_CLEAR_Z if (y >= FIN_Y and xr > 1.6) else 6.0
            zt = ray_z(bvh, xr, y, z0, True)
            zb = ray_z(bvh, xr, y, -6.0, False)
            top.append(zt)
            bot.append(zb)
        rings.append((xs, top, bot))

    # Fill missed rays (open cockpit, gaps) from the neighbouring stations, then columns.
    def fill(idx):
        n = len(STATIONS)
        for j in range(len(COLS) + 1):
            for i in range(n):
                if rings[i][idx][j] is None:
                    lo = next((k for k in range(i - 1, -1, -1) if rings[k][idx][j] is not None), None)
                    hi = next((k for k in range(i + 1, n) if rings[k][idx][j] is not None), None)
                    if lo is not None and hi is not None:
                        t = (STATIONS[i] - STATIONS[lo]) / (STATIONS[hi] - STATIONS[lo])
                        rings[i][idx][j] = rings[lo][idx][j] * (1 - t) + rings[hi][idx][j] * t
                    else:
                        k = lo if lo is not None else hi
                        rings[i][idx][j] = rings[k][idx][j] if k is not None else 0.4
    fill(1)
    fill(2)
    # Cockpit: rays through the open canopy hit the floor; keep the top above the sills.
    for i, y in enumerate(STATIONS):
        xs, top, bot = rings[i]
        for j in range(len(top)):
            if top[j] < bot[j] + 0.02:
                top[j] = bot[j] + 0.02

    # Build the loft: ring = right top edge..centre..left, then left bottom..centre..right.
    nb = bmesh.new()
    grid = []
    for (xs, top, bot), y in zip(rings, STATIONS):
        ring = []
        for j in range(len(xs) - 1, 0, -1):
            ring.append((-xs[j], top[j]))
        for j in range(len(xs)):
            ring.append((xs[j], top[j]))
        for j in range(len(xs) - 1, 0, -1):
            ring.append((xs[j], bot[j]))
        for j in range(len(xs)):
            ring.append((-xs[j], bot[j]))
        grid.append([nb.verts.new((x, y, z)) for x, z in ring])
    n = len(grid[0])
    for a, b in zip(grid, grid[1:]):
        for k in range(n):
            k2 = (k + 1) % n
            try:
                nb.faces.new((a[k], a[k2], b[k2], b[k]))
            except ValueError:
                pass
    # Caps: nose tip and tail end.
    for ring, flip in ((grid[0], True), (grid[-1], False)):
        try:
            f = nb.faces.new(list(reversed(ring)) if flip else ring)
        except ValueError:
            continue
    bmesh.ops.remove_doubles(nb, verts=nb.verts, dist=0.004)
    bmesh.ops.dissolve_degenerate(nb, edges=nb.edges, dist=0.004)
    bmesh.ops.recalc_face_normals(nb, faces=nb.faces)
    # Cap n-gons -> quads/triangles so the export stays clean.
    big = [f for f in nb.faces if len(f.verts) > 4]
    bmesh.ops.triangulate(nb, faces=big, quad_method='BEAUTY', ngon_method='BEAUTY')
    bmesh.ops.join_triangles(nb, faces=[f for f in nb.faces if len(f.verts) == 3],
                             angle_face_threshold=math.radians(10), angle_shape_threshold=math.radians(60))

    # Keep from the original: fins (aft, outboard, above the booms) and the loose parts.
    def wid(y):
        if y <= STATIONS[0] or y >= STATIONS[-1]:
            return 0.0
        for i in range(len(STATIONS) - 1):
            if STATIONS[i] <= y <= STATIONS[i + 1]:
                t = (y - STATIONS[i]) / (STATIONS[i + 1] - STATIONS[i])
                return widths[i] * (1 - t) + widths[i + 1] * t
        return 0.0

    drop = []
    for f in bm.faces:
        if f.index not in comp_set:
            continue
        c = f.calc_center_median()
        is_fin = c.y >= FIN_Y - 0.3 and abs(c.x) > 1.6 and c.z > 0.6
        if not is_fin:
            drop.append(f)
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    # Append the loft into the kept geometry.
    tmp = bpy.data.meshes.new('loft')
    nb.to_mesh(tmp)
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)

    from collections import Counter
    print('SU33V2 faces', len(ob.data.polygons), '->', len(bm.faces),
          'loft', len(nb.faces), Counter(len(f.verts) for f in nb.faces))
    print('SU33V2 widths', [round(w, 2) for w in widths])
    bm.to_mesh(ob.data)
    if ob.data.has_custom_normals:
        bpy.context.view_layer.objects.active = ob
        with bpy.context.temp_override(object=ob, active_object=ob):
            bpy.ops.mesh.customdata_custom_splitnormals_clear()
    for p in ob.data.polygons:
        p.material_index = 0
        p.use_smooth = False
    ob.data.update()
    bpy.ops.wm.save_as_mainfile(filepath=OUT, copy=True)
    print('SU33V2 wrote', OUT)


main()
