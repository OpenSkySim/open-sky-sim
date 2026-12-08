"""AIM-120C AMRAAM, low-poly: the body is one 8-sided tube, in the R-60 builder's style.

Run headless:
    blender -b -P build_aim120c.py -- [AIM120C|AIM120A] [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Sizes: 3.66 m, body 178 mm, wing span 0.447 m, fin span 0.627 m (published AIM-120C figures); stations from an AIM-120C-7 four-view render.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 3.66            # overall (AIM-120C)
R = 0.089           # corner radius = half the 178 mm body diameter
SIDES = 8           # corners every 45 deg, fins on four of them
T = 0.006           # fin thickness

# Stations from the user's AIM-120C-7 four-view render (second view, 1247 px = 3.66 m);
# fin heights measured on it at 45 deg (span about 0.46 m).
# (s, edge radius): ogive radome to 0.47 m, light grey body, yellow (warhead) and brown (motor) bands,
# thin dark joint lines, dark nozzle.
LN = 0.49
RHO = (R * R + LN * LN) / (2 * R)
BODY = [(LN * i / 8, math.sqrt(RHO ** 2 - (LN - LN * i / 8) ** 2) + R - RHO) for i in range(9)]
BODY[0] = (0.0, 0.0)
LINES = [0.91, 1.50, 3.34]
BANDS = [(1.632, 1.682, 4), (2.191, 2.240, 5), (2.975, 3.028, 5)]   # from the user's side photo (518 px = 3.66 m)
EDGES = [(s, 3) for s in LINES] + [(s + 0.006, 0) for s in LINES] +         [(a, z) for a, b, z in BANDS] + [(b, 0) for a, b, z in BANDS]
BODY += [(s, R) for s, z in EDGES] + [(3.64, R), (3.66, 0.075)]
BODY.sort()
ZONES = sorted([(0.0, 1), (LN, 0), (3.64, 2)] + EDGES)
# 0 light grey, 1 radome, 2 dark nozzle, 3 joint lines, 4 yellow, 5 red-brown, 6 dark grey fins, 7 brown-orange nozzle inside
COLOURS = ['#b9c0ca', '#eceef0', '#3a3a3c', '#6e747c', '#f2c21c', '#8c3f38', '#2f3033', '#7a3f2a']

# fin planforms as (s, h) where h = height above the body radius R
WING = [(1.72, 0.0), (2.016, 0.0), (2.016, 0.125), (1.93, 0.125)]   # clipped C-model mid wing, swept LE, square TE
TAIL = [(3.34, 0.0), (3.645, 0.0), (3.645, 0.139), (3.485, 0.139)]   # control fins, swept LE, clipped tip, square TE
# AIM-120A: same fuselage, full (unclipped) fins, from a side view of the A model (844 px = 3.66 m)
WING_A = [(1.72, 0.0), (2.016, 0.0), (2.016, 0.17)]                    # pointed delta wing
TAIL_A = [(3.322, 0.0), (3.64, 0.0), (3.64, 0.21), (3.565, 0.21), (3.322, 0.065)]   # upright front edge at the root, then swept LE to a short square tip
VARIANTS = {'AIM120C': (WING, TAIL), 'AIM120A': (WING_A, TAIL_A)}
FINS = (WING, TAIL)
# nozzle inside, from the end rim inwards: (s, radius, colour slot)
NOZZLE = [(3.66, 0.066, 2), (3.53, 0.032, 7)]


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

def build(v='AIM120C'):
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
    obj = build(argv.pop(0) if argv and argv[0] in VARIANTS else 'AIM120C')
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
