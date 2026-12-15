"""Export the walking pilot from pilot_walk.blend to assets/pilot_walk.glb for the game.

Run from the repository root after build_walker.py, which rebuilds
pilot_walk.blend from the seated pilot in pilot.blend: edit the seated pilot,
then run both.

    blender -b blender/pilot/pilot_walk.blend -P blender/pilot/export_pilot_walk.py

Conventions the game relies on (see src/script/scene/entities/pilotWalk.ts):
- Origin on the ground between the feet; Blender -Y forward, +Z up.
- Parts are unparented and keyed in world space (the game flattens the node
  tree on load); each clip is an NLA track named Idle, Walk, Run, Chair, Sit or Rest on every
  part, exported as one glTF animation per track.
- Materials are named after palette categories, as for assets/pilot.glb.
- The suit is one static mesh, Body, skinned in the game (pilotBody.ts) to
  the parts' poses by its _SKIN_BONES and _SKIN_WEIGHTS vertex attributes.
"""
import os

import bpy

# pilot_walk.blend -> assets/pilot_walk.glb; the bare-headed pilot_walk_bare.blend -> assets/pilot_walk_bare.glb.
name = os.path.splitext(os.path.basename(bpy.data.filepath))[0]
out = os.path.join(os.getcwd(), 'assets', name + '.glb')
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_texcoords=False,
    export_normals=False,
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
print('exported', out)
