"""AIM-9 Sidewinder P / M / X, low-poly: one 8-sided tube, in the AIM-54C builder's style.

Run headless:
    blender -b -P build_aim9.py -- VARIANT [out.glb] [out.png]   (AIM9P, AIM9M, AIM9X)

Frame: X forward, Y left, Z up. s = metres aft of the nose tip.
Sizes: 127 mm body; lengths 3.05 / 2.87 / 3.02 m and spans from published figures; fin shapes
estimated, not yet fitted to a side view.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

R = 0.0635          # corner radius = half the 127 mm body diameter (all variants, published)
SIDES = 8
T = 0.004

# variant: (length, seeker dome length, canards, wings, bands [(from s, to s, slot)], body slot)
# fin planforms as (s, h), h = height above the body radius R; spans from published figures.
VARIANTS = {
    'AIM9P': (3.05, 0.07,
              [(0.22, 0.0), (0.58, 0.0), (0.58, 0.13), (0.52, 0.13)],                       # delta canards
              [(2.388, 0.0), (3.02, 0.0), (3.02, 0.237), (2.624, 0.237)],                    # same planform as the 9M (LM_WING), moved aft
              [(0.62, 0.70, 4), (1.10, 1.14, 5)], 0),
    'AIM9M': (2.87, 0.06,
              [(0.20, 0.0), (0.54, 0.0), (0.54, 0.16), (0.49, 0.16), (0.38, 0.06)],
              [(2.42, 0.0), (2.84, 0.0), (2.84, 0.25), (2.72, 0.25)],
              [(0.64, 0.70, 4), (0.98, 1.02, 5)], 0),
    'AIM9X': (3.02, 0.08,
              [(0.40, 0.0), (0.62, 0.0), (0.62, 0.07), (0.52, 0.07)],                        # small fixed forward fins
              [(2.72, 0.0), (3.00, 0.0), (3.00, 0.16), (2.90, 0.16)],                        # clipped tail controls, 0.45 m span
              [(0.70, 0.75, 4), (1.10, 1.14, 5)], 0),
}
# 0 grey body, 1 dark seeker dome, 2 dark nozzle, 3 lines, 4 yellow (warhead), 5 brown (motor)
COLOURS = ['#c9ccd0', '#3c4148', '#3a3a3a', '#555555', '#d8b23a', '#7a5a3a', '#b8913a', '#2b2c2e', '#b4b8bc', '#8e9092', '#e4e2d6', '#a8743c', '#7c7d81', '#a8aeb6',
           '#b39b62', '#2e2e32', '#a3a7ad', '#4e4e56', '#c8cacc',
           '#5e3b3c', '#3a3436', '#6f6b6d', '#a83a32', '#8fb6dc', '#8a4a28']
# 6 gold (seeker dome, joint rings), 7 dark guidance section, 8 silver ring, 9 grey rolleron housing,
# 10 cream, 11 orange-brown thin bands, 12 darker grey AIM-9M front section and fins, 13 AIM-9M light body,
# 14 AIM-9X brass ring, 15 AIM-9X black (super iron) nose and fins, 16 AIM-9X gray body, 17 AIM-9X dark fuze section, 18 AIM-9X light grey tail section,
# 19 AIM-9P seeker glass, 20 AIM-9P dark seeker cone, 21 AIM-9P grey seeker ring, 22 AIM-9X red stripe, 23 AIM-9X clear blue seeker dome and fuze windows, 24 AIM-9X brown-orange motor inside

# AIM-9M, read off the 45 deg rolled render of the AIM-9M (1312 px = 2.87 m; fin heights / 0.707).
# parabolic nose, r = R * sqrt(s / LN), reaching the body at LN
LN = 0.14
LM_NOSE = [(LN * f, R * math.sqrt(f)) for f in (0.0, 0.02, 0.06, 0.13, 0.22, 0.34, 0.5, 0.72, 1.0)]
LM_CANARD = [(0.27, 0.0), (0.48, 0.0), (0.48, 0.218), (0.473, 0.218), (0.455, 0.200), (0.438, 0.175),
             (0.42, 0.147), (0.385, 0.113), (0.35, 0.082), (0.315, 0.048)]   # concave double delta
LM_WING = [(2.204, 0.0), (2.836, 0.0), (2.836, 0.237), (2.44, 0.237)]
# (from s, slot): gold dome, silver ring, dark guidance + control section with gold rings,
# light body, yellow warhead band, gold ring, brown motor band, dark nozzle
# AIM-9M colours from the AIM-9L/M colour drawing (506 px = 2.87 m): dark seeker tip, darker grey front
# section to 0.61 m, a cream section with thin orange-brown rings at both ends, light grey body, yellow
# warhead band with an orange-brown ring, brown motor band, two thin joint lines by the hanger
M_ZONES = [(0.0, 1), (0.03, 12), (0.614, 11), (0.63, 10), (0.756, 11), (0.773, 13),
           (0.98, 4), (1.045, 11), (1.08, 13), (1.375, 5), (1.42, 13),
           (1.85, 3), (1.856, 13), (1.92, 3), (1.926, 13), (2.85, 2)]
# rolleron housing in each rear wing's tip trailing corner, read off the render: (s back from the trailing
# edge, h down from the tip). Straight inner edge, pointed front, square to the tip.
ROLLERON = [(0.0, 0.0), (0.109, 0.0), (0.146, 0.075), (0.136, 0.093), (0.0, 0.093)]
HAS_ROLLERONS = ('AIM9P', 'AIM9M')
# round fuze windows in the cream section behind the front fins: two along the axis (s from the drawing),
# on four of the tube's faces between the fins; radius, standing 1 mm proud of the face
FUZE = {'AIM9M': ([0.66, 0.733], 0.0125, 7),
        'AIM9X': ([0.615, 0.655], 0.0125, 23, 4, 45)}   # 9X: clear blue, two in a row in line behind each front fin
# AIM-9X measured on the Reskit RS48-0239 decal instruction scan (super-hobby.com, 1150 px = 3.02 m; widths
# scaled so the body half width is R, fin heights / 0.707 for the 45 deg fins): clear blue seeker dome,
# black nose, front fins and fuze section with blue windows, brass rings, gray body with two red stripes and
# joint lines, black rear fins
XD = 0.033   # seeker dome radius
X_NOSE = [(XD * (1 - math.cos(t)), XD * math.sin(t)) for t in (0.0, 0.5, 1.0, math.pi / 2)] +          [(XD + (0.30 - XD) * u, R - (R - XD) * (1 - u) ** 2) for u in (0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 1.0)]   # convex ogive into the body
X_CANARD = [(0.26, 0.0), (0.545, 0.0), (0.545, 0.10)]                       # delta, square trailing edge
X_WING = [(2.74, 0.0), (2.987, 0.0), (2.987, 0.161), (2.904, 0.161), (2.84, 0.084)]   # from the ARMS tail render: kinked LE, flat tip
# the body keeps its diameter to the end; each rear fin sits on a low light grey wedge on the tube corner,
# pointed in plan view and flush with the body at its front (ARMS Rendered AIM-9X tail top view, 360 px = 127 mm)
X_KEIL = [(2.62, 0.0, 0.0), (2.763, 0.045, 0.011), (3.02, 0.045, 0.011)]   # (s, width, height): starts flush with the body, full size where the fin root starts
X_ZONES = [(0.0, 23), (XD, 15), (0.545, 14), (0.555, 15), (0.735, 14), (0.76, 16), (0.77, 3), (0.775, 16),
           (0.80, 22), (0.82, 16), (1.20, 3), (1.205, 16), (1.42, 3), (1.425, 16), (1.675, 3), (1.68, 16),
           (2.115, 22), (2.14, 16), (2.15, 3), (2.155, 16), (2.50, 3), (2.505, 16)]
# AIM-9P seeker and front fins from a side drawing with the fins in its plane (117 px = 127 mm, true heights):
# small glass dome, a dark slightly convex cone reaching the body at 0.16 m, a grey ring to 0.186 m;
# double delta canards whose trailing edge sweeps back to the tip
P_NOSE = [(0.0, 0.0), (0.008, 0.022), (0.017, 0.030), (0.025, 0.034), (0.06, 0.045), (0.10, 0.055),
          (0.14, 0.061), (0.16, R)]
P_CANARD = [(0.356, 0.0), (0.638, 0.0), (0.68, 0.163), (0.575, 0.163), (0.543, 0.076)]
P_ZONES = [(0.0, 19), (0.025, 20), (0.16, 21), (0.186, 0), (0.70, 4), (0.78, 0), (1.10, 5), (1.14, 0), (3.03, 2)]
# fin_slot: (front fins, rear fins)
OVERRIDES = {'AIM9M': dict(nose=LM_NOSE, canard=LM_CANARD, wing=LM_WING, zones=M_ZONES, fin_slot=(12, 12)),
             'AIM9X': dict(nose=X_NOSE, canard=X_CANARD, wing=X_WING, zones=X_ZONES, keil=X_KEIL, tail=[(2.99, R)], open=(0.85, 0.15, 16, 24, 24), fin_slot=(15, 15)),
             'AIM9P': dict(nose=P_NOSE, canard=P_CANARD, zones=P_ZONES)}
L = 3.05
BODY, ZONES, FINS = [], [], ()
CAP = 2   # material slot of the end face
OPEN = None   # (inner radius / R, depth, rim, wall, bottom slots) for an open end


def setup(v):
    global L, BODY, ZONES, FINS, CAP, OPEN
    CAP = OVERRIDES.get(v, {}).get('cap', 2)
    OPEN = OVERRIDES.get(v, {}).get('open')
    L, dome, canard, wing, bands, _ = VARIANTS[v]
    BODY = [(dome * (1 - math.cos(math.pi / 2 * i / 4)), R * math.sin(math.pi / 2 * i / 4)) for i in range(5)]
    BODY[0] = (0.0, 0.0)
    BODY += [(a, R) for a, b, z in bands] + [(b, R) for a, b, z in bands] + [(L - 0.02, R), (L, 0.055)]
    BODY.sort()
    ZONES = sorted([(0.0, 1), (dome, 0), (L - 0.02, 2)] + [(a, z) for a, b, z in bands] + [(b, 0) for a, b, z in bands])
    FINS = (canard, wing)
    o = OVERRIDES.get(v)
    if o:
        nose = o.get('nose', BODY[:5])
        tail = o.get('tail', [(L, 0.055)])
        BODY = sorted(set(nose + [(z, R) for z, _ in o['zones'] if nose[-1][0] < z < tail[0][0]] + tail))
        ZONES = o['zones']
        FINS = (o.get('canard', canard), o.get('wing', wing))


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
    if OPEN:   # open motor end: a rim, an inner wall going into the body and a dark bottom
        k_in, depth, rim, wall, bottom = OPEN
        s_end, a_end = BODY[-1]
        inner = [bm.verts.new(v.co * Vector((1, k_in, k_in))) for v in rings[-1]]
        deep = [bm.verts.new(Vector((X(s_end - depth), v.co.y, v.co.z))) for v in inner]
        for k in range(SIDES):
            j = (k + 1) % SIDES
            bm.faces.new([rings[-1][k], rings[-1][j], inner[j], inner[k]]).material_index = rim
            bm.faces.new([inner[k], inner[j], deep[j], deep[k]]).material_index = wall
        bm.faces.new(deep).material_index = bottom
    else:
        bm.faces.new(list(reversed(rings[-1]))).material_index = CAP   # nozzle exit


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


def rolleron(bm, ang, wing):
    """The rolleron housing: a grey plate over the wing's tip trailing corner, a little thicker than the
    wing so it shows on both sides."""
    s1 = wing[1][0]
    tip = max(h for _, h in wing)
    n0 = len(bm.faces)
    fin(bm, [(s1 - ds, tip - dh) for ds, dh in ROLLERON], ang)
    bm.faces.ensure_lookup_table()
    for f in bm.faces[n0:]:
        f.material_index = 9


def windows(bm, stations, rr, slot, faces=4, off=22.5):
    """Dark round (8-sided) windows lying on the tube faces centred at 22.5 + k * 90 deg."""
    for k in range(faces):
        a = math.radians(off + 360 / faces * k)
        n = Vector((0.0, math.cos(a), math.sin(a)))
        t = Vector((0.0, -math.sin(a), math.cos(a)))
        for s0 in stations:
            c = Vector((X(s0), 0, 0)) + n * ((R * math.cos(math.pi / 8) if off % 45 else R) + 0.001)
            f = bm.faces.new([bm.verts.new(c + Vector((rr * math.cos(j * math.pi / 4), 0, 0)) + t * rr * math.sin(j * math.pi / 4))
                              for j in range(8)])
            f.normal_update()   # a new face has no normal yet
            if f.normal.dot(n) < 0:
                f.normal_flip()
            f.material_index = slot


def keil(bm, ang, plan):
    """Closed low wedge on the tube corner at angle ang: pointed at the front in plan view, widening along
    plan (s, width across the fin plane, height above R), reaching into the tube so it has no gap."""
    n = Vector((0.0, math.cos(ang), math.sin(ang)))
    t = Vector((0.0, -math.sin(ang), math.cos(ang)))
    base = R * math.cos(math.pi / 8) - 0.005
    rings = [[bm.verts.new(Vector((X(s0), 0, 0)) + n * r + t * side * max(w, 0.002) / 2)
              for side, r in ((-1, base), (-1, R + hb), (1, R + hb), (1, base))] for s0, w, hb in plan]
    faces = [bm.faces.new(list(reversed(rings[0]))), bm.faces.new(rings[-1])]
    for r0, r1 in zip(rings, rings[1:]):
        faces += [bm.faces.new([r0[k], r0[(k + 1) % 4], r1[(k + 1) % 4], r1[k]]) for k in range(4)]
    for f in faces:
        f.material_index = 18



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

def build(v='AIM9M'):
    setup(v)
    old = bpy.data.collections.get(v)
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(old)
    col = bpy.data.collections.new(v)
    bpy.context.scene.collection.children.link(col)

    bm = bmesh.new()
    body(bm)
    if 'keil' in OVERRIDES.get(v, {}):
        for k in range(4):
            keil(bm, math.pi / 4 + k * math.pi / 2, OVERRIDES[v]['keil'])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)   # closed body and blocks only: it would flip a lone face
    if v in HAS_ROLLERONS:
        for k in range(4):
            rolleron(bm, math.pi / 4 + k * math.pi / 2, FINS[1])
    if v in FUZE:
        windows(bm, *FUZE[v])
    slots = OVERRIDES.get(v, {}).get('fin_slot', (0, 0))   # fin colours where the variant says so
    for k in range(4):
        for plan, slot in zip(FINS, slots):
            for f in fin(bm, plan, math.pi / 4 + k * math.pi / 2, flat=True):
                f.material_index = slot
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
        cam.location = (2.8, 5.4, 2.8)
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
    obj = build(argv.pop(0) if argv else 'AIM9M')
    if bpy.app.background and argv:
        _headless(obj, argv[0] if argv[0] != '-' else None, argv[1] if len(argv) > 1 else None)
