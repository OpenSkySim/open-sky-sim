"""KS-172 (AAM-L), low-poly: an 8-sided tube with its tandem booster, in the R-60 builder's style.

Run headless:
    blender -b -P build_ks172.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Sizes: 6.01 m + 1.4 m booster, body 400 mm, booster 510 mm, fin span 0.75 m (published); stations from the 1993 sketch.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 7.41            # overall with booster: 6.01 m missile + 1.4 m booster (published)
R = 0.227           # fin root radius = body radius, from the sketch at its own length scale (published body: 400 mm)
SIDES = 8           # corners every 45 deg, fins on four of them
T = 0.008           # fin thickness

# Stations from the Wikimedia Commons sketch File:Sketch-of-KS-172-missile_1993.svg (Allocer, CC BY-SA 3.0),
# lengths scaled to 7.41 m and radii read at the same scale, so the proportions are the sketch's
# (body about 450 mm, booster about 630 mm; published 400 / 510 mm).
# (s, edge radius): orange radome, slim seeker section, cone up to the main body (same diameter at the fins),
# cone up to the booster, then the narrower booster nozzle at the end.
LN = 0.785
RN = 0.171
RHO = (RN * RN + LN * LN) / (2 * RN)
BODY = [(LN * i / 8, math.sqrt(RHO ** 2 - (LN - LN * i / 8) ** 2) + RN - RHO) for i in range(9)]   # pointed tangent-ogive radome
BODY[0] = (0.0, 0.0)
BODY += [(1.64, RN), (2.575, R), (5.61, R),
         (5.82, 0.317), (7.015, 0.317), (7.015, 0.240), (7.41, 0.240)]
LINES = [2.60, 4.87, 5.91, 5.97, 6.80, 6.88]
_base = list(BODY)
for s in LINES:   # thin dark rings, on the radius the body has there
    r = [a for s0, a in _base if s0 <= s][-1]
    BODY += [(s, r), (s + 0.012, r)]
BODY.sort(key=lambda p: p[0])   # stable: keeps the step at 7.015 in order
ZONES = sorted([(0.0, 1), (LN, 0)] + [(s, 3) for s in LINES] + [(s + 0.012, 0) for s in LINES])
# 0 grey body, 1 orange radome, 2 dark nozzle, 3 dark rings, 4/5 unused, 6 fins (body grey; the dark fin in the sketch is only the shaded far side), 7 nozzle inside
COLOURS = ['#bdb6b6', '#e0985a', '#3a3a3c', '#3c3838', '#bdb6b6', '#bdb6b6', '#cfc7c9', '#7a3f2a']

# fin planform as (s, h), h = height above R: the four control fins at the tail of the missile stage,
# the sketch shows the fins rolled 45 deg (root at R * 0.707 from the axis), so the true height is
# the drawn height / 0.707: about 1.25 m span (published 0.75 m); shape from the sketch: swept LE, square tip and TE.
WING = [(4.98, 0.0), (5.33, 0.0), (5.33, 0.40), (5.16, 0.40)]
VARIANTS = {'KS172': (WING,)}
FINS = (WING,)
# booster nozzle inside, from the end rim inwards: (s, radius, colour slot)
NOZZLE = [(7.41, 0.212, 0), (7.25, 0.10, 7)]   # grey rim like the body, brown inside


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

def build(v='KS172'):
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
    obj = build(argv.pop(0) if argv and argv[0] in VARIANTS else 'KS172')
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
