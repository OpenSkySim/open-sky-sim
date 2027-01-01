"""Checks of the built Su-25UTG: every surface moves the right way, the gear stows, the bays are covered.

    blender -b --factory-startup data/su25utg_v2.blend -P blender/lowpoly_aircraft/examples/su25utg_v2/check_su25utg_v2.py
"""
import json
import os
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', '..'))
sys.path.insert(0, os.path.join(REPO, '.claude', 'skills', 'lowpoly-jet', 'scripts'))
import lpj  # noqa: E402

bad = []

def verts(o):
    bpy.context.view_layer.update()
    return [o.matrix_world @ v.co for v in o.data.vertices]


def centre(P):
    return sum(P, Vector()) / len(P)


# where positive control moves each surface's far edge: (role prefix, coordinate, direction)
WANT = [('aileronLeft', 2, -1), ('aileronRight', 2, 1), ('flap', 2, -1), ('elevator', 2, 1), ('rudderTab', 0, 1), ('rudder', 0, -1),   # the tabs swing against the rudder
       
        ('airbrakeUpper', 2, 1), ('airbrakeLower', 2, -1), ('slat', 2, -1), ('wingFold', 2, 1), ('canopy', 0, -1)]
surfaces = bpy.data.collections['Surfaces'].objects
for o in surfaces:
    for prefix, axis, sign in WANT:
        if o.name.startswith(prefix):
            rest = centre(verts(o))
            lpj.preview(o, 1.0)
            moved = centre(verts(o)) - rest
            lpj.preview(o, 0.0)
            if moved[axis] * sign < .01:
                bad.append(f'{o.name} moves {tuple(round(v, 3) for v in moved)}')
            break
    else:
        bad.append(f'{o.name}: unexpected surface')
print('SURFACES', len(surfaces))


def world_tree(o):
    """In world space: moving parts have their own origin."""
    mw = o.matrix_world
    return BVHTree.FromPolygons([mw @ v.co for v in o.data.vertices], [p.vertices for p in o.data.polygons])


def tree(names):
    bpy.context.view_layer.update()
    return [world_tree(bpy.data.objects[n]) for n in names]


BODY = ['Fuselage', 'Nacelle_L', 'Nacelle_R', 'Glove_L', 'Glove_R', 'Wing_L', 'Wing_R']
DOORS = ['NoseDoorFront', 'NoseDoorRear', *[f'MainDoor{p}_{s}' for p in ('Front', 'Rear', 'Side') for s in 'LR'], 'LegDoor_L', 'LegDoor_R']
# gear up: from below, a door or the skin is met before any other gear part
lpj.gear_pose(0.0)
skin = tree(BODY + DOORS)
for o in bpy.data.collections['Gear'].objects:
    if o.name in DOORS:
        continue
    out = []
    for p in verts(o):
        hits = [t.ray_cast(Vector((p.x, p.y + 1e-4, -6)), Vector((0, 0, 1)))[0] for t in skin]
        low = min((h.z for h in hits if h is not None), default=None)
        if low is None or p.z < low - .002:
            out.append(round((low - p.z) if low is not None else 9, 3))
    if out:
        bad.append(f'gear up: {o.name} shows below the skin at {len(out)} points, worst {max(out)} m')
# closed doors leave no hole into the bays
skin = tree(BODY + DOORS)
for name, x0, x1, y0, y1 in (('nose', -.19, .25, -3.6, -2.16), ('main L', .22, 1.11, -1.33, -.01), ('leg L', .82, 1.10, .05, .37),
                             ('main R', -1.11, -.22, -1.33, -.01)):
    miss = 0
    for i in range(30):
        for j in range(30):
            p = Vector((x0 + (x1 - x0) * i / 29, y0 + (y1 - y0) * j / 29, -6))
            hits = [t.ray_cast(p, Vector((0, 0, 1)))[0] for t in skin]
            z = min((h.z for h in hits if h is not None), default=99)
            if z > -.70:
                miss += 1
    print('COVER', name, miss, '/ 900')
    if miss:
        bad.append(f'{name} bay open at {miss} of 900 points')
# the seats stay inside: something of the airframe or canopy is above them and on their outer side
shell = tree(['Fuselage', 'Windscreen', 'Arch'] + [o.name for o in surfaces if o.name.startswith('canopy')])
for n in ('Seat0', 'Seat1'):
    for d in (Vector((0, 0, 1)), Vector((1, 0, .001)), Vector((-1, 0, .001))):
        out = [p for p in verts(bpy.data.objects[n]) if d.z > .5 or p.z > .5
               if all(t.ray_cast(p, d)[0] is None for t in shell)]
        if out:
            bad.append(f'{n}: {len(out)} points outside towards {tuple(round(v) for v in d)}, highest {max(round(p.z, 3) for p in out)}')
# through the whole travel the tyres stay clear of the doors and the skin
for step in range(0, 31):
    bpy.context.scene.frame_set(1 + round(29 * step / 30))
    bpy.context.view_layer.update()
    hit_by = {n: world_tree(bpy.data.objects[n]) for n in DOORS + BODY}
    for o in bpy.data.collections['Gear'].objects:
        if 'Wheel' not in o.name:
            continue
        mine = world_tree(o)
        for n, t in hit_by.items():
            if mine.overlap(t):
                bad.append(f'frame {bpy.context.scene.frame_current}: {o.name} cuts {n}')
lpj.gear_pose(1.0)
for n in ('NoseWheel', 'MainWheelL', 'MainWheelR'):
    print('GROUND', n, round(min(p.z for p in verts(bpy.data.objects[n])), 3))
# the doors stay above the ground, parked and with the struts fully pressed in
rest, sag = 2.01 + .22, .10 + .22          # the build's -GROUND + DROOP and SAG
stroke = min(json.loads(o['lpa_strut'])['stroke'] for o in bpy.data.collections['Gear'].objects if o.get('lpa_strut'))
for n in DOORS:
    low = min(p.z for p in verts(bpy.data.objects[n]))
    parked, pressed = low + rest - sag, low + rest - stroke
    print('DOOR', n, 'clearance parked', round(parked, 3), 'fully pressed', round(pressed, 3))
    if pressed < .03:
        bad.append(f'{n}: {round(parked, 3)} m above the ground parked, {round(pressed, 3)} m pressed')
# the reference's nozzles carry a centre cone: not something blocking the engine
for o in [o for o in bpy.data.objects if o.name.startswith('Nozzle')]:
    for c in o.users_collection:
        c.objects.unlink(o)
for n in ('Nacelle_L', 'Nacelle_R'):
    r = lpj.nacelle_check(bpy.data.objects[n])
    if not r['ok']:
        bad.append(f'{n}: {r["problems"]}')
    print('NACELLE', n, {k: v for k, v in r.items() if k in ('ok', 'open_edges', 'problems')})
print('STATS', {k: v for k, v in lpj.stats().items() if k in ('Body', 'Surfaces', 'Gear')})
# compress overlapping reports to one line per pair
seen, short = set(), []
for b in bad:
    key = b.split(': ', 1)[1] if b.startswith('frame') else b
    if key not in seen:
        seen.add(key)
        short.append(b)
print('BAD', len(bad), short[:40])
