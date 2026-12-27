# Conventions the sim and lpa/export.py expect

## Frames

| | forward | left | up |
|---|---|---|---|
| sim body frame (`aircraftDef.ts`, manifest) | +Z | +X | +Y |
| Blender scene (this skill, `lpa`) | **-Y** | +X | +Z |

`lpa.geometry.to_bl(body) = (x, -z, y)`, `from_bl(blender) = (x, z, -y)`; `lpj.to_body` is
`from_bl`. Both are proper rotations, so right-hand rotations about an axis mean the same in
both frames. The glTF exporter (`export_yup=True`) turns Blender into the body frame.

Origin: `lpj.set_length(L)` puts the nose tip at `y = -L/2`, i.e. the origin at mid-length on
the drawing's datum. `lpa`'s spec builder instead stands the aircraft on its wheels
(`_stand_on_wheels`); either works for the sim, as the gear fit finds the ground from the
gear model.

## Collections → files

| collection | file | rules |
|---|---|---|
| `Body` | `<id>.glb` | static; any number of meshes; materials are names (below) |
| `Surfaces` | `<id>_<role>.glb` each | origin = hinge pivot, rotation identity at export; exported at the origin |
| `Gear` | `<id>_gear.glb` | one action per object, `<object>Action`, frame 1 up → 30 down; top-level, one material each |
| `Shadow` | `<id>_shadow.glb` | flat footprint, `SCENERY_TREE_SHADOW` (`lpj.finish` makes it) |
| `Hook` | tailhook model | see `lpa/tailhook.py`, scene `lpa_tailhook` |
| `<ID>_refs`, `<ID>_outlines`, `<ID>_check` | — | never exported |

Export order inside a collection is by object name (`lpa` prefixes `0_`, `2_Door` to keep
legs before doors; not required).

## Surface properties (`make_surface` writes them)

| property | manifest | meaning |
|---|---|---|
| `lpa_role` | `role` | unique name: `aileronLeft`, `flapRight`, `rudder`, `canopy` ... |
| `lpa_control` | `control` | `pitch roll yaw flaps slats airbrake sweep fold doors flaperonLeft/Right stabilatorLeft/Right spin` |
| `lpa_sign` | `sign` | multiplies the control value |
| `lpa_range_deg` | `rangeRad` | deflection at control value 1 |
| `lpa_axis` | `axis` | hinge axis, **body frame**, unit |
| `lpa_slide` | `slide` | body-frame travel for a part that slides instead (a sliding canopy, a rotodome) |
| `lpa_sweep_parent` | `sweepParent` | role this surface rides on (flap on a swing or folding wing) |

The sim turns a surface by `surfaceValue(control, sign) * rangeRad` about `axis` through
`pivot` (`surfaceInputs.ts`). `fold` is smoothstepped and driven by the parking fold key.

## Scene properties (`lpj.finish` writes them)

`lpa_id`, `lpa_name`, `lpa_cockpit` (eye point, body frame), `lpa_wingtips` (two points for
wing-tip vortices), optional `lpa_pilot_seats` (JSON list), `lpa_description`, `lpa_canonical`.

## Materials

The sim reads a material **name**: a `PaletteCategory` (`VEHICLE_PLANE_GREY`, `GLASS`,
`VEHICLE_PLANE_ENGINE`, `VEHICLE_PLANE_INTERIOR`, `SCENERY_TREE_SHADOW` ...) or `#rrggbb`.
Colour inside Blender is only a preview. Paint schemes come later in the Hangar
(`paint.json`); keep the model in its base colours.

## Triangle budget (shipped models)

| model | body | surfaces | gear |
|---|---|---|---|
| Su-25UTG (`assets/su25utg.glb`) | 2 780 | — | — |
| Su-33 (`assets/su33d*.glb`) | 10 514 | 62-178 each | 788 |
| AIM-120C / R-73 stores | 398 / 182 | — | — |

Flat shading is the look: `loft(..., smooth_deg=None)`. Smooth only glass or radomes if asked.

## Gear timeline

`GEAR_FRAMES = (1, 30)`: the sim plays the clip by fraction, 0 = frame 1 = up, 1 = frame 30 =
down, and poses a copy at 1 to fit the wheels to the ground (`game.ts fitAircraftGear`).
So the modelled (rest) pose must be the **down** pose and frame 30 must equal it.
