"""Su-27KUB checks: the Su-33 v4's (nacelles, gear stowage, doors, louvres, control directions) plus the parts that are
the KUB's own: the crew ladder's swing and everything in the cockpit staying under the glass.

    blender -b data/su27kub.blend -P blender/lowpoly_aircraft/examples/su27kub/check_su27kub.py
"""
import json
import os
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
sys.path[:0] = [os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'), os.path.join(HERE, '..', 'su33_v4')]

import lpj  # noqa: E402
import check_su33_v4 as su33  # noqa: E402

KUB = {'__name__': 'kub'}
_F = os.path.join(HERE, 'build_su27kub.py')
exec(compile(open(_F, encoding='utf8').read(), _F, 'exec'), KUB)


def signs():
    """Every surface moves the way its control says; the ladder's far end goes down."""
    out = {}
    aft = lambda v: max(range(len(v)), key=lambda i: v[i].y)
    fore = lambda v: min(range(len(v)), key=lambda i: v[i].y)
    tip = lambda v: max(range(len(v)), key=lambda i: abs(v[i].x))
    want = {'flap': (aft, 2, -1), 'slat': (fore, 2, -1), 'wingFold': (tip, 2, 1), 'elevator': (aft, 2, 1), 'canard': (aft, 2, -1),
            'rudder': (aft, 0, -1), 'aileronLeft': (aft, 2, -1), 'aileronRight': (aft, 2, 1), 'louvre': (aft, 2, 1),
            'speedbrake': (aft, 2, 1), 'nozzle': (aft, 2, 1), 'brakeBarrel': (fore, 2, 1), 'brakeRod': (aft, 2, -1), 'ladder': (aft, 2, -1)}
    for o in lpj.coll('Surfaces').objects:
        pick, comp, sg = next(v for k, v in want.items() if o.name.startswith(k))
        lpj.preview(o, 0.0)
        bpy.context.view_layer.update()
        a = su33.world(o)
        i = pick(a)
        lpj.preview(o, 1.0)
        bpy.context.view_layer.update()
        out[o.name] = bool((su33.world(o)[i][comp] - a[i][comp]) * sg > .02)
        lpj.preview(o, 0.0)
    bpy.context.view_layer.update()
    return {'ok': all(out.values()), 'wrong': [k for k, v in out.items() if not v], 'n': len(out)}


def tree(o):
    return BVHTree.FromPolygons(su33.world(o), [p.vertices for p in o.data.polygons])


def ladder(steps=9):
    """With the gear down, what the ladder cuts through on its way, and how far above the ground its foot ends."""
    lpj.gear_pose(1.0)
    ob = bpy.data.objects['ladder']
    gear = [o for o in lpj.coll('Gear').objects]
    hit = {}
    for i in range(steps):
        lpj.preview(ob, i / (steps - 1))
        bpy.context.view_layer.update()
        t = tree(ob)
        for o in gear:
            if t.overlap(tree(o)):
                hit.setdefault(o.name, []).append(round(i / (steps - 1), 2))
    lpj.preview(ob, 1.0)
    bpy.context.view_layer.update()
    foot = min(p.z for p in su33.world(ob))
    lpj.preview(ob, 0.0)
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return {'cuts': hit, 'foot_above_ground': round(foot - KUB['GROUND'], 3)}


def cockpit():
    """Every point of the seats, panels and consoles has the canopy, fairing or hull above it; headroom over the eyes."""
    shell = [tree(bpy.data.objects[n]) for n in ('Windscreen', 'canopy', 'Fuselage')]
    up = Vector((0, 0, 1))
    out = {}
    for o in lpj.coll('Body').objects:
        if o.name.startswith(('Seat', 'Headrest', 'Coaming', 'Panel', 'HUD', 'Console')):
            bad = [p for p in su33.world(o) if all(t.ray_cast(p, up, 3)[0] is None for t in shell)]
            if bad:
                out[o.name] = [round(c, 2) for c in max(bad, key=lambda p: p.z)]
    eye = Vector((KUB['SEAT_X'], KUB['Y'](5.75), 1.60))
    room = min(h[3] for h in (t.ray_cast(eye, up, 3) for t in shell[:2]) if h[0] is not None)
    return {'outside': out, 'above_eye': round(room, 3)}


lpj.gear_pose(0.0)
print('CHECK signs', json.dumps(signs()))
print('CHECK nacelles', json.dumps({n: r['ok'] for n, r in su33.nacelles(lpj).items()}))
print('CHECK gear', json.dumps(su33.gear(lpj)))
print('CHECK covers', json.dumps(su33.covers(lpj, KUB)))
print('CHECK louvres', json.dumps(su33.louvres(lpj)))
print('CHECK ladder', json.dumps(ladder()))
print('CHECK cockpit', json.dumps(cockpit()))
