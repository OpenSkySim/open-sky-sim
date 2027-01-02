"""Su-33 'Flanker-D' v4, low-poly, built from dimensions of data/Su-33WT.blend only.

Input: measure.json (measure.py). True scale: 21.84 m with the probe, 21.02 m without.
Run through the Blender connector: exec() this file, then build() (15,700 triangles), the checks of check_su33_v4.py,
slim(lpj, 5571) from slim.py and export().
Frame: Blender -Y forward, +X left wing, +Z up; station s = metres aft of the probe tip.
"""
import itertools
from mathutils.bvhtree import BVHTree
import importlib
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector, Quaternion
from mathutils.geometry import intersect_point_line
from mathutils.kdtree import KDTree

REPO = os.path.dirname(os.path.dirname(bpy.data.filepath))  # the open file is <repo>/data/su33_v4.blend
HERE = os.path.join(REPO, 'blender', 'lowpoly_aircraft', 'examples', 'su33_v4')
for p in (os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'), os.path.join(REPO, 'blender', 'lowpoly_aircraft')):
    if p not in sys.path:
        sys.path.insert(0, p)
import lpj  # noqa: E402
importlib.reload(lpj)

ID = 'su33_v4'
M = json.load(open(os.path.join(HERE, 'measure.json')))
lpj.set_length(M['length'], ID, y_nose=M['y_nose'])
Y = lpj.Y
GREY, DARK, GLASS, INTERIOR = 'VEHICLE_PLANE_GREY', 'VEHICLE_PLANE_ENGINE', 'GLASS', 'VEHICLE_PLANE_INTERIOR'
METAL, METAL_DARK, GEAR_GREY, TYRE, RADOME = '#8a8784', '#5c5955', '#9a9c9d', '#1e1e1d', '#c9cbc9'
PETAL, PETAL_IN = '#4d4a47', '#32363b'
SMOOTH = 32
ROLES = {}


def line(*pts):
    xs, ys = zip(*pts)
    return lambda v: float(np.interp(v, xs, ys))


def ray_line(x0, y0, k):
    return lambda x: y0 + k * (x - x0)


def loft_mats(name, rings, mats, coll='Body', smooth=SMOOTH, caps=(True, True)):
    """lpj.loft with a material per (segment, index along the ring): mats(i, j) -> name."""
    bm = bmesh.new()
    names = []

    def mi(n):
        if n not in names:
            names.append(n)
        return names.index(n)
    vr = []
    for r in rings:
        point = max((p - r[0]).length for p in r) < 1e-4
        vr.append([bm.verts.new(r[0])] if point else [bm.verts.new(p) for p in r])
    n = max(len(v) for v in vr)
    for i, (a, b) in enumerate(zip(vr, vr[1:])):
        for j in range(n):
            k = (j + 1) % n
            vs = [a[j % len(a)], b[j % len(b)], b[k % len(b)], a[k % len(a)]]
            vs = [v for t, v in enumerate(vs) if v not in vs[:t]]
            if len(vs) > 2:
                bm.faces.new(vs).material_index = mi(mats(i, j))
    if caps[0] and len(vr[0]) > 2:
        bm.faces.new(list(reversed(vr[0]))).material_index = mi(mats(0, 0))
    if caps[1] and len(vr[-1]) > 2:
        bm.faces.new(vr[-1]).material_index = mi(mats(len(vr) - 2, 0))
    return lpj.mesh_object(name, bm, names, coll, smooth_deg=smooth)


def join(target, others):
    bpy.ops.object.select_all(action='DESELECT')
    for o in others:
        o.select_set(True)
    target.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.join()
    return target


# ---------------------------------------------------------------- fuselage
_S = np.array(M['sill'])
sill = lambda s: (float(np.interp(s, _S[:, 0], _S[:, 1])), float(np.interp(s, _S[:, 0], _S[:, 2])))
FLOOR = 0.74
TUB = (5.0, 6.645)                                              # the flat deck behind the seat follows
# lower edge of the hood's skirt (s, z): the fuselage is cut away above it from the front bow (5.535 at the sill) on
SPLIT = [(5.59, 1.083), (6.102, 1.153), (6.561, 1.216), (6.991, 1.275), (7.319, 1.32), (7.6, 1.358)]
split_z = lambda s: float(np.interp(s, *zip(*SPLIT)))
N_TOP, N_BOT = 10, 5


def arc(pts, n):
    P = np.array(pts, float)
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(P, axis=0).T))])
    t = np.linspace(0, d[-1], n)
    return [(float(np.interp(v, d, P[:, 0])), float(np.interp(v, d, P[:, 1]))) for v in t]


def half_ring(sec, at=None, opened=False):
    """at: take the cockpit's shape from this station; opened: cut down to the skirt line under the hood."""
    s, top, bot = sec['s'], sec['top'], sec['bot']
    at = s if at is None else at
    if 3.96 < s < 8.25:
        x_s, z_s = sill(s)
        outer = [(x_s, z_s)] + [p for p in top if p[0] > x_s + 0.02 and p[1] < z_s - 0.005]
        if opened:
            z_c = split_z(at)
            x_c = float(np.interp(-z_c, [-q[1] for q in outer], [q[0] for q in outer]))
            low = arc(outer, N_TOP - 2)[1:]                      # as in the full rings, so the skin below runs on smoothly
            if low[0][1] > z_c - .03:
                low[0] = (.5 * (x_c + low[1][0]), .5 * (z_c + low[1][1]))
            up = [(0.0, FLOOR), (sill(at)[0] - 0.03, FLOOR)] if at < TUB[1] else [(0.0, z_c), (0.5 * x_c, z_c)]
            up += [(x_c, z_c)] + low
        elif TUB[0] < s < TUB[1]:
            up = [(0.0, FLOOR), (x_s - 0.03, FLOOR), (x_s - 0.005, z_s)] + arc(outer, N_TOP - 2)[1:]
        else:
            up = [(0.0, z_s), (0.5 * x_s, z_s), (x_s, z_s)] + arc(outer, N_TOP - 2)[1:]
    elif 14.6 < s < 17.52:                                      # columns on the spine's foot, clear of the engine humps
        up = [(x, float(np.interp(x, *zip(*top)))) for x in (0, .1, .2, .27, .34, .62, 1.2, 1.78, 2.05, top[-1][0])]
    else:
        up = arc(top, N_TOP)
    return up + arc(bot, N_BOT)


def cockpit_rings():
    """Half rings along the hood: the raked end of the fixed sill, the cut-down sides, the full spine again."""
    S = [q for q in M['sections'] if 5.4 < q['s'] < 7.7]

    def between(s, opened):
        b = next(i for i, q in enumerate(S) if q['s'] >= s)
        a, b = S[max(b - 1, 0)], S[b]
        k = (s - a['s']) / (b['s'] - a['s']) if b is not a else 0
        return [(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k)
                for p, q in zip(half_ring(a, s if opened else None, opened), half_ring(b, s if opened else None, opened))]
    return [(5.535, between(5.535, False))] + [(s, between(s, True)) for s in (5.59, 6.0, 6.4, 6.64, 6.65, 6.8, 7.2, 7.32, 7.6)] \
        + [(7.604, between(7.6, False))]


# Ahead of these stations the hull needs fewer lines from nose to tail: {line: the one it joins}, counted from the top.
NOSE_LINES = [(1.7, {1: 0, 2: 3, 4: 3, 5: 6, 7: 6, 8: 9, 10: 11, 13: 12}), (2.6, {1: 0, 3: 2, 5: 4, 7: 6})]


RADOME_LEAN = .13       # metres the white's edge lies further forward on top than under the nose


SLAT_CUT = 2.10                # the inner slat's inboard end: a straight cut along the airflow


def lex_sections(secs):
    """The fuselage sections with the leading-edge extension's edge drawn as on the three-view: it curves out
    to the slat's front corner and runs straight aft along the slat's cut to the hinge line."""
    x_cut, s_le = SLAT_CUT - .008, Rows('wing').le(SLAT_CUT)

    def widen(sec, edge, x0=1.75):
        was = max(x for x, _ in sec['top'])
        fit = lambda pts: [(x0 + (x - x0) * (edge - x0) / (was - x0) if x > x0 else x, z) for x, z in pts]
        return dict(sec, top=fit(sec['top']), bot=fit(sec['bot']))

    def at(s):                                                   # a section between the measured ones
        i = next(i for i, q in enumerate(secs) if q['s'] >= s)
        a, b = secs[i - 1], secs[i]
        k = (s - a['s']) / (b['s'] - a['s'])
        mix = lambda p, q: [(u[0] + (v[0] - u[0]) * k, u[1] + (v[1] - u[1]) * k) for u, v in zip(p, q)]
        return dict(a, s=s, top=mix(a['top'], b['top']), bot=mix(a['bot'], b['bot']))
    out = []
    for sec in secs:
        if sec['s'] == 11.0:
            out += [widen(at(s_le - .35), 1.955), widen(at(s_le), x_cut)]
        elif sec['s'] in (11.5, 12.0):
            out.append(widen(sec, x_cut))
        else:
            out.append(sec)
    return out


def body():
    z0 = .5 * (M['sections'][0]['top'][0][1] + M['sections'][0]['bot'][-1][1])
    rings, ss = [[Vector((0, Y(0.8), z0))] * 28], [0.8]
    hood = cockpit_rings()
    for sec in lex_sections(M['sections']):
        if 5.51 < sec['s'] < 7.61:
            if hood:
                for s, h in hood:
                    h = [Vector((x, Y(s), z)) for x, z in h]
                    rings.append(h + [Vector((-p.x, p.y, p.z)) for p in reversed(h[1:-1])])
                    ss.append(s)
                hood = None
            continue
        if sec['s'] > 17.5:                                      # tail() goes on from here
            break
        if sec['s'] >= 17.0:                                     # the outer edge dives under the gear housings' tops
            lim = .295 if sec['s'] < 17.4 else .17
            sec = dict(sec, top=[(x, min(z, lim) if x > 1.5 else z) for x, z in sec['top']])
        if sec['s'] > 17.4:
            sec['bot'] = [(sec['top'][-1][0], .12), (.62, .066), (0.0, .066)]
        y = Y(sec['s'])
        h = [Vector((x, y, z)) for x, z in half_ring(sec)]
        for upto, onto in NOSE_LINES:                            # lines that run together towards the tip become one
            if sec['s'] < upto:
                h = [h[onto.get(j, j)] for j in range(len(h))]
                break
        rings.append(h + [Vector((-p.x, p.y, p.z)) for p in reversed(h[1:-1])])
        ss.append(sec['s'])
    i = ss.index(3.2)                                            # the radome's edge leans: its top is further forward
    lo, hi = min(p.z for p in rings[i]), max(p.z for p in rings[i])
    rings[i] = [p.lerp(q, RADOME_LEAN / (ss[i] - ss[i - 1]) * (p.z - lo) / (hi - lo)) for p, q in zip(rings[i], rings[i - 1])]
    SEAMS.append((('Fuselage',), list(zip(rings[i], rings[i][1:] + rings[i][:1])), .002))   # slim.py keeps the edge
    n = len(rings[1])
    for i in range(1, len(rings) - 1):                           # slim.py keeps the extension's edge
        if 10.0 < ss[i] < 12.2:
            rim = lambda r: [p for p in r if p.x > max(q.x for q in r) - .005]
            SEAMS.append((('Fuselage',), [(p, q) for p, q in zip(rim(rings[i]), rim(rings[i + 1]))], .002))
    rings[0] = [rings[0][0]] * n
    ss.append(99)

    def mat(i, j):
        if ss[i] < 2.85 and i < len(ss) - 1 and ss[i + 1] < 3.3:
            return RADOME
        tub = i + 1 < len(ss) and ss[i] > 3.96 and ss[i + 1] < 8.25  # all under the canopy: floor, walls and decks
        return COCKPIT if tub and (j < 2 or j >= n - 2) else GREY
    ob = loft_mats('Fuselage', rings, mat)
    lpj.tube('Probe', (0, Y(0.0), z0 - .115), (0, Y(0.9), z0), 0.012, 0.03, 6, '#5a5a5a', 'Body')
    return ob


BOOM = [  # main gear housing: s, x at the engine wall, x outer, z top (hidden in the slab / wing), z bottom, corner rx, rz
    (10.68, 1.39, 1.445, .36, .157, .39, .20), (10.75, 1.395, 1.497, .37, .150, .39, .20), (10.8, 1.40, 1.527, .39, .157, .383, .199),
    (10.9, 1.405, 1.566, .41, .132, .406, .213), (11.0, 1.41, 1.629, .43, .129, .341, .261), (11.2, 1.423, 1.699, .41, .086, .371, .26), (11.5, 1.448, 1.811, .35, .043, .352, .275),
    (11.8, 1.478, 1.909, .35, -.003, .339, .262), (12.0, 1.50, 1.957, .38, -.030, .326, .232), (12.3, 1.518, 2.015, .38, -.058, .243, .21),
    (12.6, 1.543, 2.040, .38, -.084, .239, .175), (13.0, 1.576, 2.074, .38, -.106, .20, .199), (13.4, 1.614, 2.096, .38, -.126, .218, .207),
    (14.0, 1.665, 2.123, .38, -.153, .239, .189), (14.75, 1.724, 2.158, .38, -.186, .264, .192), (15.5, 1.79, 2.191, .38, -.213, .316, .187),
    (15.9, 1.81, 2.212, .37, -.226, .344, .203), (16.4, 1.835, 2.234, .33, -.238, .353, .171), (17.0, 1.85, 2.242, .302, -.25, .20, .06),
    (17.6, 1.847, 2.243, .201, -.258, .03, .02), (18.86, 1.838, 2.241, -.012, -.27, .02, .01)]
ARC = [k * math.pi / 12 for k in range(7)]                  # rounded lower edge, wing side to engine side
BAY = (11.85, 15.79)                                        # the opening the two main doors close
JOINT = 13.23                                               # where the wheel door meets the strut door
ARC_BACK = [math.pi / 8, 3 * math.pi / 8]                   # a door's inner side


def boom_at(s):
    return [float(np.interp(s, [b[0] for b in BOOM], [b[c] for b in BOOM])) for c in range(1, 7)]


SEAMS = []                              # (parts that share a border, its edges as point pairs, tolerance)
SKIN = {}                                   # what a bay cut took out of the hull's skin, for its door


def pin(ob, near=None, tol=.0015):
    """Marks ob's points that slim.py must not move: all of them, or those within tol of the edges `near`."""
    a = ob.data.attributes.get('keep') or ob.data.attributes.new('keep', 'INT', 'POINT')
    for v in ob.data.vertices:
        p = ob.matrix_world @ v.co
        for e0, e1 in near or ():
            q, f = intersect_point_line(p, e0, e1)
            if (p - (e0 if f < 0 else e1 if f > 1 else q)).length < tol:
                break
        else:
            if near is not None:
                continue
        a.data[v.index].value = 1


def skin_cut(ob, cutter):
    """Open ob with the cutter, as cut() does, and return the skin that came out: the hull's very polygons, so that a
    door made of them follows them and meets the opening without a crack."""
    skin, tool = ob.copy(), cutter.copy()
    skin.data, tool.data = ob.data.copy(), cutter.data.copy()
    for o in (skin, tool):
        bpy.context.scene.collection.objects.link(o)
    tool.data.materials[0] = lpj.material('SKIN_CUT')
    cut(skin, tool, operation='INTERSECT')
    bm = bmesh.new()
    bm.from_mesh(skin.data)
    walls = {i for i, m in enumerate(skin.data.materials) if m.name == 'SKIN_CUT'}
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in walls], context='FACES')
    me = skin.data
    bpy.data.objects.remove(skin, do_unlink=True)
    bpy.data.meshes.remove(me)
    cut(ob, cutter)
    weld_close(ob, bm)
    return bm


def weld_close(ob, skin, near=.035):
    """Where the cut left points a few mm apart on the outline, the thinned door shades their slivers like cracks:
    weld them, in the skin taken out and in the hull alike, so the two keep meeting."""
    ys = [v.co.y for v in skin.verts]
    ends = (min(ys), max(ys))
    group = {}                                                   # outline point -> the point it goes to

    def root(p):
        while group.get(p, p) != p:
            p = group[p]
        return p
    for e in skin.edges:
        if len(e.link_faces) == 1 and e.calc_length() < near:
            a, b = sorted((root(tuple(v.co)) for v in e.verts), key=lambda p: min(abs(p[1] - q) for q in ends))
            if a != b:
                group[b] = a                                     # the one nearer an end of the opening stays
    if not group:
        return
    mine = bmesh.new()
    mine.from_mesh(ob.data)
    for bm in (skin, mine):
        bm.verts.ensure_lookup_table()
        tree = KDTree(len(bm.verts))
        for i, v in enumerate(bm.verts):
            tree.insert(v.co, i)
        tree.balance()
        move = {}
        for p in group:
            (_, i, da), (_, j, db) = tree.find(p), tree.find(root(p))
            if da < 1e-4 and db < 1e-4 and i != j:
                move[bm.verts[i]] = bm.verts[j]
        bmesh.ops.weld_verts(bm, targetmap=move)
    mine.to_mesh(ob.data)
    mine.free()


def skin_door(name, skin, thick, face=-1):
    """A door from the skin of skin_cut(): its right half is the left one mirrored, as slim.py leaves the hull. Built
    as the bare skin; slim.py thins it like the hull and only then gives it an inner side `thick` up, which so never
    cuts through the outer one. Returns the door and its border edges."""
    bmesh.ops.bisect_plane(skin, geom=skin.verts[:] + skin.edges[:] + skin.faces[:], plane_co=(0, 0, 0),
                           plane_no=(1, 0, 0), clear_inner=True, dist=1e-4)
    F = [[Vector((0.0 if abs(v.co.x) < 2e-3 else v.co.x, v.co.y, v.co.z)) for v in f.verts] for f in skin.faces]
    F += [[Vector((-p.x, p.y, p.z)) for p in reversed(f)] for f in F]
    skin.free()
    bm, V = bmesh.new(), {}
    for f in F:
        vs = []
        for p in f:
            key = (round(p.x, 4) + 0.0, round(p.y, 4), round(p.z, 4))
            if key not in V:
                V[key] = bm.verts.new(p)
            vs.append(V[key])
        bm.faces.new(vs)
    border = [(e.verts[0].co.copy(), e.verts[1].co.copy()) for e in bm.edges if len(e.link_faces) == 1]
    ob = lpj.mesh_object(name, bm, [GREY], 'Gear', smooth_deg=SMOOTH)
    if sum(p.normal.z * p.area for p in ob.data.polygons) * face < 0:  # an open skin: face it out (face: -1 belly, 1 spine)
        ob.data.flip_normals()
    ob['thick'] = thick
    return ob, border


def cut(ob, cutter, keep=False, operation='DIFFERENCE'):
    """Take the cutter out of ob (the new faces keep the cutter's material) and drop the cutter, unless keep."""
    old, mod = ob.data, ob.modifiers.new('cut', 'BOOLEAN')
    mod.operation, mod.solver, mod.object, mod.material_mode = operation, 'EXACT', cutter, 'TRANSFER'
    bpy.context.view_layer.update()
    new = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    ob.modifiers.remove(mod)
    ob.data = new
    bpy.data.meshes.remove(old)
    if not keep:
        bpy.data.objects.remove(cutter, do_unlink=True)


SLAB = [  # flat base between the engines: s, half width, z top, z bottom (inside the nacelles up to 19.1)
    (17.5, .79, .339, .066), (18.0, .75, .299, .067), (18.5, .705, .258, .068), (19.05, .665, .210, .068), (19.3, .595, .186, .070),
    (19.6, .570, .158, .072), (19.9, .562, .131, .072), (20.2, .555, .104, .072), (20.4, .549, .090, .072), (20.5, .523, .088, .073),
    (20.6, .447, .086, .074), (20.66, .355, .086, .074), (20.7, .292, .086, .072)]
SPINE = [(.07, .284), (.32, .284), (.38, .281), (.44, .265), (.50, .240), (.56, .172), (.585, .12), (.609, 0)]   # z, half width
STING = {  # behind the slab: half sections, top to bottom
    20.8: [(0, .608), (.13, .578), (.215, .52), (.274, .40), (.279, .26), (.275, .14), (.27, .11), (.26, .085), (.24, .072), (.18, .068), (0, .068)],
    21.1: [(0, .585), (.10, .565), (.185, .503), (.249, .38), (.250, .24), (.236, .15), (.20, .105), (.16, .088), (.12, .078), (.06, .073), (0, .072)],
    21.4: [(0, .53), (.07, .522), (.13, .48), (.192, .38), (.188, .26), (.155, .2), (.12, .172), (.09, .156), (.06, .147), (.03, .141), (0, .139)],
    21.7: [(0, .425), (.03, .42), (.06, .40), (.085, .355), (.082, .30), (.066, .267), (.05, .253), (.04, .247), (.025, .242), (.012, .24), (0, .239)]}


def tail():
    """From 17.5 aft: the round spine on a flat slab whose rear corners are rounded, then the sting alone."""
    rings = []

    def add(s, half):
        h = [Vector((x, Y(s), z)) for x, z in half]
        rings.append(h + [Vector((-p.x, p.y, p.z)) for p in reversed(h[1:-1])])
    for s, xe, zt, zb in SLAB:
        half = []
        for f in (1, .94, .82, .6, .3, 0):
            z = zt + (.609 - zt) * f
            half.append((float(np.interp(z, *zip(*SPINE))), z))
        half[0] = (0.0, .609)
        if s == 17.5:                                            # the hull's own last section, so the two meet without a step
            top = next(q for q in M['sections'] if q['s'] == s)['top']
            half = [(x, float(np.interp(x, *zip(*top)))) for x in (0, .1, .2, .27)]
            half = half + [(.305, .5 * (half[-1][1] + zt)), (.34, zt)]
        b, t = min(.06, (xe - .284) * .6), zt - zb
        add(s, half + [(xe - b, zt), (xe, zb + t * .6), (min(xe, .66), zb + t * .2), (min(xe, .66) - b * .6, zb), (0.0, zb)])
    for s, half in STING.items():
        add(s, half)
    rings.append([Vector((0, Y(21.84), .335))] * len(rings[0]))
    return lpj.loft('Tail', rings, GREY, 'Body', smooth_deg=SMOOTH)


def booms():
    rings = []
    for s, *_ in BOOM:
        xi, xo, zt, zb, rx, rz = boom_at(s)
        arc_ = [(xo - rx + rx * math.cos(a), zb + rz - rz * math.sin(a)) for a in ARC]
        rings.append([Vector((x, Y(s), z)) for x, z in [(1.42 if s < 17.5 else 1.77, zt), (xo, zt), *arc_, (min(xi - .03, xo - rx - .002, 1.77 if s > 17.5 else 9), zb)]])
    ob = lpj.loft('Boom_L', rings, GREY, 'Body', smooth_deg=SMOOTH)
    # the wheel bay: hollow from the doors up to the wing and in to the engine wall, lower at the back under the
    # fin's root; what is left of the housing lines it dark
    cast, rows = hull_ray(None, (0, 0, 1)), []
    for s in sorted([*BAY, 15.06, 15.08, *(b[0] for b in BOOM if BAY[0] < b[0] < BAY[1])]):
        xi, xo, *_ = boom_at(s)

        def roof(x):
            return .025 if s > 15.07 else cast((x, Y(s) + 1e-4, -3))[0].z - .012
        out = [(p.x, p.z) for p in boom_path(s, .05, False, 1)[1:-1]]
        x0, x1 = xi, xo + .05                                    # the door's inner edge is the hull's
        rows.append([Vector((x, Y(s), z)) for x, z in [(x0, out[0][1]), *out, (x1, .5), (xo - .018, .5), (xo - .018, roof(xo - .02)),
                                                     (x0, roof(max(x0, 1.56)))]])
    cut(ob, lpj.loft('Bay_Cut', rows, DARK, 'Body'))
    lpj.mirror_object(ob)


# ---------------------------------------------------------------- canopy
COCKPIT, PANEL, SEAT = '#141414', '#0b0b0b', '#1b1b1a'            # the cockpit is black all over
BOW = .52                                                       # rake of the front bow, a plane: m aft per m down
DIVIDER = (6.555, 6.59) 
WS_BAR, HOOD_BAR = (5.251, 5.286), (5.289, 5.324)               # the windscreen's rear bow and the hood's front one                                         # the bar across the hood: from, to
RAIL, CORNER = .037, .058                                       # metal rail under the hood's glass; radius of the glass corners


def hood_ring(s, k, heights, t=0.0):
    """Canopy section in the plane through the crown at s that runs k m aft per m down; t: that far inside the skin.
    Points from the left sill over the crown to the right: the sill, then at `heights` above it, then every 15 deg."""
    C = M['canopy']

    def at(st, deg):
        x_s, z_s = sill(st)
        r = [(0, x_s * 1.01)] + [(15 * j + 15, float(np.interp(st, *zip(*[(c[0], c[1][j]) for c in C if c[1][j] is not None]))))
                                 for j in range(6)]
        r = float(np.interp(deg, *zip(*r))) - t
        a = math.radians(deg)
        return x_s, r * math.cos(a) if deg < 90 else 0.0, z_s + r * math.sin(a) - (.012 if deg == 0 else 0)
    top, q = at(s, 90)[2] + t, []
    for h in [0] + list(heights) + [30, 45, 60, 75, 90]:
        st = s
        for _ in range(12):
            deg = h if h == 0 or h >= 1 else min(math.degrees(math.atan2(h, max(at(st, 0)[0], .02))), 220 * h)
            x, z = at(st, deg)[1:]
            st = s + k * (top - z)
        q.append(Vector((x, Y(st), z)))
    return q + [Vector((-p.x, p.y, p.z)) for p in reversed(q[:-1])]


def skirt(ring, k, out, up):
    """Adds the points where the hood's skirt ends on the edge of the cut in the fuselage, `out` and `up` off it."""
    rim = [(s, h[2][0], h[2][1]) for s, h in cockpit_rings()[1:-1]]
    st = s0 = ring[0].y - Y(0)
    for _ in range(5):
        x, z = (float(np.interp(st, *zip(*[(q[0], q[i]) for q in rim]))) for i in (1, 2))
        st = min(s0 + k * (ring[0].z - z), 7.6)
    return [Vector((x + out, Y(st), z + up))] + ring + [Vector((-x - out, Y(st), z + up))]


def canopy_shell(name, cols, heights, glass, corners, tip=None, front=None, skirted=False, open_bays=()):
    """A canopy part with real thickness. cols: (crown station, rake, thickness); glass(i): the bay behind column i is
    glazed; corners: {(bay, row): which end of the bay the metal is at} for the rounded corners of the panes; tip /
    front: a point the outside runs out to; skirted: down to the cut in the fuselage. The inside is black, or glass.
    open_bays: bays left out, for a part of its own to fill."""
    bm = bmesh.new()
    names = [GREY, GLASS, COCKPIT]
    out, inn = [hood_ring(s, k, heights) for s, k, t in cols], [hood_ring(s, k, heights, t) for s, k, t in cols]
    if skirted:
        out = [skirt(q, c[1], .003, 0) for q, c in zip(out, cols)]
        inn = [skirt(q, c[1], -.02, .004) for q, c in zip(inn, cols)]
        # rear corner flush with the spine behind it (first full ring), or the cut's black end face shows
        x, z = cockpit_rings()[-1][1][2]
        for q, sx in ((out[-1][1], 1), (out[-1][-2], -1)):
            q.x, q.z = sx * x, z + .001
    out, inn = ([[bm.verts.new(p) for p in q] for q in grid] for grid in (out, inn))
    n, lo = len(out[0]), len(corners) and min(r for _, r in corners)

    def face(vs, m):
        bm.faces.new(vs).material_index = m
    for grid, metal in ((out, 0), (inn, 2)):
        for i in range(len(cols) - 1):
            if i in open_bays:
                continue
            for j in range(n - 1):
                row = min(j, n - 2 - j)
                a, b, c, d = grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]
                if not glass(i) or row < lo:
                    face((a, b, c, d), metal)
                elif (i, row) in corners:
                    quad = [a, b, c, d] if j < n / 2 else [d, c, b, a]   # low front, low rear, high rear, high front
                    f, g, h, e = quad if corners[(i, row)] == 0 else (quad[1], quad[0], quad[3], quad[2])
                    # f: the metal's corner, g along the rail, e up the frame, h in the glass
                    m = bm.verts.new(f.co + .3 * (g.co - f.co) + .3 * (e.co - f.co))
                    face((f, g, m, e), metal)
                    face((g, h, e, m), 1)
                else:
                    face((a, b, c, d), 1)
    for i, j in [(i, j) for i in range(len(cols) - 1) if i not in open_bays for j in (0, n - 1)]:
        face((out[i][j], out[i + 1][j], inn[i + 1][j], inn[i][j]), 2)
    for i, pt in ((0, front), (len(cols) - 1, tip)):
        if min(i, len(cols) - 2) in open_bays:
            continue
        if pt is None:
            for j in range(n - 1):
                face((out[i][j], out[i][j + 1], inn[i][j + 1], inn[i][j]), 0)
            continue
        v = bm.verts.new(pt)
        w = bm.verts.new(pt.lerp(sum((q.co for q in inn[i]), Vector()) / n, .15))   # its own tip inside: a shared one breaks cuts
        for j in range(n - 1):
            face((out[i][j], out[i][j + 1], v), 0)
            face((inn[i][j], inn[i][j + 1], w), 2)
        for j in (0, n - 1):
            face((out[i][j], inn[i][j], w, v), 2)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    return lpj.mesh_object(name, bm, names, 'Body', smooth_deg=SMOOTH)


IRST_SCALE = 1.0                                               # of the reference's size


def frame_bar(heights, s1, s2, k=0.0, down=.03, skirted=False):
    """A frame across the glazing as a closed bar of four-sided faces, s1-s2 wide along the hood and `down` deep, so
    it looks as wide from every side. Its top is level with the glass, so nothing stands out of the canopy; its sides
    show through the panes. k: the rake of its plane; skirted: it runs on down to the cut in the fuselage."""
    rings = []
    for t, out, z in ((down, -.022, .004), (0, .003, 0)):
        for s in (s1, s2):
            q = hood_ring(s, k, heights, t)
            rings.append(skirt(q, k, out, z) if skirted else q)
    bm = bmesh.new()
    a1, a2, b1, b2 = ([bm.verts.new(p) for p in q] for q in rings)
    black = []
    for j in range(len(a1) - 1):
        bm.faces.new((b1[j], b1[j + 1], b2[j + 1], b2[j]))            # top
        bm.faces.new((a1[j], a1[j + 1], b1[j + 1], b1[j]))            # side towards the nose
        bm.faces.new((a2[j], a2[j + 1], b2[j + 1], b2[j]))            # side towards the tail
        black.append(bm.faces.new((a1[j], a2[j], a2[j + 1], a1[j + 1])))  # underside, black like the frame's inside
    for j in (0, len(a1) - 1):
        bm.faces.new((a1[j], a2[j], b2[j], b1[j]))                    # ends, at the fuselage
    for f in black:
        f.material_index = 1
    return lpj.mesh_object(f'FrameBar{next(PART)}', bm, [GREY, COCKPIT], 'Body', smooth_deg=SMOOTH)


def add_bars(ob, bars):
    """Joins frame bars to their canopy part and notes their points, which slim.py must not move."""
    for b in bars:
        pin(b)
    join(ob, bars)


def canopy():
    # windscreen: a grey lip up to the blunt front edge of the glass, then glass down to the hull, then the fixed bow
    ws = [(4.17, 0, .012), (4.5, 0, .012), (4.85, .2, .012), (5.165, .45, .015), (WS_BAR[0], BOW, .025), (WS_BAR[1], BOW, .025)]
    ob = canopy_shell('Windscreen', ws, (.07,), lambda i: i < 4, {}, front=Vector((0, Y(3.97), 1.02)), open_bays=(4,))
    add_bars(ob, [frame_bar((.07,), *WS_BAR, k=BOW)])
    # hood: its bow, glass, the bar behind the seat (6.54-6.606), glass, its rear frame
    r = CORNER
    cs = [(HOOD_BAR[0], BOW, .025), (HOOD_BAR[1], BOW, .025), (HOOD_BAR[1] + r, .47, .02), (5.66, .3, .02), (5.95, .1, .02), (6.25, 0, .02),
          (DIVIDER[0] - r, 0, .02), (DIVIDER[0], 0, .025), (DIVIDER[1], 0, .025), (DIVIDER[1] + r, 0, .02), (6.95, 0, .02), (7.29 - r, 0, .02),
          (7.29, 0, .02), (7.45, 0, .02), (7.6, 0, .02)]
    ob = canopy_shell('Canopy', cs, (RAIL, RAIL + r), lambda i: 0 < i < 12 and i != 7, {(11, 2): 1},                        # no rounded corners at a bar: they widen its ends
                      skirted=True, open_bays=(0, 7))     # bays 0 and 7 are the bars'
    add_bars(ob, [frame_bar((RAIL, RAIL + r), *HOOD_BAR, k=BOW, skirted=True),        # both move with the hood
                  frame_bar((RAIL, RAIL + r), *DIVIDER, skirted=True)])
    # three mirrors inside the front bow, and the bracket the lifting strut holds on to
    fit = [lpj.plate(f'CanopyFit{next(PART)}', [(sx * x, Y(5.47 + .52 * (1.62 - z)), z) for x, z in q], .015, normal=(0, 1, 0), mat=METAL_DARK, collection='Body')
           for sx, q in ((1, ((.10, 1.615), (-.10, 1.615), (-.09, 1.65), (.09, 1.65))), (1, ((.37, 1.33), (.335, 1.33), (.25, 1.51), (.285, 1.53))),
                         (-1, ((.37, 1.33), (.335, 1.33), (.25, 1.51), (.285, 1.53))))]
    fit.append(lpj.loft(f'CanopyFit{next(PART)}', [[Vector((sx * .03, Y(s), z)) for sx, z in ((-1, z0), (1, z0), (1, 1.655), (-1, 1.655))]
                                     for s, z0 in ((7.25, 1.55), (7.33, 1.55))], COCKPIT, 'Body'))
    join(ob, fit)
    # it swings up 30 deg (from a photo of the open canopy) about the reference's hinge pin, right behind the rear glass
    lpj.make_surface(ob, (.19, Y(7.5), 1.365), (-.19, Y(7.5), 1.365), 'canopy', kind='canopy', sign=-1.0, range_deg=30)
    # lifting strut on the centreline, from a housing on the deck: as the hood opens, its rod runs out 15 cm (the
    # angle changes by only 1 deg, so it slides along the line between the eye's two places)
    eye = Vector((0, Y(7.28), 1.565))
    lpj.tube('StrutHousing', (0, Y(6.70), 1.155), (0, Y(7.04), 1.395), .06, .036, 6, SEAT, 'Body')
    rod = lpj.tube('canopyStrut', (0, Y(6.76), 1.197), eye, .019, None, 6, CHROME, 'Body')
    d = eye - Vector((0, Y(7.5), 1.365))
    a = math.radians(30)
    move = Vector((0, d.y * math.cos(a) + d.z * math.sin(a) - d.y, -d.y * math.sin(a) + d.z * math.cos(a) - d.z))
    lpj.make_surface(rod, (.1, Y(6.76), 1.197), (-.1, Y(6.76), 1.197), 'canopyStrut', kind='canopy', sign=1.0, range_deg=math.degrees(1))
    rod['lpa_slide'] = [move.x, move.z, -move.y]
    # the metal fairing behind the hood stays on the spine
    canopy_shell('CanopyFairing', [(7.603, 0, .012), (7.8, 0, .012), (8.1, 0, .01)], (RAIL, RAIL + r), lambda i: False, {},
                 tip=Vector((0, Y(8.25), 1.485)))
    # ejection seat with its headrest
    seat = lpj.plate('Seat', [(-.23, Y(6.18), .75), (.23, Y(6.18), .75), (.2, Y(6.42), 1.60), (-.2, Y(6.42), 1.60)], 0.14,
                     normal=(0, 1, 0), mat=SEAT, collection='Body')

    def box(name, secs, mat):                                   # secs: s, half width low, high, z low, z high; x: centre
        lpj.loft(name, [[Vector((x + sx * w, Y(s), z)) for sx, w, z in ((-1, a, zl), (1, a, zl), (1, b, zh), (-1, b, zh))]
                        for s, x, a, b, zl, zh in secs], mat, 'Body', smooth_deg=20)
    box('Headrest', [(6.19, 0, .16, .13, 1.40, 1.62), (6.27, 0, .19, .15, 1.38, 1.68), (6.5, 0, .19, .15, 1.38, 1.68)], SEAT)
    # coaming, instrument panel under it, head-up display on it, a console along either side
    box('Coaming', [(4.55, 0, .26, .16, 1.05, 1.13), (4.85, 0, .33, .22, 1.08, 1.24), (5.22, 0, .36, .25, 1.10, 1.31)], COCKPIT)
    box('Panel', [(5.13, 0, .33, .33, .75, 1.12), (5.19, 0, .33, .33, .75, 1.12)], PANEL)
    box('PanelTop', [(5.225, 0, .33, .235, 1.12, 1.295), (5.232, 0, .32, .225, 1.13, 1.285)], PANEL)
    box('HUD', [(4.92, 0, .08, .07, 1.24, 1.33), (5.16, 0, .08, .07, 1.28, 1.35)], PANEL)
    for n, sx in (('L', 1), ('R', -1)):
        box('Console_' + n, [(5.25, sx * .31, .06, .06, .75, 1.0), (6.35, sx * .31, .06, .06, .75, 1.0)], PANEL)
    # infrared sensor ball, right of the centreline ahead of the windscreen, on its fairing
    # (measured: a glass dome of 16 cm radius; the fairing leans in to the windscreen as it tapers)
    def ring(n, s, x, z, rx, rz):
        return [Vector((x + rx * math.cos(a), Y(s), z + rz * math.sin(a))) for a in [k * math.tau / n for k in range(n)]]
    dome = [ring(12, s, -.279, 1.112, r, r) for s, r in ((3.971, 0), (3.99, .078), (4.04, .131), (4.125, .157))]
    seated = Vector((-.2, Y(4.77), .98))                       # where its tail meets hull and windscreen; it shrinks towards this

    def placed(rings):
        return [[seated + (p - seated) * IRST_SCALE for p in q] for q in rings]
    loft_mats('IRST_Ball', placed(dome), lambda i, j: GLASS, smooth=50, caps=(True, False))
    rear = [ring(12, *r) for r in ((4.125, -.279, 1.112, .157, .157), (4.14, -.279, 1.112, .158, .158), (4.4, -.279, 1.115, .163, .17), (4.5, -.262, 1.11, .143, .167),
                                   (4.6, -.245, 1.105, .12, .153), (4.7, -.225, 1.10, .098, .134), (4.77, -.205, 1.10, .055, .09))]
    for q in rear[2:]:                                         # its outer side drops almost straight on to the shoulder
        q[7], q[8] = q[6] + Vector((-.006, 0, -.08)), q[6] + Vector((.02, 0, -.16))
    pod = lpj.loft('IRST_Fairing', placed(rear), GREY, 'Body', smooth_deg=50)
    # the hull swells up to a shoulder that carries it, steep on the outer side (sections of the reference)
    swell = [[Vector((x, Y(s), z)) for x, z in q + ((-.10, q[3][1]), (-.10, .77), (-.3, .74))] for s, q in (
        (3.9, ((-.47, .79), (-.42, .86), (-.365, .925), (-.30, .962))),
        (4.0, ((-.485, .79), (-.44, .90), (-.405, .965), (-.35, .998))), (4.1, ((-.53, .79), (-.48, .92), (-.452, 1.0), (-.425, 1.024))),
        (4.3, ((-.53, .80), (-.485, .91), (-.44, 1.03), (-.42, 1.05))), (4.4, ((-.535, .80), (-.49, .94), (-.447, 1.05), (-.41, 1.09))),
        (4.5, ((-.54, .85), (-.50, .90), (-.44, .985), (-.395, 1.08))), (4.6, ((-.53, .87), (-.49, .92), (-.40, 1.02), (-.35, 1.09))),
        (4.72, ((-.5, .89), (-.45, .96), (-.37, 1.05), (-.32, 1.075))))]
    swell = [[Vector((p.x, q.y, p.z)) if j < 2 else q for j, (p, q) in enumerate(zip(a, b))] for a, b in zip(swell, placed(swell))]
    swell.insert(0, [Vector((x, Y(3.74), z)) for x, z in ((-.46, .76), (-.40, .818), (-.34, .862), (-.27, .90), (-.10, .945), (-.10, .77), (-.3, .74))])
    lpj.loft('IRST_Shoulder', swell, GREY, 'Body', smooth_deg=60)
    lpj.loft('IRST_Step', placed([[Vector((-.285 + sx * w, Y(s), z)) for sx, z in ((-1, .9), (1, .9), (1, t), (-1, t - .01))]
                                  for s, w, t in ((3.84, .006, .945), (3.875, .045, .985), (3.935, .045, 1.005))]), GREY, 'Body', smooth_deg=20)
    # The windscreen makes room for it: its glass ends at a straight edge beside the fairing, a metal strip fills the gap
    # between them, and neither glass nor fairing runs on inside the other.
    glass = bpy.data.objects['Windscreen']
    bm = bmesh.new()
    for v in glass.data.vertices:
        q = glass.matrix_world @ v.co                          # 3 cm inside the glass, so that the tail reaches into it
        bm.verts.new(q + (Vector((0, q.y, 1.0)) - q).normalized() * .03)
    out = bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    inside = lpj.mesh_object('Windscreen_Volume', bm, [INTERIOR], 'Body')
    edge = [(-.095, 4.05), (-.095, 4.465), (-.11, 4.508), (-.142, 4.533), (-.7, 4.56), (-.7, 4.05)]
    room = lpj.loft('Glass_Cut', placed([[Vector((x, Y(s), z)) for x, s in edge] for z in (.8, 1.7)]), GREY, 'Body')
    cut(glass, pod, keep=True)                                 # before the split: the other way round the solver drops the glass
    strip = glass.copy()
    strip.data = glass.data.copy()
    bpy.data.collections['Body'].objects.link(strip)
    cut(strip, room, keep=True, operation='INTERSECT')
    cut(glass, room)
    strip.data.materials.clear()
    strip.data.materials.append(bpy.data.materials[GREY])
    for f in strip.data.polygons:
        f.material_index = 0
    cut(pod, inside)
    if len(glass.data.vertices) < 100:
        raise RuntimeError('the cuts lost the windscreen')
    join(glass, [strip])
    for o in (glass, pod):                                     # the cuts' rims are sharp, or their walls smear over the glass
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-4)
        for e in bm.edges:
            f = e.link_faces
            e.smooth = len(f) == 2 and f[0].material_index == f[1].material_index and e.calc_face_angle(4) < math.radians(35)
        bm.to_mesh(o.data)
        bm.free()
    # Seen through the glass: the gold sensor head with its dark lens, on a dark plate that closes the fairing behind.
    head = [ring(8, s, -.279, 1.112, r, r) for s, r in ((4.035, .04), (4.02, .046), (4.03, .075), (4.07, .096), (4.121, .096), (4.121, .15))]
    loft_mats('IRST_Sensor', placed(head), lambda i, j: '#c08a2e' if i in (1, 2, 3) else '#14171a', smooth=40, caps=(True, False))
    return seat


# ---------------------------------------------------------------- nacelles
NAC_N = 24
NAC_BOX = [  # square part, up to the bend: s, centre x, z, width, height, lower corner radius (m), inward lean deg
    (11.25, 1.068, -.33, .817, 1.04, .03, 7.9), (11.55, 1.084, -.34, .833, 1.08, .035, 7.7), (12.0, 1.11, -.34, .86, 1.12, .05, 7.5),
    (12.75, 1.135, -.335, .90, 1.12, .10, 7.0), (13.5, 1.162, -.32, .965, 1.12, .27, 6.0)]
NAC = [  # round part: s, centre x, z, width, height, corner radius (fraction) upper, lower, lean
    (14.1, 1.182, -.30, 1.02, 1.135, .3, 1, 4.0), (14.8, 1.203, -.27, 1.08, 1.16, .5, 1, 1.5), (15.5, 1.205, -.18, 1.16, 1.30, 1, 1, 0),
    (16.0, 1.21, -.115, 1.20, 1.41, 1, 1, 0), (17.0, 1.21, -.085, 1.26, 1.43, 1, 1, 0), (18.3, 1.21, -.085, 1.255, 1.37, 1, 1, 0),
    (19.05, 1.21, -.085, 1.25, 1.29, 1, 1, 0)]
LIP = (1.062, -.311, .805, .955, 8.1)                       # outer edge of the opening: centre x, z, width, height, lean
DUCT = [(11.5, 1.078, -.382, .708, .797, 7.0), (13.0, 1.155, -.42, .71, .80, 7.0)]   # the intake: a square tube down the ramp, then straight to a flat wall: s, centre x, z, width, height, lean
JET = ((19.95, 1.204, -.10, .47), (19.2, 1.209, -.087, .53))   # nozzle inside: throat and flat end wall: s, centre x, z, radius


def box_ring(w, h, r_top, r_low, mid=0.0):
    """Upright rounded box about (0, 0) in shape_ring order with its points where a box needs them: four on
    every corner, the rest along the sides; mid = height of the middle side point."""
    hw, hh = .5 * w, .5 * h

    def right(r, sz):                                           # centre line, corner, half way down the side
        a = [math.radians(d) for d in (90, 60, 30, 0)]
        c = [(hw - r + r * math.cos(t), sz * (hh - r + r * math.sin(t))) for t in a]
        return [(0.0, sz * hh)] + c + [(hw, .5 * (c[-1][1] + mid))]
    half = right(r_top, 1) + [(hw, mid)] + right(r_low, -1)[:0:-1]
    return half + [(0.0, -hh)] + [(-x, z) for x, z in reversed(half[1:])]


def place(pts, cx, cz, deg):
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return [(cx + x * c - z * s, cz + x * s + z * c) for x, z in pts]


def lean(cx, cz, w, h, r, deg):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return [(cx + x * c - z * s, cz + x * s + z * c) for x, z in lpj.shape_ring(w, h, (r,) * 4, NAC_N)]


def plain_inside(ob, skins, ducts, jets):
    """Fewer faces where lpj.nacelle makes full rings: flat end walls right behind the last duct section, single
    corners in the square intake, and a nozzle of half as many petals as the engine has sides."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    n, at = NAC_N, lambda ring, i: bm.verts[ring * NAC_N + i % NAC_N]
    into, out = skins, skins + ducts + 3                         # first ring of the intake's and of the nozzle's inside
    goal = {}
    for i in range(n):
        for last in (into + ducts, out + jets):                  # lip ring, sections, then two rings of the end wall
            for extra in (1, 2):
                goal[at(last + extra, i)] = at(last, i)
    for ring in [skins - 3, skins - 2, skins - 1] + list(range(out, out + jets + 3)):
        for i in range(1, n, 2):
            goal[at(ring, i)] = at(ring, i - 1)
    for a in goal:                                               # chains end where they lead
        while goal[a] in goal:
            goal[a] = goal[goal[a]]
    square = [at(ring, i) for ring in range(into, into + ducts + 1) for i in range(n)]
    bmesh.ops.weld_verts(bm, targetmap=goal)
    bmesh.ops.remove_doubles(bm, verts=square, dist=.006)
    square = [v for v in square if v.is_valid]
    inside = [f for f in bm.faces if f.material_index == 1 and f.calc_center_median().y < Y(15)]
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(3), verts=square, edges=list({e for f in inside for e in f.edges}), delimit={'MATERIAL'})
    bm.to_mesh(ob.data)
    bm.free()


def dark_bay_wall(ob):
    """The engine's outer wall lines the inboard side of the open wheel bay, inside the housing: paint it dark."""
    m = bpy.data.materials[DARK]
    if m.name not in ob.data.materials:
        ob.data.materials.append(m)
    slot = ob.data.materials.find(m.name)
    for f in ob.data.polygons:
        c = ob.matrix_world @ f.center
        n = ob.matrix_world.to_3x3() @ f.normal
        if 13.4 < c.y + 10.92 < 15.6 and abs(c.x) > 1.55 and c.z > -.1 and n.x * c.x > .7 * abs(c.x):
            f.material_index = slot


def nacelles():
    cx, cz, w, h, d = LIP
    knee = -.221                                             # the raked side edge meets the upright lower lip here
    outer, inner = box_ring(w, h, .01, .035, knee), box_ring(w - .09, h - .066, .003, .003, knee)
    lip = [round(min(10.476 - 2.196 * u - .065 * x, 10.962), 4) for x, u in inner]
    outer, inner = place(outer, cx, cz, d), place(inner, cx, cz, d)
    st = [{'s': max(lip), 'pts': outer}]
    st += [{'s': s, 'pts': place(box_ring(w, h, .01, r), x, z, d)} for s, x, z, w, h, r, d in NAC_BOX]
    st += [{'s': s, 'pts': place(lpj.shape_ring(w, h, (r1, r2, r2, r1), NAC_N), x, z, d)} for s, x, z, w, h, r1, r2, d in NAC]
    duct = [{'s': s, 'pts': place(box_ring(w, h, .003, .003), x, z, d)} for s, x, z, w, h, d in DUCT]
    st[-1]['mat'] = METAL
    st += [{'s': 19.47, 'pts': lean(1.208, -.088, 1.22, 1.22, 1, 0), 'mat': METAL},
           {'s': 19.96, 'pts': lean(1.204, -.10, 1.185, 1.185, 1, 0), 'mat': METAL},
           {'s': 20.636, 'pts': lean(1.20, -.11, 1.14, 1.14, 1, 0)}]
    jet = [{'s': s, 'pts': lean(x, z, 2 * r, 2 * r, 1, 0)} for s, x, z, r in JET]
    left = lpj.nacelle('Nacelle_L', st, n=NAC_N,
                       intake={'inner': inner, 'lip_s': lip, 'duct': duct, 'depth': DUCT[-1][0] - max(lip) + .1, 'face': 1, 'spinner': 0},
                       nozzle={'lip': .016, 'depth': 20.636 - JET[-1][0] + .1, 'duct': jet, 'face': 1, 'cone': 0}, mat=GREY, dark=DARK)
    plain_inside(left, len(st), len(duct), len(jet))
    # petals: flat facets in two tones, outside and inside down to the throat
    me = left.data
    names = [m.name for m in me.materials]
    for m in (PETAL, PETAL_IN, METAL_DARK):
        me.materials.append(lpj.material(m))
    axis = Vector((1.203, 0, -.103))
    for p in me.polygons:
        p.use_smooth = True
        c = p.center
        if c.y < Y(19.97):
            continue
        p.use_smooth = False
        a = math.atan2(c.z - axis.z, c.x - axis.x)
        odd = int((a + math.tau) / math.tau * NAC_N / 2) % 2
        if names[p.material_index] == METAL and c.y < Y(20.6):
            p.material_index = len(names) if odd else len(names) + 2
        elif names[p.material_index] == DARK and odd:
            p.material_index = len(names) + 1
    me.set_sharp_from_angle(angle=math.radians(SMOOTH))
    lpj.mirror_object(left)


GEARBOX = [  # s, radius: the engine's accessory gearbox, a straight spindle half sunk into the nacelle's lower outer side
    (13.72, .028), (13.86, .055), (14.0, .076), (14.2, .108), (14.4, .131), (14.6, .148), (14.8, .154), (15.0, .154),
    (15.2, .148), (15.4, .129), (15.6, .106), (15.8, .079), (16.0, .053), (16.18, .028)]
GEARBOX_AXIS = [(13.64, 1.525, -.795), (13.8, 1.507, -.776), (14.0, 1.480, -.757), (14.2, 1.467, -.744), (15.8, 1.467, -.746),
                (16.29, 1.484, -.750)]                      # s, x, z: straight, the tips bent out to stay on the skin
GEARBOX_ENDS = (13.64, 16.29)


def gearboxes():
    arc = [math.radians(54 - 25.4 * k) for k in range(10)]       # only the side that shows; one point closes it inside

    def ring(s, r):
        x0, z0 = (lpj.interp([(p[0], p[k]) for p in GEARBOX_AXIS], s) for k in (1, 2))
        out = [Vector((x0 + r * math.cos(a), Y(s), z0 + r * math.sin(a))) for a in arc]
        return out + [Vector((x0 - .5 * r, Y(s), z0 + .5 * r))]
    rings = [ring(GEARBOX_ENDS[0], .0)] + [ring(s, r) for s, r in GEARBOX] + [ring(GEARBOX_ENDS[1], .0)]
    lpj.mirror_object(lpj.loft('Gearbox_L', rings, GREY, 'Body', smooth_deg=50))


LOUVRE = {'n': 12, 's': (11.532, 11.495), 'x': (.780, 1.484), 'dx': .0052, 'pitch': .0998, 'plate': .080,
          'proud': (.002, .007), 'thick': .008, 'pocket': .075, 'open': 36}


def louvres():
    """The slatted auxiliary air doors under each intake: a dark pocket cut into the intake floor and 12 plates per
    side over it, each a surface of its own on the 'louvres' channel. A plate hinges on its front edge and swings its
    rear edge up into the pocket. Su-33WT only has them shut: hinge side and angle are estimates."""
    from mathutils.bvhtree import BVHTree
    nac, q = bpy.data.objects['Nacelle_L'], LOUVRE
    me = nac.data
    skin = BVHTree.FromPolygons([v.co for v in me.vertices], [p.vertices for p in me.polygons])

    def at(side, i, ds, off, wide=0.0):                          # a point under the skin: slat i, ds aft of its front edge
        x = q['x'][side] + q['dx'] * i + (wide if side else -wide)
        y = Y(q['s'][side] + q['pitch'] * i + ds)
        hit = skin.ray_cast(Vector((x, y, -3)), Vector((0, 0, 1)))[0]
        return Vector((x, y, hit.z - off))

    def solid(name, rows, mat, collection):                      # rows of 4 (closed rings), capped
        bm = bmesh.new()
        rows = [[bm.verts.new(v) for v in r] for r in rows]
        for a, b in zip(rows, rows[1:]):
            for k in range(4):
                bm.faces.new((a[k], a[k - 1], b[k - 1], b[k]))
        bm.faces.new(rows[0])
        bm.faces.new(rows[-1])
        return lpj.mesh_object(name, bm, mat, collection)

    # the pocket: a little wider inside than at the mouth
    ends = [(0, -.006, -.012)] + [(k, 0, 0) for k in (3, 6, 9)] + [(q['n'] - 1, q['plate'] + .008, q['plate'] + .014)]
    cutter = solid('Louvre_Cut', [[at(0, i, d, .03, .009), at(1, i, d, .03, .009), at(1, i, e, -q['pocket'], .018),
                                   at(0, i, e, -q['pocket'], .018)] for i, d, e in ends], DARK, 'Body')
    cut(nac, cutter)
    dark_bay_wall(nac)
    lpj.mirror_object(nac)

    lo, hi = q['proud']
    for i in range(q['n']):
        plate = solid(f'Louvre_{i + 1}', [[at(0, i, d, off), at(1, i, d, off), at(1, i, d, off - q['thick']), at(0, i, d, off - q['thick'])]
                                          for d, off in ((0.0, lo), (q['plate'], hi))], GREY, 'Body')
        pair(plate, at(0, i, 0, lo - q['thick']), at(1, i, 0, lo - q['thick']), f'louvre{i + 1}', control='louvres',
             signs=(1.0, 1.0), range_deg=q['open'])


HULL = {}                                                   # 'tree': the uncut hull, once nose_bay() has opened it


def hull_ray(origin, direction):
    """First hit on the finished fuselage loft, before the nose bay is cut into it: (point, outward normal)."""
    t = HULL.get('tree')
    if t is None:
        bm = bmesh.new()
        bm.from_mesh(bpy.data.objects['Fuselage'].data)
        from mathutils.bvhtree import BVHTree
        t = BVHTree.FromBMesh(bm)
        HULL['last'] = t
        bm.free()
    d = Vector(direction).normalized()

    def cast(o, d=d):
        p, n, _, _ = t.ray_cast(Vector(o), Vector(d).normalized(), 9)
        if p is None:
            return None, None
        return p, (n if n.dot(Vector(d)) < 0 else -n)
    return cast(origin) if origin is not None else cast


def refuelling_probe():
    """Stowed probe left of the windscreen: head and barrel half sunk in a dark recess, the arm's cover behind."""
    cast = hull_ray(None, (0, 0, 1))
    a0 = math.radians(45)

    def skin(s, w, off):                                        # w: metres across the recess, off: proud of the skin
        a = a0 + w / .66
        d = Vector((math.cos(a), 0, math.sin(a)))
        p, n = cast(Vector((0, Y(s), .35)) + d * 2, -d)
        return p + d * off

    def patch(name, rows, off, mat):
        rings = []
        for s, w, *o in rows:
            off = o[0] if o else off
            ps = [skin(s, w * u, off) for u in (-1, -.5, 0, .5, 1)]
            rings.append(ps + [skin(s, w * u, -.03) for u in (1, .5, 0, -.5, -1)])
        return lpj.loft(name, rings, mat, 'Body')
    patch('Probe_Recess', [(3.93, .03), (4.0, .065), (4.12, .085), (4.21, .09), (4.3, .09), (4.38, .09), (4.46, .09), (4.55, .09), (4.64, .09)], .012, '#2b2b29')
    patch('Probe_Cover', [(4.60, .098, .036), (4.69, .098, .030), (4.77, .096, .024), (4.84, .092, .018), (4.89, .055, .014)], .02, GREY)
    rings = []
    for s, r, o in ((3.97, .018, .012), (4.02, .044, .012), (4.09, .055, .012), (4.20, .055, .012), (4.215, .068, .012), (4.27, .068, .010),
                    (4.285, .058, .010), (4.64, .058, -.030)):          # the barrel dives under the cover
        c = skin(s, 0, o)
        rings.append([c + Vector((r * math.cos(k * math.pi / 4), 0, r * math.sin(k * math.pi / 4))) for k in range(8)])
    loft_mats('Refuel_Probe', rings, lambda i, j: METAL_DARK if i < 3 else METAL, smooth=40)


# ---------------------------------------------------------------- measured panels
class Rows:
    """Edges and thickness of one lifting part, from measure.json, linear along the span."""

    def __init__(self, key, clip=None):
        self.clip = clip
        self.c = M['panels']['cuts']
        self.r = sorted(M['panels'][key])

    def at(self, x):
        r = self.r
        i = min(max(sum(1 for q in r if q[0] <= x), 1), len(r) - 1)
        a, b = r[i - 1], r[i]
        f = (x - a[0]) / (b[0] - a[0])
        return a, b, f

    def le(self, x):
        a, b, f = self.at(x)
        return a[1] + (b[1] - a[1]) * f

    def te(self, x):
        if self.clip:                                            # raked tip: two exact edges, a true corner
            return min(g(x) for g in self.clip)
        a, b, f = self.at(x)
        return a[2] + (b[2] - a[2]) * f

    def z(self, x, s):
        a, b, f = self.at(x)
        u = (s - self.le(x)) / max(self.te(x) - self.le(x), 1e-6)
        v = [[float(np.interp(u, self.c, [t[k] for t in row[3]])) for k in (0, 1)] for row in (a, b)]
        return [v[0][k] + (v[1][k] - v[0][k]) * f for k in (0, 1)]


def mpanel(name, rows, spans, s0=None, s1=None, us=(0, .3, .65, 1), fin=False, coll='Body', mat=GREY, low=None):
    """Panel through measured thickness: spans = span coordinates, s0(x), s1(x) = front and rear edge
    (None: the leading / trailing edge, closed to one vertex); low = (front, rear) where the lower skin's
    edges differ, for a slanted end face."""
    rings = []
    for x in spans:
        a, b = (s0 or rows.le)(x), (s1 or rows.te)(x)
        a2, b2 = (f(x) if f else e for f, e in zip(low or (None, None), (a, b)))
        up, lo = [], []
        for u in us:
            s, t = a + (b - a) * u, a2 + (b2 - a2) * u
            z1, z0 = rows.z(x, s)[0], rows.z(x, t)[1]
            if (u == 0 and s0 is None) or (u == 1 and s1 is None):
                z1 = z0 = .5 * (z1 + z0)
            up.append((s, z1))
            lo.append((t, z0))
        P = (lambda s, z: Vector((z, Y(s), x))) if fin else (lambda s, z: Vector((x, Y(s), z)))
        rings.append([P(*p) for p in up] + [P(*p) for p in reversed(lo)])
    return lpj.loft(name, rings, mat, coll)


def hinge(rows, x, s, fin=False):
    z = .5 * sum(rows.z(x, s))
    return (z, Y(s), x) if fin else (x, Y(s), z)


flip = lambda p: (-p[0], p[1], p[2])


def pair(ob, a, b, base, parent=None, **kw):
    """Left surface and its mirror as <base>Left / <base>Right."""
    r = lpj.mirror_object(ob, name=ob.name + '_mir')
    sg = kw.pop('signs', None)
    cl = kw.pop('controls', None)
    out = []
    for o, side, nm, f, i in ((ob, 'L', 'Left', lambda p: p, 0), (r, 'R', 'Right', flip, 1)):
        k = dict(kw)
        if sg:
            k['sign'] = sg[i]
        if cl:
            k['control'] = cl[i]
        o = lpj.make_surface(o, f(a), f(b), base + nm, side=side, **k)
        if parent:
            o['lpa_sweep_parent'] = parent + nm
        out.append(o)
    return out


X_FOLD, X_BREAK, X_SLAT, X_TIP = 3.55, 5.35, 6.68, 7.25
G = .008
H_SLAT = ray_line(2.33, 12.183, .7963)
H_FLAP = ray_line(2.23, 15.45, .355)
FLAP_UP = ray_line(2.3, 16.153, .2903)                      # front and rear flap segment meet here on the upper skin
FLAP_LOW = ray_line(2.3, 15.853, .3203)                     # and here below: the rear one's nose tucks under the front one
FLAP_DEG = (20, 20)                                         # front segment, rear segment on top of it (estimated)


def about(a, b, deg):
    """Rotation about the line a-b, + = trailing edge down for a line that runs outboard on the left wing."""
    a, b = Vector(a), Vector(b)
    return Matrix.Translation(a) @ Matrix.Rotation(math.radians(-deg), 4, (b - a).normalized()) @ Matrix.Translation(-a)


def one_hinge(first, second):
    """The single hinge line whose one turn does what `second` riding on `first` does ((a, b, deg) each).
    The sim lets a surface ride on one parent only, and an outer flap's rear segment already rides on the
    folding wing. The two flap hinges are nearly parallel, so this is exact up and fully down and within
    a centimetre between. Returns (a, b, deg)."""
    m = about(*first) @ about(*second)
    ax, ang = m.to_quaternion().to_axis_angle()
    ax = Vector(ax)
    if ax.x < 0:
        ax, ang = -ax, -ang
    p = Vector(second[0])
    t = m @ p - p
    t -= ax * t.dot(ax)                                         # drop the slide along the axis (millimetres)
    c = p + .5 * t + ax.cross(t) / (2 * math.tan(ang / 2))
    return c, c + ax * (Vector(second[1]) - p).dot(ax), abs(math.degrees(ang))


def wing():
    W = Rows('wing')
    inner = mpanel('Wing_Inner_L', W, (2.42, X_FOLD - G), H_SLAT, H_FLAP)
    fold = mpanel('Wing_Fold_L', W, (X_FOLD + G, X_BREAK, X_SLAT), H_SLAT, H_FLAP)
    tip = mpanel('Wing_Tip_L', W, (X_SLAT, X_TIP), None, H_FLAP, us=(0, .12, .35, .65, 1))
    rail = [[Vector((7.33 + r * math.cos(a), Y(s), .314 + 1.95 * r * math.sin(a))) for a in [k * math.pi / 3 for k in range(6)]]
            for s, r in ((14.36, .02), (14.6, .06), (17.6, .078), (17.89, .05))]
    rail = lpj.loft('Rail_L', rail, GREY, 'Body')
    join(fold, [tip, rail])
    slat_i = mpanel('SlatI_L', W, (2.10, X_FOLD - G), None, H_SLAT, us=(0, .25, 1))
    slat_o = mpanel('SlatO_L', W, (X_FOLD + G, X_SLAT - G), None, H_SLAT, us=(0, .25, 1))
    x = SLAT_CUT - G                                          # the fixed wing reaches the slat's rear corner
    for v in inner.data.vertices:
        if abs(v.co.x - 2.42) < 1e-4 and abs(v.co.y - Y(H_SLAT(2.42))) < 1e-4:
            v.co.x, v.co.y = x, Y(H_SLAT(x))
    lpj.mirror_object(inner)
    aft = lambda f: lambda x: f(x) + G
    flaps = {}
    for key, span in (('I', (2.26, X_FOLD - G)), ('O', (X_FOLD + G, X_BREAK - G))):
        flaps[key] = (mpanel(f'Flap{key}_L', W, span, H_FLAP, FLAP_UP, us=(0, .5, 1), low=(H_FLAP, FLAP_LOW)),
                      mpanel(f'FlapRear{key}_L', W, span, aft(FLAP_UP), None, us=(0, .5, 1), low=(aft(FLAP_LOW), None)))
    ail = mpanel('Ail_L', W, (X_BREAK + G, 7.2), H_FLAP, None, us=(0, .4, 1))
    zf = .5 * sum(W.z(X_FOLD, 14.0)) + .10                    # fold hinge on the upper skin
    pair(fold, (X_FOLD, Y(W.le(X_FOLD)), zf), (X_FOLD, Y(W.te(X_FOLD)), zf), 'wingFold', control='fold', signs=(1.0, -1.0), range_deg=126)
    low = lambda x, h: (x, Y(h(x)), W.z(x, h(x))[1] + .01)
    pair(slat_i, low(2.1, H_SLAT), low(X_FOLD, H_SLAT), 'slatInner', kind='slat', range_deg=25)
    pair(slat_o, low(X_FOLD, H_SLAT), low(X_SLAT, H_SLAT), 'slat', 'wingFold', kind='slat', range_deg=25)
    for key, x0, x1, base, parent in (('I', 2.26, X_FOLD, 'flapInner', None), ('O', X_FOLD, X_BREAK, 'flap', 'wingFold')):
        front, rear = flaps[key]
        h1, h2 = ((low(x0, h), low(x1, h), d) for h, d in zip((H_FLAP, FLAP_LOW), FLAP_DEG))
        pair(front, *h1[:2], base, parent, kind='flap', range_deg=h1[2])
        a, b, deg = one_hinge(h1, h2)
        pair(rear, a, b, base + 'Rear', parent, kind='flap', range_deg=deg)
    pair(ail, hinge(W, X_BREAK, H_FLAP(X_BREAK)), hinge(W, 7.2, H_FLAP(7.2)), 'aileron', 'wingFold', kind='aileron', range_deg=20)


STAB_AXIS = 18.875, .345     # s, z of the tailplane's hinge: the top aft corner of the fixed fairing ahead of it


def stab_tongue(rings, deg=(23, 11.5, 0), reach=.025):
    """Round the moving fairing's front about the hinge: its front face swept forward around the axis, into the fixed
    fairing, which it enters by `reach` and a hair inside its skin. A part of that arc stays inside at every angle, so no slot opens at the joint."""
    s0, z0 = STAB_AXIS

    mid = sum((Vector(p) for p in rings[0]), Vector()) / len(rings[0])

    def swept(p, a):
        p = Vector((mid.x + (p[0] - mid.x) * .98, p[1], mid.z + (p[2] - mid.z) * .98))
        r = max(z0 - p.z, 0.0)
        return Vector((p.x, Y(s0 - reach - r * math.sin(a)), p.z + r * (1 - math.cos(a))))
    front = [[swept(p, math.radians(d)) for p in rings[0]] for d in deg] + rings[:1]
    for name, side in (('elevatorLeft', Vector), ('elevatorRight', flip)):      # slim.py keeps these points
        edges = [(Vector(side(a)), Vector(side(b))) for r in front for a, b in zip(r, r[1:] + r[:1])]
        SEAMS.append(((name,), edges, .002))
    return front + rings[1:]
STAB_ROOT = [  # s, inner edge x, its z top / bottom, z top / bottom of the plate, top of the fairing, z top / bottom at x 2.27
    (18.875, 1.838, -.030, -.262, -.012, -.270, .360, -.099, -.260), (19.05, 1.876, -.060, -.250, -.033, -.265, .300, -.101, -.259),
    (19.2, 1.869, -.090, -.230, -.047, -.260, .213, -.104, -.255), (19.4, 1.857, -.133, -.185, -.064, -.255, .087, -.110, -.250),
    (19.6, 1.836, -.148, -.183, -.081, -.247, -.042, -.117, -.243), (19.8, 1.885, -.155, -.180, -.096, -.236, -.088, -.125, -.236),
    (20.0, 1.950, -.155, -.180, -.110, -.228, -.107, -.134, -.226), (20.2, 2.015, -.160, -.185, -.128, -.214, -.125, -.146, -.214),
    (20.4, 2.080, -.165, -.188, -.155, -.198, -.147, -.159, -.201), (20.648, 2.160, -.177, -.182, -.176, -.183, -.176, -.176, -.184)]


def merge_fin(pieces, name):
    """Join a fin's pieces into one object named name: its foot, base, body and tip, welded where they meet."""
    ob = join(pieces[1], [p for p in pieces if p is not pieces[1]])  # pieces[1] is the fin itself
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()
    ob.name = ob.data.name = name
    return ob


def tails():
    C = Rows('canard')
    ob = mpanel('Canard_L', C, (1.91, 3.215), us=(0, .12, .5, 1))
    pair(ob, (1.9, Y(9.72), .355), (3.2, Y(9.72), .373), 'canard', kind='canard', range_deg=20)
    T = Rows('stab', (ray_line(2.3, 20.6501, .1103), ray_line(4.5, 20.6429, -1.724)))
    main = mpanel('Stab_L', T, (2.27, 3.2), us=(0, .12, .5, 1))  # meets its folding tip without a gap
    skin = [sorted((v.co.y, v.co.z) for v in main.data.vertices if abs(v.co.x - 2.27) < 1e-4 and k * (v.co.z + .18) > -1e-3) for k in (1, -1)]
    rings = []                                                   # its thick root and, on it, the fairing that carries on behind the fin
    for s, xi, et, eb, mt, mb, ridge, ot, ob in STAB_ROOT:
        ot, ob = (float(np.interp(Y(s), *zip(*q))) for q in skin)  # flush with the panel's skin, its edge just under it
        ot, ob = max(ot, -.177), min(ob, -.183)
        dive = min(.004, .3 * (ot - ob))
        x1 = max(2.065, xi + .01)
        foot = max(mt, ridge - .055)
        rings.append([Vector((x, Y(s), z)) for x, z in [(xi, et), (x1, mt), (max(2.078, xi + .02), foot), (max(2.115, xi + .03), max(mt, ridge - .012)),
                      (max(2.195, xi + .04), max(mt, ridge - .012)), (max(2.232, xi + .05), max(ot, ridge - .06)), (2.243, ot), (2.271, ot), (2.285, ot - dive), (2.285, ob + dive), (2.271, ob), (max(2.1, xi + .02), mb), (xi, eb)]])
    stub = lpj.loft('StabRoot_L', stab_tongue(rings), GREY, 'Body', smooth_deg=SMOOTH)
    join(main, [stub])
    tip = mpanel('StabTip_L', T, (3.2, 4.364, 4.87), us=(0, .12, .5, 1))
    pair(main, (1.9, Y(STAB_AXIS[0]), STAB_AXIS[1]), (3.2, Y(STAB_AXIS[0]), STAB_AXIS[1]), 'elevator', kind='stabilator',
         controls=('stabilatorLeft', 'stabilatorRight'), range_deg=20)
    pair(tip, (3.2, Y(18.25), -.10), (3.2, Y(20.7), -.10), 'stabFold', 'elevator', control='fold', signs=(1.0, -1.0), range_deg=90)
    F = Rows('fin', (ray_line(1.2, 18.9508, .0972), ray_line(3.1, 19.134, -.087), ray_line(3.6, 18.77, -5.98)))
    fle = ray_line(1.2, 16.0978, .8412)
    h_line = ray_line(.942, 17.949, .3168)
    kink = .76                                                   # below it the rudder's front edge drops upright
    h_r = lambda z: h_line(max(z, kink))
    base = mpanel('FinBase_L', F, (.03, .37), fle, None, us=(0, .12, .5, 1), fin=True)
    for v in base.data.vertices:                                # its hidden foot must not hang into the open wheel bay
        w = base.matrix_world @ v.co
        if w.y < Y(BAY[1]) and w.z < .36:
            v.co.z += .36 - w.z
    fin = mpanel('Fin_L', F, (.37, kink, 2.66), fle, h_r, us=(0, .15, .5, 1), fin=True)
    tip = mpanel('FinTip_L', F, (2.66, 3.1, 3.545, 3.693), None, None, us=(0, .15, .5, 1), fin=True)
    vent = mpanel('Ventral_L', Rows('ventral', (lambda z: 18.543, ray_line(-1.0, 18.2059, 5.396))), (-.2, -.9375, -1.14), None, None, us=(0, .15, .5, 1), fin=True)
    foot = []                                                    # the fin's foot: as wide as the fin is at its thickest, back to the moving fairing
    for s, top in ((17.3, .355), (17.8, .362), (18.4, .362), (18.65, .357), (18.86, .347)):
        low = float(np.interp(s, [b[0] for b in BOOM], [b[3] for b in BOOM])) - .03
        foot.append([Vector((x, Y(s), z)) for x, z in ((2.074, low), (2.074, top - .05), (2.11, top), (2.2, top), (2.24, top - .05), (2.24, low))])
    foot = lpj.loft('FinFoot_L', foot, GREY, 'Body', smooth_deg=SMOOTH)
    names = [o.name for o in (base, fin, tip, foot)]
    mir = {o.name: lpj.mirror_object(o) for o in (base, fin, tip, vent, foot)}
    merge_fin((base, fin, tip, foot), 'Fin_L')                   # the fin is one object per side, welded where its pieces meet
    merge_fin(tuple(mir[n] for n in names), 'Fin_R')
    rud = mpanel('Rudder_L', F, (.37 + G, kink, 2.66 - G), h_r, None, us=(0, .4, 1), fin=True)
    pair(rud, hinge(F, .4, h_line(.4), True), hinge(F, 2.66, h_r(2.66), True), 'rudder', kind='rudder', range_deg=25)


def sec_top(s, x):
    S = M['sections']
    i = min(max(sum(1 for q in S if q['s'] <= s), 1), len(S) - 1)
    a, b = S[i - 1], S[i]
    f = (s - a['s']) / (b['s'] - a['s'])
    za, zb = (float(np.interp(x, *zip(*q['top']))) for q in (a, b))
    return za + (zb - za) * f


BRAKE = [(9.80, .399), (10.1, .46), (10.4, .519), (11.0, .513), (11.5, .508), (12.0, .47), (12.5, .435), (12.94, .394)]   # s, half width
BRAKE_OPEN = 54
HAIR = .003


def airbrake():
    """A hollow panel over a well in the spine, pushed open by one long jack on the centreline, as in the reference."""
    half = lambda s: float(np.interp(s, *zip(*BRAKE)))
    skin = lambda s, x, off=0.0: Vector((x, Y(s), sec_top(s, abs(x)) + off))
    hull = bpy.data.objects['Fuselage']
    tree = BVHTree.FromObject(hull, bpy.context.evaluated_depsgraph_get())    # the skin as it is, before the well
    surface = lambda s, x: tree.ray_cast(hull.matrix_world.inverted() @ Vector((x, Y(s), 4)), Vector((0, 0, -1)))[0].z
    # the well, its rim the panel's own outline: the panel is the very skin cut out of it, so no gap or step is left
    rows = []
    for s, w in BRAKE:
        rows.append([skin(s, -w, .3), skin(s, -w, -.11), skin(s, 0, -.13), skin(s, w, -.11), skin(s, w, .3)])
    SKIN['brake'] = skin_cut(hull, lpj.loft('Brake_Cut', rows, RIB, 'Body'))
    chan = [[Vector((x, Y(s), z)) for x, z in ((-.11, top), (-.11, low), (.11, low), (.11, top))]
            for s, low, top in ((10.86, 1.12, 1.6), (12.955, .755, 1.35))]
    cut(hull, lpj.loft('Channel_Cut', chan, RIB, 'Body'))
    ob, rim = skin_door('Airbrake', SKIN.pop('brake'), .03, face=1)
    SEAMS.append((('Fuselage',), rim, .0015))
    # a hairline all round: the panel's rim is drawn in by HAIR, so its outline still reads as a panel
    xs, ys = [p.co.x for p in ob.data.vertices], [p.co.y for p in ob.data.vertices]
    edge = {tuple(round(c, 4) for c in p) for e in rim for p in e}
    for v in ob.data.vertices:
        if tuple(round(c, 4) for c in v.co) in edge:
            v.co.x -= math.copysign(HAIR, v.co.x) if abs(v.co.x) > .05 else 0
            v.co.y += HAIR if v.co.y < min(ys) + .02 else -HAIR if v.co.y > max(ys) - .02 else 0
    SEAMS.append((('speedbrake',), [tuple(Vector((p.x - (math.copysign(HAIR, p.x) if abs(p.x) > .05 else 0),
                                                   p.y + (HAIR if p.y < min(ys) + .02 else -HAIR if p.y > max(ys) - .02 else 0), p.z))
                                         for p in e) for e in rim], .0015))
    ribs = [lpj.loft(f'BrakeRib{next(PART)}', [[Vector((k * x, Y(s), surface(s, k * x) - d)) for x, d in ((.27, .025), (.31, .025), (.31, .075), (.27, .075))]
                                               for s in (10.0, 10.6, 11.2, 11.8, 12.4, 12.8)], GREY, 'Body') for k in (1, -1)]
    eye, foot = Vector((0, Y(10.97), 1.19)), Vector((0, Y(12.80), .86))
    ribs += [lpj.loft(f'BrakeRib{next(PART)}', [[Vector((k * x, y, z)) for x, y, z in ((.03, eye.y - .06, 1.30), (.03, eye.y + .10, 1.29), (.03, eye.y + .03, 1.16), (.03, eye.y - .03, 1.16))],
                                                [Vector((k * x, y, z)) for x, y, z in ((.05, eye.y - .06, 1.30), (.05, eye.y + .10, 1.29), (.05, eye.y + .03, 1.16), (.05, eye.y - .03, 1.16))]],
                       GEAR_GREY, 'Body') for k in (1, -1)]                       # the fork that holds the rod
    join(ob, ribs)
    hinge = Vector((0, Y(9.8), sec_top(9.8, .399) - .02))
    side = Vector((.4, 0, 0))
    lpj.make_surface(ob, tuple(hinge + side), tuple(hinge - side), 'speedbrake', kind='airbrake', range_deg=BRAKE_OPEN)
    # the jack: its barrel turns on the hull at foot, its rod is pinned to the panel; both turn unevenly, hence the curves
    d = (eye - foot).normalized()
    barrel = rods('BrakeBarrel', [('t', [(foot, .062), (foot + d * 1.52, .062), (foot + d * 1.53, .072), (foot + d * 1.61, .072)], 6)], GEAR_GREY)
    rod = rods('BrakeRod', [('t', [(eye - d * .02, .036), (eye - d * 1.12, .036)], 6), ('t', [(eye - Vector((.045, 0, 0)), .03), (eye + Vector((.045, 0, 0)), .03)], 4)], CHROME)
    n, turn = 12, []
    for i in range(n + 1):
        e = hinge + Matrix.Rotation(math.radians(BRAKE_OPEN * i / n), 3, 'X') @ (eye - hinge) - foot
        turn.append(math.degrees(math.atan2(e.z, -e.y) - math.atan2(d.z, -d.y)))
    for o, at, role, angles in ((barrel, foot, 'brakeBarrel', turn), (rod, eye, 'brakeRod', [a + BRAKE_OPEN * i / n for i, a in enumerate(turn)])):
        lpj.make_surface(o, tuple(at + side), tuple(at - side), role, kind='airbrake', sign=-1.0, range_deg=angles[-1])
        o['lpa_curve'] = [a / angles[-1] for a in angles]
    rod['lpa_sweep_parent'] = 'speedbrake'


# ---------------------------------------------------------------- gear and hook
GROUND = -2.235
STRUT_IN = .10      # the main legs stand this far inboard of Su-33WT's; wheels and trunnions stay


def fold_to(piv, down, up):
    v, t = Vector(down) - Vector(piv), Vector(up) - Vector(piv)
    return tuple(v.cross(t).normalized()), math.degrees(v.angle(t))


DOOR_IN = '#6e2320'             # the inner side of the gear doors, frames included: a dark red


def shell(name, rows, mat=GREY, inner=None):
    """Door skin: rows of (outer, inner) point lists front to back, one closed solid; inner: the inner side's
    own colour."""
    n, m = len(rows[0][0]), len(rows[0][1])
    return loft_mats(name, [o + list(reversed(i)) for o, i in rows],
                     lambda i, j: inner if inner and n <= j < n + m - 1 else mat, 'Gear', smooth=SMOOTH)


def boom_path(s, off, lip, k, cast=None, arc=ARC):
    """The housing's outside at s, from the engine wall round the corner to the wing, moved out by off;
    lip: carried on over the wing's underside."""
    xi, xo, zt, zb, rx, rz = boom_at(s)
    pts = [(xi, zb - off)]
    for a in reversed(arc):
        n = Vector((math.cos(a) / rx, math.sin(a) / rz)).normalized()
        pts.append((xo - rx + rx * math.cos(a) + n.x * off, zb + rz - rz * math.sin(a) - n.y * off))
    for x in (xo + off, xo + .13)[:0 if cast is None else 2 if lip else 1]:      # up to the wing's underside
        p, _ = cast((x, Y(s) + 1e-4, -3), (0, 0, 1))
        z = (p.z if p else .352) - max(off, .004)
        if lip and off < 0 and x == xo + .13:               # the lip's edge: its back a hair above its face, not on it
            z += .003
        if off == 0 and not lip:                            # no lip to cover the joint with the wing: run into it
            z += .008
        pts.append((x, z))
    if cast is None:
        pts.append((xo + off, .30))
    return [Vector((x * k, Y(s), z)) for x, z in pts]


RIB = '#565b5e'
NOSE_BAY = (6.045, 8.665)


def nose_half(s):
    return float(np.interp(s, (6.05, 8.66), (.325, .30)))


def nose_bay():
    """Open the nose wheel bay: high at the front for the wheel, lower at the back over the leg."""
    hull_ray(None, (0, 0, 1))
    rows = [[Vector((x, Y(s), z)) for x, z in ((w, -.4), (w, top), (-w, top), (-w, -.4))]
            for s, top in ((NOSE_BAY[0], .64), (7.5, .64), (7.52, .36), (NOSE_BAY[1], .36)) for w in (nose_half(s) + .005,)]
    SKIN['nose'] = skin_cut(bpy.data.objects['Fuselage'], lpj.loft('Bay_Cut', rows, DARK, 'Body'))
    HULL['tree'] = HULL.pop('last')


PART = itertools.count()                                    # lpj replaces an object of the same name


def bar(a, b, u, v):
    """A straight box section from a to b; u, v: its two edge vectors."""
    a, b, u, v = (Vector(q) for q in (a, b, u, v))
    return lpj.loft(f'Bar{next(PART)}', [[q, q + u, q + u + v, q + v] for q in (a, b)], RIB, 'Body')


def bay_ribs():
    """The frames that show in the open bays: on Su-33WT these stand between a maze of pipes, here only the main ones."""
    cast = hull_ray(None, (0, 0, 1))
    under = lambda x, s: cast((x, Y(s) + 1e-4, -3))[0].z
    t = .03                                                      # along the fuselage
    out = []
    for s in (12.05, 12.35, 12.65, 12.95, 13.17, 13.65):      # upright ribs on the engine wall
        xi, xo, zt, zb, *_ = boom_at(s)
        deep = .06 if s == 13.17 else .025                       # the frame between wheel and leg bay
        out.append(bar((xi + .01, Y(s), zb + .02), (xi + .01, Y(s), .13 if s < 12.2 else .05), (deep, 0, 0), (0, t, 0)))
        if s >= 13.17:                                           # and on along the roof, outboard of the folded leg
            x0, x1 = 1.96, xo - .03
            out.append(bar((x0, Y(s), under(x0, s)), (x1, Y(s), under(x1, s)), (0, 0, -.045), (0, t, 0)))
    for z in (.02,):                                        # a stringer along the engine wall
        a, b = 11.95, 15.05
        out.append(bar((boom_at(a)[0] + .01, Y(a), z), (boom_at(b)[0] + .01, Y(b), z), (.015, 0, 0), (0, 0, .02)))
    for x in (1.99, 2.03):                                       # two pipes under the roof
        out.append(lpj.tube(f'Pipe{next(PART)}', (x, Y(13.2), under(x, 13.2) - .055), (x + .03, Y(15.06), under(x, 15.06) - .055), .009, .009, 5, RIB))
    ob = out[0]
    join(ob, out[1:])
    ob.name = 'BayRibs_L'
    lpj.mirror_object(ob)
    out = []
    for s in (6.8, 7.25, 7.75, 8.25):                            # nose: posts on both walls, a beam where the roof is high
        w, top = nose_half(s) + .005, .64 if s < 7.5 else .36
        for k in (1, -1):
            foot = cast((w * k * .97, Y(s) + 1e-4, -3))[0].z + .03
            out.append(bar((w * k, Y(s), foot), (w * k, Y(s), top), (-.025 * k, 0, 0), (0, t, 0)))
        if s < 7.5:
            out.append(bar((-w, Y(s), top), (w, Y(s), top), (0, 0, -.03), (0, t, 0)))
    ob = out[0]
    join(ob, out[1:])
    ob.name = 'BayRibs_Nose'


def doors():
    cast = hull_ray(None, (0, 0, 1))
    # nose: one wide door under the bay, hinged on its right edge; its skin is the hull's
    ss = (6.05, 6.55, 7.1, 7.65, 8.15, 8.66)

    def skin(s, u, off):
        x = u * nose_half(s)
        p, _ = cast((abs(x) + 1e-4, Y(s) + 1e-4, -3), (0, 0, 1))     # the left half's, as the skin is
        return Vector((x, Y(s), p.z - off))
    under = skin
    d, rim = skin_door('NoseDoor', SKIN.pop('nose'), .014)
    SEAMS.append((('NoseDoor', 'Fuselage'), rim, .0015))
    across = (-.86, -.5, 0, .5, .86)
    frames = [shell(f'Frame{next(PART)}', [([skin(q, u, -.01) for u in across], [skin(q, u, -.04) for u in across]) for q in (s, s + .03)], DOOR_IN)
              for s in (6.2, 6.95, 7.7, 8.45)]
    frames += [shell(f'Frame{next(PART)}', [([skin(s, u, -.01) for u in (a, a + .06)], [skin(s, u, -.035) for u in (a, a + .06)]) for s in (6.2, *ss[1:-1], 8.48)],
                     DOOR_IN)
               for a in (-.9, .84)]
    join(d, frames)
    # the hinge lies along the door's own edge, which climbs aft with the belly: a level one opens a gap there
    a, b = under(ss[0], -1, 0), under(ss[-1], -1, 0)
    lpj.gear_part(d, tuple(a.lerp(b, (7.2 - ss[0]) / (ss[-1] - ss[0]))), lpj.door_keys(tuple((b - a).normalized()), 96))
    # mains: wheel door and strut door round the fairing, both hinged at the wing (outboard edge)
    for n, k in (('L', 1), ('R', -1)):
        for nm, a0, a1, lip, deg in (('WheelDoor', BAY[0], JOINT, True, 88), ('StrutDoor', JOINT, BAY[1], False, 100)):
            ss2 = (a0, *(q[0] for q in BOOM if a0 < q[0] < a1), a1)        # the housing's stations: its polygons
            skin = [boom_path(s, 0, lip, k, cast) for s in ss2]
            back = [boom_path(s, -.014, lip, k, cast, ARC_BACK) for s in ss2]
            d = shell(f'{nm}{n}', list(zip(skin, back)), inner=DOOR_IN)
            rim = [e for q in (skin[0], skin[-1]) for e in zip(q, q[1:])]
            rim += [(p[i], q[i]) for p, q in zip(skin, skin[1:]) for i in (0, -1)]
            rim += [e for q in (back[0], back[-1]) for e in zip(q, q[1:])]     # and the inner side's ends, or it pokes through
            SEAMS.append(((d.name, f'Boom_{n}'), rim, .006))
            join(d, [shell(f'Frame{next(PART)}', [[boom_path(q, o, False, k, arc=(0, math.pi / 6, math.pi / 3, math.pi / 2))[:-1] for o in (-.01, -.042)]
                                     for q in (s, s + .03)], DOOR_IN) for s in ((12.0, 13.1) if lip else (13.4, 14.2, 14.98))])
            mid = boom_path(sum((ss2[0], ss2[-1])) / 2, .01, lip, k, cast)[-1]
            a, b = boom_path(ss2[0], .01, lip, k, cast)[-1], boom_path(ss2[-1], .01, lip, k, cast)[-1]
            ax = (a - b).normalized() * k                       # along the door's own edge, inner edge swings down
            lpj.gear_part(d, tuple(mid), lpj.door_keys(tuple(ax), deg))


CHROME = '#c3c8cc'


def rods(name, parts, mat):
    """One gear piece from round sections and flat links. ('t', [(point, radius), ...], sides) or
    ('l', a, b, across, width at a, width at b, thickness)."""
    out = []
    for p in parts:
        n = f'{name}{next(PART)}'
        if p[0] == 't':
            pts = [Vector(q) for q, _ in p[1]]
            d = (pts[-1] - pts[0]).normalized()
            e1 = d.orthogonal().normalized()
            e2 = d.cross(e1)
            rings = [[q + (e1 * math.cos(a) + e2 * math.sin(a)) * r for a in [math.tau * i / p[2] for i in range(p[2])]] for q, (_, r) in zip(pts, p[1])]
        else:
            _, a, b, across, wa, wb, t = p
            a, b = Vector(a), Vector(b)
            u = Vector(across).normalized()
            v = (b - a).cross(u).normalized() * t / 2
            rings = [[q - u * w / 2 - v, q + u * w / 2 - v, q + u * w / 2 + v, q - u * w / 2 + v] for q, w in ((a, wa), (b, wb))]
        out.append(lpj.loft(n, rings, mat, 'Gear'))
    join(out[0], out[1:])
    out[0].name = name
    return out[0]


def cylinder(name, leg, foot, eye, barrel, rod, r1, r2, extra=()):
    """A retraction jack: the barrel turns on the hull at foot, the rod is pinned to the leg at eye (leg down) and slides in
    the barrel as the leg swings. extra: more pieces that ride on the barrel. Lengths are barrel and rod."""
    foot, eye = Vector(foot), Vector(eye)
    d0 = (eye - foot).normalized()
    b = rods(name + 'Cylinder' + leg.name[9:], [('t', [(foot, r1), (foot + d0 * barrel, r1)], 6)], GEAR_GREY)
    p = rods(name + 'Rod' + leg.name[9:], [('t', [(eye, r2), (eye - d0 * rod, r2)], 6)], CHROME)
    sc, poses = bpy.context.scene, []
    piv = leg.location.copy()
    for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
        sc.frame_set(f)
        e = piv + leg.rotation_quaternion.normalized() @ (eye - piv)
        poses.append((f, e, d0.rotation_difference((e - foot).normalized())))
    for o in (b, *extra):
        lpj.gear_part(o, foot, [(f, q) for f, _, q in poses])
    lpj.gear_part(p, eye, [(f, q) for f, _, q in poses])
    for f, e, _ in poses:                                        # the rod's pin goes with the leg
        p.location = e
        p.keyframe_insert('location', frame=f)


STROKE = .40


def oleo(leg, a, b, slides, up_link, low_link, pins):
    """Let a leg's strut spring: a -> b is its axis, top to bottom; slides go up it with the wheel, the two scissor
    links fold between their pins (on the housing, knee, on the foot)."""
    u = (Vector(a) - Vector(b)).normalized()
    move = u * (STROKE / u.z)                                    # the wheel's ground point rises by just the stroke
    top, knee, foot = (Vector(p) for p in pins)
    l1, l2 = (knee - top).length, (knee - foot).length
    n = (knee - top).cross(foot - top).normalized()
    up, low = [], []
    for i in range(9):
        f = foot + move * i / 8
        d = f - top
        x = (l1 * l1 - l2 * l2 + d.length_squared) / (2 * d.length)
        e = d.normalized()
        k = top + e * x + e.cross(n) * math.copysign(math.sqrt(l1 * l1 - x * x), (knee - top).dot(e.cross(n)))
        turn = lambda v, w: math.atan2(v.cross(w).dot(n), v.dot(w))
        up.append(turn(knee - top, k - top))
        low.append(turn(knee - foot, k - f))
    for o in slides:
        lpj.strut_part(o, leg, STROKE, move)
    lpj.strut_part(up_link, leg, STROKE, (0, 0, 0), top, n, up)
    lpj.strut_part(low_link, leg, STROKE, move, foot, n, low)


def gear():
    r, piv, axle = .309, (0, Y(8.55), .25), (0, Y(8.6), GROUND + .309)
    ax, ang = fold_to(piv, axle, (0, Y(6.376), .317))
    keys = lpj.leg_keys(ax, ang)
    parts = [lpj.wheel(f'NoseWheel{n}', (.175 * k, axle[1], axle[2]), r, .2, sides=12, mat=TYRE) for n, k in (('L', 1), ('R', -1))]
    parts += [lpj.wheel(f'NoseHub{n}', (.175 * k, axle[1], axle[2]), r * .5, .215, sides=8, mat=GEAR_GREY) for n, k in (('L', 1), ('R', -1))]
    q = Quaternion(Vector(ax).normalized(), math.radians(ang)).inverted()

    def N(x, s_, z):                                             # a point of the folded leg, as measured, with the leg down
        return Vector(piv) + q @ (Vector((x, Y(s_), z)) - Vector(piv))
    side = (1, 0, 0)
    eye = N(0, 7.81, .155)
    strut = rods('NoseStrut', [
        ('t', [(N(0, 8.62, .234), .06), (N(0, 8.58, .236), .085), (N(0, 7.22, .297), .085)], 8),
        ('t', [(N(0, 7.30, .293), .10), (N(0, 7.16, .30), .10)], 8),                                     # collar
        *[('t', [(N(.24 * k, 8.6, .212), .04), (N(.07 * k, 7.72, .275), .032)], 4) for k in (1, -1)],     # the two side arms
        ('t', [(N(.26, 8.6, .212), .042), (N(-.26, 8.6, .212), .042)], 4),                               # trunnion
        ('l', N(0, 7.72, .25), eye, side, .07, .05, .10),                                               # lug for the jack
        ('t', [(N(-.13, 7.5, .06), .03), (N(-.13, 7.5, .50), .03)], 4)], GEAR_GREY)                      # steering jack across the leg
    pins = N(0, 7.2, .20), N(0, 6.82, .088), N(0, 6.44, .29)     # scissors
    links = [rods('NoseLinkUp', [('l', pins[0], pins[1], side, .14, .09, .03)], GEAR_GREY), rods('NoseLinkLow', [('l', pins[1], pins[2], side, .09, .13, .03)], GEAR_GREY)]
    parts.append(rods('NoseAxle', [('t', [((.2, axle[1], axle[2]), .035), ((-.2, axle[1], axle[2]), .035)], 6)], GEAR_GREY))
    parts.append(rods('NosePiston', [('t', [(N(0, 7.2, .298), .058), (axle, .058)], 6)], CHROME))
    for p in parts + links + [strut]:
        lpj.gear_part(p, piv, keys)
    oleo('nose', N(0, 7.2, .298), axle, parts, *links, pins)
    # its jack lies in a slot in the belly behind the bay, under a strip of skin that goes down with it
    s0, s1, foot = NOSE_BAY[1], 9.80, (0, Y(9.76), .148)
    slot = skin_cut(bpy.data.objects['Fuselage'], lpj.loft('Slot_Cut', [[Vector((x, Y(s_), z)) for x, z in ((-.066, -.4), (.066, -.4), (.066, .25), (-.066, .25))]
                                                             for s_ in (s0 - .01, s1)], DARK, 'Body'))
    strip, rim = skin_door('NoseSlotDoor', slot, .012)
    SEAMS.append((('NoseSlotDoor', 'Fuselage', 'NoseDoor'), rim, .0015))
    e0 = Vector((0, Y(7.81), .155)) - Vector(foot)               # the strip is measured with the jack folded: turn it down
    back = e0.normalized().rotation_difference((eye - Vector(foot)).normalized())
    strip.data.transform(Matrix.Translation(foot) @ back.to_matrix().to_4x4() @ Matrix.Translation(-Vector(foot)))
    cylinder('Nose', strut, foot, eye, 1.12, .88, .042, .02, (strip,))
    doors()
    r = .515
    for n, k in (('L', 1), ('R', -1)):
        # Su-33WT's strut has its two trunnion ends at (1.989, 14.619, .213) and (1.720, 14.371, -.098): that one skewed
        # hinge folds the leg forward and lays the wheel flat. Turned back about it, the wheel stands 2.24 m out at 14.58.
        # The folded leg is stretched; on its wheels it is some 30 cm shorter.
        ends = (1.989, 14.619, .213), (1.720, 14.371, -.098)
        piv = Vector(((ends[0][0] + ends[1][0]) / 2 * k, Y((ends[0][1] + ends[1][1]) / 2), (ends[0][2] + ends[1][2]) / 2))
        axle = Vector((2.24 * k, Y(14.58), GROUND + r))
        stow, flat = Vector((1.509 * k, Y(12.434), .435)), Vector((.009 * k, -.08, .997))      # the folded wheel and its axis
        along = Vector((.108 * k, .58, .006)).normalized()       # up the folded strut
        v1, off = axle - piv, stow - piv
        b = off.dot(along)
        ext = -b - math.sqrt(b * b - off.length_squared + v1.length_squared)
        v2 = off + along * ext

        def frame(v, a):
            e1 = v.normalized()
            e2 = (a - e1 * a.dot(e1)).normalized()
            return Matrix((e1, e2, e1.cross(e2))).transposed()
        turn = (frame(v2, flat) @ frame(v1, Vector((k, 0, 0))).transposed()).to_quaternion()
        ax, ang = turn.to_axis_angle()
        keys = lpj.leg_keys(tuple(ax), math.degrees(ang))
        q = turn.inverted()
        shrink = q @ (along * ext)

        def D(x, s_, z, inward=STRUT_IN):                        # a point of the folded left leg, as measured, with the leg down
            return piv + q @ (Vector((x * k, Y(s_), z)) - piv) - Vector((inward * k, 0, 0))

        def S(x, s_, z):                                         # the same on the sliding part, pushed in
            return D(x, s_, z) + shrink
        tyre = lpj.wheel(f'MainWheel{n}', axle, r, .32, sides=14, mat=TYRE)
        hub = lpj.wheel(f'MainHub{n}', axle, r * .5, .335, sides=10, mat=GEAR_GREY)
        up, eye = q @ Vector((0, 0, 1)), D(2.05, 14.02, .096)
        leg = rods(f'MainStrut{n}', [
            ('t', [(D(1.925, 14.67, .19), .08), (D(1.915, 14.60, .188), .12), (D(1.707, 13.27, .161), .105)], 8),
            ('t', [(D(1.716, 13.33, .163), .111), (D(1.691, 13.17, .160), .111)], 8),                   # collar
            ('t', [(D(*ends[0], inward=0), .05), (D(1.90, 14.50, .15), .06)], 4), ('t', [(D(*ends[1], inward=0), .045), (D(1.86, 14.36, .13), .06)], 4),   # trunnion ends
            ('l', D(1.84, 14.02, .165), eye, up, .12, .05, .05)], GEAR_GREY)                            # lug for the jack
        top, low = D(1.767, 13.29, .157), S(1.62, 12.47, .15)
        side_, reach = q @ Vector((k, 0, 0)), .46                # scissors: two links of one length, knee outboard when folded

        def knee(foot_):
            d = foot_ - top
            e = (side_ - d * side_.dot(d) / d.length_squared).normalized()
            return top + d / 2 + e * math.sqrt(reach * reach - d.length_squared / 4)
        pins = top, knee(low), low
        links = [rods(f'MainLinkUp{n}', [('l', pins[0], pins[1], up, .19, .12, .035)], GEAR_GREY), rods(f'MainLinkLow{n}', [('l', pins[1], pins[2], up, .12, .19, .035)], GEAR_GREY)]
        foot = rods(f'MainFoot{n}', [
            ('t', [(S(1.565, 12.47, .15), .11), (S(1.548, 12.35, .148), .11)], 6),                       # foot
            ('t', [(S(1.557, 12.434, .15), .055), (axle, .055)], 4)], GEAR_GREY)
        piston = rods(f'MainPiston{n}', [('t', [(S(1.67, 13.03, .156), .095), (S(1.562, 12.45, .15), .095)], 6)], CHROME)
        lpj.gear_part(leg, piv, keys)
        slide = (tyre, hub, piston, foot)
        sc, poses = bpy.context.scene, []                        # (frame, turn, how far stretched)
        for f in range(int(lpj.GEAR_FRAMES[0]), int(lpj.GEAR_FRAMES[1]) + 1):
            sc.frame_set(f)
            t = leg.rotation_quaternion.normalized()
            poses.append((f, t, min(1.0, t.angle / ang if ang else 0)))

        def key(o, origin, pose):                                # pose: (frame, place of the origin, turn)
            lpj.gear_part(o, origin, [(f, t) for f, _, t in pose])
            for f, at, _ in pose:
                o.location = at
                o.keyframe_insert('location', frame=f)
        for o in slide:
            key(o, piv, [(f, piv - t @ (shrink * w), t) for f, t, w in poses])
        for o, a0 in zip(links, (top, low)):
            pose = []
            for f, t, w in poses:
                lw = low - shrink * w
                a1 = top if o is links[0] else lw
                pose.append((f, piv + t @ (a1 - piv), t @ (pins[1] - a0).rotation_difference(knee(lw) - a1)))
            key(o, a0, pose)
        oleo('left' if k > 0 else 'right', S(1.67, 13.03, .156), S(1.562, 12.45, .15), slide, *links, pins)
        foot_ = Vector((1.885 * k, Y(15.68), -.10))
        print('JACK', n, 'folded', round((piv + turn @ (eye - piv) - foot_).length, 3), 'down', round((eye - foot_).length, 3), 'stretch', round(ext, 3))
        cylinder('Main', leg, foot_, eye, .88, .86, .04, .02)


# The hook, after Su-33WT's (hook_398): a fork on the hinge, a flat box arm in bands, a collar with the up-lock
# bracket, a sleeve, and the shoe with its horseshoe claw. Authored about the hinge: t = along the arm,
# u = towards the claw (hangs below the arm), x = sideways.
HOOK_HINGE, HOOK_STOWED, HOOK_TIP = (19.25, -.02), (21.49, -.06), (20.72, -1.72)      # s, z
HOOK_BLACK, HOOK_WHITE = '#1c1c1c', '#efefef'


def hook_mesh(length):
    """(vertices as (x, u, t), [(face, colour)]) of the arm, each part a closed solid."""
    V, F = [], []

    def loft(rings, cols):                                       # rings of equal length, capped
        base = len(V)
        n = len(rings[0])
        for r in rings:
            V.extend(r)
        for i in range(len(rings) - 1):
            for k in range(n):
                a, b = base + n * i + k, base + n * i + (k + 1) % n
                F.append(((a, b, b + n, a + n), cols[i]))
        F.append((tuple(range(base + n - 1, base - 1, -1)), cols[0]))
        F.append((tuple(range(len(V) - n, len(V))), cols[-1]))

    def octagon(t, a, b, c=.022):
        return [(x, u, t) for x, u in ((a, c - b), (a, b - c), (a - c, b), (c - a, b), (-a, b - c), (-a, c - b), (c - a, -b), (a - c, -b))]

    def rect(t, w, u0, u1):
        return [(-w, u0, t), (w, u0, t), (w, u1, t), (-w, u1, t)]

    z = lambda t: t * length / 2.247
    bands = [(z(.55 + .235 * i), HOOK_BLACK if i % 2 else HOOK_WHITE) for i in range(6)]
    arm = [(z(.12), .066, .108, HOOK_BLACK), (z(.22), .066, .108, HOOK_BLACK)]
    arm += [(t, .068, .072, c) for t, c in bands]
    arm += [(z(1.96), .068, .072, HOOK_BLACK), (z(1.965), .072, .079, HOOK_BLACK), (z(2.09), .072, .079, HOOK_BLACK),
            (z(2.15), .063, .063, HOOK_BLACK)]
    loft([octagon(t, a, b) for t, a, b, _ in arm], [c for *_, c in arm])
    loft([octagon(z(2.14), .068, .063), octagon(length, .068, .063)], [HOOK_BLACK])      # shoe housing
    claw = ((2.108, .045, .126, .137), (2.14, .080, .092, .143), (2.18, .097, .045, .138), (2.215, .098, .045, .118), (2.247, .090, .045, .094))
    loft([rect(z(t), w, lo, hi) for t, w, lo, hi in claw], [HOOK_BLACK] * len(claw))
    for k in (1, -1):                                            # the fork's two cheeks, either side of the joint
        rings = [[(x, k * u, t) for x, u in ((-w, .058), (w, .058), (w, .11), (-w, .11))] for t, w in ((-.045, .028), (-.015, .048), (.14, .06))]
        loft(rings, [HOOK_BLACK] * 3)
    pin_ = lambda u: [(.028 * math.cos(math.pi / 3 * i), u, .028 * math.sin(math.pi / 3 * i)) for i in range(6)]
    loft([pin_(-.124), pin_(.124)], [HOOK_BLACK])                # the swivel pin through both cheeks
    plate = lambda x, u, t0, t1: [(x, u - .012, t0), (x, u - .012, t1), (x, u + .012, t1), (x, u + .012, t0)]
    loft([plate(.06, -.04, z(1.20), z(1.36)), plate(.165, -.1, z(1.262), z(1.312))], [HOOK_BLACK])  # up-lock bracket
    return V, F


def hook():
    from lpa.tailhook import build_tailhook
    P = lambda s, z: [0.0, z, -Y(s)]
    e = build_tailhook({'tailhook': {'hinge': P(*HOOK_HINGE), 'stowed_tip': P(*HOOK_STOWED), 'tip': P(*HOOK_TIP)}}, ID)
    bpy.context.scene['lpa_tailhook'] = json.dumps(e)
    V, F = hook_mesh((Vector(e['tip']) - Vector(e['hinge'])).length)
    ob = bpy.data.collections['Hook'].objects['Tailhook']
    me = ob.data
    cols = [m.name for m in me.materials]
    bm = bmesh.new()
    vs = [bm.verts.new((x, -t, u)) for x, u, t in V]             # body (x, u, t) in Blender's axes
    for f, c in F:
        bm.faces.new([vs[i] for i in f]).material_index = cols.index(c)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = False
    # the lug the hinge hangs from, under the belly
    s, z = HOOK_HINGE
    ring = lambda x: [Vector((x, Y(s + ds), z + dz)) for ds, dz in ((-.085, .105), (-.075, .0), (-.04, -.045), (.04, -.045), (.075, .0), (.085, .105))]
    pin(lpj.loft('HookMount', [ring(-.052), ring(.052)], GREY, 'Body', smooth_deg=SMOOTH))


def build():
    if 'su33_v4_ref' not in bpy.data.collections:                # never build into some other open file
        raise RuntimeError('open data/su33_v4.blend first; this file is ' + (bpy.data.filepath or 'unsaved'))
    for c in ('Body', 'Surfaces', 'Gear', 'Shadow', 'Hook'):
        lpj.clear(c)
    for a in list(bpy.data.actions):                            # a rebuild's old gear clips would push the new names to .001
        if a.users == 0 or a.name.split('Action')[0][:4] in ('Main', 'Nose', 'Whee', 'Stru'):
            bpy.data.actions.remove(a)
    HULL.clear()
    SEAMS.clear()
    body()
    tail()
    booms()
    canopy()
    nacelles()
    gearboxes()
    louvres()
    refuelling_probe()
    wing()
    tails()
    airbrake()
    nose_bay()
    bay_ribs()
    gear()
    hook()
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    for names, edges, tol in SEAMS:
        for n in names:
            pin(bpy.data.objects[n], edges, tol)
    return lpj.stats()


def export(out=os.path.join(REPO, 'data', 'su33_v4_export')):
    lpj.finish(ID, 'Su-33 v4', cockpit=(0, Y(5.72), 1.62), pilot_seats=[(0, Y(5.88), 1.62)],
               description='Su-33 Flanker-D, low-poly, true scale: folding wings and stabilators, canards, slats, flaps, airbrake, '
                           'canopy, animated gear and tail hook.', rest_height=2.225, gear_sag=.15)   # all wheels 2.235, less the tyres' flats
    tip = (7.33, Y(17.89), .335)
    bpy.context.scene['lpa_wingtips'] = [lpj.to_body(tip), lpj.to_body(flip(tip))]
    return lpj.export(out)
