"""Dimensions of the Su-25UBP reference mesh -> measure.json: cross-section heights and widths, wing sections.
No mesh is copied. The reference (a downloaded FBX, imported as data/su25utg_v2_ref.blend) stays out of git.

    blender -b --factory-startup data/su25utg_v2_ref.blend -P blender/lowpoly_aircraft/examples/su25utg_v2/measure.py
"""
import json
import os

import bmesh
import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
K, OFF = 14.36 / 2.874, Vector((0, -.3, -1.94))        # true span; the older su25utg pack's origin and ground

bm = bmesh.new()
o = next(o for o in bpy.data.objects if o.type == 'MESH' and 'Hull' in o.name)
bm.from_mesh(o.data)
bm.transform(o.matrix_world)
for v in bm.verts:
    v.co = v.co * K + OFF
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-3)
seen, comps = set(), []
for v in bm.verts:
    if v in seen:
        continue
    st, c = [v], set()
    seen.add(v)
    while st:
        a = st.pop()
        c.add(a)
        for e in a.link_edges:
            b = e.other_vert(a)
            if b not in seen:
                seen.add(b)
                st.append(b)
    comps.append(c)
main = max(comps, key=len)
faces = [[v.co.copy() for v in f.verts] for f in bm.faces if f.verts[0] in main]


def cut(axis, at):
    """The mesh's segments in the plane axis = at."""
    out = []
    for P in faces:
        pts = []
        for a, b in zip(P, P[1:] + P[:1]):
            if (a[axis] - at) * (b[axis] - at) < 0:
                pts.append(a.lerp(b, (at - a[axis]) / (b[axis] - a[axis])))
        if len(pts) >= 2:
            out.append((pts[0], pts[1]))
    return out


def at(segs, axis, v, val=2):
    """Values of coordinate val where the segments cross coordinate axis = v."""
    return [a[val] + (b[val] - a[val]) * (v - a[axis]) / (b[axis] - a[axis]) for a, b in segs if (a[axis] - v) * (b[axis] - v) <= 0 and a[axis] != b[axis]]


M = {'fuselage': {}, 'wing': []}
for y in (-7.2, -7.0, -6.6, -6.0, -5.43, -4.8, -4.2, -3.6, -3.0, -2.4, -1.9, -1.35, -.6, .3, 1.4, 2.5, 3.5, 4.5, 5.5, 6.35, 6.85):
    segs = cut(1, y)
    side = [p for s in segs for p in s if 0 <= p.x <= .56]
    hw = max(p.x for p in side)
    if -1.5 < y < 2.8:                                  # merged with the nacelles and wing: the fuselage's own side is hidden
        hw = None
    row = {'y': y, 'hw': round(hw, 3) if hw else None}
    for name, f in (('0', .001), ('35', .35), ('75', .75), ('80', .8)):
        zs = at(segs, 0, f * (hw or .46))
        row['t' + name], row['b' + name] = (round(max(zs), 3), round(min(zs), 3)) if zs else (None, None)
    if hw:
        zs = [p.z for p in side if p.x > .955 * hw]
        row['shi'], row['slo'] = round(max(zs), 3), round(min(zs), 3)
    M['fuselage'][str(y)] = row
for x in (1.25, 1.4, 2.5, 3.72, 3.78, 4.72, 5.7, 6.68):
    segs = [s for s in cut(0, x) if all(-1.6 < p.y < 2.2 and p.z > -.32 for p in s)]
    pts = [p for s in segs for p in s]
    le, te = min(pts, key=lambda p: p.y), max(pts, key=lambda p: p.y)
    prof = []
    for f in (.1, .25, .4, .6, .8):
        zs = at(segs, 1, le.y + (te.y - le.y) * f)
        prof.append((f, round(max(zs), 3), round(min(zs), 3)))
    M['wing'].append({'x': x, 'le': [round(le.y, 3), round(le.z, 3)], 'te': [round(te.y, 3), round(te.z, 3)], 'prof': prof})
json.dump(M, open(os.path.join(HERE, 'measure.json'), 'w'), indent=1)
for r in M['fuselage'].values():
    print('F', ' '.join(f'{k}={v}' for k, v in r.items()))
for r in M['wing']:
    print('W', r['x'], r['le'], r['te'], r['prof'])
