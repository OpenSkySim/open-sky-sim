"""Su-25UTG, low-poly, built from the Su-25UB blueprint (data/su25utg_refs).

Run inside Blender (Text Editor, or via the Blender MCP connector):
    exec(open(r'<repo>/blender/lowpoly_aircraft/examples/su25utg/build_su25utg.py').read())

Frame: X forward (nose tip at X = L/2), Y left, Z up. s = metres aft of the nose tip.
Z = 0 is the blueprint's zero line: the side view's dashed axis (levelled, 5.71 deg) and the
dashed datum of every section. The model is fitted to the red outline curves in the
collection Su25UTG_outlines (traced from the drawings), read at build time:
  * fuselage: Side_Fuselage top/bottom, Top_Fuselage width, Sec_B..Sec_L shapes between;
  * canopy, fin, tailplane height, probe, wheels: Side_* curves;
  * wing, tip pods, tailplane planform: Top_* curves;
  * intake and nozzle: sizes measured off Top_Fuselage / Side_Intake_L / Side_Fuselage.
Writes the collection 'Su25UTG' (replaced on every run). Export with export_pack/glTF.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

L = 14.36          # nose tip to tail cone
K = 0.01351        # blueprint m/px
NH = 11            # points per half section (top centre -> bottom centre)


def X(s):
    return L / 2 - s


# Side-view parts measured on the un-levelled drawing are moved onto the levelled axis with this.
def _level_matrix():
    a, pz = math.atan(0.0999), 0.623
    piv = Vector((X(0), 0, pz))
    return (Matrix.Translation((0, 0, -pz)) @ Matrix.Translation(piv)
            @ Matrix.Rotation(a, 4, 'Y') @ Matrix.Translation(-piv))


LEVEL = _level_matrix()

# ---------------------------------------------------------------- section outlines (px)
SECTIONS = {
    'B': [(18, 16), (33, 16), (45, 33), (53, 47), (54, 80), (53, 110), (48, 118), (18, 119)],
    'E': [(22, 10), (35, 14), (47, 28), (54, 45), (56, 62), (58, 70), (58, 120), (58, 170), (54, 178), (22, 178)],
    'F': [(10, 10), (25, 13), (35, 20), (43, 40), (47, 63), (48, 100), (48, 170), (45, 183), (10, 184)],
    'G': [(2, 18), (25, 20), (38, 37), (43, 60), (45, 77), (72, 77), (88, 83), (97, 97), (100, 120),
          (100, 150), (95, 173), (82, 182), (2, 182)],
    'J': [(21, 17), (37, 23), (48, 37), (50, 63), (70, 65), (83, 62), (100, 67), (110, 80), (113, 100),
          (112, 120), (103, 137), (90, 143), (56, 138), (21, 135)],
    'K': [(16, 33), (30, 38), (40, 53), (43, 82), (67, 85), (87, 85), (98, 97), (105, 117), (103, 133),
          (93, 147), (80, 152), (50, 150), (16, 147)],
    'L': [(18, 20), (32, 30), (42, 47), (47, 83), (72, 87), (92, 88), (103, 100), (108, 120), (105, 137),
          (95, 147), (72, 148), (18, 147)],
}
CENTRELINE = {'B': 18, 'E': 22, 'F': 10, 'G': 2, 'J': 20, 'K': 16, 'L': 18}
# station s, side-view top z, side-view bottom z (None: natural size, top on the side view)
FIT = {'B': (2.3, 0.27, -1.19), 'E': (4.35, 1.10, -1.08), 'F': (5.0, 1.18, -1.07),
       'G': (6.08, 1.10, -1.07), 'J': (9.66, 0.77, None), 'K': (10.13, 0.72, -0.80),
       'L': (10.8, 0.76, -0.65)}
# canopy on the levelled side view: s, glass top, sill
CANOPY = [(2.2, 0.21, 0.02), (2.6, 0.48, 0.03), (3.0, 0.66, 0.12), (3.4, 0.82, 0.20), (3.8, 0.96, 0.29),
          (4.2, 1.07, 0.36), (4.6, 1.15, 0.46), (5.0, 1.19, 0.54), (5.35, 1.17, 0.65)]
CANOPY_W = {2.2: 0.30, 2.6: 0.38, 3.0: 0.43, 3.4: 0.45, 3.8: 0.46, 4.2: 0.47, 4.6: 0.47, 5.0: 0.47, 5.35: 0.45}
CANOPY_FRAMES = (2.75, 4.1, 5.28)

COLOURS = {
    'body': ((0.45, 0.63, 0.80), 0.7, 0.0), 'belly': ((0.62, 0.78, 0.90), 0.7, 0.0),
    'glass': ((0.05, 0.08, 0.10), 0.1, 0.3), 'fintip': ((0.02, 0.35, 0.10), 0.7, 0.0),
    'exhaust': ((0.15, 0.14, 0.13), 0.5, 0.8), 'dark': ((0.03, 0.03, 0.03), 0.9, 0.0),
    'gear': ((0.60, 0.60, 0.58), 0.7, 0.0),
}


# ---------------------------------------------------------------- helpers
def material(name):
    full = 'UTG_' + name.capitalize()
    m = bpy.data.materials.get(full) or bpy.data.materials.new(full)
    rgb, rough, metal = COLOURS[name]
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    m.diffuse_color = (*rgb, 1)
    return m


def resample(pts, n):
    d = [0.0]
    for a, b in zip(pts, pts[1:]):
        d.append(d[-1] + math.dist(a, b))
    out = []
    for i in range(n):
        t = d[-1] * i / (n - 1)
        j = min(max(j for j in range(len(d)) if d[j] <= t + 1e-9), len(pts) - 2)
        f = (t - d[j]) / (d[j + 1] - d[j]) if d[j + 1] > d[j] else 0
        out.append((pts[j][0] + (pts[j + 1][0] - pts[j][0]) * f, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * f))
    return out


def scaled(base, w, zb, zt):
    ys = [p[0] for p in base]
    zs = [p[1] for p in base]
    my, z0, z1 = max(ys), min(zs), max(zs)
    return [(y / my * w, zb + (z - z0) / (z1 - z0) * (zt - zb)) for y, z in base]


def sill(s):
    if s <= CANOPY[0][0]:
        return CANOPY[0][2]
    for (a, _, za), (b, _, zb) in zip(CANOPY, CANOPY[1:]):
        if a <= s <= b:
            return za + (zb - za) * (s - a) / (b - a)
    return CANOPY[-1][2]


def new_object(coll, name, bm, mats):
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(material(m))
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def loft_mirrored(coll, name, rings, mats, caps=False):
    """rings: lists of Vectors for the +Y half, top centre -> bottom centre; mirrored to a closed ring."""
    bm = bmesh.new()
    vr = []
    for r in rings:
        full = r + [Vector((v.x, -v.y, v.z)) for v in reversed(r[1:-1])]
        vr.append([bm.verts.new(v) for v in full])
    n = len(vr[0])
    for a, b in zip(vr, vr[1:]):
        for i in range(n):
            j = (i + 1) % n
            vs = list(dict.fromkeys([a[i], a[j], b[j], b[i]]))
            if len(vs) >= 3:
                try:
                    bm.faces.new(vs)
                except ValueError:
                    pass
    if caps:
        for r in (vr[0], vr[-1]):
            try:
                bm.faces.new(list(dict.fromkeys(r)))
            except ValueError:
                pass
    return new_object(coll, name, bm, mats)


def tube(coll, name, rings, mat, cap_end=True):
    bm = bmesh.new()
    vr = [[bm.verts.new(p) for p in r] for r in rings]
    for a, b in zip(vr, vr[1:]):
        for i in range(len(a)):
            j = (i + 1) % len(a)
            bm.faces.new([a[i], a[j], b[j], b[i]])
    if cap_end:
        bm.faces.new(list(reversed(vr[-1])))
    return new_object(coll, name, bm, (mat,))


def oval(s, yc, zc, w, h, n=10):
    return [Vector((X(s), yc + w * math.cos(2 * math.pi * i / n), zc + h * math.sin(2 * math.pi * i / n)))
            for i in range(n)]


def panel(coll, name, root, tip, mat='body', vertical=False):
    """root/tip: (s_LE, z_LE, s_TE, z_TE, span y, thickness). Diamond-ish 4-point aerofoil."""
    bm = bmesh.new()
    vs = []
    for le, zle, te, zte, y, t in (root, tip):
        c = te - le
        mid = le + 0.3 * c
        zm = zle + (zte - zle) * 0.3
        pts = [(le, zle, 0), (mid, zm, t / 2), (te, zte, 0), (mid, zm, -t / 2)]
        for s, z, d in pts:
            vs.append(bm.verts.new((X(s), y + d, z) if vertical else (X(s), y, z + d)))
    r, t = vs[:4], vs[4:]
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new([r[i], r[j], t[j], t[i]])
    bm.faces.new(r)
    bm.faces.new(t)
    return new_object(coll, name, bm, (mat,))


def box(coll, name, a, b, t, mat):
    a, b = Vector(a), Vector(b)
    d = b - a
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=(t, t, d.length), verts=bm.verts)
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix(),
                     verts=bm.verts)
    bmesh.ops.translate(bm, vec=(a + b) / 2, verts=bm.verts)
    return new_object(coll, name, bm, (mat,))


def wheel(coll, name, s, y, zc, r, w):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=r, radius2=r, depth=w)
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(X(s), y, zc), verts=bm.verts)
    return new_object(coll, name, bm, ('dark',))


# ---------------------------------------------------------------- outlines
# The model is fitted to the red outline curves in 'Su25UTG_outlines' (traced from the drawings).
def outline(name):
    o = bpy.data.objects[name]
    M = o.matrix_world
    return [M @ p.co.xyz for p in o.data.splines[0].points]


def chains(pts, key):
    """Split a closed outline at its most-forward and most-aft points into two chains of (x, key)."""
    i0 = max(range(len(pts)), key=lambda i: pts[i].x)
    p = pts[i0:] + pts[:i0]
    i1 = min(range(len(p)), key=lambda i: p[i].x)
    a, b = p[:i1 + 1], p[i1:] + p[:1]
    return sorted((v.x, key(v)) for v in a), sorted((v.x, key(v)) for v in b)


def upper_lower(c1, c2):
    m1 = sum(v for _, v in c1) / len(c1)
    m2 = sum(v for _, v in c2) / len(c2)
    return (c1, c2) if m1 > m2 else (c2, c1)


def interp(ch, x):
    if x <= ch[0][0]:
        return ch[0][1]
    for (xa, va), (xb, vb) in zip(ch, ch[1:]):
        if xa <= x <= xb:
            return va + (vb - va) * ((x - xa) / (xb - xa) if xb > xa else 0)
    return ch[-1][1]


def section_half(name):
    """Traced section curve -> (x, +Y half from top centre to bottom centre as NH (y, z))."""
    pts = outline(name)
    n = (len(pts) + 2) // 2
    return pts[0].x, resample([(v.y, v.z) for v in pts[:n]], NH)


def fit_half(base, w, zb, zt):
    my = max(y for y, _ in base) or 1
    z0, z1 = min(z for _, z in base), max(z for _, z in base)
    return [(y / my * w, zb + (z - z0) / (z1 - z0) * (zt - zb)) for y, z in base]


def S(x):
    return L / 2 - x


# ---------------------------------------------------------------- engine nacelle side drawing
_NP_TOP = [(12, 62), (20, 57), (50, 50), (100, 42), (150, 36), (200, 33), (250, 34), (300, 38), (320, 41),
           (350, 50), (400, 60), (450, 73), (480, 80), (496, 83)]
_NP_BOT = [(12, 118), (18, 135), (30, 148), (60, 152), (100, 158), (150, 160), (200, 163), (300, 163),
           (350, 162), (400, 158), (420, 153), (450, 148), (480, 140), (496, 137)]
_NP_M = (10.8 - 4.85) / (496 - 12)          # m/px


def _np(pts):
    out = []
    for px, py in pts:
        axis = 72 + 8 * px / 510                 # the drawing's dash-dot datum (z = 0)
        out.append((X(4.85 + (px - 12) * _NP_M), (axis - py) * _NP_M))
    return sorted(out)


NTOP, NBOT = _np(_NP_TOP), _np(_NP_BOT)
# outer half width of the nacelle from the sections, (x, y)
NOUT = sorted((X(s), y) for s, y in ((4.85, 1.30), (6.08, 1.31), (9.66, 1.26), (10.13, 1.20), (10.8, 1.22)))


# ---------------------------------------------------------------- build
def build():
    coll = bpy.data.collections.get('Su25UTG') or bpy.data.collections.new('Su25UTG')
    if coll.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(coll)
    for o in list(coll.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for me in list(bpy.data.meshes):
        if me.users == 0:
            bpy.data.meshes.remove(me)

    # fuselage: side top/bottom, top-view half width, traced sections in between
    top, bot = upper_lower(*chains(outline('Side_Fuselage'), lambda v: v.z))
    wid, _ = upper_lower(*chains(outline('Top_Fuselage'), lambda v: v.y))
    xn, xt = max(x for x, _ in top), min(x for x, _ in top)
    secs = sorted((section_half('Sec_' + n) for n in 'BEFGJKL'), key=lambda t: -t[0])
    bshape = secs[0][1]
    x_aft = X(10.9)                                   # behind the nozzles (aft of section L): plain body

    def ring_at(x):
        if x >= secs[0][0] or x <= x_aft:
            return fit_half(bshape, max(interp(wid, x), 0.02), interp(bot, x), interp(top, x))
        for (xa, ha), (xb, hb) in zip(secs, secs[1:]):
            if xb <= x <= xa:
                f = (xa - x) / (xa - xb)
                return [(ya + (yb - ya) * f, za + (zb - za) * f) for (ya, za), (yb, zb) in zip(ha, hb)]
        return secs[-1][1]

    def body_ring(x):
        # alongside the engine nacelles the body stops at the nacelle's inner wall, so the
        # separate nacelle pods show cleanly (no flat panel round the intake)
        h = ring_at(x)
        s = S(x)
        if 4.6 <= s < 6.0:                      # ahead of G the nacelle is a separate part (from G aft
            h = [(min(y, 0.55), z) for y, z in h]   # the traced sections carry it)
        elif 6.0 <= s <= 10.85:                 # nacelle part (y > 0.6) scaled to the nacelle drawing
            nz = [z for y, z in h if y > 0.6]
            if nz:
                zt_s, zb_s, zt_d, zb_d = max(nz), min(nz), interp(NTOP, x), interp(NBOT, x)
                h = [(y, zb_d + (z - zb_s) * (zt_d - zb_d) / (zt_s - zb_s)) if y > 0.6 else (y, z) for y, z in h]
        return h

    stations = sorted(set([x for x, _ in secs] + [x_aft, X(4.6), X(4.75), X(5.5), X(5.95), X(6.8), X(7.5), X(8.2), X(8.9)]
                          + [xn - d for d in (0.12, 0.4, 0.8, 1.2, 1.7)]
                          + [xt + d for d in (0.1, 0.4, 0.9, 1.5, 2.2, 3.0)]), reverse=True)
    rings = [[Vector((xn, 0, (interp(top, xn) + interp(bot, xn)) / 2))] * NH]
    rings += [[Vector((x, y, z)) for y, z in body_ring(x)] for x in stations]
    rings += [[Vector((xt, 0, (interp(top, xt) + interp(bot, xt)) / 2))] * NH]
    fus = loft_mirrored(coll, 'Fuselage', rings, ('body', 'belly'))
    for p in fus.data.polygons:
        p.material_index = 1 if p.center.z < interp(bot, p.center.x) + 0.15 else 0

    # canopy: glass top and sill from Side_Canopy
    ctop, csill = upper_lower(*chains(outline('Side_Canopy'), lambda v: v.z))
    cx0, cx1 = max(x for x, _ in ctop), min(x for x, _ in ctop)

    def hood(x, tz, sl, w, n=7, e=0.55):
        pts = []
        for i in range(n):
            t = math.pi / 2 * (1 - i / (n - 1))
            pts.append(Vector((x, w * math.cos(t) ** e, sl + (tz - sl) * math.sin(t) ** e)))
        return pts + [Vector((x, w * 0.9, sl - 0.04)), Vector((x, 0, sl - 0.04))]

    def cw(x):
        return 0.18 + 0.29 * min(1.0, 2.5 * (cx0 - x) / (cx0 - cx1))

    def ch(x):
        sl = interp(csill, x)
        return max(interp(ctop, x), sl + 0.03), sl

    cxs = [cx0 - 0.01 - (cx0 - cx1 - 0.02) * i / 12 for i in range(13)]
    loft_mirrored(coll, 'Canopy', [hood(x, *ch(x), cw(x)) for x in cxs], ('glass',), caps=True)
    bm = bmesh.new()
    for f in (0.3, 0.62, 0.95):
        x = cx0 - (cx0 - cx1) * f
        tz, sl = ch(x)
        rr = []
        for dx in (0.035, -0.035):
            h = hood(x + dx, tz + 0.025, sl, cw(x) + 0.025)[:7]
            rr.append([bm.verts.new(v) for v in h] + [bm.verts.new(Vector((v.x, -v.y, v.z))) for v in reversed(h[:6])])
        a, b = rr
        for i in range(len(a) - 1):
            bm.faces.new([a[i], a[i + 1], b[i + 1], b[i]])
    new_object(coll, 'CanopyFrames', bm, ('dark',))

    # planforms from the top view; heights from the side view
    wing = outline('Top_Wing_L')
    wr = sorted([v for v in wing if v.y < 3], key=lambda v: -v.x)
    wt = sorted([v for v in wing if v.y >= 3], key=lambda v: -v.x)
    pod = outline('Top_TipPod_L')
    pod_x0, pod_x1 = max(v.x for v in pod), min(v.x for v in pod)
    pod_y = (max(v.y for v in pod) + min(v.y for v in pod)) / 2
    pod_r = (max(v.y for v in pod) - min(v.y for v in pod)) / 2
    tp = outline('Top_Tailplane_L')
    tr = sorted([v for v in tp if v.y < 1], key=lambda v: -v.x)
    tt = sorted([v for v in tp if v.y >= 1], key=lambda v: -v.x)
    stp = outline('Side_Tailplane_L')
    tz = sum(v.z for v in stp) / len(stp)

    for side, sg in (('L', 1), ('R', -1)):
        # engine nacelle: side profile traced from the nacelle drawing (data/su25utg_refs/nacelle_side.png,
        # px; intake lip at px 12 = s 4.85, nozzle at px 496 = s 10.8, its dash-dot axis = z 0).
        # Width: inner wall 0.55, outer from the sections (F' intake oval, G, J, K, L).
        def nac(s, k=1.0, n=16, e=0.5):
            zt, zb = interp(NTOP, X(s)), interp(NBOT, X(s))
            yo = interp(NOUT, X(s))
            yc, zc, hw, hh = (0.55 + yo) / 2, (zt + zb) / 2, (yo - 0.55) / 2 * k, (zt - zb) / 2 * k
            r = []
            for i in range(n):
                a_ = 2 * math.pi * i / n
                c, s_ = math.cos(a_), math.sin(a_)
                r.append(Vector((X(s), (yc + hw * math.copysign(abs(c) ** e, c)) * sg,
                                 zc + hh * math.copysign(abs(s_) ** e, s_))))
            return r if sg > 0 else list(reversed(r))

        # only intake lip -> section G; from G aft the fuselage loft carries the nacelle (sections G..L)
        # intake: the oval duct of section F' (width y 0.57..1.30), height from the nacelle side drawing,
        # then blended into the nacelle so it meets section G
        def ioval(s, k=1.0, n=16, e=0.85):
            r = []
            for i in range(n):
                a_ = 2 * math.pi * i / n
                c, s_ = math.cos(a_), math.sin(a_)
                zt, zb = interp(NTOP, X(max(s, 4.85))), interp(NBOT, X(max(s, 4.85)))   # side drawing
                r.append(Vector((X(s), (0.935 + 0.365 * k * math.copysign(abs(c) ** e, c)) * sg,
                                 (zt + zb) / 2 + (zt - zb) / 2 * k * math.copysign(abs(s_) ** e, s_))))
            return r if sg > 0 else list(reversed(r))

        # section G's nacelle outline (y >= 0.55, closed by the inner wall), as rays from the duct centre
        gpoly = [(y, z) for y, z in body_ring(X(6.08)) if y >= 0.55]
        gpoly = [(0.55, gpoly[0][1])] + gpoly + [(0.55, gpoly[-1][1])]
        gc = (0.93, (max(z for _, z in gpoly) + min(z for _, z in gpoly)) / 2)

        def g_ring(s, n=16):
            r = []
            for i in range(n):
                a_ = 2 * math.pi * i / n
                dy, dz = math.cos(a_), math.sin(a_)
                best = None
                for (y1, z1), (y2, z2) in zip(gpoly, gpoly[1:] + gpoly[:1]):
                    ey, ez = y2 - y1, z2 - z1
                    den = dy * ez - dz * ey
                    if abs(den) < 1e-9:
                        continue
                    tt = ((y1 - gc[0]) * ez - (z1 - gc[1]) * ey) / den
                    uu = ((y1 - gc[0]) * dz - (z1 - gc[1]) * dy) / den
                    if tt > 0 and -1e-6 <= uu <= 1 + 1e-6 and (best is None or tt < best):
                        best = tt
                r.append(Vector((X(s), (gc[0] + dy * best) * sg, gc[1] + dz * best)))
            return r if sg > 0 else list(reversed(r))

        def blend(s, f):
            return [u.lerp(v, f) for u, v in zip(ioval(s), g_ring(s))]

        lip = [ioval(4.98, 0.78), ioval(4.88, 0.86), ioval(4.85, 0.94), ioval(4.9, 1.0)]
        tube(coll, 'Nacelle_' + side, lip + [ioval(5.1), ioval(5.4), blend(5.7, 0.4), blend(5.9, 0.8), g_ring(6.08)],
             'body', cap_end=False)
        tube(coll, 'IntakeHole_' + side, [ioval(4.98, 0.78), ioval(5.1, 0.76)], 'dark')
        # nozzle: in the back face of section L's nacelle (y 0.39..1.22, z 0.03..-0.75)
        ye, ze = 0.82 * sg, -0.36
        tube(coll, 'Exhaust_' + side, [oval(10.78, ye, ze, 0.34, 0.34, 14), oval(10.92, ye, ze, 0.31, 0.31, 14),
                                       oval(10.86, ye, ze, 0.24, 0.24, 14)], 'exhaust')
        panel(coll, 'Wing_' + side, (S(wr[0].x), 0.70, S(wr[1].x), 0.70, wr[0].y * sg, 0.36),
              (S(wt[0].x), 0.43, S(wt[1].x), 0.43, wt[0].y * sg, 0.11))
        tube(coll, 'TipPod_' + side,
             [oval(S(pod_x0 - (pod_x0 - pod_x1) * f), pod_y * sg, 0.43, pod_r * r, pod_r * r, 8)
              for f, r in ((0.0, 0.15), (0.09, 0.9), (0.2, 1.0), (0.89, 1.0), (1.0, 0.25))], 'body')
        panel(coll, 'Tailplane_' + side, (S(tr[0].x), tz, S(tr[1].x), tz, tr[0].y * sg, 0.12),
              (S(tt[0].x), tz + 0.1, S(tt[1].x), tz + 0.1, tt[0].y * sg, 0.054))

    # fin from Side_Fin (root LE/TE, tip LE/TE), green tip on the top 0.5 m
    fn = outline('Side_Fin')
    root = sorted([v for v in fn if v.z < 2], key=lambda v: -v.x)
    tipf = sorted([v for v in fn if v.z >= 2], key=lambda v: -v.x)
    zc = tipf[0].z - 0.5

    def along(a, b, z):
        return a.x + (b.x - a.x) * (z - a.z) / (b.z - a.z)

    mid = (S(along(root[0], tipf[0], zc)), zc, S(along(root[1], tipf[1], zc)), zc, 0.0, 0.05)
    panel(coll, 'Fin', (S(root[0].x), root[0].z, S(root[1].x), root[1].z, 0.0, 0.25), mid, vertical=True)
    panel(coll, 'FinTip', mid, (S(tipf[0].x), tipf[0].z, S(tipf[1].x), tipf[1].z, 0.0, 0.04), 'fintip', vertical=True)

    # probe and gear from the side-view outlines
    pr = sorted(outline('Side_Probe'), key=lambda v: -v.x)
    tube(coll, 'Probe', [[Vector((v.x, 0.03 * math.cos(i * math.pi / 3), v.z + 0.03 * math.sin(i * math.pi / 3)))
                          for i in range(6)] for v in pr], 'gear')

    def circle(name):
        c = outline(name)
        r = (max(v.z for v in c) - min(v.z for v in c)) / 2
        return S(sum(v.x for v in c) / len(c)), sum(v.z for v in c) / len(c), r

    ns, nz, nr = circle('Side_NoseWheel')
    ms, mz, mr = circle('Side_MainWheel_L')
    wheel(coll, 'NoseWheel', ns, 0.0, nz, nr, 0.22)
    box(coll, 'NoseStrut', (X(ns - 0.35), 0, interp(bot, X(ns - 0.35)) + 0.05), (X(ns), 0, nz), 0.09, 'gear')
    for side, sg in (('L', 1), ('R', -1)):
        wheel(coll, 'MainWheel_' + side, ms, 1.25 * sg, mz, mr, 0.32)
        box(coll, 'MainStrut_' + side, (X(ms - 0.54), 0.87 * sg, interp(bot, X(ms - 0.54)) + 0.1),
            (X(ms), 1.10 * sg, mz), 0.12, 'gear')

    # main gear doors: one per side, hinged along the nacelle underside just inboard of the leg,
    # hanging straight down. The hinge edge follows the loft's own underside, so the door sits flush.
    def under_z(x, y):
        h = body_ring(x)
        i0 = max(range(len(h)), key=lambda i: h[i][0])           # widest point: start of the lower half
        low = sorted(h[i0:], key=lambda p: p[0])                 # (y, z) from the keel out
        return interp(low, y)

    DOOR_Y, DOOR_DEPTH, DOOR_T = 0.72, 0.38, 0.03
    door_s = [ms - 0.95 + 1.1 * i / 6 for i in range(7)]
    for side, sg in (('L', 1), ('R', -1)):
        bm = bmesh.new()
        rows = []
        for dy in (-DOOR_T / 2, DOOR_T / 2):
            y = DOOR_Y + dy
            top = [bm.verts.new((X(s), y * sg, under_z(X(s), y) + 0.01)) for s in door_s]
            bot_ = [bm.verts.new((v.co.x, v.co.y, v.co.z - DOOR_DEPTH)) for v in top]
            rows.append((top, bot_))
        (ta, ba), (tb, bb) = rows
        for i in range(len(door_s) - 1):
            for q in ([ta[i], ta[i + 1], ba[i + 1], ba[i]], [tb[i], bb[i], bb[i + 1], tb[i + 1]],
                      [ta[i], tb[i], tb[i + 1], ta[i + 1]], [ba[i], ba[i + 1], bb[i + 1], bb[i]]):
                bm.faces.new(q)
        bm.faces.new([ta[0], ba[0], bb[0], tb[0]])
        bm.faces.new([ta[-1], tb[-1], bb[-1], ba[-1]])
        new_object(coll, 'MainGearDoor_' + side, bm, ('body',))
    return coll


if __name__ in ('__main__', '<run_path>') or True:
    build()
