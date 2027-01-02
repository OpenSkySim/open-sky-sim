---
name: lowpoly-model
description: Build, refine, trim or extend a low-poly aircraft model for this sim, from a detailed reference mesh (.blend, .zip, .glb), photos, blueprints or an existing model, and check it before showing it. Use whenever the request is to rebuild an aircraft from a downloaded model, make a variant (two-seat, carrier version), "refine / fix / smoothen" any part of a model (canopy, frames, IRST, intakes, nozzles, tail, rudder, gear, gear doors, hook, belly), reduce the polygon count, remove seams or cracks, make something open or move, show a model in the Lowpoly Hangar or add it to the sim, even if the user only names a part ("fix the gearbox"). Works together with lowpoly-jet, which holds the frame, rig and export conventions and the drawing-only method.
---

# Low-poly aircraft models

What worked, and what broke, while building the Su-33 v4, MiG-35, Su-25UTG v2 and Su-27KUB. The `lowpoly-jet` skill
says how a model is framed, rigged and exported; read it for that. This one says how to get a good model out of a
reference, how to refine it part by part, and how to know you have not damaged it.

**Before changing a part, read its section in [references/lessons.md](references/lessons.md).**

## What a good result is

- True scale, close to the reference: outline within a few centimetres.
- Exactly symmetric, with polygons running nose to tail and root to tip.
- No cracks, seams, slivers or parts poking through, open or shut.
- Moving parts move the way the real ones do, through their whole travel.
- The details that make the type recognisable are there: IRST behind glass, canopy frames, gear jacks, tail hook.
- Lean: a twin-engine fighter with cockpit and gear came out at 6,800 to 8,700 triangles. Always say the count.

## Ground rules

- **Background Blender only** (`blender -b --factory-startup ... -P script.py`). The open Blender window is the user's;
  a build that once ran in it had to be cleaned out of their file.
- **Everything comes from a rerunnable build script** (`blender/lowpoly_aircraft/examples/<id>/build_<id>.py`) plus
  measured numbers (`measure.json`). The `.blend` and exports are outputs in `data/`, not committed.
- **Third-party meshes, textures and photos stay out of git** unless their licence allows it: the repo is public.
  Measurements taken from them may go in, their geometry may not.
- **Commit and push only when asked.** Give each aircraft its own branch or worktree and one session: two sessions
  editing one model overwrite each other.
- **Before reworking something that already works** (a gear swing, say), copy script and `.blend` aside. These files
  are often untracked, and "revert" is a normal answer.

## 1. Understand the reference

List its parts and sizes first, and find out what it cannot tell you: gear stowed, no animation, control surfaces
not separate, textures missing. Then look further before inventing:

- modelled hinge pins and actuators (they give pivots), and folded gear legs (they give the real pivot and axis);
- the texture (panel cuts and cap colours that have no edge in the mesh);
- a second file of the type, a blueprint, photos. Third-party mesh and blueprint have disagreed; photos settle it.

**Look at the original before designing a part.** Most rework in these builds came from shaping something from memory
or a guess and then being sent back to the reference. What you do invent, call an estimate when you report it.

## 2. Build lean from the start

Place every point by hand at the final density. Reducing a detailed build afterwards cost many rounds of repairs.
[scripts/lean.py](scripts/lean.py) has the pieces:

| function | for |
|---|---|
| `mirrored_hull` | fuselage from one side: exact symmetry, lines nose to tail |
| `skin` | any loft; return `None` for a face to leave a door or bay opening |
| `door` | a gear door made of the opening's own points, keyed to open downwards |
| `bar` | canopy frame bar: four flat faces, same width from every angle |
| `rods` | legs, jacks, links, probes from tubes and flat bars |
| `surface_pair` | left and right control surface from one part |

- **Neighbours share points.** Door and hull, frame and glass, fold line: build both from the same coordinates and no
  crack can open.
- **Spend sides by size:** 6 for jacks, pistons and rods, 8 for legs and collars, 10 to 12 for wheels, nozzle petals
  and sensor balls, 4 for links. Thin parts are cheap, so never save on them.
- **Leave out what is never seen** (backs of bay walls, buried ends), not what is merely small.

[scripts/demo_lean.py](scripts/demo_lean.py) is a complete tiny example that runs:
`blender -b --factory-startup -P demo_lean.py -- <out dir>`. Full aircraft: `build_mig35.py` (lean from the start)
and `build_su27kub.py` (a variant that runs the base type's script and replaces only what differs, so later fixes
carry over). Find them under `examples/` here or on their branches.

## 3. Rig

Follow `lowpoly-jet` (surfaces, `gear_part`, `door_keys`, `nacelle_check`). On top of that:

- Canopies and cabin doors are surfaces of kind `door`: the sim opens them with Shift+C, the Hangar with
  **Canopy / doors**.
- Shock struts compress through `lpj.strut_part`; jacks and links must stay pinned to the leg over the whole travel.
- `lpj.finish(..., rest_height=, gear_sag=)` from the built wheels, or the sim stands the aircraft on 2.0 m legs and
  its tyres sink into the runway.

## 4. Check: numbers and pictures

`blender -b --factory-startup MODEL.blend -P scripts/inspect_model.py -- <command>` (read-only, seconds each):

| command | catches |
|---|---|
| `counts --against OLD.blend` | parts you did not mean to change; surface lost to a reducer |
| `sheet OUT.png` | flattened, torn or missing parts, every part alone |
| `travel` | wheels through doors, pistons through legs, surfaces into the hull, with the place |
| `outside` | gear sticking out when stowed, slits and holes, flipped faces |
| `symmetry` | unmirrored points (parts that really are one-sided will show) |
| `views OUT.png --at x,s,z --from dx,dy,dz` | model and reference from the same camera |
| `outline OUT_DIR` | distance to the reference outline per view, overlay, see-through slits |

Also: `lpj.preview` for every control's direction, `lpj.nacelle_check`, and
`python blender/lowpoly_aircraft/check_pack.py <pack>`. Keep a `check_<id>.py` for what is special to the type
(headroom, ladder, hood travel).

**Every numeric check has passed on a broken model**: cylinders reduced to flat ribbons, a tail hook cut to 20
triangles, a seat poking through the canopy. So render what you changed, also from the angle of the user's
screenshot, and look at it.

In `travel` output, a contact at a hinge line is usually the part's own thickness. A wheel cutting a door is not:
fix it or say so.

## 5. Show it

- Hangar: `python blender/lowpoly_aircraft/viewer/add_model.py <export dir> --name "..." --dims "..."`, served by
  `viewer/hangar_server.py <port>` (entries in `.claude/launch.json`). If port 8000 answers with something else,
  use another port. Do not reload or switch a tab the user is painting in.
- Sim: copy the pack to `assets/packs/`, add it to `src/script/state/builtinPacks.ts`, build, then
  `node --import tsx .claude/skills/lowpoly-model/scripts/start_test.mts --dist <dist> --id <id>` (try
  `--mode carrierTakeoff` for the deck). Run `npm test`, `npm run lint:sg`, `npx tsc --noEmit`.

## Refining on request

Requests come short ("fix the intakes", a screenshot). Each one is a small loop:

1. Render reference and model from the same camera, next to the user's picture. Name what differs.
2. Change that, and only that. If the words could mean two parts, pick one, say which, and move on.
3. Run the checks, plus `counts --against` the build from before.
4. Look at the renders, install in the Hangar.
5. Report briefly: what changed, what still differs from the reference, what is your estimate, checks run, triangle
   count, and that nothing is committed.
