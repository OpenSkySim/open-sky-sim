"""Checks for a built low-poly model. Read-only: it never saves the .blend.

    blender -b --factory-startup MODEL.blend -P inspect_model.py -- <command> [options]

    counts  [--against OLD.blend]      triangles per part; with --against, what changed and what lost surface
    sheet   OUT.png [NAME ...]         every part (or the named ones) rendered alone, to spot flattened or torn parts
    travel  [--steps 24]               what cuts what while gear, struts and control surfaces move
    outside [--step .05]               gear up, all shut: gear that sticks out, and back faces seen (slits, holes)
    symmetry                           vertices of centre-line parts that have no mirror image
    views   OUT.png --at X,S,Z --from DX,DY,DZ [--dist 6] [--lens 50] [--gear-down]
                                       the model, and the *_ref collection if there is one, from the same camera
    outline OUT_DIR [--skip WORD,...]  how far the model's outline is from the *_ref mesh's, side / top / front, with an
                                       overlay per view; --skip drops reference parts (pylons, aerials) by name

Expects the lowpoly-jet layout: collections Body, Surfaces, Gear (Hook is left out of the moving checks: the sim swings
it), reference collections named *_ref. S is metres aft of the foremost Body point, as in the build scripts.
"""
import argparse
import contextlib
import io
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'lowpoly-jet', 'scripts'))
import lpj  # noqa: E402

COLLS = ('Body', 'Surfaces', 'Gear')


def parts(colls=COLLS):
    return [o for c in colls if c in bpy.data.collections for o in bpy.data.collections[c].objects if o.type == 'MESH']


def update():
    bpy.context.view_layer.update()


def world(o):
    return [o.matrix_world @ v.co for v in o.data.vertices]


def box(v):
    return Vector(map(min, *v)), Vector(map(max, *v))


def neutral():
    for o in parts(('Surfaces',)):
        lpj.preview(o, 0.0)


# ---------------------------------------------------------------- counts and part sheet
def stats():
    out = {}
    for c in COLLS + ('Hook',):
        for o in parts((c,)):
            o.data.calc_loop_triangles()
            out[o.name] = (c, len(o.data.loop_triangles), sum(p.area for p in o.data.polygons))
    return out


def counts(a):
    now = stats()
    if a.against:
        bpy.ops.wm.open_mainfile(filepath=os.path.abspath(a.against))
        old = stats()
        print('TOTAL', sum(v[1] for v in old.values()), '->', sum(v[1] for v in now.values()))
        for n in sorted(set(old) | set(now)):
            p, q = old.get(n), now.get(n)
            if p and q and p[1] == q[1] and abs(p[2] - q[2]) <= .02 * max(p[2], 1e-9):
                continue
            lost = p and q and q[2] < .8 * p[2]
            print('PART %-24s tris %s -> %s  area %s -> %s%s'
                  % (n, p and p[1], q and q[1], p and round(p[2], 3), q and round(q[2], 3), '   LOST SURFACE' if lost else ''))
        return
    for c in COLLS + ('Hook',):
        rows = sorted(((t, n) for n, (k, t, _) in now.items() if k == c), reverse=True)
        print('GROUP', c, sum(t for t, _ in rows), ' '.join(f'{n}:{t}' for t, n in rows))
    print('TOTAL', sum(v[1] for v in now.values()))


def sheet(a):
    obs = [bpy.data.objects[n] for n in a.names] or sorted(parts(COLLS + ('Hook',)), key=lambda o: o.name)
    meshes = [(o.name, o.data.copy()) for o in obs]
    sc = bpy.data.scenes.new('sheet')
    bpy.context.window.scene = sc
    mat, ink = bpy.data.materials.new('m'), bpy.data.materials.new('ink')
    mat.diffuse_color, ink.diffuse_color = (.55, .58, .62, 1), (.9, .7, .1, 1)
    cols = max(1, math.ceil(math.sqrt(len(meshes) * 1.3)))
    rows = math.ceil(len(meshes) / cols)
    turn = Matrix.Rotation(math.radians(25), 4, 'X') @ Matrix.Rotation(math.radians(-55), 4, 'Z')
    for i, (name, me) in enumerate(meshes):
        me.materials.clear()
        me.materials.append(mat)
        for p in me.polygons:
            p.material_index, p.use_smooth = 0, False
        lo, hi = box([v.co for v in me.vertices])
        me.transform(turn @ Matrix.Scale(1.5 / max(*(hi - lo), 1e-6), 4) @ Matrix.Translation(-(lo + hi) / 2))
        x, z = (i % cols) * 2.0, -(i // cols) * 2.2
        o = bpy.data.objects.new(name + '_s', me)
        sc.collection.objects.link(o)
        o.location = (x, 0, z)
        text = bpy.data.curves.new(name + '_t', 'FONT')
        text.body, text.size, text.align_x = name, .17, 'CENTER'
        text.materials.append(ink)
        t = bpy.data.objects.new(name + '_t', text)
        sc.collection.objects.link(t)
        t.location, t.rotation_euler = (x, -1, z - 1.05), (math.pi / 2, 0, 0)
    cam = bpy.data.cameras.new('c')
    cam.type, cam.ortho_scale = 'ORTHO', max(cols * 2.0, rows * 2.2) + .4
    co = bpy.data.objects.new('c', cam)
    sc.collection.objects.link(co)
    sc.camera, co.rotation_euler = co, (math.pi / 2, 0, 0)
    co.location = ((cols - 1), -30, -(rows - 1) * 1.1 - .2)
    r = sc.render
    r.engine, r.filepath = 'BLENDER_WORKBENCH', os.path.abspath(a.out)
    r.resolution_x, r.resolution_y = (2000, int(2000 * rows * 2.2 / (cols * 2.0))) if cols * 2.0 >= rows * 2.2 \
        else (int(2000 * cols * 2.0 / (rows * 2.2)), 2000)
    shade = sc.display.shading
    shade.light, shade.color_type, shade.show_object_outline = 'STUDIO', 'MATERIAL', True
    bpy.ops.render.render(write_still=True)
    print('SHEET', len(meshes), 'parts ->', r.filepath)


# ---------------------------------------------------------------- moving parts
def overlaps(movers, others):
    """{(mover, other): (intersecting triangle pairs, where on the mover)} in the current pose."""
    cache = {}

    def get(o):
        if o.name not in cache:
            v = world(o)
            cache[o.name] = (box(v), BVHTree.FromPolygons(v, [list(p.vertices) for p in o.data.polygons]))
        return cache[o.name]
    out, names = {}, {o.name for o in movers}
    for m in movers:
        (lo, hi), tree = get(m)
        for o in others:
            if o is m or (o.name in names and o.name < m.name):
                continue
            (lo2, hi2), tree2 = get(o)
            if any(lo[i] > hi2[i] or lo2[i] > hi[i] for i in range(3)):
                continue
            hits = tree.overlap(tree2)
            if hits:
                mine = [m.matrix_world @ m.data.polygons[f].center for f, _ in hits]
                c = sum(mine, Vector()) / len(mine)
                out[m.name, o.name] = (len(hits), [round(c.x, 2), round(c.y - lpj.Y(0), 2), round(c.z, 2)])
    return out


def sweep(label, movers, values, pose, rest):
    """Pairs that touch part-way are cuts. Pairs that always touch are joints; pairs that touch only at the rest steps
    are parts meeting where they belong (a shut door in its opening)."""
    seen = []
    for v in values:
        pose(v)
        update()
        seen.append(overlaps(movers, parts()))
    cuts, joints, resting = [], 0, 0
    for pair in set().union(*seen):
        steps = [i for i, s in enumerate(seen) if pair in s]
        if len(steps) == len(seen):
            joints += 1
        elif set(steps) <= set(rest):
            resting += 1
        else:
            cuts.append((*max(seen[i][pair] for i in steps), pair, steps))
    print(f'SWEEP {label}: {len(values)} steps, {len(cuts)} pairs cut part-way, {resting} touch only at rest, {joints} always')
    for n, where, (m, o), steps in sorted(cuts, reverse=True):
        at = [values[i] for i in (steps[0], steps[-1])]
        print(f'  CUT {m} / {o}  at {at[0]:.2f}..{at[1]:.2f} ({len(steps)} steps, worst {n} near x, s, z = {where})')


def travel(a):
    k = a.steps
    unit = [i / k for i in range(k + 1)]
    neutral()
    gear = parts(('Gear',))
    if gear:
        sweep('gear (0 up, 1 down)', gear, unit, lpj.gear_pose, (0, k))
        lpj.gear_pose(1.0)
        struts = [o for o in gear if 'lpa_strut' in o.keys()]
        if struts:
            sweep('struts compressing', struts, unit, lpj.strut_pose, (0,))
            lpj.strut_pose(0.0)
        else:
            print('SWEEP struts: no part carries strut data')
    lpj.gear_pose(1.0)
    groups = {}
    for o in parts(('Surfaces',)):
        groups.setdefault(o.get('lpa_control', '?'), []).append(o)
    for control, obs in sorted(groups.items()):
        both = control in ('pitch', 'roll', 'yaw')
        values = [2 * u - 1 for u in unit] if both else unit

        def pose(v, obs=obs):
            for o in obs:
                lpj.preview(o, v)
        sweep(f'control {control}', obs, values, pose, [i for i, v in enumerate(values) if abs(v) < 1e-6])
        neutral()
    lpj.gear_pose(0.0)
    print('NOTE a part that the sim moves along with another (a jack rod pinned to a panel) is not moved along here')


# ---------------------------------------------------------------- looking in from outside
def sphere(n):
    for i in range(n):
        z = 1 - 2 * (i + .5) / n
        a = math.pi * (1 + 5 ** .5) * (i + .5)
        r = math.sqrt(1 - z * z)
        yield Vector((r * math.cos(a), r * math.sin(a), z))


def outside(a):
    neutral()
    lpj.gear_pose(0.0)
    update()
    gear_names = {o.name for o in parts(('Gear',))}
    V, F, who = [], [], []
    for o in parts():
        n = len(V)
        V += world(o)
        is_gear = o.name in gear_names and 'Door' not in o.name
        for p in o.data.polygons:
            F.append([n + i for i in p.vertices])
            who.append((o.name, is_gear))
    tree = BVHTree.FromPolygons(V, F)
    lo, hi = box(V)
    corners = [Vector((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
    mid, out, back, rays = (lo + hi) / 2, {}, {}, 0
    for d in sphere(a.directions):
        u = d.orthogonal().normalized()
        w = d.cross(u)
        us, ws = [(c - mid) @ u for c in corners], [(c - mid) @ w for c in corners]
        for i in range(int(min(us) / a.step), int(max(us) / a.step) + 1):
            for j in range(int(min(ws) / a.step), int(max(ws) / a.step) + 1):
                q = mid + u * (i * a.step) + w * (j * a.step) + d * 40
                hit, normal, face, _ = tree.ray_cast(q, -d, 90)
                if hit is None:
                    continue
                rays += 1
                name, is_gear = who[face]
                for bad, table in ((is_gear, out), (normal @ d < -.05, back)):
                    if bad:
                        e = table.setdefault(name, [0, [round(c, 2) for c in (hit.x, hit.y - lpj.Y(0), hit.z)]])
                        e[0] += 1
    print(f'RAYS {rays} hit the model')
    for label, table in (('STICKS OUT (gear part seen with all shut)', out), ('BACK FACE SEEN (slit, hole or flipped)', back)):
        print(label, 'none' if not table else '')
        for name, (n, at) in sorted(table.items(), key=lambda kv: -kv[1][0])[:20]:
            print(f'  {name}: {n} rays, first at x, s, z = {at}')


def symmetry(a):
    for o in parts(('Body',)):
        v = world(o)
        lo, hi = box(v)
        if not (lo.x < -.05 and hi.x > .05):
            continue                                             # one of a left/right pair, or a part on one side
        cells = {}
        for p in v:
            cells.setdefault((round(p.x / .01), round(p.y / .01), round(p.z / .01)), []).append(p)
        lone = 0
        for p in v:
            q = Vector((-p.x, p.y, p.z))
            k = (round(q.x / .01), round(q.y / .01), round(q.z / .01))
            lone += not any((r - q).length < .003 for i in (-1, 0, 1) for j in (-1, 0, 1) for m in (-1, 0, 1)
                            for r in cells.get((k[0] + i, k[1] + j, k[2] + m), ()))
        print('SYM %-24s %s' % (o.name, 'mirrored' if not lone else f'{lone} of {len(v)} vertices without a twin'))


# ---------------------------------------------------------------- against the reference mesh
def show_references():
    """Reference collections are usually switched off; turn them on for rendering (nothing is saved)."""
    def walk(layer):
        if layer.collection.name.endswith('_ref'):
            layer.exclude = layer.hide_viewport = False
            layer.collection.hide_render = layer.collection.hide_viewport = False
        for child in layer.children:
            walk(child)
    walk(bpy.context.view_layer.layer_collection)
    update()


def references(skip=()):
    return [o for c in bpy.data.collections if c.name.endswith('_ref') for o in c.all_objects
            if o.type == 'MESH' and not any(w in o.name.lower() for w in skip)]


def views(a):
    x, s, z = (float(t) for t in a.at.split(','))
    d = Vector([float(t) for t in getattr(a, 'from').split(',')])
    show_references()
    ref = references()
    model = parts(COLLS + ('Hook',))
    lpj.gear_pose(1.0 if a.gear_down else 0.0)
    stem, ext = os.path.splitext(os.path.abspath(a.out))
    for tag, shown in (('model', model), ('ref', ref)):
        if not shown:
            continue
        keep = {o.name for o in shown}
        for o in bpy.data.objects:
            o.hide_render = o.name not in keep
        with contextlib.redirect_stdout(io.StringIO()):
            lpj.render_closeup(f'{stem}_{tag}{ext}', Vector((x, lpj.Y(s), z)), d, a.dist, a.lens, (1200, 800))
        print('VIEW', f'{stem}_{tag}{ext}')


def silhouette(objs, direction, centre, size, path, k):
    """Flat white render of objs seen from direction, k metres per pixel; a bool array, row 0 at the bottom."""
    keep = {o.name for o in objs}
    for o in bpy.data.objects:
        o.hide_render = o.name not in keep
    sc = bpy.context.scene
    cam = bpy.data.objects.new('_sil', bpy.data.cameras.new('_sil'))
    sc.collection.objects.link(cam)
    cam.data.type, cam.data.ortho_scale, cam.data.clip_end = 'ORTHO', max(size) * k, 500
    d = Vector(direction)
    cam.location = centre + d * 100
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler() if abs(d.z) < .9 else (0, 0, math.pi / 2)
    sc.camera = cam
    r = sc.render
    r.engine, r.film_transparent, r.filepath = 'BLENDER_WORKBENCH', True, path
    r.resolution_x, r.resolution_y, r.resolution_percentage = size[0], size[1], 100
    sc.display.shading.light, sc.display.shading.color_type, sc.display.shading.single_color = 'FLAT', 'SINGLE', (1, 1, 1)
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)
    img = bpy.data.images.load(path)
    px = np.empty(len(img.pixels), dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return px.reshape(size[1], size[0], 4)[:, :, 3] > .5


def close_slits(mask, radius=3):
    """Morphological closing: fills see-through lines up to 2 * radius pixels wide, so they do not count as outline."""
    out = mask
    for grow in (True, False):
        for _ in range(radius):
            step = out.copy()
            for axis, way in ((0, 1), (0, -1), (1, 1), (1, -1)):
                n = np.roll(out, way, axis)
                step = step | n if grow else step & n
            out = step
    return out | mask


def edge(mask):
    inner = mask.copy()
    for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
        inner &= np.roll(mask, step, axis)
    return np.argwhere(mask & ~inner).astype(np.float32)


def distances(a, b):
    return np.concatenate([np.sqrt(((a[i:i + 500, None] - b[None]) ** 2).sum(-1).min(1)) for i in range(0, len(a), 500)])


def outline(a):
    out = os.path.abspath(a.out)
    os.makedirs(out, exist_ok=True)
    show_references()
    ref = references([w.lower() for w in a.skip.split(',') if w])
    if not ref:
        sys.exit('no *_ref collection with meshes in this file')
    neutral()
    lpj.gear_pose(0.0)
    update()
    gear_names = {o.name for o in parts(('Gear',))}
    model = [o for o in parts() if o.name not in gear_names or 'Door' in o.name]
    lo, hi = box([p for o in model + ref for p in world(o)])
    centre, ext = (lo + hi) / 2, (hi - lo) * 1.04
    for view, d, w, h in (('side', (1, 0, 0), ext.y, ext.z), ('top', (0, 0, 1), ext.y, ext.x), ('front', (0, -1, 0), ext.x, ext.z)):
        size = (max(64, int(w / a.pixel)), max(64, int(h / a.pixel)))
        m = silhouette(model, d, centre, size, os.path.join(out, f'{view}_model.png'), a.pixel)
        r = silhouette(ref, d, centre, size, os.path.join(out, f'{view}_ref.png'), a.pixel)
        cm, cr = close_slits(m), close_slits(r)
        slits = int((cm & ~m & r).sum())
        if slits:
            print(f'SLITS   {view:5} {slits} pixels where the model lets the background through and the reference does not')
        em, er = edge(cm), edge(cr)
        for label, p, q in (('model->ref', em, er), ('ref->model', er, em)):
            dist = distances(p, q) * a.pixel * 100
            worst = p[dist.argmax()]
            print('OUTLINE %-5s %-10s mean %.1f  p95 %.1f  max %.0f cm (worst at pixel %d,%d from bottom left)'
                  % (view, label, dist.mean(), np.percentile(dist, 95), dist.max(), worst[1], worst[0]))
        rgba = np.ones((size[1], size[0], 4), dtype=np.float32)
        rgba[m & r] = (.75, .75, .75, 1)
        rgba[m & ~r] = (.85, .15, .1, 1)
        rgba[r & ~m] = (.1, .35, .9, 1)
        img = bpy.data.images.new('o', size[0], size[1], alpha=True)
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw, img.file_format = os.path.join(out, f'{view}_overlay.png'), 'PNG'
        img.save()
        bpy.data.images.remove(img)
        print('OVERLAY', os.path.join(out, f'{view}_overlay.png'), '(grey both, red model only, blue reference only)')


def main():
    p = argparse.ArgumentParser(prog='inspect_model.py')
    sub = p.add_subparsers(dest='cmd', required=True)
    c = sub.add_parser('counts')
    c.add_argument('--against')
    c.set_defaults(f=counts)
    c = sub.add_parser('sheet')
    c.add_argument('out')
    c.add_argument('names', nargs='*')
    c.set_defaults(f=sheet)
    c = sub.add_parser('travel')
    c.add_argument('--steps', type=int, default=24)
    c.set_defaults(f=travel)
    c = sub.add_parser('outside')
    c.add_argument('--step', type=float, default=.05)
    c.add_argument('--directions', type=int, default=26)
    c.set_defaults(f=outside)
    c = sub.add_parser('symmetry')
    c.set_defaults(f=symmetry)
    c = sub.add_parser('views')
    c.add_argument('out')
    c.add_argument('--at', required=True)
    c.add_argument('--from', required=True)
    c.add_argument('--dist', type=float, default=6.0)
    c.add_argument('--lens', type=float, default=50.0)
    c.add_argument('--gear-down', action='store_true')
    c.set_defaults(f=views)
    c = sub.add_parser('outline')
    c.add_argument('out')
    c.add_argument('--skip', default='')
    c.add_argument('--pixel', type=float, default=.01, help='metres per pixel')
    c.set_defaults(f=outline)
    argv = sys.argv[sys.argv.index('--') + 1:]
    for flag in ('--at', '--from'):                              # "-1,0,0" would read as an option
        if flag in argv[:-1]:
            i = argv.index(flag)
            argv[i:i + 2] = [f'{flag}={argv[i + 1]}']
    a = p.parse_args(argv)
    # s = 0 at the foremost point of the body, which is where the build scripts put it
    body = parts(('Body',))
    if body:
        nose = min(v.y for o in body for v in world(o))
        lpj.set_length(-2 * nose, bpy.context.scene.get('lpa_id', 'model'), nose)
    a.f(a)


main()
