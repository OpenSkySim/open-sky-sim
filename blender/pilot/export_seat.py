"""Export the ejection seat from pilot.blend to assets/ejection_seat.glb for the game.

Run from the repository root after editing the seat in blender/pilot/pilot.blend:

    blender -b blender/pilot/pilot.blend -P blender/pilot/export_seat.py

The pilot sitting in it is the one pilot model (assets/pilot.glb, built by
build_walker.py and export_pilot_walk.py), posed in its Sit clip. Both are
drawn at the same place, so the seat keeps the pilot's frame:
- Origin = the cockpit eye point; Blender -Y is forward, +Z up (the glTF
  exporter turns that into the game's +Z forward, +Y up).
- Each material is named after the palette category it is drawn in
  (VEHICLE_PILOT_SEAT, VEHICLE_PILOT_SEAT_CUSHION, VEHICLE_PILOT_SEAT_HANDLE);
  the colour set here is only for the viewport.
- The game flat-shades every face, so smoothing settings do not matter.
"""
import os

import bpy

SEAT = 'EjectionSeat'

for ob in bpy.data.objects:
    ob.select_set(ob.name == SEAT)
out = os.path.join(os.getcwd(), 'assets', 'ejection_seat.glb')
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_texcoords=False,
    export_normals=False,
    export_materials='EXPORT',
    use_selection=True,
)
print('exported', out)
