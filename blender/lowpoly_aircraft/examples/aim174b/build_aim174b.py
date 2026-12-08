"""AIM-174B Gunslinger (air-launched SM-6), low-poly: an 8-sided tube, in the R-60 builder's style.

Run headless:
    blender -b -P build_aim174b.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Sizes: 5.03 m, body 343 mm (Navy fact file); stations, fins and colours from a four-view render.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 5.03            # overall (Navy fact file: 16.5 ft)
R = 0.1715          # corner radius = half the 13.5 in (343 mm) body diameter (published)
SIDES = 8           # corners every 45 deg, fins on four of them
T = 0.008           # fin thickness

# Stations, colours and fins from the user's AIM-174B four-view render (top view, 1537 px = 5.03 m) and
# the Slowworks decal sheet. Both show the fins rolled 45 deg, so heights are the drawn height / 0.707.
# (s, edge radius): white ogive radome, blue-grey body, yellow and brown bands, a dark panel ring ahead
# of the strakes, open nozzle at the end.
LN = 0.668
RHO = (R * R + LN * LN) / (2 * R)
NS = 4             # nose segments (low poly)
BODY = [(LN * i / NS, math.sqrt(RHO ** 2 - (LN - LN * i / NS) ** 2) + R - RHO) for i in range(NS + 1)]   # tangent ogive
BODY[0] = (0.0, 0.0)
BODY += [(5.03, R)]
LINES = [1.217, 4.50]
BANDS = [(1.50, 1.56, 4), (1.82, 2.17, 5), (4.03, 4.09, 6)]
EDGES = [(s, 3) for s in LINES] + [(s + 0.008, 0) for s in LINES] + [(a, z) for a, b, z in BANDS] + [(b, 0) for a, b, z in BANDS]
BODY += [(s, R) for s, z in EDGES]
BODY.sort(key=lambda p: p[0])
ZONES = sorted([(0.0, 1), (LN, 0)] + EDGES)
# 0 blue-grey body, 1 white radome, 2 nozzle rim, 3 joint lines, 4 yellow, 5 dark panel, 6 brown, 7 nozzle inside, 8 fins
COLOURS = ['#b6c1ce', '#f4f4f2', '#9aa4b0', '#6d7580', '#f0e61c', '#4a4440', '#8a4630', '#4a3a30', '#a9b4c1']

# fin planforms as (s, h), h = height above R
STRAKE = [(1.694, 0.0), (1.995, 0.212), (3.207, 0.212), (3.464, 0.0)]     # long low strakes, sloped ends
TAIL = [(4.57, 0.0), (4.742, 0.383), (4.878, 0.296), (4.938, 0.0)]       # control fins: swept LE, slanted tip, raked TE
PANE = [(3.414, 0.0), (4.62, 0.0), (4.62, 0.03), (3.414, 0.03)]       # flat 3 cm plate joining each strake to its tail fin
VARIANTS = {'AIM174B': (STRAKE, TAIL, PANE)}
FINS = (STRAKE, TAIL, PANE)
# nozzle inside, from the end rim inwards: (s, radius, colour slot)
NOZZLE = [(5.03, 0.14, 2), (4.90, 0.07, 7)]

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

def build(v='AIM174B'):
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
                f.material_index = 8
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
    obj = build(argv.pop(0) if argv and argv[0] in VARIANTS else 'AIM174B')
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
