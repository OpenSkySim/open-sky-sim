---
name: lowpoly-jet
description: Build an accurate low-poly jet (fighter, trainer, attack aircraft, also missiles and stores) in Blender through the Blender MCP connector, from a three-view drawing plus cross-section slices, with animated landing gear and gear doors, a hinged canopy and sim control surfaces, exported as an .aircraft.pack for this sim. Use when asked to model, rebuild or correct an aircraft's shape in Blender from drawings or photos, to add or fix gear / door / canopy / control-surface animation, or to measure a model against its drawing.
---

# Low-poly jet from drawings (Blender connector)

The method: calibrate each drawing into one shared metric frame, trace outlines as curves,
loft the fuselage through **stations** whose height comes from the side view, width from the
top view and **shape from the drawn cross-sections**, build wings and tails as airfoil panels
that are **split on their hinge lines**, then rig the moving parts the way the sim reads them
and prove every step against the drawing with pixel-aligned overlays.

Two toolkits sit side by side:

| | this skill (`scripts/lpj.py`, `scripts/ink.py`) | the spec builder (`blender/lowpoly_aircraft/build_aircraft.py`) |
|---|---|---|
| how | hand-fitted lofts from traced outlines and section slices, in a rerunnable `build_<id>.py` | visual hull from three silhouettes + a `spec.json` |
| for | accurate shapes: canopies, intakes, nacelles, waisted fuselages | a fast first pass from a clean three-view |
| examples | `examples/su25utg/build_su25utg.py`, the missiles `examples/*/build_*.py` | `examples/trainer`, `yak44`, `mig29kub` |

Both write the same collections and export through `lpa/export.py`, so packs, `check_pack.py`
and the Hangar viewer work the same. If a spec-built model exists, its `<id>_lofts.json`
and `sections.json` are a head start; do not mix both builders in one scene.

## Ground rules

- **Inspect before you touch.** Start with the connector's `get_objects_summary` /
  `get_blendfile_summary_datablocks`. Never delete or rename objects the build did not make;
  `lpj.clear()` only the export collections your script owns, and ask before clearing a scene
  that has hand edits.
- **Everything lives in a rerunnable script**: `blender/lowpoly_aircraft/examples/<id>/build_<id>.py`,
  executed through the connector with `exec(open(r'...').read())`. Hand-corrected outline
  curves in `<ID>_outlines` are its input, so a rebuild keeps the corrections. Save the `.blend`.
- **Load the helpers** in the connector session (reload after editing them):
  ```python
  import sys, importlib
  sys.path.insert(0, r'<repo>/.claude/skills/lowpoly-jet/scripts')
  import lpj; importlib.reload(lpj)
  ```
- Return dicts from `execute_blender_code` (e.g. `lpj.stats()`), not prints.
- **Frame**: Blender **-Y is forward**, +X is the left wing, +Z up, metres; station `s` =
  metres aft of the nose tip, `lpj.Y(s)` its Blender y. This is the sim body frame through
  `lpa.geometry.to_bl`; do not use the Su-25UTG script's X-forward frame for new work.
  Details: [references/conventions.md](references/conventions.md).
- Third-party drawings stay out of git unless their licence allows it (`data/<id>_refs/` is
  local; note the source in the build script's docstring).

## Workflow

Work in this order; each step has a check that must pass before the next.

### 1. Gather and calibrate references
- Collect side, top and front views and every cross-section the drawing set has (lettered
  sections A-A, B-B ... with their station), plus length, span and height from a reliable
  source. Where views disagree, the published dimensions win; note the conflict.
- Per view, `python scripts/ink.py extent IMG --box ...` gives nose / tail / tip pixels;
  `lpj.scale_from(p0, p1, metres, along='u')` the m/px (`along` stops a nose and tail at
  different heights from inflating the length).
- `lpj.add_reference(name, path, view, k, anchor_px, anchor)` places each image as an image
  empty: side at x = 0 with the datum line on z = 0, top below the model, front ahead of the
  nose, each section **at its own station** (`view='front'` or `'rear'`, anchor = centreline
  and datum at `(0, Y(s), z_datum)`).
- A side view whose datum is tilted must be levelled first (rotate the image, or carry a
  levelling matrix as `build_su25utg.py` does).
- **Check**: the same feature measured in two views agrees within ~1 % (span in top and
  front, fin height in side and front, nose-to-wing-LE in side and top). Use
  `lpj.px_to_world` on both pixels. Fix calibration now; every later error compounds.

### 2. Trace outlines
- Name curves `<View>_<Part>[_L]` in `<ID>_outlines`: `Side_Fuselage`, `Top_Fuselage`,
  `Side_Canopy`, `Top_Wing_L`, `Side_Fin`, `Sec_C` (half section, top centre to bottom centre).
- Get pixels with `ink.py profile` (side/top silhouettes), `ink.py section` (rays from a
  centre; `--hit first` when wings or pylons reach past the body) or by reading the image;
  then `lpj.outline_from_px(...)`. Trace the fuselage alone, not the canopy, fin or wing
  that overlap it in the view: separate curves for separate parts.
- **Check**: viewport screenshot (`get_screenshot_of_area_as_image`) in each axis view with
  the curves over the image; point the user at any curve you had to guess.

### 3. Fuselage from slices
- `top/bot/hw` = `lpj.interp` of `lpj.chains(outline, 'y', 'z' | 'x')`.
- Stations: `lpj.auto_stations(s0, s1, [top, bot, hw], tol, forced=[...])` — the fewest
  stations within `tol` of every profile; force the section stations, canopy ends, intake
  lip, wing root LE/TE and nozzle.
- Shapes: `lpj.half_shape(outline('Sec_X'), n)` per drawn section (same `n` everywhere),
  `lpj.body_rings(stations, shapes, top, bot, hw)` blends between the nearest two, `lpj.loft`.
- Canopy, spine, tail cone, radome get **their own lofts**; intakes, nacelles and nozzles
  get `lpj.nacelle` (step 3b). Each has its own material and point count rather than
  contorting one fuselage ring.
- **Check**: `lpj.slice_at(s)` at every drawn section, compared with the section image
  placed at that station (front ortho view, screenshot). Then step 7 overlays.
- Method details, tolerances and shape tricks: [references/slicing.md](references/slicing.md).

### 3b. Engine nacelles, intakes and nozzles — realistic from intake to nozzle
- Every engine gets `lpj.nacelle(name, stations, n, intake={...}, nozzle={...})`: one closed
  solid with the outer skin through its stations (centre, size and corner `radii` per
  station from the side/top outlines and sections), a lip of real thickness, a dark duct
  that runs in to an engine face with a spinner, a boat-tail, a metal nozzle section and a
  dark nozzle with a turbine cone. Never a capped tube, never an open tube.
- Intake shape from the front view (D, racetrack, rectangle, round via `radii`), raked as the
  side/top views show (`rake_side`, `rake_top`), blending to round towards the compressor;
  nozzle exit from the rear view, `n` = petal count.
- Buried engines: intake trunk with `nozzle=None`, exhaust with `intake=None`.
- **1:1 from a reference mesh** (a detailed model of the type exists): `lpj.measure_nacelle`
  takes the opening as seen from ahead, the raked lip plane, the lip ring through the wall and
  the outer skin per station; `lpj.nacelle_compare` checks model against reference (outer
  skin, opening outline, lip line within 5 cm). Plot `section_segments` first to choose the
  clip boxes. Workflow: [references/nacelles.md](references/nacelles.md#11-from-a-reference-mesh-measured-mode).
- **Check (must pass)**: `lpj.nacelle_check(obj)` is `ok` for every nacelle and its mirror
  (watertight; rays into intake and nozzle all reach the dark duct, nothing in front;
  visible depth ≥ half the opening; sane lip; duct inside the skin), front/rear overlays on
  the lip and exit, `slice_at` at lip / compressor / exit, and `lpj.render_closeup` of the
  intake from 3/4 front and the nozzle from 3/4 rear, shown to the user.
- Rules, what to read from which view, and the checklist: [references/nacelles.md](references/nacelles.md).

### 4. Wings, tails, fins
- `lpj.panel(name, (le, te)_root, (le, te)_tip, tc, chord=..., up=...)`: planform from the top
  view, dihedral / anhedral and root height from the front view, `up=(1,0,0)` for a fin.
- **Split on every hinge line now**: the fixed part `chord=((0,0),(h_root,h_tip))`, the
  surface `((h_root,h_tip),(1,1))`; spanwise breaks where a surface starts or ends. Both
  halves share the hinge face exactly, so nothing gapes when it deflects.
- `lpj.mirror_object` for the right side (`_L` → `_R`).

### 5. Control surfaces, canopy, airbrakes
- `lpj.make_surface(obj, hinge_a, hinge_b, role, kind=..., side='L'|'R')`: pivot on the hinge
  line, moved to `Surfaces`, `lpa_*` properties in the body frame.
  Kinds: aileron, flap, elevator, stabilator, rudder, airbrake, spoiler, slat, canard, canopy, door.
- **Check every surface**: `lpj.preview(obj, 1.0)` then `0.0` — elevator +1 raises the
  trailing edge, left aileron +1 lowers it, flap +1 lowers it, rudder +1 swings it to -X.
  A wrong way round is a sign flip, not a different axis.
- Canopies and doors (cabin, crew, cargo) share the sim channel `doors`: kinds `canopy` and `door`.
  Shift+C opens them all together, standing still; they shut by themselves for the take-off.
- Rules, sign table, slotted flaps, all-moving tails, sliding canopies:
  [references/animation.md](references/animation.md).

### 6. Landing gear and doors
- Model every leg **down** and every door **shut** (flush, cut from the skin outline).
  One piece per material (tyre, strut, hub separately), no parenting.
- `lpj.gear_part(obj, pivot, lpj.leg_keys(axis, deg[, twist]))` for each leg piece (all
  pieces of a leg share its pivot and keys); `lpj.door_keys(axis, open_deg, recloses)` for
  doors. Timeline: frame 1 up → 30 down; doors open over 1-15.5, legs come down over 15.5-30.
- **Check** `lpj.gear_pose(0)`, `(0.5)`, `(1)`: up, every wheel inside the hull (front and
  side ortho screenshots, or `slice_at` through the bay) and doors flush; mid, doors clear of
  the moving leg; down, tyres touch the drawing's ground line.

### 7. Measure against the drawing
- `lpj.render_view(ref, png, collections)` renders the model on the reference's own pixel
  grid (leave out `Gear` if the drawing shows none), then
  `python scripts/ink.py overlay DRAWING png out.png --box ... --k M_PER_PX`.
  It reports model outline → nearest drawn line and drawing silhouette → model outline, with
  the worst pixel places. Target for a fighter-sized jet: p95 ≤ 5 cm, nothing past 15 cm
  that is not explained (pitot, stores, a part the drawing lacks).
- `lpj.stats()`: triangles per collection. Budget from the shipped models: body 2-6 k
  (Su-25UTG 2.8 k, Su-33 10.5 k is the ceiling), 60-120 per surface, gear ≤ 1 k.
- Save the overlays as `data/<id>_<view>_vs_drawing.png` and show them to the user; a
  3/4 view render (`render_viewport_to_path`) for the look.

### 8. Export and hand over
- `lpj.finish(id, name, cockpit=eye_point, pilot_seats=[...], rest_height=metres from z = 0 to the ground, gear_sag=metres the struts sink parked)`, then `lpj.export(out_dir)`
  (gear down, surfaces at rest, `lpa/export.py`).
- `python blender/lowpoly_aircraft/check_pack.py <out>/<id>.aircraft.pack` must print ok.
- `python blender/lowpoly_aircraft/viewer/add_model.py <out> --name ...` to look at it in the
  Hangar (gear, surfaces and paint all show there).

## Worked example

`scripts/example_trainer.py` builds the repo's made-up trainer sheet end to end with every
call above (refs, outlines, sliced fuselage, split panels, 8 surfaces, canopy, nose and main
gear with doors) and asserts each moving part goes the right way. Run it headless to see the
whole flow work or after changing `lpj.py`:

```
"C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup --python-exit-code 1 -P .claude/skills/lowpoly-jet/scripts/example_trainer.py -- <out_dir>
```

It reaches ~1 cm mean / 12 cm max against the side view in under 500 body triangles.
`scripts/example_nacelle.py` does the same for twin raked D-intake nacelles with metal
nozzles, runs `nacelle_check` (and shows it catching a fuselage over the intake) and writes
3/4 close-ups of intake and nozzle.

## Pitfalls seen in this repo

- Forward is **-Y**. A model built X-forward exports sideways.
- `set_pivot`/`make_surface` before any keyframe; keys store rotations about the origin.
- Exporting with a surface still previewed or the gear mid-cycle bakes that pose into the
  rest geometry: `lpj.export` resets both, a hand export must too.
- Gear clips need a top-level, single-material mesh per action named `<object>Action`.
- Hinge axis direction and `sign` belong together: flip the sign, never the hinge points.
- Normals: `lpj.mesh_object` recalculates them; hand-made bmesh parts need the same.
- A section drawn looking aft (`rear`) mirrors left and right against one drawn looking forward.
- Panel lines and dimension arrows inside the box fool `ink.py`; tighten `--box` or trace by hand.
- A nacelle lofted like a fuselage (capped ends) looks like a fuel tank: use `lpj.nacelle`.
- Measuring a reference without a clip box: its pylons, bay walls and glove fairings end up
  in the lip ring (a pentagon with spikes). Plot sections, then box them out.
- Raking the intake by moving the first station instead of `rake_side` twists the lip and
  can push the duct through the skin; `nacelle_check` reports duct vertices outside.
