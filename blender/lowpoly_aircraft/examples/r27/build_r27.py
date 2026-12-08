"""R-27 (AA-10 Alamo) family, low-poly, in the R-73's style: the body is an 8-sided tube.

Run headless, one GLB (and preview PNG) per variant into OUT_DIR:
    blender -b -P build_r27.py -- OUT_DIR [R27R R27T R27ER R27ET R27EA]

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
The tube has 8 sides, a corner every 45 deg; the X fins are single flat faces on those edges
(a front and a back face on one plane, for viewers that cull back faces). Material names
are '#rrggbb' colours, as the game and the hangar colour materials by name.

Sizes: published lengths and diameters; stations and spans read off the 3-view of the
R-27ER (fins seen at 45 deg, so the drawing shows spans x 0.707):
  * radar seekers (R, ER, EA): tan ogive radome; IR seekers (T, ET): blunt gray dome,
    which makes the missile shorter by the radome's extra length;
  * butterfly canards (tips wider than the root), 0.97 m span, mid-forward;
  * rear wings: long root chord, short tip chord, 0.80 m span, ending ahead of a narrow black nozzle;
  * E versions: bigger motor, 0.26 m aft of the motor joint instead of 0.23 m.
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

# paint scheme (Alamo A-E profiles): white body and forward plates, black canards (white leading-edge strip)
# and wings,
# tan radome with a light gray band behind it, gray IR seeker dome (as on the R-73), brown nozzle cone
SIDES = 8           # the body tube's sides; corners every 45 deg, fins on four of them
WHITE, FIN, RADOME, BAND, SEEKER, NOZZLE = '#e6e6e3', '#1a1a1a', '#e0b878', '#d0d0d0', '#5a5c5e', '#6b4a2e'
PANEL = '#a5a5a5'   # gray panels painted on the body ahead of the canards
LINE = '#555555'    # thin rings where the E motor's cone widens
COLOURS = [WHITE, FIN, RADOME, BAND, SEEKER, NOZZLE, PANEL, LINE]

VARIANTS = {
    #        length  seeker  extended motor
    'R27R': (4.08, 'radar', False),
    'R27T': (3.795, 'ir', False),
    'R27ER': (4.775, 'radar', True),
    'R27ET': (4.50, 'ir', True),
    'R27EA': (4.775, 'active', True),
}
NAMES = {'R27R': 'R-27R', 'R27T': 'R-27T', 'R27ER': 'R-27ER', 'R27ET': 'R-27ET', 'R27EA': 'R-27EA'}

D_FWD, D_AFT = 0.23, 0.26
RADOME_EXTRA = 0.285          # R-27R minus R-27T: the radome is this much longer than the IR dome
CANARD_TIP_R = 0.485          # 0.97 m span
WING_TIP_R = 0.40             # 0.80 m span


def edge(d):
    """Corner radius of the tube for a body of diameter d (seen corner to corner from the side
    and from above, as the corners sit every 45 deg)."""
    return d / 2


def stations(L, seeker, extended):
    """Body rings (s, edge radius, material of the segment ending here) and the fin plans."""
    e0 = edge(D_FWD)
    # The seeker is the only part that differs at the front: behind it every variant has the
    # same front section (light gray band, plates, panels, canard bay), so the stations below
    # are measured from the seeker's end f0.
    if seeker == 'radar':      # tan ogive radome (Alamo A, C)
        nose = [(0.0, 0.0, None), (0.06, 0.032, RADOME), (0.18, 0.064, RADOME), (0.33, 0.092, RADOME),
                (0.47, 0.108, RADOME)]
    elif seeker == 'active':   # EA: a plain white cone, no ogive curve
        nose = [(0.0, 0.0, None), (0.47, 0.108, WHITE)]
    else:                      # IR: gray hemispherical dome, then a short white cone (Alamo B, D)
        nose = [(0.0, 0.0, None), (0.012, 0.045, SEEKER), (0.035, 0.070, SEEKER), (0.065, 0.080, SEEKER),
                (0.47 - RADOME_EXTRA, 0.108, WHITE)]
    f0 = nose[-1][0]
    nose += [(f0 + 0.10, e0, BAND)]
    canard_s = f0 + 1.15
    e1 = edge(D_AFT) if extended else e0
    joint = canard_s + 1.00                       # motor section starts behind the canard bay
    body = nose + [(joint, e0, WHITE)]
    # the motor joint: a thin dark ring; on the E motors the cone out to the wider body follows,
    # with a second ring at its end
    body += [(joint + 0.01, e0, LINE)]
    if extended:
        body += [(joint + 0.12, e1, WHITE), (joint + 0.13, e1, LINE)]
    # nozzle: a brown truncated cone, 0.10 m long, from the body down to 0.15 m (photo)
    body += [(L - 0.10, e1, WHITE), (L, edge(0.15), NOZZLE)]
    te = L - 0.10

    # Each canard is a white strip W wide along its leading edge (as in the profiles) and the
    # black rest, two faces on one plane. The rear wings are black all over.
    W = 0.05
    # butterfly canard: short root, long tip chord; the tip edge slants up towards the rear
    c0, c1, c2 = canard_s - 0.055, canard_s + 0.05, canard_s + 0.20
    hf, hr = CANARD_TIP_R - 0.065 - e0, CANARD_TIP_R - e0          # tip heights, front and rear
    cf = canard_s - 0.15
    hw = hf + (hr - hf) * W / (c2 - cf)                             # the tip edge at cf + W
    canard = [([(c0, 0.0), (c0 + W, 0.0), (cf + W, hw), (cf, hf)], WHITE),
              ([(c0 + W, 0.0), (c1, 0.0), (c2, hr), (cf + W, hw)], FIN)]
    # the leading edge is kinked: a short steep rise at the root, then a shallow sweep to the tip
    ht = WING_TIP_R - e1
    w0, wk, wt, hk = L - 1.17, L - 1.09, L - 0.30, 0.127
    wing = [([(w0, 0.0), (te, 0.0), (te, ht), (wt, ht), (wk, hk)], FIN)]   # all black
    # forward plates ahead of the canard bay (the hole-pierced fairings of the profiles):
    # long and low, the ends chamfered
    p0, p1, ph = canard_s - 0.97, canard_s - 0.57, 0.05
    plate = [(p0, 0.0), (p1, 0.0), (p1 - ph, ph), (p0 + ph, ph)]
    panel = (canard_s - 0.373, canard_s - 0.08)   # s range of the gray body panels
    return body, canard, wing, plate, panel


def ring(bm, x, r):
    if r == 0.0:
        return [bm.verts.new((x, 0.0, 0.0))]
    return [bm.verts.new((x, r * math.cos(math.pi / 4 + k * math.pi / 4),
                          r * math.sin(math.pi / 4 + k * math.pi / 4))) for k in range(SIDES)]


def build_body(bm, L, body, slot):
    rings = [ring(bm, L / 2 - s, r) for s, r, _ in body]
    for (_, _, mat), r0, r1 in zip(body[1:], rings, rings[1:]):
        for k in range(SIDES):
            if len(r0) == 1:
                f = bm.faces.new([r0[0], r1[k], r1[(k + 1) % SIDES]])
            else:
                f = bm.faces.new([r0[k], r1[k], r1[(k + 1) % SIDES], r0[(k + 1) % SIDES]])
            f.material_index = slot[mat]
    bm.faces.new(list(reversed(rings[-1]))).material_index = slot[NOZZLE]   # nozzle exit
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)


def radius_at(body, s):
    for (s0, r0, _), (s1, r1, _) in zip(body, body[1:]):
        if s0 <= s <= s1 and s1 > s0:
            return r0 + (r1 - r0) * (s - s0) / (s1 - s0)
    return body[-1][1]


def panels(bm, L, body, span, ang):
    """Gray panels on the two body faces beside the fin corner at ang: each covers the third of
    the face next to the corner, a hair outside the body (a decal)."""
    step = 2 * math.pi / SIDES                       # angle between corners
    for side in (-1, 1):
        mid = ang + side * step / 2                  # the face's outward direction
        out = Vector((0.0, math.cos(mid), math.sin(mid)))
        quad = []
        for s in span:
            r, x = radius_at(body, s), Vector((L / 2 - s, 0, 0))
            c = Vector((0.0, math.cos(ang), math.sin(ang))) * r                  # fin corner
            n = Vector((0.0, math.cos(ang + side * step), math.sin(ang + side * step))) * r
            quad.append((x + c + out * 0.002, x + c + (n - c) / 3 + out * 0.002))
        pts = [quad[0][0], quad[1][0], quad[1][1], quad[0][1]]
        nrm = (pts[1] - pts[0]).cross(pts[3] - pts[0])
        if nrm.dot(out) < 0:
            pts.reverse()
        bm.faces.new([bm.verts.new(p) for p in pts]).material_index = COLOURS.index(PANEL)


def flat_fin(bm, L, body, plan, ang, colour=FIN):
    n = Vector((0.0, math.cos(ang), math.sin(ang)))
    pts = [Vector((L / 2 - s, 0, 0)) + n * (radius_at(body, s) + h) for s, h in plan]
    lay = bm.faces.layers.int.get('fin2s') or bm.faces.layers.int.new('fin2s')
    f = bm.faces.new([bm.verts.new(p) for p in pts])   # a single face, double-sided via _two_sided
    f.material_index = COLOURS.index(colour)
    f[lay] = 1


def material(name):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    rgba = tuple(int(name[i:i + 2], 16) / 255 for i in (1, 3, 5)) + (1.0,)
    mat.diffuse_color = rgba
    bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
    if bsdf:
        bsdf.inputs['Base Color'].default_value = rgba
    return mat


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

def build(vid):
    L, seeker, extended = VARIANTS[vid]
    body, canard, wing, plate, panel = stations(L, seeker, extended)
    slot = {c: i for i, c in enumerate(COLOURS)}
    bm = bmesh.new()
    build_body(bm, L, body, slot)
    for k in range(4):
        ang = math.pi / 4 + k * math.pi / 2
        for plan, colour in canard + wing:
            flat_fin(bm, L, body, plan, ang, colour)
        flat_fin(bm, L, body, plate, ang, WHITE)
        panels(bm, L, body, panel, ang)
    me = bpy.data.meshes.new(vid)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = False
    for name in COLOURS:
        me.materials.append(material(name))
    _two_sided(me)
    ob = bpy.data.objects.new(vid, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def render(ob, png, L):
    sc = bpy.context.scene
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    cam.location = (L * 0.75, L * 1.45, L * 0.75)
    cam.rotation_euler = (-cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = 50
    sc.camera = cam
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.show_object_outline = True
    sc.display.shading.color_type = 'MATERIAL'
    sc.render.resolution_x, sc.render.resolution_y = 1400, 700
    sc.render.filepath = png
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = argv[0] if argv else '.'
    for vid in argv[1:] or list(VARIANTS):
        for o in list(bpy.context.scene.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        ob = build(vid)
        bpy.ops.object.select_all(action='DESELECT')
        ob.select_set(True)
        stem = vid.lower()
        bpy.ops.export_scene.gltf(filepath=f'{out}/{stem}.glb', use_selection=True)
        render(ob, f'{out}/{stem}_preview.png', VARIANTS[vid][0])
