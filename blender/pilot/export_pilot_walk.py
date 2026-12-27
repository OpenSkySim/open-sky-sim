"""Export the pilot from pilot_walk.blend to assets/pilot.glb, the game's one pilot model.

Run from the repository root after build_walker.py, which rebuilds
pilot_walk.blend from the seated pilot in pilot.blend: edit the seated pilot,
then run both.

    blender -b blender/pilot/pilot_walk.blend -P blender/pilot/export_pilot_walk.py

The same figure walks, stands, sits in a chair or in a cockpit (by clip), and
wears the helmet or not (by the parts the game shows: Scalp and Hair, or
HeadGear). Its ejection seat is a model of its own (export_seat.py).

Conventions the game relies on (see src/script/scene/entities/pilotWalk.ts and pilotFigure.ts):
- Origin on the ground between the feet; Blender -Y forward, +Z up.
- Parts are unparented and keyed in world space (the game flattens the node
  tree on load); each clip is an NLA track named Idle, Walk, Run, Chair, Sit or Rest on every
  part, exported as one glTF animation per track.
- Materials are named after palette categories, as for assets/pilot.glb.
- The suit is one static mesh, Body, skinned in the game (pilotBody.ts) to
  the parts' poses by its _SKIN_BONES and _SKIN_WEIGHTS vertex attributes.
"""
import json
import os
import struct

import bpy

# The exporter samples every clip on every frame. The Chair clip is keyed only every few frames
# (build_walker.py CHAIR_KEY_STEP) and moves slowly over a minute: its keys between are thinned out
# again after export, the game going straight from key to key just the same.
THIN_CLIPS = {'Chair': 4}


def thin_clips(path, thin):
    """Keep only every n-th key (and the last) of the named clips' tracks in the .glb at `path`, and
    drop the data no longer used."""
    with open(path, 'rb') as f:
        data = f.read()
    json_len = struct.unpack_from('<I', data, 12)[0]
    gltf = json.loads(data[20:20 + json_len])
    bin_start = 20 + json_len + 8
    binary = data[bin_start:bin_start + struct.unpack_from('<I', data, 20 + json_len)[0]]
    views, accessors = gltf['bufferViews'], gltf['accessors']
    sizes = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
    added = []      # (accessor, bytes) of the thinned accessors

    def thinned(index, keep):
        acc = accessors[index]
        assert acc['componentType'] == 5126 and 'sparse' not in acc, acc
        n = sizes[acc['type']]
        view = views[acc['bufferView']]
        start = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
        stride = view.get('byteStride', 4 * n)
        rows = [struct.unpack_from('<%df' % n, binary, start + i * stride) for i in keep]
        new = dict(acc, count=len(rows), byteOffset=0)
        if 'min' in acc:
            new['min'] = [min(r[c] for r in rows) for c in range(n)]
            new['max'] = [max(r[c] for r in rows) for c in range(n)]
        added.append((new, b''.join(struct.pack('<%df' % n, *r) for r in rows)))
        return len(accessors) + len(added) - 1

    for anim in gltf.get('animations', []):
        step = thin.get(anim.get('name'))
        if not step:
            continue
        done = {}
        for sampler in anim['samplers']:
            count = accessors[sampler['input']]['count']
            keep = list(range(0, count, step))
            if keep[-1] != count - 1:
                keep.append(count - 1)
            for key in ('input', 'output'):
                old = sampler[key]
                if old not in done:
                    done[old] = thinned(old, keep)
                sampler[key] = done[old]
    if not added:
        return
    # The new accessors in views of their own; then every view still in use packed afresh.
    for acc, raw in added:
        views.append({'buffer': 0, 'byteOffset': 0, 'byteLength': len(raw), '_raw': raw})
        acc['bufferView'] = len(views) - 1
        accessors.append(acc)
    used = {a['bufferView'] for a in accessors if 'bufferView' in a}
    used |= {img['bufferView'] for img in gltf.get('images', []) if 'bufferView' in img}
    # Accessors no longer used by anything (the thinned clips' old ones) go, and their views.
    refs = set()
    for mesh in gltf.get('meshes', []):
        for prim in mesh['primitives']:
            refs |= set(prim['attributes'].values())
            if 'indices' in prim:
                refs.add(prim['indices'])
            for target in prim.get('targets', []):
                refs |= set(target.values())
    for anim in gltf.get('animations', []):
        for sampler in anim['samplers']:
            refs |= {sampler['input'], sampler['output']}
    for skin in gltf.get('skins', []):
        if 'inverseBindMatrices' in skin:
            refs.add(skin['inverseBindMatrices'])
    acc_map, new_accessors = {}, []
    for i, acc in enumerate(accessors):
        if i in refs:
            acc_map[i] = len(new_accessors)
            new_accessors.append(acc)
    used = {a['bufferView'] for a in new_accessors if 'bufferView' in a}
    used |= {img['bufferView'] for img in gltf.get('images', []) if 'bufferView' in img}
    view_map, new_views, out_bin = {}, [], bytearray()
    for i, view in enumerate(views):
        if i not in used:
            continue
        raw = view.pop('_raw', None)
        if raw is None:
            raw = binary[view.get('byteOffset', 0):view.get('byteOffset', 0) + view['byteLength']]
        out_bin += b'\0' * (-len(out_bin) % 4)
        view['byteOffset'] = len(out_bin)
        out_bin += raw
        view_map[i] = len(new_views)
        new_views.append(view)
    out_bin += b'\0' * (-len(out_bin) % 4)
    for acc in new_accessors:
        if 'bufferView' in acc:
            acc['bufferView'] = view_map[acc['bufferView']]
    for img in gltf.get('images', []):
        if 'bufferView' in img:
            img['bufferView'] = view_map[img['bufferView']]
    for mesh in gltf.get('meshes', []):
        for prim in mesh['primitives']:
            prim['attributes'] = {k: acc_map[v] for k, v in prim['attributes'].items()}
            if 'indices' in prim:
                prim['indices'] = acc_map[prim['indices']]
            prim['targets'] = [{k: acc_map[v] for k, v in t.items()} for t in prim.get('targets', [])] or None
            if prim['targets'] is None:
                del prim['targets']
    for anim in gltf.get('animations', []):
        for sampler in anim['samplers']:
            sampler['input'], sampler['output'] = acc_map[sampler['input']], acc_map[sampler['output']]
    for skin in gltf.get('skins', []):
        if 'inverseBindMatrices' in skin:
            skin['inverseBindMatrices'] = acc_map[skin['inverseBindMatrices']]
    gltf['accessors'], gltf['bufferViews'] = new_accessors, new_views
    gltf['buffers'][0]['byteLength'] = len(out_bin)
    js = json.dumps(gltf, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    total = 12 + 8 + len(js) + 8 + len(out_bin)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(js), 0x4E4F534A) + js)
        f.write(struct.pack('<II', len(out_bin), 0x004E4942) + bytes(out_bin))

out = os.path.join(os.getcwd(), 'assets', 'pilot.glb')
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_texcoords=False,
    # The skin of the head is shaded smooth (build_walker.py smooth_skin).
    export_normals=True,
    export_materials='EXPORT',
    # The Body's skin (_SKIN_BONES, _SKIN_WEIGHTS: see build_walker.py).
    export_attributes=True,
    export_animations=True,
    export_animation_mode='NLA_TRACKS',
    export_force_sampling=True,
    # Keep every part's track in every clip, constant or not: a part a clip
    # does not key would keep the pose the previous clip left it in.
    export_optimize_animation_size=False,
    export_optimize_animation_keep_anim_object=True,
)
thin_clips(out, THIN_CLIPS)
print('exported', out, os.path.getsize(out), 'bytes')
