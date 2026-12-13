# Engine nacelles, intakes and nozzles: realistic from intake to nozzle

A nacelle reads as real when the eye can follow the air: a thin lip, a dark duct that goes
somewhere and ends at an engine face, an outer skin that swells and tapers the way the
drawing does, and an exhaust with a lip, depth and a turbine cone. A capped tube, a
paper-thin or solid ring, or a duct you can see the sky through gives a low-poly model away
at once. `lpj.nacelle` builds all of it as one closed solid; `lpj.nacelle_check` proves it.

## Read from the drawings, per nacelle

| what | where it comes from |
|---|---|
| outer centre line `cx, cz` per station | top view (x) and side view (z) nacelle outlines, `chains` + `interp` like the fuselage |
| outer `w, h` per station | top view width, side view height |
| intake lip shape (`radii` at the first station) | front view, or the drawn section at the lip; D, racetrack, rectangle, round |
| lip rake | side view (`rake_side`: lip line against vertical), top view (`rake_top`) |
| shape change along the trunk (`radii` per station) | the drawn sections; intakes go round by the compressor face |
| boat-tail stations | side and top outlines aft of the widest point |
| nozzle exit size, petal count | rear view (`n` = petals or a multiple), photos |
| splitter gap / boundary-layer diverter | top and front views: the gap between nacelle and fuselage |
| materials | skin colour to the boat-tail, metal (`'mat': '#rrggbb'` on the station) for the nozzle section, `VEHICLE_PLANE_ENGINE` inside |

Stations: `auto_stations` on the nacelle's own profiles, forced at the lip, just behind the
lip (where the lip's curve ends, ~0.5-1 lip heights aft), the widest point, the start of the
boat-tail and the exit. 5-7 stations and `n` 12-16 are enough for a fighter.

## Shape rules

- **Lip**: wall 2-6 % of the opening (`intake['lip']`); a sharp supersonic lip is the thin
  end, a subsonic Su-25 / A-10 lip the thick end. The lip ring is the same shape as the
  opening, inset, so the lip shows as an even band from 3/4 front.
- **Rake**: put the slant on the lip (`rake_side`, `rake_top`), not by shifting the first
  station: the next station must lie aft of the most-aft lip point.
- **Duct**: `depth` at least one opening height (the eye has to see in), ending in a dark
  engine face, round by default, with a short spinner. S-ducts follow the outer centre line;
  if the real duct bends out of sight, a straight `depth` of 1-1.5 heights still reads right.
- **Transition**: blend `radii` between stations (D or rectangle at the lip → round at the
  compressor) rather than switching shape at one station. `shape_ring` keeps the same
  vertex at top, side and bottom on every ring, so the loft does not twist.
- **Against the fuselage**: overlap the nacelle's inboard side into the fuselage loft
  (they are separate closed solids) but keep the fuselage out of the opening. If the
  drawing shows a splitter gap, leave it; a splitter plate is a thin `plate` in that gap.
- **Boat-tail and nozzle**: the outer skin tapers over the last 10-15 % of the nacelle to the
  exit; the exit lip is thinner than the intake lip; a metal segment (`'mat'`) from the
  boat-tail start; a dark nozzle `depth` of 0.5-1 exit diameters to a turbine face with a
  tail cone (`cone`). Fighters with petal nozzles: `n` = petal count (12-16) so the
  facets read as petals.
- **Buried engines** (F-16, MiG-29 style intakes that disappear into the fuselage): build the
  intake trunk with `nozzle=None` (its rear is capped inside the fuselage) and the exhaust as
  its own `nacelle` with `intake=None` (front capped inside the fuselage).

## Checks (all must pass before moving on)

1. `lpj.nacelle_check(obj)` → `ok`, for each nacelle and its mirror:
   watertight (0 open edges); 9 rays into the intake and 9 into the nozzle all hit the dark
   duct (none see sky, none hit bare skin, nothing of `Body` in front); visible depth ≥ half
   the opening height; lip between 0 and 15 % of the opening (a measured lip only > 0); no
   duct vertex outside the skin. With 'inner' given the rays sit 60 % of the way out to the
   opening's own outline, so a trapezoid or D opening is probed inside, not on its bbox.
2. Front and rear ortho: `render_view` on the front / rear reference + `ink.py overlay` on the
   intake and nozzle outlines (box them tightly); the lip ring should lie on the drawn lip.
3. `slice_at(s)` at the lip, at the compressor face and at the exit: the cut is a ring inside
   a ring, wall thickness visible, inner ring centred.
4. `lpj.render_closeup(png, lip_centre, (1.2, -2.2, 0.6))` and `(…, (1, 2, 0.5))` for the
   nozzle: show both to the user. Look for: an even lip band, the dark duct reaching the
   engine face, no seams of a lighter colour inside, the D / racetrack turning round
   smoothly, the boat-tail meeting the nozzle without a step.
5. Side and top overlays (step 7 of the workflow) with the nacelles in place.

`scripts/example_nacelle.py` builds twin Su-25-style nacelles (raked D intake → round →
metal nozzle) beside a fuselage, runs these checks, proves the check catches a fuselage
bulging over the intake, and writes the two close-ups (924 body triangles with fuselage).

## 1:1 from a reference mesh (measured mode)

When a detailed model of the type exists (a sim's high-detail model, a kit, a scan; the
Su-33 had `data/Su-33_clean.blend`), remodel the intake and nacelle from it instead of from
drawings: the lip, the opening, the rake and the skin then match it to the centimetre.

1. Load the reference beside the build, scaled to the published length and hidden from
   render and export (`hide_render`, its own collection that is none of the export ones);
   keep only the meshes near the nacelle (bounding boxes) to keep the BVH small.
2. **Plot before you measure.** `section_segments(ref, s)` at 6-8 stations from ahead of the
   lip to the nozzle fairing, drawn (PIL) with a 0.1 m grid. Reference meshes carry
   pylons, gear-bay walls, splitters, glove fairings and blanking caps; read where the
   nacelle's own walls are and choose per station:
   - `centre_at(s)`: a point inside the nacelle (the section rays start there);
   - `box_at(s)`: (x0, x1, z0, z1) that holds the nacelle's walls and keeps the fuselage
     side, LERX, pylons and bay walls out. Tighten it around the raked lip, where the
     section only cuts part of the intake (Su-33: x 0.53-1.50 at the lip, 0.45-1.88 aft);
   - `open_centre`: a point in the opening as seen from straight ahead.
3. `rings, intake = lpj.measure_nacelle(ref, n, lip_range, stations, centre_at, box_at,
   open_centre=...)`, n = 24:
   - the **opening** is what the eye sees from ahead (`ref_opening`): rays along the axis
     that meet nothing, or a dark face (a material darker than 20 %: the duct, the engine
     face, the black cap a game model puts a little behind its lip) count as open. So the
     reference's internal ramps and caps do not distort it;
   - the **lip line**: where looking aft just outside the opening meets the lip face,
     fitted with a plane (`lip='plane'`, fighters: one clean raked edge; the fit's rake
     angles and rms come back in `intake['lip_plane']`) or per point (`lip='free'`, a
     curved scarf, needs a clean mesh);
   - the **lip ring**: from each opening point straight out through the wall in the
     section just behind its own lip station (`max_wall` caps a lip that runs on into a
     LERX or the fuselage);
   - **outer stations**: farthest crossing per ray inside the box.
4. `lpj.nacelle(name, rings + drawn_rear_stations, n=24, intake={**intake, 'depth': ...})`.
   The duct behind the opening is still generated (the reference's usually stops at a cap).
   Append the round rear stations (boat-tail, metal nozzle) as drawn stations with the
   same n.
5. **Check**: `nacelle_check` as above, and
   `lpj.nacelle_compare(obj, ref, stations, centre_at, box_at, open_centre=..., lip_range=...,
   duct_to=...)`: per station the outer skin of model and reference on the same 64 rays,
   the opening outline seen from ahead, and the lip station along the rim. ok when the outer
   median, opening mean and lip median are within 5 cm. Read the means and maxima too and
   plot any station where they are high: the cause is usually reference clutter inside the
   box, not the model.
6. Render the reference and the model from the same cameras (`render_closeup`, swapping
   `hide_render`) and show the pairs to the user.

Su-33 result (`examples/su33_v3/build_su33_v3.py`): opening 5 mm mean / 5 cm max off, lip
line 3.6 cm median, lip plane 52.7 deg in side view with rms 11 cm (the outboard cheek is
not quite planar), outer skin 0.6-2.5 cm mean per station aft of the lip.

