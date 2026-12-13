"""Su-33 v3: measure the high-detail Su-33 reference (data/Su-33_clean.blend) into measure.json.

The reference is scaled by F = 21.185 / 20.86 (published length incl. probe / the reference's)
and stays in its own frame otherwise: Blender -Y forward, +X left, +Z up, probe tip at
y = NOSE_Y * F. Every number build_su33_v3.py needs comes from here, so the build runs
without the reference:

    body      per station: column x positions and the skin's top / bottom z at each
              (rays against the outer skin only; canopy, cockpit, ducts, stores excluded)
    nacelle   per station: centre, width at the top and the bottom, height; intake opening
              and nozzle exit found by rays along the axis (where the eye sees in)
    canopy    per station: glass top, sill, half width
    planform  wing / canard / stabilator / fin outlines from the reference's own vertices
    gear      wheel centres, radii and widths, strut tops

    blender -b data/Su-33_clean.blend --python blender/lowpoly_aircraft/examples/su33_v3/measure.py
"""
import json
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
F = 21.185 / 20.86
NOSE_Y = -10.55
SKIN = ('0_4_#bacdd8', '0_0_#eaebea')                 # fuselage, LERX, nacelles, booms, fins; radome, stinger
CANOPY = ('0_15_#d1f7ff', '0_16_#567f90')
LIFT = ('0_5_#c6c7c6',)                                # inner wing, canards, stabilators
SCALE = Matrix.Scale(F, 4)


def bm_of(names):
    bm = bmesh.new()
    for n in names:
        o = bpy.data.objects[n]
        tmp = bmesh.new()
        tmp.from_mesh(o.data)
        tmp.transform(SCALE @ o.matrix_world)
        me = bpy.data.meshes.new('_tmp')
        tmp.to_mesh(me)
        tmp.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    return bm


def Ys(s):
    return NOSE_Y * F + s


def hits(tree, origin, direction, far=60.0):
    """All hits along a ray (distance, point)."""
    out = []
    o = Vector(origin)
    d = Vector(direction).normalized()
    travelled = 0.0
    while travelled < far:
        loc, _, _, dist = tree.ray_cast(o, d, far - travelled)
        if loc is None:
            break
        travelled += dist
        out.append((travelled, loc.copy()))
        o = loc + d * 1e-4
        travelled += 1e-4
    return out


def column(tree, x, y, z_top=6.0, z_bot=-4.0):
    """(top, bottom) z of the skin crossing the vertical line at (x, y), or None."""
    h = hits(tree, (x, y, z_top), (0, 0, -1), z_top - z_bot)
    if not h:
        return None
    zs = [p.z for _, p in h]
    return max(zs), min(zs)


def zs_on(tree, x, y):
    h = hits(tree, (x, y, 6.0), (0, 0, -1), 10.0)
    return sorted((p.z for _, p in h), reverse=True)


def main():
    skin = bm_of(SKIN)
    tskin = BVHTree.FromBMesh(skin)
    canopy = bm_of(CANOPY)
    tcan = BVHTree.FromBMesh(canopy)
    out = {'F': F, 'nose_y': NOSE_Y * F}
    vs = [v.co for v in skin.verts]
    out['tail_y'] = max(v.y for v in vs)
    out['length'] = out['tail_y'] - out['nose_y']

    # ---- body columns: half width (the skin's widest point inside the boom line) and the
    # top / all crossings at fixed fractions of it
    body = []
    s = 0.0
    while s <= out['length'] + 1e-6:
        y = Ys(s)
        edge = 0.0
        for i in range(1, 221):
            x = i * 0.01
            if x > 2.1:
                break
            if column(tskin, x, y) is not None:
                edge = x
        cols = []
        for u in (0.0, 0.12, 0.25, 0.38, 0.5, 0.62, 0.72, 0.8, 0.87, 0.93, 0.97, 1.0):
            x = max(0.002, u * edge)
            cols.append([round(x, 4), [round(z, 4) for z in zs_on(tskin, x, y)]])
        body.append({'s': round(s, 3), 'edge': round(edge, 4), 'cols': cols})
        s += 0.25
    out['body'] = body

    # ---- canopy glass: top, sill, half width
    can = []
    ys = [v.co.y for v in canopy.verts]
    s0, s1 = min(ys) - Ys(0), max(ys) - Ys(0)
    s = s0
    while s <= s1 + 1e-6:
        y = Ys(s)
        best = None
        for i in range(0, 80):
            x = i * 0.01
            c = column(tcan, x, y)
            if c is None:
                break
            if best is None:
                best = {'s': round(s, 3), 'top': round(c[0], 4), 'sill': round(c[1], 4)}
            best['hw'] = round(x, 4)
            best['sill'] = round(min(best['sill'], c[1]), 4)
        if best:
            can.append(best)
        s += 0.2
    out['canopy'] = can

    # ---- nacelles: from rays inside the lower lobe, at its centre column
    nac = []
    s = 9.0
    while s <= out['length'] + 1e-6:
        y = Ys(s)
        rec = {'s': round(s, 3)}
        # lowest crossing between x 0.4 and 2.1: the nacelle bottom and the column it is at
        low = None
        for i in range(40, 211, 2):
            x = i * 0.01
            z = zs_on(tskin, x, y)
            if z and (low is None or z[-1] < low[1]):
                low = (x, z[-1])
        if low is None or low[1] > -0.35:
            s += 0.25
            continue
        xc, zb = low
        # walls at a quarter and at three quarters up from the bottom to the wing plane
        for name, zq in (('lo', zb + 0.15), ('mid', zb + 0.45), ('hi', zb + 0.7)):
            inner = hits(tskin, (xc, y, zq), (-1, 0, 0), 3.0)
            outer = hits(tskin, (xc, y, zq), (1, 0, 0), 3.0)
            rec[name] = [round(zq, 4), round(inner[0][1].x, 4) if inner else None,
                         round(outer[0][1].x, 4) if outer else None]
        rec['bottom'] = round(zb, 4)
        rec['xc'] = round(xc, 4)
        nac.append(rec)
        s += 0.25
    out['nacelle'] = nac

    # intake opening: the front-most station where a ray along +Y at (x, z) runs > 1 m into
    # the nacelle before hitting skin (inside the open duct)
    # what the eye meets looking aft (from ahead) and forward (from behind) over the nacelle
    # area: the station of the first skin hit per (x, z), for finding the intake and the exit
    xs = [0.40 + 0.04 * i for i in range(45)]
    zs = [-1.1 + 0.04 * i for i in range(40)]
    front, rear = [], []
    for x in xs:
        for z in zs:
            h = hits(tskin, (x, Ys(-1.0), z), (0, 1, 0), 40.0)
            front.append([round(x, 3), round(z, 3), round(h[0][1].y - Ys(0), 3) if h else None])
            h = hits(tskin, (x, Ys(0) + out['length'] + 2.0, z), (0, -1, 0), 40.0)
            rear.append([round(x, 3), round(z, 3), round(h[0][1].y - Ys(0), 3) if h else None])
    out['front_hits'] = front
    out['rear_hits'] = rear

    # ---- lifting surfaces: top-view outline of the reference's wing/canard/stab mesh (+X side)
    lift = bm_of(LIFT)
    pts = [(v.co.x, v.co.y, v.co.z) for v in lift.verts if v.co.x > 0.05]
    out['lift_pts'] = [[round(a, 3), round(b, 3), round(c, 3)] for a, b, c in pts]
    # fins: skin vertices outboard of the booms and above the wing plane
    out['fin_pts'] = [[round(v.co.x, 3), round(v.co.y, 3), round(v.co.z, 3)] for v in skin.verts
                      if v.co.x > 1.9 and v.co.z > 0.75]

    # ---- gear
    gear = {}
    for o in bpy.data.collections['su33_gear'].objects:
        if o.type != 'MESH':
            continue
        vv = [SCALE @ o.matrix_world @ v.co for v in o.data.vertices]
        lo = [min(v[i] for v in vv) for i in range(3)]
        hi = [max(v[i] for v in vv) for i in range(3)]
        gear[o.name] = [[round(c, 4) for c in lo], [round(c, 4) for c in hi]]
    out['gear'] = gear
    with open(os.path.join(HERE, 'measure.json'), 'w') as f:
        json.dump(out, f)
    print('[measure] length', round(out['length'], 3), 'body stations', len(body), 'nacelle', len(nac),
          'canopy', len(can))


main()
