"""Bake the Hangar's Paint skins into an .aircraft.pack as liveries, for the sim.

    blender -b --factory-startup -P bake.py -- <unpainted.pack> <paint.json> <out dir> [--db viewer/db/aircraft/<id>] [--gear-only]

The shapes are cut into the skin by the builder's own lpa/paint.py, in the order the Hangar draws them.
--db adds what was painted by hand in the Hangar. Writes <out dir>/<id>.aircraft.pack; rerun it after the
model is rebuilt or a skin is repainted. The default skin stays as built.
The gear doors take the same shapes, looked up with the doors shut. --gear-only adds just them to a baked pack.
"""
import json
import sys
import zipfile
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import barycentric_transform

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import paint  # noqa: E402
import stitch  # noqa: E402
from lpa import geometry as geo  # noqa: E402
from lpa import paint as lpa_paint  # noqa: E402


def with_db(skin, sid, db):
    """The skin with the Hangar's saved shapes over its built-in ones (as index.html paintRegions)."""
    regions = {r.get('id') or f'r{i}': {**r, 'id': r.get('id') or f'r{i}'} for i, r in enumerate(skin.get('regions', []))}
    base = skin.get('base')
    folder = db / f'paint_{sid}' if db else None
    for f in sorted(folder.glob('*.json')) if folder and folder.is_dir() else []:
        doc = json.loads(f.read_text(encoding='utf8'))
        if f.stem == 'base':
            base = doc.get('base') or base
        else:
            regions[f.stem] = {**regions.get(f.stem, {}), **doc}
    live = [r for r in regions.values() if not r.get('removed') and len(r.get('pts') or []) >= 3]
    rank = lambda r: 3 if r['view'].startswith('dir:') else {'side': 0, 'bottom': 1, 'top': 2}.get(r['view'], 3)
    return base, sorted(live, key=rank)


def make_object(name, tris):
    """A welded mesh of the skin triangles [(local, world)...]; each face remembers its source triangle."""
    bm = bmesh.new()
    src = bm.faces.layers.int.new('src')
    verts = {}
    for i, tri in enumerate(tris):
        vs = []
        for v in tri:
            key = tuple(round(c, 4) for c in v[2])
            if key not in verts:
                verts[key] = bm.verts.new(geo.to_bl(v[2]))
            vs.append(verts[key])
        if len(set(vs)) == 3:
            try:
                bm.faces.new(vs)[src] = i + 1
            except ValueError:                        # the same three corners twice
                pass
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(geo.get_material(paint.GREY))
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def ears(corners):
    """Triangles of a convex polygon that may have corners in the middle of its sides: the best ear first, so
    no triangle is a flat one, which would leave its neighbour running past a corner (a bright hairline)."""
    left = list(corners)

    def area(i):
        a, b, c = (Vector(left[(i + k) % len(left)][2]) for k in (-1, 0, 1))
        longest = max((a - b).length, (b - c).length, (c - a).length, 1e-9)
        return (b - a).cross(c - a).length / longest

    while len(left) > 3:
        i = max(range(len(left)), key=area)
        yield left[i - 1], left[i], left[(i + 1) % len(left)]
        del left[i]
    yield tuple(left)


def pieces_of(ob, tris):
    """{colour: [vertex, ...]} of the painted mesh, with each corner's data taken from its source triangle."""
    out = {}
    me = ob.data
    src = me.attributes['src'].data
    for poly in me.polygons:
        tri = tris[src[poly.index].value - 1]
        a, b, c = (Vector(v[2]) for v in tri)
        corners = []
        for i in poly.vertices:
            p = Vector(geo.from_bl(me.vertices[i].co))
            w = barycentric_transform(p, a, b, c, Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)))
            # the cut point itself, moved back by the part's offset: weighing the source corners instead goes wild on
            # a needle-thin triangle and pulls the point off its neighbours
            shift = [sum(v[2][j] - v[0][j] for v in tri) / 3 for j in range(3)]
            turned = any(abs(v[2][j] - v[0][j] - shift[j]) > 1e-4 for v in tri for j in range(3))
            local = (tuple(sum(w[k] * tri[k][0][j] for k in range(3)) for j in range(3)) if turned
                     else tuple(p[j] - shift[j] for j in range(3)))
            n = [max(0.0, min(1.0, x)) for x in w]
            normal = tuple(sum(n[k] * tri[k][1][j] for k in range(3)) / (sum(n) or 1.0) for j in range(3))
            corners.append((local, normal, tuple(p)))
        colour = me.materials[poly.material_index].name
        for tri_ in ears(corners):
            out.setdefault(colour, []).extend(tri_)
    return out


def closed_pose(data):
    """The gear GLB posed as its clips start (gear up, doors shut); the pack's own pose is gear down."""
    js, blob = paint.read_glb(data)
    for anim in js.get('animations', []):
        for channel in anim['channels']:
            node = js['nodes'][channel['target']['node']]
            first = paint.read_accessor(js, blob, anim['samplers'][channel['sampler']]['output'])[0]
            node[channel['target']['path']] = list(first)
    return paint.write_glb(js, blob)


def door_meshes(data):
    js, _ = paint.read_glb(data)
    return {n['mesh'] for n in js['nodes'] if 'mesh' in n and 'door' in n.get('name', '').lower()}


def paint_skin(files, parts, base, regions, gear=None):
    """{path: repainted GLB} for the body, every surface that has skin and the gear doors (of *gear*)."""
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    made = []                                                  # (path, key, object, triangles)
    doors = door_meshes(files[gear]) if gear else set()
    for path, offset in parts + ([(gear, (0, 0, 0))] if doors else []):
        prims = {}
        data = closed_pose(files[path]) if path == gear else files[path]
        for mi, pi, tri, _ in paint.triangles(data, offset, {paint.GREY}):
            if path == gear and mi not in doors:
                continue
            prims.setdefault((mi, pi), []).append(tri)
        for key, tris in prims.items():
            made.append((path, key, make_object(f'{path}:{key}', tris), tris))
    bpy.context.view_layer.update()
    tree = lpa_paint.occluder_tree([m[2] for m in made])
    out = {}
    for path, key, ob, tris in made:
        lpa_paint.apply_pattern(ob, {'material': paint.GREY, 'base': base, 'regions': regions}, occluder=tree)
        out.setdefault(path, {})[key] = pieces_of(ob, tris)
    return {path: paint.assemble(*paint.read_glb(files[path]), prims) for path, prims in out.items()}


def main(src, paint_json, out_dir, db=None, gear_only=False):
    with zipfile.ZipFile(src) as z:
        files = {n: z.read(n) for n in z.namelist()}
    manifest = json.loads(files['manifest.json'])
    aid = manifest['id']
    parts = [(manifest['body'], (0, 0, 0))] + [(s['path'], tuple(s['pivot'])) for s in manifest['surfaces']]
    gear = manifest.get('gear')
    # --gear-only: the pack is baked already; add the painted doors and leave every other model as it is.
    baked = {e['id']: e for e in manifest.get('liveries', [])}
    liveries = [{'id': 'default', 'name': 'Grey'}]
    counts = {}
    for skin in json.loads(Path(paint_json).read_text(encoding='utf8'))['skins'][1:]:
        lid = skin['id']
        base, regions = with_db(skin, lid, db and Path(db))
        painted = paint_skin(files, parts, base or '#aeb2b4', regions, gear)
        gear_name = f'{aid}_liv_{lid}_gear.glb'
        if gear in painted:
            files[gear_name] = stitch.stitch_glb(painted[gear])
        if gear_only:
            if gear in painted:
                baked[lid]['gear'] = gear_name
            continue
        body = f'{aid}_liv_{lid}.glb'
        files[body] = painted[manifest['body']]
        entry = {'id': lid, 'name': skin['name'], 'body': body}
        surfaces = {s['role']: f'{aid}_liv_{lid}_{s["role"]}.glb' for s in manifest['surfaces'] if s['path'] in painted}
        for s in manifest['surfaces']:
            if s['role'] in surfaces:
                files[surfaces[s['role']]] = painted[s['path']]
        if surfaces:
            entry['surfaces'] = surfaces
        if gear in painted:
            entry['gear'] = gear_name
        liveries.append(entry)
        js, _ = paint.read_glb(files[body])
        counts[lid] = sum(js['accessors'][p['indices']]['count'] // 3 for m in js['meshes'] for p in m['primitives'])
    if not gear_only:
        manifest['liveries'] = liveries
    files['manifest.json'] = json.dumps(manifest, indent=1).encode()
    if not gear_only:
        stitch.stitch_files(files)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out / f'{aid}.aircraft.pack', 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    print('BAKED', aid, 'body triangles', counts, 'pack', (out / f'{aid}.aircraft.pack').stat().st_size // 1024, 'kB')


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    main(args[0], args[1], args[2], args[args.index('--db') + 1] if '--db' in args else None,
         '--gear-only' in args)
