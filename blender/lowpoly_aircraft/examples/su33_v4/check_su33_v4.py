"""Su-33 v4 checks, run through the Blender connector after build(): control directions, gear stowage,
nacelles, and flat silhouettes of model and reference on one pixel grid (1 cm) for the overlay."""
import os

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

VIEWS = {'side': (1, 0, 0), 'top': (0, 0, 1), 'front': (0, -1, 0)}
GEAR_SKIN = ('#gear_c6_', '#gear_l14_', '#gear_r14_', '#gear_l9_', '#gear_r9_')
CLUTTER = ('#gear_', '#wheel_', '#hook', '#pylon_1', '#pylon_2', '#pylon_9', '#pbs_', '#cockpit', '#seat',
           '#optic2', '#blister2', '#blister3', '#tail2', '#tail3')


def world(o):
    return [o.matrix_world @ v.co for v in o.data.vertices]


def signs(lpj):
    out = {}
    te, le, tip = (lambda v: max(range(len(v)), key=lambda i: v[i].y)), (lambda v: min(range(len(v)), key=lambda i: v[i].y)), \
        (lambda v: max(range(len(v)), key=lambda i: abs(v[i].x)))
    want = {'flap': (te, 2, -1), 'slat': (le, 2, -1), 'wingFold': (tip, 2, 1), 'stabFold': (tip, 2, 1), 'elevator': (te, 2, 1),
            'canard': (te, 2, -1), 'rudder': (te, 0, -1), 'aileronLeft': (te, 2, -1), 'aileronRight': (te, 2, 1),
            'louvre': (te, 2, 1), 'canopy': (le, 2, 1), 'speedbrake': (te, 2, 1), 'brakeBarrel': (le, 2, 1), 'brakeRod': (te, 2, -1)}
    for o in lpj.coll('Surfaces').objects:
        pick, comp, sg = next(v for k, v in want.items() if o.name.startswith(k))
        lpj.preview(o, 0.0)
        bpy.context.view_layer.update()
        a = world(o)
        i = pick(a)
        lpj.preview(o, 1.0)
        bpy.context.view_layer.update()
        d = world(o)[i][comp] - a[i][comp]
        lpj.preview(o, 0.0)
        out[o.name] = bool(d * sg > 0.02)
    bpy.context.view_layer.update()
    return {'ok': all(out.values()), 'wrong': [k for k, v in out.items() if not v], 'n': len(out)}


def louvres(lpj, steps=5):
    """Through the whole travel no plate may cut the nacelle or its neighbour: overlapping face pairs per step."""
    def tree(o):
        return BVHTree.FromPolygons(world(o), [p.vertices for p in o.data.polygons])
    out = {}
    for side, sk in (('Left', 'Nacelle_L'), ('Right', 'Nacelle_R')):
        skin = tree(bpy.data.objects[sk])
        slats = sorted((o for o in lpj.coll('Surfaces').objects if o.name.startswith('louvre') and o.name.endswith(side)),
                       key=lambda o: o.location.y)
        for k in range(steps):
            for o in slats:
                lpj.preview(o, k / (steps - 1))
            bpy.context.view_layer.update()
            ts = [tree(o) for o in slats]
            out[f'{side} {k / (steps - 1):.2f}'] = [sum(len(t.overlap(skin)) for t in ts), sum(len(a.overlap(b)) for a, b in zip(ts, ts[1:]))]
        for o in slats:
            lpj.preview(o, 0.0)
    bpy.context.view_layer.update()
    return out


def inside(p, trees):
    for t in trees:
        for d in (Vector((0.01, 0.02, 1)).normalized(),):
            n, q = 0, p.copy()
            while True:
                h = t.ray_cast(q, d, 50)
                if h[0] is None:
                    break
                n += 1
                q = h[0] + d * 1e-4
            if n % 2:
                return True
    return False


def gear(lpj):
    out = {}
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    trees = []
    for o in list(lpj.coll('Body').objects) + list(lpj.coll('Surfaces').objects):
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.transform(o.matrix_world)
        trees.append(BVHTree.FromBMesh(bm))
        bm.free()
    shut = [BVHTree.FromPolygons(world(o), [p.vertices for p in o.data.polygons]) for o in lpj.coll('Gear').objects if 'Door' in o.name]

    def behind_door(p):                                          # in the open bay, but covered sideways and from below
        side = Vector((1 if p.x > 0 else -1, 0, 0))
        return any(t.ray_cast(p, side, .6)[0] is not None for t in shut + trees) and any(t.ray_cast(p, Vector((0, 0, -1)), .8)[0] is not None for t in shut)
    for o in lpj.coll('Gear').objects:
        if 'Door' not in o.name and 'Bay' not in o.name:
            v = world(o)
            bad = [p for p in v if not inside(p, trees) and not behind_door(p)]
            out[o.name] = [len(bad), len(v)] + ([[round(c, 2) for c in max(bad, key=lambda p: p.z)]] if bad else [])
    lpj.gear_pose(1.0)
    bpy.context.view_layer.update()
    out['ground'] = {o.name: round(min(p.z for p in world(o)), 3) for o in lpj.coll('Gear').objects if 'Wheel' in o.name}
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return out


def tree_of_material(lpj, want):
    v, f = [], []
    for o in lpj.coll('Body').objects:
        if o.name.startswith('BayRibs'):
            continue
        n = len(v)
        v += world(o)
        f += [[n + i for i in p.vertices] for p in o.data.polygons if want(o.data.materials[p.material_index].name)]
    return BVHTree.FromPolygons(v, f)


def covers(lpj, ns):
    """Does the housing or the hull show through a closed door or an open bay? Rays onto the skin from
    outside: the door (gear up) and the bay (gear down) must be met first. Returns misses per part."""
    def tree(objs):
        bm = bmesh.new()
        for o in objs:
            m = o.data.copy()
            m.transform(o.matrix_world)
            bm.from_mesh(m)
            bpy.data.meshes.remove(m)
        t = BVHTree.FromBMesh(bm)
        bm.free()
        return t
    Y, out, steps = ns['Y'], {}, lambda a, b, n: [a + (b - a) * (i + .5) / n for i in range(n)]
    body = tree(lpj.coll('Body').objects)
    lit = tree_of_material(lpj, lambda m: 'ENGINE' not in m)   # the main bays are cut into the housing: nothing pale may show in them
    G = {o.name: o for o in lpj.coll('Gear').objects}
    for pose, parts in ((0.0, (('NoseDoor', 6.05, 8.66), ('WheelDoorL', 11.86, 13.225), ('StrutDoorL', 13.245, 15.78))),
                        (1.0, (('NoseBay', 6.05, 8.66), ('MainBayL', 11.87, 15.77)))):
        lpj.gear_pose(pose)
        bpy.context.view_layer.update()
        for name, s0, s1 in parts:
            part, bad, n = tree([G[name]]) if name in G else None, 0, 0
            for s in steps(s0, s1, 60):
                rays = []
                if name.startswith('Nose'):
                    rays = [(Vector((x, Y(s), -1)), Vector((0, 0, 1))) for x in steps(-.28, .28, 15)]
                else:
                    a, b = ns['boom_path'](s, 0, False, 1), ns['boom_path'](s, .15, False, 1)
                    for (p, q), (p2, q2) in zip(zip(a, b), list(zip(a, b))[1:]):
                        for f in (.2, .5, .8):
                            i, o = p.lerp(p2, f), q.lerp(q2, f)
                            if i.x > a[0].x + .02 and i.z < .24:
                                rays.append((o, (i - o).normalized()))
                for o, d in rays:
                    if part is None:
                        n += 1
                        bad += body.ray_cast(o, d, 2)[3] is None or (lit.ray_cast(o, d, 2)[3] or 9) < body.ray_cast(o, d, 2)[3] + 1e-4
                        continue
                    hb, hp = body.ray_cast(o, d, 2)[3], part.ray_cast(o, d, 2)[3]
                    n += 1
                    bad += hp is None or (hb is not None and hb < hp)
            out[name] = [bad, n]
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    return out


def silhouettes(out, k=0.01):
    sc = bpy.context.scene
    cam = bpy.data.objects.new('chk', bpy.data.cameras.new('chk'))
    sc.collection.objects.link(cam)
    old = sc.camera, sc.render.engine
    sc.camera = cam
    cam.data.type, cam.data.ortho_scale, cam.data.clip_end = 'ORTHO', 23.0, 200
    sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading
    sh.light, sh.color_type, sh.single_color = 'FLAT', 'SINGLE', (1, 1, 1)
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 2300, 1600, 100
    ref = bpy.data.collections['su33_v4_ref']
    ref.hide_viewport = False
    model = [o for c in ('Body', 'Surfaces', 'Gear') for o in bpy.data.collections[c].objects if c != 'Gear' or 'Door' in o.name]
    others = {o: o.hide_render for o in bpy.data.objects}
    for who in ('ref', 'model'):
        for o in others:
            o.hide_render = True
        for o in (model if who == 'model' else [o for o in ref.objects if any(c in o.name for c in GEAR_SKIN) or not any(c in o.name for c in CLUTTER)]):
            o.hide_render = False
        for n, d in VIEWS.items():
            d = Vector(d)
            cam.location = d * 60 + Vector((0, 0, 1.0 if n != 'top' else 0))
            cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
            if n == 'top':
                cam.rotation_euler = (0, 0, 1.5707963)
            sc.render.filepath = os.path.join(out, f'sil_{who}_{n}.png')
            bpy.ops.render.render(write_still=True)
    for o, h in others.items():
        o.hide_render = h
    for o in ref.objects:
        o.hide_render = True
    ref.hide_viewport = True
    sh.light, sh.color_type = 'STUDIO', 'MATERIAL'
    bpy.data.objects.remove(cam)
    sc.camera, sc.render.engine = old[0], old[1]


def parked(lpj, on=True):
    """Pose wings and stabilator tips folded and the canopy open, with the parts that ride on them."""
    S = {o.name: o for o in lpj.coll('Surfaces').objects}
    for o in S.values():
        if on and o['lpa_control'] in ('fold', 'doors'):
            lpj.preview(o, 1.0)
    for o in S.values():
        p = S.get(o.get('lpa_sweep_parent', ''))
        if p is None:
            continue
        if on:
            q = p.rotation_quaternion
            if p['lpa_control'] == 'fold' and o['lpa_control'] != 'fold':
                o['_rest'] = list(o.location)
                o.rotation_mode = 'QUATERNION'
                o.location = p.location + q @ (o.location - p.location)
                o.rotation_quaternion = q
        elif '_rest' in o:
            o.location = o['_rest']
            del o['_rest']
    if not on:
        for o in S.values():
            lpj.preview(o, 0.0)
    bpy.context.view_layer.update()


def nacelles(lpj):
    """lpj.nacelle_check on both engines, with the flame holders (they stand in the pipe on purpose) left out."""
    body = bpy.data.collections['Body']
    out = [o for o in body.objects if o.name.startswith('Flame_')]
    for o in out:
        body.objects.unlink(o)
    try:
        return {n: lpj.nacelle_check(bpy.data.objects[n]) for n in ('Nacelle_L', 'Nacelle_R')}
    finally:
        for o in out:
            body.objects.link(o)
