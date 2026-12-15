"""Export the pilot figure from pilot.blend to assets/pilot.glb for the game.

Run from the repository root after editing blender/pilot/pilot.blend:

    blender -b blender/pilot/pilot.blend -P blender/pilot/export_pilot.py

Conventions the game relies on (see src/script/scene/entities/pilotFit.ts):
- Origin = the cockpit eye point; Blender -Y is forward, +Z up (the glTF
  exporter turns that into the game's +Z forward, +Y up).
- Each material is named after the palette category it is drawn in
  (VEHICLE_PILOT_SUIT, VEHICLE_PILOT_HELMET, VEHICLE_PILOT_SKIN,
  VEHICLE_PILOT_GEAR, VEHICLE_PILOT_SEAT, VEHICLE_PILOT_SEAT_CUSHION,
  VEHICLE_PILOT_SEAT_HANDLE,
  VEHICLE_PLANE_INTERIOR); the colour set here is only
  for the viewport.
- Backface culling off on a material exports it double-sided.
- The game flat-shades every face, so smoothing settings do not matter; the
  suit's triangles are paired back into four-sided faces and cut again along
  the diagonal that folds less (walker_body.triangulate_smooth), here, on
  export, so flat-shaded it reads smooth. pilot.blend is not saved.
- If the helmet moves, update PILOT_HELMET_CENTER / PILOT_HELMET_RADIUS_M in
  pilotFit.ts: they size the canopy clearance.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from walker_body import triangulate_smooth  # noqa: E402

# Triangles paired into a four-sided face when they are this near flat and square (degrees).
JOIN_FACE_DEG = 40.0
JOIN_SHAPE_DEG = 40.0


def recut(name):
    me = bpy.data.objects[name].data
    bm = bmesh.new()
    bm.from_mesh(me)
    before = len(bm.faces)
    bmesh.ops.join_triangles(bm, faces=bm.faces[:], angle_face_threshold=math.radians(JOIN_FACE_DEG),
                             angle_shape_threshold=math.radians(JOIN_SHAPE_DEG), cmp_materials=True)
    triangulate_smooth(bm)
    assert len(bm.faces) == before, (name, before, len(bm.faces))
    bm.to_mesh(me)
    bm.free()


# A face is kept if from any of its sample points a ray in any of these many directions gets out of
# the figure and seat (this far) unblocked: the faces left out no view can show.
SIGHT_DIRECTIONS = 400
SIGHT_M = 5.0


def drop_hidden():
    """Delete the faces no view can see: inside the figure, or shut in between it and the seat."""
    obs = [ob for ob in bpy.data.objects if ob.type == 'MESH' and ob.visible_get()]
    verts, polys = [], []
    for ob in obs:
        base = len(verts)
        verts += [ob.matrix_world @ v.co for v in ob.data.vertices]
        polys += [[base + i for i in p.vertices] for p in ob.data.polygons]
    tree = BVHTree.FromPolygons(verts, polys)
    golden = math.pi * (3 - math.sqrt(5))
    dirs = []
    for i in range(SIGHT_DIRECTIONS):
        z = 1 - 2 * (i + 0.5) / SIGHT_DIRECTIONS
        r = math.sqrt(1 - z * z)
        dirs.append(Vector((r * math.cos(golden * i), r * math.sin(golden * i), z)))
    total = 0
    for ob in obs:
        me = ob.data
        m = ob.matrix_world
        hidden = []
        for p in me.polygons:
            corners = [m @ me.vertices[i].co for i in p.vertices]
            centre = sum(corners, Vector()) / len(corners)
            normal = (m.to_3x3() @ p.normal).normalized()
            points = [centre] + [centre + (c - centre) * 0.8 for c in corners]
            seen = False
            for q in points:
                for d in dirs:
                    side = 1 if d.dot(normal) > 0 else -1
                    if tree.ray_cast(q + normal * side * 1e-4, d, SIGHT_M)[0] is None:
                        seen = True
                        break
                if seen:
                    break
            if not seen:
                hidden.append(p.index)
        if hidden:
            bm = bmesh.new()
            bm.from_mesh(me)
            bm.faces.ensure_lookup_table()
            bmesh.ops.delete(bm, geom=[bm.faces[i] for i in hidden], context='FACES')
            bm.to_mesh(me)
            bm.free()
        print('hidden', ob.name, len(hidden), 'of', len(me.polygons) + len(hidden))
        total += len(hidden)
    print('hidden faces dropped:', total)


recut('Suit')
drop_hidden()
out = os.path.join(os.getcwd(), 'assets', 'pilot.glb')
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    export_yup=True,
    export_apply=True,
    export_texcoords=False,
    export_normals=False,
    export_materials='EXPORT',
)
print('exported', out)
