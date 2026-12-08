"""R-60M (AA-8 Aphid), low-poly: the body is one 8-sided tube, in the R-73's style.

Run headless:
    blender -b -P build_r60.py -- [out.glb] [out.png]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Sizes: R-60 2.09 m + 42 mm = 2.132 m for the R-60M, body 120 mm (published); stations and fins from the R-60 (izdeliye 62) 3-view,
body, colours and fins from the 45 deg rolled side render. Flat X fins on the tube's corners. Writes the collection 'R60'.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

L = 2.09            # overall (R-60, published)
R = 0.060           # corner radius = half the 120 mm body diameter (published)
SIDES = 8           # corners every 45 deg, fins on four of them
T = 0.006           # fin thickness

# Everything below is read off one render, the R-60 seen from the side rolled 45 deg
# (908 px for the 2.09 m length; widths scaled so the body edge is R).
# (s, edge radius): silver seeker tip, red cone, white body, a green cable fairing panel on each side,
# thin dark joint lines, dark nozzle ring.
LINES = [1.14, 1.72, 1.755, 1.96]
BODY = [(0.000, 0.000), (0.003, 0.016), (0.010, 0.029),                       # silver seeker tip
        (0.020, 0.035), (0.030, 0.041), (0.040, 0.047), (0.055, 0.051),   # rounded red dome
        (0.066, R),                                                          # shoulder under the fins
        (0.65, R)]
BODY += [p for s in LINES for p in ((s, R), (s + 0.005, R))]
BODY += [(2.081, R), (2.09, 0.050)]
BODY.sort()
# slot by the start of each segment: (from s, slot); the last match wins
ZONES = [(0.0, 1), (0.010, 4), (0.066, 0)] +         [z for s in LINES for z in ((s, 3), (s + 0.005, 0))] + [(2.081, 2)]
# material slots: 0 white, 1 silver tip, 2 dark nozzle, 3 joint lines, 4 red cone, 5 green side panels.
# The game and the hangar colour a material by its name, so each is named by its '#rrggbb' colour.
COLOURS = ['#e8e8e6', '#b9bec4', '#3a2a22', '#555555', '#9a3a26', '#4f7a5a']

# green cable fairing panels, one on each side (+Y and -Y): from s, to s, half height, outer radius
PANEL = (0.66, 0.86, 0.022, 0.068)

# fin planforms as (s, h) where h = height above the tube edge (0 = root), all from the render
DESTAB = [(0.054, 0.0), (0.210, 0.0), (0.210, 0.042), (0.073, 0.042)]   # rectangular destabilizer plates
CANARD = [(0.345, 0.0), (0.477, 0.0), (0.477, 0.084), (0.456, 0.084)]   # swept leading edge, square tip
WING = [(1.25, 0.0), (2.09, 0.0), (2.09, 0.150), (1.80, 0.150)]         # delta, near full span 1.80 m to the tail


# R-60M: 42 mm longer than the R-60 (2.132 m), the extra length in the forward body behind the canards;
# everything aft of EXT_AT moves back by EXT.
EXT, EXT_AT = 0.042, 0.60
L = 2.09 + EXT


def _aft(s):
    return s + EXT if s > EXT_AT else s


BODY = [(_aft(s), a) for s, a in BODY]
ZONES = [(_aft(s), z) for s, z in ZONES]
LINES = [_aft(s) for s in LINES]
PANEL = (_aft(PANEL[0]), _aft(PANEL[1])) + PANEL[2:]
WING = [(_aft(s), h) for s, h in WING]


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


def panels(bm):
    """A closed green box on each side of the tube (at +Y and -Y), standing off the corner."""
    s0, s1, hz, r1 = PANEL
    for side in (1, -1):
        for v in bmesh.ops.create_cube(bm, size=1.0)['verts']:
            v.co = Vector((X(s0) if v.co.x > 0 else X(s1),
                           side * (R * 0.85 if v.co.y * side < 0 else r1),
                           hz if v.co.z > 0 else -hz))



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
    old = bpy.data.collections.get('R60')
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new('R60')
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    n0 = len(bm.faces)
    panels(bm)
    bm.faces.ensure_lookup_table()
    for f in bm.faces[n0:]:
        f.material_index = 5
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # closed body and panels only: it would flip a lone face
    for k in range(4):
        for plan in (DESTAB, CANARD, WING):
            fin(bm, plan, math.pi / 4 + k * math.pi / 2, flat=True)
    me = bpy.data.meshes.new('R60')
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
    ob = bpy.data.objects.new('R60', me)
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
