"""Blender scene -> sim aircraft pack.

Reads the collections the builder creates (and that you may have edited by
hand in Blender) and writes what the sim loads:

    <id>.glb            body (collection "Body")
    <id>_skin_<s>.glb   body in another skin (paint.json "skins"; manifest "liveries")
    <id>_skin_<s>_<role>.glb, <id>_skin_<s>_gear.glb   its painted surfaces and gear
    <id>_shadow.glb     flat ground silhouette (collection "Shadow")
    <id>_gear.glb       animated landing gear (collection "Gear")
    <id>_<role>.glb     one hinge-pivoted model per control surface ("Surfaces")
    manifest.json       what aircraftRegistry.ts reads
    <id>.aircraft.pack  zip of all the above (pack files are stored by basename)

Control surfaces carry their hinge as custom properties (lpa_role,
lpa_control, lpa_sign, lpa_range_deg, lpa_axis); the object origin is the
hinge pivot. Gear objects carry one action each, named "<object>Action",
running from gear up (first frame) to gear down (last frame).
"""
from __future__ import annotations

import json
import math
import os
import zipfile

import bpy  # type: ignore

from .geometry import from_bl


def _objects(collection: str) -> list[bpy.types.Object]:
    coll = bpy.data.collections.get(collection)
    if coll is None:
        return []
    return sorted((o for o in coll.objects if o.type == 'MESH'), key=lambda o: o.name)


def _export_glb(path: str, objects: list[bpy.types.Object], animations: bool) -> None:
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    for o in objects:
        o.hide_set(False)
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    kwargs = dict(
        filepath=path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials='EXPORT',
        export_normals=True,
        export_texcoords=False,
        export_animations=animations,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
    )
    if animations:
        kwargs.update(export_animation_mode='ACTIONS', export_force_sampling=True,
                      export_frame_range=False, export_anim_single_armature=False)
    bpy.ops.export_scene.gltf(**kwargs)


def _export_skins(out_dir: str, aid: str, body: list, files: list) -> list[dict]:
    """The other skins (build.py: hull meshes '0_Body~<skin id>') as body models of their own.

    Returns the manifest's 'liveries': the default skin first (the pack's body), then one entry
    per skin with its body file. Separate body meshes take the skin's base colour.
    """
    from .geometry import get_material
    scene = bpy.context.scene
    variants = json.loads(scene.get('lpa_skins') or '[]')
    if not variants:
        return []
    default = json.loads(scene.get('lpa_skin_default') or '{}')
    hull = next((o for o in body if o.name == '0_Body'), None)
    if hull is None:
        raise RuntimeError('skins need the hull object 0_Body')
    orig = hull.data
    liveries = [{'id': 'default', 'name': default.get('name', 'Default')}]
    for v in variants:
        me = bpy.data.meshes[v['mesh']]
        fname = f'{aid}_skin_{v["id"]}.glb'
        swapped, datas = [], []
        orig_name, me_name = orig.name, me.name
        livery = {'id': v['id'], 'name': v['name'], 'body': fname}
        try:
            orig.name = '0_Body~default'
            me.name = '0_Body'
            hull.data = me
            # The parts painted in this skin (build.py: '<object>~<skin id>' meshes).
            for oname, mname in (v.get('parts') or {}).items():
                o = bpy.data.objects.get(oname)
                if o is not None and mname in bpy.data.meshes:
                    datas.append((o, o.data))
                    o.data = bpy.data.meshes[mname]
            for o in body:
                if o is hull:
                    continue
                for i, m in enumerate(o.data.materials):
                    if m is not None and m.name == default.get('base'):
                        swapped.append((o, i, m))
                        o.data.materials[i] = get_material(v['base'])
            bpy.context.view_layer.update()
            _export_glb(os.path.join(out_dir, fname), body, False)
            painted = {o.name for o, _ in datas}
            surfs = {}
            for obj in _objects('Surfaces'):
                if obj.name in painted:
                    role = obj.get('lpa_role') or obj.name
                    sname = f'{aid}_skin_{v["id"]}_{role}.glb'
                    _export_surface(os.path.join(out_dir, sname), obj)
                    files.append(sname)
                    surfs[role] = sname
            if surfs:
                livery['surfaces'] = surfs
            gear = _objects('Gear')
            if any(o.name in painted for o in gear):
                gname = f'{aid}_skin_{v["id"]}_gear.glb'
                _export_glb(os.path.join(out_dir, gname), gear, True)
                files.append(gname)
                livery['gear'] = gname
        finally:
            for o, i, m in swapped:
                o.data.materials[i] = m
            for o, d in datas:
                o.data = d
            hull.data = orig
            me.name = me_name
            orig.name = orig_name
            bpy.context.view_layer.update()
        files.append(fname)
        liveries.append(livery)
    return liveries


def _export_surface(path: str, obj) -> None:
    """A surface model is drawn about its pivot: export it at the origin."""
    loc = obj.location.copy()
    obj.location = (0, 0, 0)
    bpy.context.view_layer.update()
    try:
        _export_glb(path, [obj], False)
    finally:
        obj.location = loc
        bpy.context.view_layer.update()


def _vec(v) -> list[float]:
    return [round(float(c), 4) for c in v]


def export_pack(out_dir: str, pack: bool = True) -> dict:
    scene = bpy.context.scene
    aid = scene.get('lpa_id') or 'lowpoly_aircraft'
    name = scene.get('lpa_name') or aid
    os.makedirs(out_dir, exist_ok=True)
    # The sim treats each glTF scene as one LOD level, ordered by the name's first digit.
    scene.name = '0'

    files: list[str] = []
    body = _objects('Body')
    if not body:
        raise RuntimeError('nothing in the "Body" collection to export')
    _export_glb(os.path.join(out_dir, f'{aid}.glb'), body, False)
    files.append(f'{aid}.glb')
    liveries = _export_skins(out_dir, aid, body, files)

    shadow = _objects('Shadow')
    if shadow:
        _export_glb(os.path.join(out_dir, f'{aid}_shadow.glb'), shadow, False)
        files.append(f'{aid}_shadow.glb')

    gear = _objects('Gear')
    if gear:
        _export_glb(os.path.join(out_dir, f'{aid}_gear.glb'), gear, True)
        files.append(f'{aid}_gear.glb')

    # Shock struts: pieces of the gear that carry an 'lpa_strut' (leg, stroke, travel, pin, axis, angles; body frame).
    struts: dict[str, dict] = {}
    for obj in gear:
        if obj.get('lpa_strut'):
            part = json.loads(obj['lpa_strut'])
            leg = struts.setdefault(part.pop('leg'), {'stroke': part['stroke'], 'parts': []})
            part.pop('stroke')
            leg['parts'].append({'node': obj.name, **part})

    surfaces = []
    for obj in _objects('Surfaces'):
        role = obj.get('lpa_role') or obj.name
        fname = f'{aid}_{role}.glb'
        _export_surface(os.path.join(out_dir, fname), obj)
        files.append(fname)
        surface = {
            'role': role,
            'path': fname,
            'pivot': _vec(from_bl(obj.location)),
            'axis': _vec(obj.get('lpa_axis', (1.0, 0.0, 0.0))),
            'control': obj.get('lpa_control', 'pitch'),
            'sign': float(obj.get('lpa_sign', 1.0)),
            'rangeRad': round(math.radians(float(obj.get('lpa_range_deg', 25.0))), 4),
        }
        if obj.get('lpa_sweep_parent'):
            surface['sweepParent'] = obj['lpa_sweep_parent']
        if obj.get('lpa_slide') is not None:
            surface['slide'] = _vec(obj['lpa_slide'])
        if obj.get('lpa_curve') is not None:
            surface['curve'] = _vec(obj['lpa_curve'])
        surfaces.append(surface)

    tailhook = None
    hook_objs = _objects('Hook')
    if hook_objs and scene.get('lpa_tailhook'):
        tailhook = json.loads(scene['lpa_tailhook'])
        _export_glb(os.path.join(out_dir, tailhook['model']), hook_objs, False)
        files.append(tailhook['model'])

    manifest = {
        'id': aid,
        'name': name,
        'displayName': name,
        'canonicalName': scene.get('lpa_canonical') or name,
        'category': 'lowpoly-builder',
        'description': scene.get('lpa_description') or 'Built from a three-view drawing by blender/lowpoly_aircraft.',
        'body': f'{aid}.glb',
        'shadow': f'{aid}_shadow.glb' if shadow else f'{aid}.glb',
        'gear': f'{aid}_gear.glb' if gear else None,
        'gearAnimated': bool(gear),
        'surfaces': surfaces,
        'cockpitOffset': _vec(scene.get('lpa_cockpit', (0.0, 1.0, 3.0))),
        'fx': {'wingtips': [_vec(w) for w in scene['lpa_wingtips']] if 'lpa_wingtips' in scene else None,
               'nozzles': None},
    }
    if scene.get('lpa_pilot_seats'):
        manifest['pilotSeats'] = [_vec(s) for s in json.loads(scene['lpa_pilot_seats'])]
    if scene.get('lpa_pilot_recline'):
        manifest['pilotRecline'] = round(float(scene['lpa_pilot_recline']), 2)
    if scene.get('lpa_rest_height'):
        manifest['groundRestHeightM'] = round(float(scene['lpa_rest_height']), 4)
    if scene.get('lpa_gear_sag'):
        manifest['gearSagM'] = round(float(scene['lpa_gear_sag']), 4)
    if scene.get('lpa_gear_drawn_heights'):
        manifest['gearDrawnHeights'] = True
    if scene.get('lpa_thrust_vectoring'):
        manifest['thrustVectoring'] = True
    if struts:
        manifest['gearStruts'] = [{'leg': leg, **s} for leg, s in struts.items()]
    if tailhook:
        manifest['tailhook'] = tailhook
    if liveries:
        manifest['liveries'] = liveries
    with open(os.path.join(out_dir, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=2)
    files.append('manifest.json')

    if pack:
        pack_path = os.path.join(out_dir, f'{aid}.aircraft.pack')
        with zipfile.ZipFile(pack_path, 'w', zipfile.ZIP_DEFLATED) as z:
            for fn in files:
                z.write(os.path.join(out_dir, fn), fn)
    return manifest
