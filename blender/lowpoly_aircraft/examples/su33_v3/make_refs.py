"""Su-33 v3 references from the high-detail Su-33 (data/Su-33_clean.blend).

The project's shape reference is a detailed 3-D model, not a drawing set, so the "drawings"
come from it: orthographic renders on a known pixel grid (side, top, front, rear, bottom) for
the lowpoly-jet skill's add_reference / ink.py overlay, and exact cross-section slices for the
loft. Writes data/su33_v3_refs/ (local working files):

    <view>.png        flat silhouette with material colours, K m/px, transparent background
    <view>_ink.png    black outline drawing of the same (edges of the silhouette and creases)
    refs.json         per view: m/px, pixel of the Blender origin, image axes
    slices.json       per station s: the reference's section polylines (x, z), body only

    blender -b data/Su-33_clean.blend --python blender/lowpoly_aircraft/examples/su33_v3/make_refs.py
"""
import json
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..'))
OUT = os.path.join(ROOT, 'data', 'su33_v3_refs')
K = 0.01                                  # m per px
NOSE_Y = -10.55                           # probe tip in the reference
COLLS = ('su33_body',)

VIEWS = {                                 # image right, image up (Blender), as lpj.VIEW_AXES
    'side': ((0, 1, 0), (0, 0, 1)),
    'top': ((-1, 0, 0), (0, -1, 0)),
    'front': ((1, 0, 0), (0, 0, 1)),
    'rear': ((-1, 0, 0), (0, 0, 1)),
    'bottom': ((1, 0, 0), (0, -1, 0)),
}


def objects():
    out = []
    for o in bpy.data.objects:
        if o.type == 'MESH' and any(c.name in COLLS or c.name.startswith('su33_surf_') for c in o.users_collection):
            out.append(o)
    return out


def world_bounds(objs):
    vs = [o.matrix_world @ v.co for o in objs for v in o.data.vertices]
    return Vector([min(v[i] for v in vs) for i in range(3)]), Vector([max(v[i] for v in vs) for i in range(3)])


def render(view, objs, lo, hi, path, colour):
    r, u = (Vector(a) for a in VIEWS[view])
    n = r.cross(u)
    corners = [Vector((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
    ur = [c.dot(r) for c in corners]
    uu = [c.dot(u) for c in corners]
    pad = 0.3
    r0, r1, u0, u1 = min(ur) - pad, max(ur) + pad, min(uu) - pad, max(uu) + pad
    w, h = int(math.ceil((r1 - r0) / K)), int(math.ceil((u1 - u0) / K))
    sc = bpy.context.scene
    cd = bpy.data.cameras.new('cam')
    cd.type = 'ORTHO'
    cd.ortho_scale = max(w, h) * K
    cd.clip_start, cd.clip_end = 0.01, 500
    cam = bpy.data.objects.new('cam', cd)
    sc.collection.objects.link(cam)
    centre = r * (r0 + w * K / 2) + u * (u0 + h * K / 2)
    loc = centre + n * 100
    cam.matrix_world = Matrix(((r.x, u.x, n.x, loc.x), (r.y, u.y, n.y, loc.y), (r.z, u.z, n.z, loc.z), (0, 0, 0, 1)))
    sc.camera = cam
    for o in sc.objects:
        if o.type == 'MESH':
            o.hide_render = o not in objs
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = w, h, 100
    sc.render.film_transparent = True
    sh = sc.display.shading
    sh.light = 'STUDIO' if colour else 'FLAT'
    sh.color_type = 'MATERIAL' if colour else 'SINGLE'
    sh.single_color = (0, 0, 0)
    sh.show_object_outline = False
    sh.show_cavity = bool(colour)
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)
    # pixel of the Blender origin (u right, v down)
    return {'k': K, 'w': w, 'h': h, 'r': list(r), 'u': list(u),
            'origin_px': [(0 - r0) / K, h - (0 - u0) / K]}


def slices(objs, stations):
    """Section polylines of the reference at each station s (m aft of the probe tip)."""
    out = {}
    dg = bpy.context.evaluated_depsgraph_get()
    meshes = []
    for o in objs:
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        bm = bmesh.new()
        bm.from_mesh(me)
        bm.transform(ev.matrix_world)
        ev.to_mesh_clear()
        meshes.append((o.name, bm))
    for s in stations:
        y = NOSE_Y + s
        segs = []
        for name, bm in meshes:
            c = bm.copy()
            res = bmesh.ops.bisect_plane(c, geom=c.verts[:] + c.edges[:] + c.faces[:], plane_co=(0, y, 0), plane_no=(0, 1, 0))
            for e in res['geom_cut']:
                if isinstance(e, bmesh.types.BMEdge):
                    a, b = e.verts
                    segs.append([round(a.co.x, 4), round(a.co.z, 4), round(b.co.x, 4), round(b.co.z, 4), name])
            c.free()
        out[f'{s:.2f}'] = segs
    for _, bm in meshes:
        bm.free()
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    objs = objects()
    lo, hi = world_bounds(objs)
    meta = {'source': 'data/Su-33_clean.blend, collections su33_body + su33_surf_*', 'nose_y': NOSE_Y,
            'bounds': [list(lo), list(hi)], 'views': {}}
    for view in VIEWS:
        meta['views'][view] = render(view, objs, lo, hi, os.path.join(OUT, f'{view}.png'), True)
        render(view, objs, lo, hi, os.path.join(OUT, f'{view}_mask.png'), False)
    stations = [round(0.25 * i, 2) for i in range(int((hi.y - NOSE_Y) / 0.25) + 1)]
    with open(os.path.join(OUT, 'slices.json'), 'w') as f:
        json.dump(slices(objs, stations), f)
    with open(os.path.join(OUT, 'refs.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    print('[refs] wrote', OUT, 'bounds', [round(c, 2) for c in lo], [round(c, 2) for c in hi])


main()
