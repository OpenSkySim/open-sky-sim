"""AIM-2000 IRIS-T, low-poly, in the AIM-120 builder style.
Sizes: 2.936 m, body 127 mm, fin span 0.447 m (published); stations from the Commons
"Aim 2000 iris t" profile (476 px = 2.936 m). That drawing is stretched in height, so
heights come from the published figures.

Run headless:
    blender -b -P build_irist.py -- [IRIST] [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 2.936
R = 0.074           # body as in the render (published 127 mm)
SIDES = 8
T = 0.006

# From the user's AIM-2000 four-view render (top side view, 1440 px = 2.936 m). That view is
# at 45 deg roll, so a fin's true height = drawn height above the axis / 0.707 - R.
NOSE = [(0.0, 0.0), (0.003, 0.045), (0.015, 0.05), (0.035, 0.058), (0.075, 0.066), (0.116, 0.071), (0.14, 0.074)]
LINES = [0.218]
BANDS = [(0.836, 0.891, 4), (1.274, 1.315, 5)]   # yellow warhead, dark brown motor
EDGES = [(s, 3) for s in LINES] + [(s + 0.006, 0) for s in LINES] + [(a, z) for a, b, z in BANDS] + [(b, 0) for a, b, z in BANDS]
BODY = NOSE + [(s, R) for s, z in EDGES] + [(2.88, R), (2.886, 0.068)]   # body ends 5 cm short of the box tails
BODY.sort()
ZONES = sorted([(0.0, 1), (0.157, 0), (2.87, 2)] + EDGES)
# 0 blue-grey body, 1 silver seeker dome, 2 dark nozzle, 3 joint lines, 4 yellow, 5 dark brown, 6 fins, 7 nozzle inside
COLOURS = ['#9ba1b5', '#cfd3d8', '#3a3a3c', '#7a8094', '#f2cf1a', '#3a2a26', '#8e94a8', '#7a3f2a']

# long strakes (sloped ends) and small swept tail control fins, in line
STRAKE = [(1.401, 0.0), (1.513, 0.113), (2.441, 0.113), (2.477, 0.0)]
TAIL = [(2.624, 0.0), (2.767, 0.0), (2.767, 0.145), (2.706, 0.145)]
VARIANTS = {'IRIST': (STRAKE, TAIL)}
FINS = (STRAKE, TAIL)
NOZZLE = [(2.886, 0.053, 2), (2.80, 0.025, 7)]   # large nozzle, about 0.7 R (rear view)
# flat wedge boxes (control-section actuator rails) on the skin under each tail fin, from the
# close-up render: wide and flat, 0.068 to 0.080 m out from the axis, 5.5 cm wide, sloped front
BOX = [(2.55, -0.019), (2.916, -0.019), (2.936, 0.006), (2.575, 0.006)]   # inner face 1.3 cm into the fuselage; 2 cm wedge at the back end
BOX_T = 0.055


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
        slot = [z for s0, z in ZONES if s0 <= BODY[i][0] + 1e-9][-1]
        for k in range(SIDES):
            if len(r0) == 1:
                f = bm.faces.new([r0[0], r1[(k + 1) % SIDES], r1[k]][::-1])
            else:
                f = bm.faces.new([r0[k], r1[k], r1[(k + 1) % SIDES], r0[(k + 1) % SIDES]])
            f.material_index = slot
    # nozzle cut open: a thin rim, then a cone narrowing into the body to a closed throat
    prev = rings[-1]
    for s0, a, slot in NOZZLE:
        ring = section(bm, s0, a)
        for k in range(SIDES):
            bm.faces.new([prev[k], ring[k], ring[(k + 1) % SIDES], prev[(k + 1) % SIDES]]).material_index = slot
        prev = ring
    bm.faces.new(list(reversed(prev))).material_index = 7   # throat


def radius(s):
    for (s0, a0), (s1, a1) in zip(BODY, BODY[1:]):
        if s0 <= s <= s1:
            return a0 + (a1 - a0) * (s - s0) / (s1 - s0)
    return R


def fin(bm, plan, ang, flat=False, t_=None):
    """Fin on the tube edge at angle ang (radians, around X): a plate T thick, or with flat a
    face of no thickness (a front and a back face on the same plane)."""
    n = Vector((0.0, math.cos(ang), math.sin(ang)))      # outward
    t = Vector((0.0, -math.sin(ang), math.cos(ang)))     # thickness direction
    if flat:   # a single face, flagged so build() gives it a double-sided material (_two_sided)
        pts = [Vector((X(s), 0, 0)) + n * (R + h) for s, h in plan]
        lay = bm.faces.layers.int.get('fin2s') or bm.faces.layers.int.new('fin2s')
        f = bm.faces.new([bm.verts.new(p) for p in pts])
        f[lay] = 1
        return (f,)
    sides = []
    for off in (-T / 2, T / 2):
        sides.append([bm.verts.new(Vector((X(s), 0, 0)) + n * (R - 0.002 + h) + t * off * ((t_ or T) / T))
                      for s, h in plan])
    a, b = sides
    m = len(plan)
    out = [bm.faces.new(list(reversed(a))), bm.faces.new(b)]
    for i in range(m):
        j = (i + 1) % m
        out.append(bm.faces.new([a[i], a[j], b[j], b[i]]))
    return out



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

def build(v='IRIST'):
    fins = VARIANTS[v]
    old = bpy.data.collections.get(v)
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new(v)
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # closed body and panels only: it would flip a lone face
    for k in range(4):
        for plan in fins:
            for f in fin(bm, plan, math.pi / 4 + k * math.pi / 2, flat=True):
                f.material_index = 6
        box = fin(bm, BOX, math.pi / 4 + k * math.pi / 2, t_=BOX_T)
        bmesh.ops.recalc_face_normals(bm, faces=box)   # closed box
        for f in box:
            f.material_index = 0
    me = bpy.data.meshes.new(v)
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
    ob = bpy.data.objects.new(v, me)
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
        cam.location = (4.0, 7.5, 4.0)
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
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    obj = build(argv.pop(0) if argv and argv[0] in VARIANTS else 'IRIST')
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
