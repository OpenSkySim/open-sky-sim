"""R-77M (izdeliye 180), low-poly: the body is one 8-sided tube.

Run headless:
    blender -b -P build_r77m.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
The R-77 fuselage unchanged, with shorter strakes and conventional cropped tail fins in place of
the grid fins (TWZ, 2025-07-25, photos). No drawing is published, so the strake and fin sizes
are estimates. Writes the collection 'R77M'.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 3.60            # the R-77 fuselage, identical
R = 0.100           # corner radius = half the 200 mm body diameter
SIDES = 8           # corners every 45 deg, strakes and tail fins on four of them
T = 0.008

# (s, edge radius): the R-77's white ogive radome, body, short dark nozzle and joint lines
LINES = [0.47, 0.89, 1.43, 1.70, 3.12]
BODY = [(0.00, 0.000), (0.08, 0.040), (0.20, 0.070), (0.33, 0.090)]
BODY += [p for s in LINES for p in ((s, R), (s + 0.005, R))]
BODY += [(3.56, R), (3.60, 0.075)]
SEEKER = 0          # the radome is body white
BROWN = None
# material slots: 0 white body, 4 black tail fins (strakes white), 1 unused, 2 dark nozzle, 3 joint lines. The game and
# the hangar colour a material by its name, so each is named by its '#rrggbb' colour.
COLOURS = ['#dadbd6', '#5a5c5e', '#2a2a2a', '#555555', '#1a1a1a']

# planforms as (s, h) where h = height above the tube edge (0 = root)
STRAKE = [(2.12, 0.0), (2.57, 0.0), (2.55, 0.12), (2.14, 0.12)]   # shorter than the R-77's, same centre (TWZ)
TAIL = [(3.30, 0.0), (3.56, 0.0), (3.56, 0.18), (3.46, 0.18)]     # conventional cropped fins, swept leading edge (photos)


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
        slot = 1 if i < SEEKER else 2 if i == last else 3 if BODY[i][0] in LINES else 4 if BODY[i][0] == BROWN else 0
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


def fin(bm, plan, ang, flat=False):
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
    for off in (-T / 2, T / 2):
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
    old = bpy.data.collections.get('R77M')
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new('R77M')
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # the closed body only: it would flip a lone face
    for k in range(4):
        fin(bm, STRAKE, math.pi / 4 + k * math.pi / 2, flat=True)
        for f in fin(bm, TAIL, math.pi / 4 + k * math.pi / 2, flat=True):
            f.material_index = 4
    me = bpy.data.meshes.new('R77M')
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
    ob = bpy.data.objects.new('R77M', me)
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
