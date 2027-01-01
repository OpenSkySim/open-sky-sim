"""MiG-35 checks on a built file: control directions, gear stowage and swing, shut doors, engines.

    blender -b --factory-startup <out>/mig35.blend -P check_mig35.py
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_mig35 as B  # noqa: E402
lpj = B.lpj
is_door = lambda n: any(w in n for w in ('Door', 'Slot', 'Flank'))
world = lambda o: [o.matrix_world @ v.co for v in o.data.vertices]
WANT = {'hoodBarrel': ('le', 2, 1), 'hoodRod': ('te', 2, 1), 'flap': ('te', 2, -1), 'slat': ('le', 2, -1), 'elevator': ('te', 2, 1), 'rudder': ('te', 0, -1), 'aileronLeft': ('te', 2, -1), 'aileronRight': ('te', 2, 1),
        'canopy': ('le', 2, 1), 'speedbrake': ('te', 2, 1), 'brakeBarrel': ('te', 2, 1), 'brakeRod': ('le', 2, -1)}


def update():
    bpy.context.view_layer.update()


def tree(objs):
    v, f, who = [], [], []
    for o in objs:
        n = len(v)
        v += world(o)
        for p in o.data.polygons:
            f.append([n + i for i in p.vertices])
            who.append((o.name, o.data.materials[p.material_index].name))
    return BVHTree.FromPolygons(v, f), who


def signs():
    wrong, n = [], 0
    for o in lpj.coll('Surfaces').objects:
        end, comp, sg = next(v for k, v in WANT.items() if o.name.startswith(k))
        lpj.preview(o, 0.0)
        update()
        a = world(o)
        i = (max if end == 'te' else min)(range(len(a)), key=lambda i: a[i].y)
        lpj.preview(o, 1.0)
        update()
        if (world(o)[i][comp] - a[i][comp]) * sg < .02:
            wrong.append(o.name)
        lpj.preview(o, 0.0)
        n += 1
    update()
    return {'n': n, 'wrong': wrong}


def stowed():
    """Gear up: every part has skin or a door over and under it."""
    lpj.gear_pose(0.0)
    update()
    gear = [o for o in lpj.coll('Gear').objects]
    t, _ = tree([*lpj.coll('Body').objects, *lpj.coll('Surfaces').objects, *[o for o in gear if is_door(o.name)]])
    out = {}
    for o in gear:
        if is_door(o.name):
            continue
        bad = [p for p in world(o) if any(t.ray_cast(p, Vector((0, 0, d)), 5)[0] is None for d in (1, -1))]
        if bad:
            q = bad[0]
            out[o.name] = [len(bad), [round(q.x, 2), round(q.y + 8.78, 2), round(q.z, 2)]]
    return out


def shut():
    """Doors shut: no ray from outside may meet the colour of a bay."""
    lpj.gear_pose(0.0)
    update()
    t, who = tree([*lpj.coll('Body').objects, *lpj.coll('Surfaces').objects, *lpj.coll('Gear').objects])
    bad, n = {}, 0
    for d in ((0, 0, 1), (-.7, 0, .7), (.7, 0, .7), (0, .5, .8), (0, -.5, .8)):
        d = Vector(d).normalized()
        for i in range(-90, 91):
            for j in range(0, 330):
                p = Vector((i * .02 + .003, -8.78 + 5.6 + j * .0221, -.2))
                h = t.ray_cast(p - d * 6, d, 20)
                n += 1
                if h[2] is not None and (who[h[2]][1] == B.BAY or who[h[2]][0].startswith(('Main', 'Nose')) and not is_door(who[h[2]][0])):
                    bad.setdefault(who[h[2]][0], []).append([round(h[0].x, 2), round(h[0].y + 8.78, 2), round(h[0].z, 2)])
    return {'rays': n, 'seen': {k: [len(v), v[0], v[-1]] for k, v in bad.items()}}


def swing(names=('MainWheelL', 'MainStrutL', 'MainFootL', 'MainLCylinder', 'NoseWheelL', 'NoseStrut', 'NoseCylinder', 'NoseFork')):
    """Faces of moving parts that cut the hull, a door or a wing on the way: worst step per pair."""
    out = {}
    hull = {n: tree([bpy.data.objects[n]])[0] for n in ('Fuselage', 'Nacelle_L', 'Wing_L', 'Pylon2.45_L')}
    legs = [o for o in lpj.coll('Gear').objects if o.name in names]
    doors = [o for o in lpj.coll('Gear').objects if o.name.endswith('L') and (is_door(o.name))]
    for k in range(0, 21):
        lpj.gear_pose(k / 20)
        update()
        D = {**hull, **{o.name: tree([o])[0] for o in doors}}
        for o in legs:
            t = tree([o])[0]
            for n, u in D.items():
                c = len(t.overlap(u))
                if c:
                    out.setdefault(f'{o.name}/{n}', []).append((k, c))
        for o in doors:
            for n in ('Nacelle_L', 'Pylon2.45_L'):
                c = len(D[o.name].overlap(hull[n]))
                if c and k:
                    out.setdefault(f'{o.name}/{n}', []).append((k, c))
    lpj.gear_pose(0.0)
    update()
    return {k: f'steps {v[0][0]}-{v[-1][0]}, worst {max(c for _, c in v)}' for k, v in out.items()}


def hood():
    """The hood on its way up: faces that cut hull, windscreen or cockpit per step, and whether the rams hold together."""
    O = bpy.data.objects
    role = {o.get('lpa_role'): o for o in O if o.get('lpa_role')}
    lid = role['canopy']
    fixed = {n: tree([O[n]])[0] for n in ('Fuselage', 'Windscreen', 'Cockpit', 'HoodHinge')}
    hit, off = {}, 0
    end = lambda o: sum((v.co for v in o.data.vertices if v.co.length > .8 * max(w.co.length for w in o.data.vertices)), Vector())
    for k in range(0, 33):
        for o in (lid, *(role[f'hood{p}{d}'] for p in ('Barrel', 'Rod') for d in ('Left', 'Right'))):
            lpj.preview(o, k / 32)
        update()
        for n, t in fixed.items():
            u = tree([lid])[0]
            c = len({a for a, _ in u.overlap(t) })
            if c and k > 1:                                      # shut, the edges touch
                hit.setdefault(n, []).append((k, c))
        q = (lid.matrix_basis.to_3x3())
        for d in ('Left', 'Right'):
            b, r = role['hoodBarrel' + d], role['hoodRod' + d]
            eye = lid.location + q @ (r.location - lid.location)
            far = end(b)
            tip = end(r)
            axis = (eye - b.location).normalized()
            along = (b.matrix_basis.to_3x3() @ far).normalized()
            back = (q @ r.matrix_basis.to_3x3() @ tip).normalized()
            off = max(off, math.degrees(axis.angle(along)), math.degrees(axis.angle(-back)))
    for o in role.values():
        lpj.preview(o, 0.0)
    update()
    return {'cuts': {n: f'steps {v[0][0]}-{v[-1][0]} of 32, worst {max(c for _, c in v)}' for n, v in hit.items()}, 'ram off axis (deg)': round(off, 2)}


def ground():
    lpj.gear_pose(1.0)
    update()
    return {o.name: round(min(p.z for p in world(o)), 3) for o in lpj.coll('Gear').objects if 'Wheel' in o.name and not is_door(o.name)}


def edges():
    """Open edges per body part (0 for a closed solid)."""
    out = {}
    for o in lpj.coll('Body').objects:
        use = {}
        for p in o.data.polygons:
            for e in p.edge_keys:
                use[e] = use.get(e, 0) + 1
        n = sum(c != 2 for c in use.values())
        if n:
            out[o.name] = n
    return out


if __name__ == '__main__':
    B.rings()
    for n, f in (('signs', signs), ('stowed', stowed), ('shut', shut), ('swing', swing), ('hood', hood), ('ground', ground), ('open edges', edges)):
        print('CHECK', n, json.dumps(f()))
    for n in ('Nacelle_L', 'Nacelle_R'):
        try:
            print('CHECK', n, json.dumps(lpj.nacelle_check(bpy.data.objects[n]), default=str))
        except Exception as e:                                   # noqa: BLE001
            print('CHECK', n, repr(e))
