"""AIM-54C Phoenix, low-poly: the body is one 8-sided tube, in the R-60 builder's style.

Run headless:
    blender -b -P build_aim54c.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Sizes: 3.96 m, body 380 mm, span 0.92 m (NAVAIR); stations from the 45 deg rolled 6-side render.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 3.96            # overall (AIM-54C, NAVAIR)
R = 0.19            # corner radius = half the 380 mm body diameter (NAVAIR)
SIDES = 8           # corners every 45 deg, fins on four of them
T = 0.008           # fin thickness

# Read off the 45 deg rolled 6-side render (1265 px = 3.96 m; fin heights / 0.707 since the fins lie at 45 deg).
# (s, edge radius): tangent ogive radome to 0.89 m, white body, two yellow bands, brown bands
# under the wings, thin black joint lines, dark nozzle.
LN = 0.89
RHO = (R * R + LN * LN) / (2 * R)
BODY = [(LN * i / 8, math.sqrt(RHO ** 2 - (LN - LN * i / 8) ** 2) + R - RHO) for i in range(9)]
BODY[0] = (0.0, 0.0)
LINES = [0.92, 1.43, 1.50, 2.25, 2.29, 3.29, 3.33, 3.71, 3.76]
BANDS = [(1.54, 1.67, 4), (1.97, 2.08, 4), (2.33, 2.41, 5), (3.05, 3.13, 5)]
EDGES = [(s, 3) for s in LINES] + [(s + 0.008, 0) for s in LINES] +         [(a, z) for a, b, z in BANDS] + [(b, 0) for a, b, z in BANDS]
BODY += [(s, R) for s, z in EDGES] + [(3.94, R), (3.96, 0.175)]
BODY.sort()
ZONES = sorted([(0.0, 1), (LN, 0), (3.94, 2)] + EDGES)
# 0 white, 1 off-white radome, 2 dark nozzle, 3 black lines, 4 yellow, 5 brown
COLOURS = ['#ebe9e4', '#e0ddd6', '#4a2a1c', '#222222', '#f2c81e', '#6a3e24']

# fin planforms as (s, h) where h = height above the body radius R (so a constant h is parallel to the axis, also over the nozzle taper)
WING = [(2.11, 0.0), (3.465, 0.0), (3.465, 0.265), (2.11, 0.096)]   # long-chord wing, front cut square to the axis, square tip
TAIL = [(3.61, 0.0), (3.96, 0.0), (3.96, 0.272), (3.61, 0.272)]   # rectangular control fins, top parallel to the axis
FINS = (WING, TAIL)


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
        pts = [Vector((X(s), 0, 0)) + n * (R + h) for s, h in plan]
        lay = bm.faces.layers.int.get('fin2s') or bm.faces.layers.int.new('fin2s')
        f = bm.faces.new([bm.verts.new(p) for p in pts])
        f[lay] = 1
        return (f,)
    sides = []
    for off in (-T / 2, T / 2):
        sides.append([bm.verts.new(Vector((X(s), 0, 0)) + n * (R - 0.002 + h) + t * off)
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
    old = bpy.data.collections.get('AIM54C')
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new('AIM54C')
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # closed body and panels only: it would flip a lone face
    for k in range(4):
        for plan in FINS:
            fin(bm, plan, math.pi / 4 + k * math.pi / 2, flat=True)
    me = bpy.data.meshes.new('AIM54C')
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
    ob = bpy.data.objects.new('AIM54C', me)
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
    obj = build()
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
