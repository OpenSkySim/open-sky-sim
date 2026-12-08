"""R-37M (AA-13 Axehead), low-poly: the body is one 8-sided tube.

Run headless:
    blender -b -P build_r37m.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Long low strakes along the body and cropped-delta tail fins, X-configured on the tube's corners,
all flat faces. Writes the collection 'R37M'.
Sizes: 4.06 m, body 380 mm (spec); stations and spans from the RVV-SD 45 deg side view render.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 4.06            # overall (spec)
R = 0.190           # corner radius = half the 380 mm body diameter (spec)
SIDES = 8           # corners every 45 deg, strakes and tail fins on four of them
T = 0.008

# (s, edge radius): white ogive radome, dark gunmetal body, white mid section under the strakes,
# light end ring. Stations read off the RVV-SD 45 deg side view render (422 px/m).
LINES = [0.82, 1.09, 1.16, 1.60, 1.64, 3.28]
BODY = [(0.00, 0.000), (0.22, 0.095), (0.40, 0.148), (0.60, 0.178), (0.82, R)]
BODY += [p for s in LINES for p in ((s, R), (s + 0.005, R))]
BODY += [(2.13, R), (3.95, R), (4.06, R)]   # the last segment: light end ring 0.11 m long
BODY.sort()
SEEKER = 4          # the first segments are the radome
BROWN = None
# material slots: 0 dark gunmetal body, 1 white radome, 2 light end ring, 3 joint lines,
# 4 white mid section, 6 light side panels, 5 blue-gray metallic strakes, tail fins and hinge rods.
# The game and the hangar colour a material by its name, so each is named by its '#rrggbb' colour.
COLOURS = ['#665c55', '#e6e6e3', '#c8cdce', '#2a2724', '#dcdcd8', '#3e4854', '#b4bcc2']
MID = (2.13, 3.28)  # white body section under the strakes

# planforms as (s, h) where h = height above the tube edge (0 = root); heights from the 45 deg view
STRAKE = [(2.165, 0.0), (3.28, 0.0), (3.28, 0.25), (2.60, 0.25)]   # long slanted leading edge, square trailing edge
TAIL = [(3.74, 0.0), (4.04, 0.0), (4.04, 0.42), (3.97, 0.42), (3.74, 0.17)]   # rectangular root part, then a swept leading edge to the tip
HOUSING = [(3.70, 0.16), (4.10, 0.16), (4.10, 0.19), (3.70, 0.19)]   # hinge rod across each fin where the sweep starts
HOUSING_T = 0.03    # hinge rod thickness


def X(s):
    return L / 2 - s


def section(bm, s, a):
    """Square ring at station s; edges (vertices) at 45 deg, where the fins sit."""
    if a == 0.0:
        return [bm.verts.new((X(s), 0.0, 0.0))]
    return [bm.verts.new((X(s), a * math.cos(math.pi / 4 + k * math.pi / 4),
                          a * math.sin(math.pi / 4 + k * math.pi / 4)))
            for k in range(SIDES)]


def body(bm):
    rings = [section(bm, s, a) for s, a in BODY]
    last = len(rings) - 2
    for i, (r0, r1) in enumerate(zip(rings, rings[1:])):
        slot = 1 if i < SEEKER else 2 if i == last else 3 if BODY[i][0] in LINES else 4 if MID[0] <= BODY[i][0] < MID[1] else 0
        for k in range(SIDES):
            if len(r0) == 1:
                f = bm.faces.new([r0[0], r1[(k + 1) % SIDES], r1[k]][::-1])
            else:
                f = bm.faces.new([r0[k], r1[k], r1[(k + 1) % SIDES], r0[(k + 1) % SIDES]])
            f.material_index = slot
    bm.faces.new(list(reversed(rings[-1]))).material_index = 2   # nozzle exit


def radius(s):
    for (s0, a0), (s1, a1) in zip(BODY, BODY[1:]):
        if s0 <= s <= s1:
            return a0 + (a1 - a0) * (s - s0) / (s1 - s0)
    return R


# small light panels on both sides (render): (s0, s1, face corner angle in deg, t0, t1) where the
# face runs from that corner to the next one 45 deg up and t is the fraction across it
PANELS = [(1.29, 1.46, 45, 0.0, 0.35),     # forward strip, upper
          (1.19, 1.31, 0, 0.0, 0.78),      # forward window
          (1.20, 1.40, -45, 0.07, 0.28),   # forward strip, lower
          (3.45, 3.65, 45, 0.0, 0.35)]     # aft strip, upper


def panels(bm):
    """Flat panels 2 mm off the body faces, a face of their own: on the +Y side and mirrored."""
    a = R + 0.002
    for s0, s1, c, t0, t1 in PANELS:
        for side in (1, -1):
            p0 = Vector((0, side * a * math.cos(math.radians(c)), a * math.sin(math.radians(c))))
            p1 = Vector((0, side * a * math.cos(math.radians(c + 45)), a * math.sin(math.radians(c + 45))))
            q0, q1 = p0.lerp(p1, t0), p0.lerp(p1, t1)
            pts = [Vector((X(s0), 0, 0)) + q0, Vector((X(s1), 0, 0)) + q0,
                   Vector((X(s1), 0, 0)) + q1, Vector((X(s0), 0, 0)) + q1]
            if side < 0:
                pts.reverse()   # outward facing on both sides
            bm.faces.new([bm.verts.new(v) for v in pts]).material_index = 6


def fin(bm, plan, ang, flat=False, thick=T):
    """Fin on the tube edge at angle ang (radians, around X): a plate T thick, or with flat a
    face of no thickness (a front and a back face on the same plane)."""
    n = Vector((0.0, math.cos(ang), math.sin(ang)))      # outward
    t = Vector((0.0, -math.sin(ang), math.cos(ang)))     # thickness direction
    if flat:   # a single face, flagged so build() gives it a double-sided material (_two_sided)
        pts = [Vector((X(s), 0, 0)) + n * (radius(s) + h) for s, h in plan]
        lay = bm.faces.layers.int.get('fin2s') or bm.faces.layers.int.new('fin2s')
        f = bm.faces.new([bm.verts.new(p) for p in pts])
        f[lay] = 1
        return (f,)
    sides = []
    for off in (-thick / 2, thick / 2):
        sides.append([bm.verts.new(Vector((X(s), 0, 0)) + n * (radius(s) - 0.002 + h) + t * off)
                      for s, h in plan])
    a, b = sides
    m = len(plan)
    bm.faces.new(list(reversed(a)))
    bm.faces.new(b)
    for i in range(m):
        j = (i + 1) % m
        bm.faces.new([a[i], a[j], b[j], b[i]])



def _two_sided(me):
    """Faces flagged 'fin2s' (single-face fins) get a copy of their material named <colour>_2s with
    back-face culling off, which glTF exports as doubleSided; the hangar draws those from both sides."""
    a = me.attributes.get('fin2s')
    if a is None:
        return
    remap = {}
    for p in me.polygons:
        if a.data[p.index].value:
            i = p.material_index
            if i not in remap:
                base = me.materials[i]
                m = bpy.data.materials.get(base.name + '_2s') or base.copy()
                m.name = base.name + '_2s'
                m.use_backface_culling = False
                me.materials.append(m)
                remap[i] = len(me.materials) - 1
            p.material_index = remap[i]
    me.attributes.remove(me.attributes['fin2s'])

def build():
    old = bpy.data.collections.get('R37M')
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new('R37M')
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # the closed body only: it would flip a lone face
    panels(bm)
    for k in range(4):
        ang = math.pi / 4 + k * math.pi / 2
        for plan, slot in ((STRAKE, 5), (TAIL, 5)):
            for f in fin(bm, plan, ang, flat=True):
                f.material_index = slot
        if k < 2:   # hinge rods on the upper two fins only (render)
            n = len(bm.faces)
            fin(bm, HOUSING, ang, thick=HOUSING_T)
            bm.faces.ensure_lookup_table()
            for f in bm.faces[n:]:
                f.material_index = 5
    me = bpy.data.meshes.new('R37M')
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = False

    for name in COLOURS:
        rgba = tuple(int(name[i:i + 2], 16) / 255 for i in (1, 3, 5)) + (1.0,)
        mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        mat.diffuse_color = rgba
        bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
        if bsdf:   # glTF export reads the node colour
            bsdf.inputs['Base Color'].default_value = rgba
        me.materials.append(mat)
    _two_sided(me)
    ob = bpy.data.objects.new('R37M', me)
    col.objects.link(ob)
    return ob


def _headless(ob, glb, png):
    for o in list(bpy.context.scene.objects):
        if o is not ob:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    if glb:
        bpy.ops.export_scene.gltf(filepath=glb, use_selection=True)
    if png:
        sc = bpy.context.scene
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
        sc.collection.objects.link(cam)
        cam.location = (2.2, 4.2, 2.2)
        cam.rotation_euler = (Vector((0, 0, 0)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
        cam.data.lens = 50
        sc.camera = cam
        sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
        sun.rotation_euler = (0.6, 0.3, 0.8)
        sc.collection.objects.link(sun)
        sc.render.engine = 'BLENDER_WORKBENCH'
        sc.display.shading.light = 'STUDIO'
        sc.display.shading.show_object_outline = True
        sc.render.resolution_x, sc.render.resolution_y = 1400, 700
        sc.render.filepath = png
        bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    obj = build()
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
